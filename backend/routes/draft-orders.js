const express = require('express');
const router = express.Router();
const fetch = typeof globalThis.fetch === 'function' ? globalThis.fetch : require('node-fetch');
const { db, logAction } = require('../db');
const { authenticateToken } = require('./auth');
const checkStoreAccess = require('../middleware/storeAccess');
const { syncSingleShopifyOrder } = require('../engines/shopify');
const { broadcast } = require('../sse');

const SHOPIFY_API_VERSION = '2024-10';
const SHOPIFY_TIMEOUT_MS = 12000;
const FROZEN_DOMAINS = ['1i7tnb-bb.myshopify.com'];

const DEFAULT_BANK_TAGS = [
  'Meezan Bank',
  'SadaPay',
  'NayaPay',
  'JazzCash',
  'EasyPaisa',
  'HBL',
  'UBL',
  'Bank Alfalah',
  'Faysal Bank',
  'Allied Bank',
  'Raast',
  'Cash'
];

// ── Idempotent Audit Table for ERP Draft Order Actions ──
try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS draft_order_actions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      store_id INTEGER NOT NULL,
      draft_order_id TEXT NOT NULL,
      draft_order_name TEXT DEFAULT '',
      action_type TEXT NOT NULL,
      shopify_order_id TEXT DEFAULT '',
      shopify_order_name TEXT DEFAULT '',
      full_price REAL DEFAULT 0,
      discount_amount REAL DEFAULT 0,
      final_total REAL DEFAULT 0,
      bank_account TEXT DEFAULT '',
      tx_ref TEXT DEFAULT '',
      note TEXT DEFAULT '',
      performed_by TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now', '+5 hours'))
    );
    CREATE INDEX IF NOT EXISTS idx_draft_actions_store_date
      ON draft_order_actions (store_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_draft_actions_draft_id
      ON draft_order_actions (store_id, draft_order_id);
  `);
} catch (err) {
  console.error('[DraftOrders] Table init warning:', err.message);
}

// ── Middleware: Authenticate + Dynamic Role Permission Guard (User Management Matrix) ──
function requireDraftOrdersAccess(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Authentication required' });
  if (req.user.role === 'admin') return next();
  try {
    const allowed = db.prepare(
      'SELECT 1 FROM role_permissions WHERE role_name = ? AND page_id = ? LIMIT 1'
    ).get(req.user.role, '/draft-orders');
    if (allowed) return next();
  } catch (e) {
    console.error('[DraftOrders] Permission lookup error:', e.message);
  }
  return res.status(403).json({
    error: 'Access denied: Draft Orders permission is not enabled for your role. Super Admin can enable it in User Management.'
  });
}

router.use(authenticateToken);
router.use(requireDraftOrdersAccess);
router.use(checkStoreAccess);

// ── Helpers ──
function isStoreFrozen(store) {
  return Boolean(
    !store ||
    Number(store.is_frozen) === 1 ||
    FROZEN_DOMAINS.includes(String(store.shop_domain || '').toLowerCase())
  );
}

function resolveActiveStore(req) {
  const rawStoreId =
    req.query.store_id ||
    req.body?.store_id ||
    req.headers['x-active-store-id'] ||
    1;
  const numericId = Number(rawStoreId);
  let store = null;

  if (!isNaN(numericId) && numericId > 0) {
    store = db.prepare('SELECT * FROM stores WHERE id = ?').get(numericId);
  }
  if (!store) {
    store = db.prepare(
      "SELECT * FROM stores WHERE access_token IS NOT NULL AND access_token != 'PENDING' AND COALESCE(is_frozen, 0) = 0 ORDER BY id ASC LIMIT 1"
    ).get();
  }
  return store;
}

async function shopifyGraphQL(store, query, variables = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SHOPIFY_TIMEOUT_MS);
  let res;
  try {
    res = await fetch(
      `https://${store.shop_domain}/admin/api/${SHOPIFY_API_VERSION}/graphql.json`,
      {
        method: 'POST',
        headers: {
          'X-Shopify-Access-Token': store.access_token,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ query, variables }),
        signal: controller.signal
      }
    );
  } finally {
    clearTimeout(timer);
  }

  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch (_) {}

  if (!res.ok) {
    const err = new Error(`Shopify GraphQL HTTP ${res.status}: ${text.slice(0, 260)}`);
    err.statusCode = res.status;
    if (res.status === 401 || res.status === 403) err.missingScope = true;
    throw err;
  }

  if (json?.errors && Array.isArray(json.errors) && json.errors.length > 0) {
    const msg = json.errors.map(e => e.message).join(' | ');
    const isAccessDenied = json.errors.some(
      e => e?.extensions?.code === 'ACCESS_DENIED' || /access denied|draft_orders/i.test(e.message || '')
    );
    const err = new Error(msg);
    err.statusCode = isAccessDenied ? 403 : 400;
    err.missingScope = isAccessDenied;
    throw err;
  }

  return json?.data || {};
}

function parseNumericMoney(raw) {
  if (raw === null || raw === undefined || raw === '') return 0;
  const cleaned = String(raw).replace(/Rs\.?/gi, '').replace(/PKR/gi, '').replace(/,/g, '').replace(/[^0-9.\-]/g, '').trim();
  const n = parseFloat(cleaned);
  return isNaN(n) ? 0 : n;
}

function extractDealTotal(customAttributes, note2) {
  // 1. Check Shopify note_attributes / customAttributes first
  if (Array.isArray(customAttributes)) {
    const dealAttr = customAttributes.find(a => /deal\s*total|target\s*total|discounted\s*total/i.test(String(a?.key || '')));
    if (dealAttr && dealAttr.value) {
      let val = Math.round(parseNumericMoney(dealAttr.value));
      if (val > 50000 && val % 100 === 0) val = Math.round(val / 100);
      if (val > 0) return val;
    }
  }
  // 2. Fallback: parse from draft note ("Deal Total: Rs. 2,838")
  if (note2) {
    const m = String(note2).match(/Deal\s*Total\s*:\s*(?:Rs\.?\s*)?([\d,]+(?:\.\d+)?)/i);
    if (m && m[1]) {
      let val = Math.round(parseNumericMoney(m[1]));
      if (val > 50000 && val % 100 === 0) val = Math.round(val / 100);
      if (val > 0) return val;
    }
  }
  return null;
}

function extractAttr(customAttributes, pattern) {
  if (!Array.isArray(customAttributes)) return '';
  const hit = customAttributes.find(a => pattern.test(String(a?.key || '')));
  return hit?.value ? String(hit.value).trim() : '';
}

function normalizeDraftNode(node, sessionByDraftId, actionsByDraftId) {
  const legacyId = String(node.legacyResourceId || '').trim() || String(node.id || '').split('/').pop();
  const lineNodes = Array.isArray(node.lineItems?.nodes) ? node.lineItems.nodes : [];

  const lineItems = lineNodes.map(li => {
    const unitPrice = parseNumericMoney(li.originalUnitPriceSet?.shopMoney?.amount);
    const qty = Number(li.quantity || 1);
    return {
      id: li.id,
      title: li.title || 'Item',
      variant_title: li.variantTitle && li.variantTitle !== 'Default Title' ? li.variantTitle : '',
      sku: li.sku || '',
      quantity: qty,
      unit_price: unitPrice,
      line_total: Number((unitPrice * qty).toFixed(2)),
      image_url: li.image?.url || '',
      variant_id: li.variant?.legacyResourceId || ''
    };
  });

  // TRUE pre-discount items gross sum (avoids Shopify subtotal_price post-discount confusion)
  const itemsGrossTotal = Number(
    lineItems.reduce((sum, li) => sum + li.line_total, 0).toFixed(2)
  );
  const shippingTotal = parseNumericMoney(
    node.shippingLine?.originalPriceSet?.shopMoney?.amount ??
    node.totalShippingPriceSet?.shopMoney?.amount ??
    0
  );
  const taxTotal = parseNumericMoney(node.totalTaxSet?.shopMoney?.amount ?? 0);
  const currentShopifyTotal = parseNumericMoney(node.totalPriceSet?.shopMoney?.amount ?? 0);
  const currentSubtotal = parseNumericMoney(node.subtotalPriceSet?.shopMoney?.amount ?? 0);
  const currentAppliedDiscount = parseNumericMoney(node.appliedDiscount?.amountV2?.amount ?? 0);

  const grossTotal = Number((itemsGrossTotal + shippingTotal).toFixed(2));
  const customAttrs = Array.isArray(node.customAttributes) ? node.customAttributes : [];
  const session = sessionByDraftId.get(legacyId) || null;
  const lastAction = actionsByDraftId.get(legacyId) || null;

  const detectedDealTotal = extractDealTotal(customAttrs, node.note2);

  // Determine suggested discount & suggested final payable total
  let suggestedFinalTotal = currentShopifyTotal > 0 ? currentShopifyTotal : grossTotal;
  let suggestedDiscount = currentAppliedDiscount;
  let dealSource = 'shopify';

  if (detectedDealTotal && detectedDealTotal > 0 && detectedDealTotal <= grossTotal + 1) {
    suggestedFinalTotal = detectedDealTotal;
    suggestedDiscount = Math.max(0, Number((grossTotal - detectedDealTotal).toFixed(2)));
    dealSource = 'funnel_note';
  } else if (currentAppliedDiscount > 0) {
    suggestedDiscount = currentAppliedDiscount;
    suggestedFinalTotal = Math.max(0, Number((grossTotal - currentAppliedDiscount).toFixed(2)));
    dealSource = 'applied_discount';
  }

  const alreadyDiscountedCorrectly = Boolean(
    detectedDealTotal &&
    Math.abs(currentShopifyTotal - detectedDealTotal) <= 1
  );

  const needsDiscountFix = Boolean(
    String(node.status || '').toUpperCase() !== 'COMPLETED' &&
    detectedDealTotal &&
    grossTotal > detectedDealTotal + 0.99 &&
    !alreadyDiscountedCorrectly
  );

  const ship = node.shippingAddress || {};
  const bill = node.billingAddress || {};
  const cust = node.customer || {};

  const customerName =
    ship.name ||
    [ship.firstName, ship.lastName].filter(Boolean).join(' ').trim() ||
    cust.displayName ||
    bill.name ||
    session?.name ||
    'Guest Customer';

  const phone =
    ship.phone ||
    cust.phone ||
    bill.phone ||
    extractAttr(customAttrs, /^phone$/i) ||
    session?.phone ||
    '';

  const email =
    node.email ||
    cust.email ||
    extractAttr(customAttrs, /^email$/i) ||
    session?.email ||
    '';

  const city =
    ship.city ||
    bill.city ||
    extractAttr(customAttrs, /^city$/i) ||
    session?.city ||
    '';

  const address =
    [ship.address1, ship.address2].filter(Boolean).join(', ').trim() ||
    extractAttr(customAttrs, /delivery\s*address|^address$/i) ||
    session?.address ||
    '';

  const tags = Array.isArray(node.tags) ? node.tags : [];
  const isWaFunnel = tags.some(t => /whatsapp|trace-cro/i.test(t)) || Boolean(session) || Boolean(detectedDealTotal);

  return {
    id: legacyId,
    gid: node.id,
    name: node.name || `#D${legacyId}`,
    status: String(node.status || 'OPEN').toUpperCase(),
    created_at: node.createdAt,
    updated_at: node.updatedAt,
    invoice_url: node.invoiceUrl || session?.invoice_url || '',
    tags,
    note: node.note2 || '',
    custom_attributes: customAttrs,
    customer_name: customerName,
    phone,
    email,
    city,
    address,
    line_items: lineItems,
    items_count: lineItems.reduce((sum, li) => sum + li.quantity, 0),
    items_gross_total: itemsGrossTotal,
    shipping_total: shippingTotal,
    tax_total: taxTotal,
    gross_total: grossTotal,
    current_subtotal: currentSubtotal,
    current_applied_discount: currentAppliedDiscount,
    current_applied_discount_title: node.appliedDiscount?.title || '',
    current_shopify_total: currentShopifyTotal,
    detected_deal_total: detectedDealTotal,
    suggested_discount: suggestedDiscount,
    suggested_final_total: suggestedFinalTotal,
    suggested_discount_pct: grossTotal > 0 ? Number(((suggestedDiscount / grossTotal) * 100).toFixed(1)) : 0,
    deal_source: dealSource,
    already_discounted: alreadyDiscountedCorrectly,
    needs_discount_fix: needsDiscountFix,
    is_wa_funnel: isWaFunnel,
    completed_order_id: node.order?.legacyResourceId ? String(node.order.legacyResourceId) : (lastAction?.shopify_order_id || ''),
    completed_order_name: node.order?.name || lastAction?.shopify_order_name || '',
    last_erp_action: lastAction || null
  };
}

const DRAFT_FIELDS_FRAGMENT = `
  id
  legacyResourceId
  name
  status
  createdAt
  updatedAt
  invoiceUrl
  tags
  note2
  email
  customAttributes {
    key
    value
  }
  subtotalPriceSet { shopMoney { amount currencyCode } }
  totalShippingPriceSet { shopMoney { amount currencyCode } }
  totalTaxSet { shopMoney { amount currencyCode } }
  totalPriceSet { shopMoney { amount currencyCode } }
  appliedDiscount {
    title
    description
    value
    valueType
    amountV2 { amount currencyCode }
  }
  shippingLine {
    title
    originalPriceSet { shopMoney { amount currencyCode } }
  }
  customer {
    id
    legacyResourceId
    displayName
    email
    phone
  }
  shippingAddress {
    name
    firstName
    lastName
    phone
    address1
    address2
    city
    province
    country
  }
  billingAddress {
    name
    phone
    city
  }
  lineItems(first: 30) {
    nodes {
      id
      title
      variantTitle
      sku
      quantity
      originalUnitPriceSet { shopMoney { amount currencyCode } }
      image { url }
      variant {
        id
        legacyResourceId
      }
    }
  }
  order {
    id
    legacyResourceId
    name
  }
`;

// ── GET /api/draft-orders ──
// Live list of Shopify Draft Orders for active store with auto-calculated discount breakdown
router.get('/', async (req, res) => {
  try {
    const store = resolveActiveStore(req);
    if (!store || !store.access_token || store.access_token === 'PENDING') {
      return res.status(404).json({ error: 'Active store not found or missing Shopify token.' });
    }
    if (isStoreFrozen(store)) {
      return res.status(423).json({ error: 'Selected store is frozen.' });
    }

    const statusParam = String(req.query.status || 'open').toLowerCase().trim();
    const searchParam = String(req.query.search || '').trim().toLowerCase();
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 100, 1), 150);

    let gqlQueryStr = '';
    if (statusParam === 'open') gqlQueryStr = 'status:open';
    else if (statusParam === 'invoice_sent') gqlQueryStr = 'status:invoice_sent';
    else if (statusParam === 'completed') gqlQueryStr = 'status:completed';
    else if (statusParam === 'active') gqlQueryStr = 'status:open OR status:invoice_sent';
    // 'all' -> empty query string

    const gql = `
      query ListDraftOrders($first: Int!, $query: String) {
        draftOrders(first: $first, query: $query, sortKey: UPDATED_AT, reverse: true) {
          nodes {
            ${DRAFT_FIELDS_FRAGMENT}
          }
        }
      }
    `;

    const data = await shopifyGraphQL(store, gql, {
      first: limit,
      query: gqlQueryStr || null
    });

    const rawNodes = Array.isArray(data?.draftOrders?.nodes) ? data.draftOrders.nodes : [];

    // Load recent local WhatsApp draft sessions & ERP draft actions for enrichment (bounded for low RAM)
    const sessionByDraftId = new Map();
    try {
      const sessions = db.prepare(
        'SELECT draft_order_id, draft_order_name, phone, name, email, city, address, invoice_url, status, created_at FROM whatsapp_draft_sessions ORDER BY id DESC LIMIT 500'
      ).all();
      for (const s of sessions) {
        if (s.draft_order_id) sessionByDraftId.set(String(s.draft_order_id), s);
      }
    } catch (_) {}

    const actionsByDraftId = new Map();
    let completedTodayCount = 0;
    try {
      const actions = db.prepare(
        'SELECT * FROM draft_order_actions WHERE store_id = ? ORDER BY id DESC LIMIT 300'
      ).all(Number(store.id));
      const todayPkt = new Date(Date.now() + 5 * 3600 * 1000).toISOString().slice(0, 10);
      for (const a of actions) {
        if (!actionsByDraftId.has(String(a.draft_order_id))) {
          actionsByDraftId.set(String(a.draft_order_id), a);
        }
        if (a.action_type && a.action_type.startsWith('complete_') && String(a.created_at || '').startsWith(todayPkt)) {
          completedTodayCount++;
        }
      }
    } catch (_) {}

    let drafts = rawNodes.map(n => normalizeDraftNode(n, sessionByDraftId, actionsByDraftId));

    if (searchParam) {
      drafts = drafts.filter(d => {
        const hay = [
          d.name,
          d.id,
          d.customer_name,
          d.phone,
          d.city,
          d.address,
          d.email,
          d.note,
          d.completed_order_name,
          ...(d.tags || []),
          ...(d.line_items || []).map(li => `${li.title} ${li.variant_title} ${li.sku}`)
        ].join(' ').toLowerCase();
        return hay.includes(searchParam);
      });
    }

    // Aggregate KPI stats across returned list
    const stats = drafts.reduce(
      (acc, d) => {
        acc.total_count += 1;
        if (d.status === 'OPEN' || d.status === 'INVOICE_SENT') {
          acc.open_count += 1;
          acc.full_value += d.gross_total;
          acc.deal_value += d.suggested_final_total;
          acc.total_discount += d.suggested_discount;
          if (d.needs_discount_fix) acc.needs_discount_count += 1;
        }
        return acc;
      },
      {
        total_count: 0,
        open_count: 0,
        needs_discount_count: 0,
        full_value: 0,
        deal_value: 0,
        total_discount: 0,
        completed_today: completedTodayCount
      }
    );

    res.json({
      success: true,
      store: {
        id: store.id,
        store_name: store.store_name || store.shop_domain,
        shop_domain: store.shop_domain
      },
      drafts,
      stats,
      banks: DEFAULT_BANK_TAGS
    });
  } catch (err) {
    console.error('[DraftOrders GET Error]:', err.message);
    res.status(err.statusCode || 500).json({
      success: false,
      error: err.message,
      missing_scope: Boolean(err.missingScope)
    });
  }
});

// ── Shared Helper: Fetch Single Live Draft from Shopify ──
async function fetchSingleDraft(store, draftId) {
  const gid = String(draftId).startsWith('gid://') ? String(draftId) : `gid://shopify/DraftOrder/${draftId}`;
  const gql = `
    query GetSingleDraft($id: ID!) {
      draftOrder(id: $id) {
        ${DRAFT_FIELDS_FRAGMENT}
      }
    }
  `;
  const data = await shopifyGraphQL(store, gql, { id: gid });
  return data?.draftOrder || null;
}

// ── Shared Helper: Update Discount + Tags + Note via GraphQL WITH HARD TOTAL GUARD ──
async function applyDiscountAndMetaOnShopify(store, liveDraft, {
  finalTotal,
  discountTitle,
  bankAccount,
  txRef,
  extraNote,
  mode,
  advancePaidAmount,
  username
}) {
  const lineNodes = Array.isArray(liveDraft.lineItems?.nodes) ? liveDraft.lineItems.nodes : [];
  const itemsGross = Number(
    lineNodes.reduce(
      (sum, li) => sum + parseNumericMoney(li.originalUnitPriceSet?.shopMoney?.amount) * Number(li.quantity || 1),
      0
    ).toFixed(2)
  );
  const shippingTotal = parseNumericMoney(
    liveDraft.shippingLine?.originalPriceSet?.shopMoney?.amount ??
    liveDraft.totalShippingPriceSet?.shopMoney?.amount ??
    0
  );
  const taxTotal = parseNumericMoney(liveDraft.totalTaxSet?.shopMoney?.amount ?? 0);
  const grossTotal = Number((itemsGross + shippingTotal).toFixed(2));

  const targetFinal = Number(parseFloat(finalTotal).toFixed(2));
  if (isNaN(targetFinal) || targetFinal <= 0) {
    const err = new Error('Final payable total must be greater than Rs. 0.');
    err.statusCode = 400;
    throw err;
  }
  if (targetFinal > grossTotal + taxTotal + 1) {
    const err = new Error(`Final payable total (Rs. ${targetFinal}) cannot exceed Shopify full price (Rs. ${grossTotal}).`);
    err.statusCode = 400;
    throw err;
  }

  const requiredDiscount = Math.max(0, Number((grossTotal - targetFinal).toFixed(2)));
  const cleanBank = String(bankAccount || '').trim();
  const cleanRef = String(txRef || '').trim();
  const cleanExtra = String(extraNote || '').trim();
  const cleanTitle = String(discountTitle || 'Advance Deal Discount').trim() || 'Advance Deal Discount';
  const advAmt = parseNumericMoney(advancePaidAmount);

  // Merge tags cleanly without duplicates
  const tagSet = new Set(Array.isArray(liveDraft.tags) ? liveDraft.tags.map(t => String(t).trim()).filter(Boolean) : []);
  if (cleanBank) tagSet.add(`Bank: ${cleanBank}`);
  if (mode === 'paid') tagSet.add('ERP-Draft-Paid');
  else if (mode === 'cod') tagSet.add('ERP-Draft-COD');
  if (mode === 'cod' && advAmt > 0) tagSet.add('Partial-Advance');
  if (requiredDiscount > 0) tagSet.add('ERP-Discounted');

  // Append clean human-readable audit line to Shopify note
  const existingNote = String(liveDraft.note2 || '').trim();
  const auditParts = [];
  if (mode === 'paid') {
    auditParts.push(`💳 Paid${cleanBank ? ` via ${cleanBank}` : ''}`);
  } else if (mode === 'cod') {
    auditParts.push(`📦 COD via ERP`);
    if (advAmt > 0) auditParts.push(`Adv: Rs. ${advAmt.toLocaleString('en-PK')}${cleanBank ? ` (${cleanBank})` : ''}`);
  } else {
    auditParts.push(`🏷️ Discount Updated`);
    if (cleanBank) auditParts.push(`Bank: ${cleanBank}`);
  }
  auditParts.push(`Deal: Rs. ${targetFinal.toLocaleString('en-PK')}`);
  if (requiredDiscount > 0) auditParts.push(`Disc: Rs. ${requiredDiscount.toLocaleString('en-PK')}`);
  if (cleanRef) auditParts.push(`Ref: ${cleanRef}`);
  if (cleanExtra) auditParts.push(cleanExtra);
  if (username) auditParts.push(`By: ${username}`);

  const auditStamp = auditParts.join(' | ');
  const updatedNote = existingNote ? `${existingNote} | ${auditStamp}` : auditStamp;

  const input = {
    tags: Array.from(tagSet),
    note: updatedNote
  };

  if (requiredDiscount > 0) {
    input.appliedDiscount = {
      title: cleanTitle,
      description: cleanBank ? `${cleanTitle} (${cleanBank})` : cleanTitle,
      value: requiredDiscount,
      valueType: 'FIXED_AMOUNT'
    };
  } else {
    input.appliedDiscount = null;
  }

  const updateGql = `
    mutation UpdateDraftOrderDiscount($id: ID!, $input: DraftOrderInput!) {
      draftOrderUpdate(id: $id, input: $input) {
        draftOrder {
          id
          legacyResourceId
          name
          status
          tags
          note2
          subtotalPriceSet { shopMoney { amount currencyCode } }
          totalTaxSet { shopMoney { amount currencyCode } }
          totalPriceSet { shopMoney { amount currencyCode } }
          appliedDiscount {
            title
            value
            valueType
            amountV2 { amount currencyCode }
          }
        }
        userErrors {
          field
          message
        }
      }
    }
  `;

  const updateRes = await shopifyGraphQL(store, updateGql, {
    id: liveDraft.id,
    input
  });

  const userErrors = updateRes?.draftOrderUpdate?.userErrors || [];
  if (userErrors.length > 0) {
    const err = new Error(`Shopify rejected draft update: ${userErrors.map(e => e.message).join('; ')}`);
    err.statusCode = 422;
    throw err;
  }

  const updatedDraft = updateRes?.draftOrderUpdate?.draftOrder;
  if (!updatedDraft) {
    const err = new Error('Shopify did not return updated draft order.');
    err.statusCode = 502;
    throw err;
  }

  // 🛡️ HARD TOTAL VERIFICATION GUARD:
  // Empirically verify Shopify actually applied the discount and totalPrice matches expected targetFinal (excluding any Shopify auto-tax delta if store adds tax separately)
  const returnedTotal = parseNumericMoney(updatedDraft.totalPriceSet?.shopMoney?.amount);
  const returnedTax = parseNumericMoney(updatedDraft.totalTaxSet?.shopMoney?.amount);
  const returnedPreTax = Number((returnedTotal - returnedTax).toFixed(2));
  const matchesTotal = Math.abs(returnedTotal - targetFinal) <= 1.0 || Math.abs(returnedPreTax - targetFinal) <= 1.0;

  if (!matchesTotal) {
    const err = new Error(
      `SAFETY BLOCK: Shopify returned total Rs. ${returnedTotal.toLocaleString('en-PK')} instead of expected Rs. ${targetFinal.toLocaleString('en-PK')}. Order was NOT placed to protect you from full-price billing.`
    );
    err.statusCode = 422;
    err.safetyBlocked = true;
    throw err;
  }

  return {
    updatedDraft,
    grossTotal,
    requiredDiscount,
    targetFinal,
    returnedTotal,
    cleanBank,
    cleanRef
  };
}

// ── POST /api/draft-orders/:draftId/update-discount ──
// Apply discount + bank tag on Shopify Draft Order WITHOUT completing yet
router.post('/:draftId/update-discount', async (req, res) => {
  try {
    const store = resolveActiveStore(req);
    if (!store || !store.access_token || store.access_token === 'PENDING') {
      return res.status(404).json({ success: false, error: 'Active store not found.' });
    }
    if (isStoreFrozen(store)) {
      return res.status(423).json({ success: false, error: 'Selected store is frozen.' });
    }

    const { draftId } = req.params;
    const liveDraft = await fetchSingleDraft(store, draftId);
    if (!liveDraft) {
      return res.status(404).json({ success: false, error: `Draft order #${draftId} not found in Shopify.` });
    }
    if (String(liveDraft.status || '').toUpperCase() === 'COMPLETED') {
      return res.status(409).json({ success: false, error: 'This draft order is already completed.' });
    }

    const { final_total, discount_title, bank_account, tx_ref, extra_note } = req.body || {};

    const result = await applyDiscountAndMetaOnShopify(store, liveDraft, {
      finalTotal: final_total,
      discountTitle: discount_title,
      bankAccount: bank_account,
      txRef: tx_ref,
      extraNote: extra_note,
      mode: 'discount_only',
      username: req.user?.username || 'admin'
    });

    try {
      db.prepare(`
        INSERT INTO draft_order_actions
          (store_id, draft_order_id, draft_order_name, action_type, full_price, discount_amount, final_total, bank_account, tx_ref, note, performed_by)
        VALUES (?, ?, ?, 'update_discount', ?, ?, ?, ?, ?, ?, ?)
      `).run(
        Number(store.id),
        String(liveDraft.legacyResourceId || draftId),
        liveDraft.name || '',
        result.grossTotal,
        result.requiredDiscount,
        result.returnedTotal,
        result.cleanBank,
        result.cleanRef,
        String(extra_note || '').trim(),
        req.user?.username || 'admin'
      );
      logAction(req.user?.username || 'admin', 'DRAFT_DISCOUNT_UPDATED', `${liveDraft.name} -> Rs. ${result.returnedTotal} (Disc: Rs. ${result.requiredDiscount})`);
    } catch (_) {}

    res.json({
      success: true,
      message: `Discount applied on ${liveDraft.name}: Final Rs. ${result.returnedTotal.toLocaleString('en-PK')}`,
      draft_order_id: liveDraft.legacyResourceId || draftId,
      draft_order_name: liveDraft.name,
      full_price: result.grossTotal,
      discount_amount: result.requiredDiscount,
      final_total: result.returnedTotal
    });
  } catch (err) {
    console.error('[DraftOrders UpdateDiscount Error]:', err.message);
    res.status(err.statusCode || 500).json({
      success: false,
      error: err.message,
      safety_blocked: Boolean(err.safetyBlocked)
    });
  }
});

// ── POST /api/draft-orders/:draftId/complete ──
// Atomic 3-step guarded flow:
//   1. Apply exact discount + Bank Tag + Note (GraphQL draftOrderUpdate)
//   2. Empirically verify Shopify totalPrice == targetFinal (Hard Guard!)
//   3. Complete Draft Order (GraphQL draftOrderComplete: Paid or COD) + Instant Command Center Sync
router.post('/:draftId/complete', async (req, res) => {
  try {
    const store = resolveActiveStore(req);
    if (!store || !store.access_token || store.access_token === 'PENDING') {
      return res.status(404).json({ success: false, error: 'Active store not found.' });
    }
    if (isStoreFrozen(store)) {
      return res.status(423).json({ success: false, error: 'Selected store is frozen.' });
    }

    const { draftId } = req.params;
    const {
      mode = 'paid',
      final_total,
      discount_title,
      bank_account = '',
      tx_ref = '',
      extra_note = '',
      advance_paid_amount = 0
    } = req.body || {};

    const cleanMode = mode === 'cod' ? 'cod' : 'paid';
    const liveDraft = await fetchSingleDraft(store, draftId);
    if (!liveDraft) {
      return res.status(404).json({ success: false, error: `Draft order #${draftId} not found in Shopify.` });
    }
    if (String(liveDraft.status || '').toUpperCase() === 'COMPLETED') {
      return res.status(409).json({
        success: false,
        error: `Draft ${liveDraft.name} is already completed as order ${liveDraft.order?.name || ''}.`
      });
    }

    // Step 1 & 2: Update discount + tags + note AND verify totalPrice matches targetFinal
    const applied = await applyDiscountAndMetaOnShopify(store, liveDraft, {
      finalTotal: final_total,
      discountTitle: discount_title,
      bankAccount: bank_account,
      txRef: tx_ref,
      extraNote: extra_note,
      mode: cleanMode,
      advancePaidAmount: advance_paid_amount,
      username: req.user?.username || 'admin'
    });

    // Step 3: Complete Draft Order on Shopify
    const completeGql = `
      mutation CompleteDraftOrder($id: ID!, $paymentPending: Boolean) {
        draftOrderComplete(id: $id, paymentPending: $paymentPending) {
          draftOrder {
            id
            legacyResourceId
            name
            status
            totalPriceSet { shopMoney { amount currencyCode } }
            order {
              id
              legacyResourceId
              name
              displayFinancialStatus
              totalPriceSet { shopMoney { amount currencyCode } }
            }
          }
          userErrors {
            field
            message
          }
        }
      }
    `;

    const completeRes = await shopifyGraphQL(store, completeGql, {
      id: liveDraft.id,
      paymentPending: cleanMode === 'cod'
    });

    const completeErrors = completeRes?.draftOrderComplete?.userErrors || [];
    if (completeErrors.length > 0) {
      return res.status(422).json({
        success: false,
        error: `Shopify completion failed: ${completeErrors.map(e => e.message).join('; ')}`
      });
    }

    const completedDraft = completeRes?.draftOrderComplete?.draftOrder;
    const placedOrder = completedDraft?.order;
    const realOrderId = placedOrder?.legacyResourceId ? String(placedOrder.legacyResourceId) : '';
    const realOrderName = placedOrder?.name || '';
    const placedTotal = parseNumericMoney(placedOrder?.totalPriceSet?.shopMoney?.amount ?? applied.returnedTotal);

    // Update local whatsapp_draft_sessions if present
    try {
      db.prepare("UPDATE whatsapp_draft_sessions SET status = 'completed' WHERE draft_order_id = ?")
        .run(String(liveDraft.legacyResourceId || draftId));
    } catch (_) {}

    // Log audit record
    try {
      db.prepare(`
        INSERT INTO draft_order_actions
          (store_id, draft_order_id, draft_order_name, action_type, shopify_order_id, shopify_order_name, full_price, discount_amount, final_total, bank_account, tx_ref, note, performed_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        Number(store.id),
        String(liveDraft.legacyResourceId || draftId),
        liveDraft.name || '',
        cleanMode === 'paid' ? 'complete_paid' : 'complete_cod',
        realOrderId,
        realOrderName,
        applied.grossTotal,
        applied.requiredDiscount,
        placedTotal,
        applied.cleanBank,
        applied.cleanRef,
        String(extra_note || '').trim(),
        req.user?.username || 'admin'
      );
      logAction(
        req.user?.username || 'admin',
        cleanMode === 'paid' ? 'DRAFT_MARKED_PAID' : 'DRAFT_PLACED_COD',
        `${liveDraft.name} -> ${realOrderName || realOrderId} | Final: Rs. ${placedTotal} | Disc: Rs. ${applied.requiredDiscount}${applied.cleanBank ? ` | Bank: ${applied.cleanBank}` : ''}`
      );
    } catch (_) {}

    // Instant sync into Command Center + populate Advance Verification audit columns if Paid / Bank Tagged
    let syncedToErp = false;
    if (realOrderId) {
      try {
        await syncSingleShopifyOrder(store, realOrderId);
        syncedToErp = true;

        if (cleanMode === 'paid' || parseNumericMoney(advance_paid_amount) > 0) {
          const bankRefCombined = [
            applied.cleanBank || (cleanMode === 'paid' ? 'Prepaid Draft' : ''),
            applied.cleanRef ? `Ref: ${applied.cleanRef}` : ''
          ].filter(Boolean).join(' | ');

          db.prepare(`
            UPDATE orders
            SET advance_verified_at = datetime('now', '+5 hours'),
                advance_bank_ref = ?,
                advance_verified_by = ?
            WHERE store_id = ? AND shopify_order_id = ?
          `).run(
            bankRefCombined,
            req.user?.username || 'admin',
            Number(store.id),
            realOrderId
          );
        }

        try {
          broadcast('order_updated', { storeId: store.id, shopifyOrderId: realOrderId });
        } catch (_) {}
      } catch (syncErr) {
        console.warn('[DraftOrders] Post-complete order sync warning:', syncErr.message);
      }
    }

    res.json({
      success: true,
      message: cleanMode === 'paid'
        ? `✅ ${liveDraft.name} placed as PAID Order ${realOrderName} (Rs. ${placedTotal.toLocaleString('en-PK')})`
        : `📦 ${liveDraft.name} placed as COD Order ${realOrderName} (Rs. ${placedTotal.toLocaleString('en-PK')})`,
      mode: cleanMode,
      draft_order_id: String(liveDraft.legacyResourceId || draftId),
      draft_order_name: liveDraft.name,
      order_id: realOrderId,
      order_name: realOrderName,
      full_price: applied.grossTotal,
      discount_amount: applied.requiredDiscount,
      final_total: placedTotal,
      bank_account: applied.cleanBank,
      synced_to_erp: syncedToErp
    });
  } catch (err) {
    console.error('[DraftOrders Complete Error]:', err.message);
    res.status(err.statusCode || 500).json({
      success: false,
      error: err.message,
      safety_blocked: Boolean(err.safetyBlocked)
    });
  }
});

// ── DELETE /api/draft-orders/:draftId ──
// Permanently delete a fake / duplicate draft order from Shopify
router.delete('/:draftId', async (req, res) => {
  try {
    const store = resolveActiveStore(req);
    if (!store || !store.access_token || store.access_token === 'PENDING') {
      return res.status(404).json({ success: false, error: 'Active store not found.' });
    }
    if (isStoreFrozen(store)) {
      return res.status(423).json({ success: false, error: 'Selected store is frozen.' });
    }

    const { draftId } = req.params;
    const gid = String(draftId).startsWith('gid://') ? String(draftId) : `gid://shopify/DraftOrder/${draftId}`;

    const delGql = `
      mutation DeleteDraftOrder($id: ID!) {
        draftOrderDelete(input: { id: $id }) {
          deletedId
          userErrors {
            field
            message
          }
        }
      }
    `;

    const delRes = await shopifyGraphQL(store, delGql, { id: gid });
    const errs = delRes?.draftOrderDelete?.userErrors || [];
    if (errs.length > 0) {
      return res.status(422).json({ success: false, error: errs.map(e => e.message).join('; ') });
    }

    try {
      db.prepare("UPDATE whatsapp_draft_sessions SET status = 'deleted' WHERE draft_order_id = ?")
        .run(String(draftId));
      db.prepare(`
        INSERT INTO draft_order_actions (store_id, draft_order_id, action_type, performed_by)
        VALUES (?, ?, 'delete', ?)
      `).run(Number(store.id), String(draftId), req.user?.username || 'admin');
      logAction(req.user?.username || 'admin', 'DRAFT_DELETED', `Deleted Shopify draft #${draftId}`);
    } catch (_) {}

    res.json({ success: true, deleted_id: String(draftId) });
  } catch (err) {
    console.error('[DraftOrders Delete Error]:', err.message);
    res.status(err.statusCode || 500).json({ success: false, error: err.message });
  }
});

module.exports = router;
