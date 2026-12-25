/**
 * ⚡ PUBLIC ROUTES — No authentication required
 *
 * These endpoints are called directly from the Shopify storefront (theme JS).
 * CORS is manually set per-route to allow any storefront origin.
 *
 * Routes:
 *   GET  /api/public/reviews          — Fetch product reviews
 *   GET  /api/public/track            — Customer order tracking lookup
 *   POST /api/public/create-draft-order — Securely create a Shopify Draft Order
 *                                         (locks stock, generates checkout link)
 *
 * AI AGENT NOTE:
 *   - Do NOT add authentication middleware here — these are public-facing.
 *   - Store credentials are resolved server-side by matching request origin to
 *     the `stores` DB table. Never expose access_token to the client.
 *   - SHOPIFY_API_VERSION is defined below — update it here when upgrading.
 */

const express = require('express');
const router = express.Router();
const db = require('../db');
const { addClient } = require('../sse');

const ACTIVE_NON_FROZEN_STORE_SQL = `
  access_token IS NOT NULL
  AND access_token != ''
  AND access_token != 'PENDING'
  AND COALESCE(is_frozen, 0) = 0
  AND LOWER(COALESCE(shop_domain, '')) != '1i7tnb-bb.myshopify.com'
`;

function isStoreFrozen(store) {
  return Boolean(
    !store ||
    Number(store.is_frozen) === 1 ||
    String(store.shop_domain || '').toLowerCase() === '1i7tnb-bb.myshopify.com'
  );
}

function findStoreByDomain(rawDomain) {
  const clean = String(rawDomain || '').replace(/^https?:\/\//i, '').replace(/\/.*$/, '').trim().toLowerCase();
  if (!clean) return null;
  return db.prepare(
    'SELECT id, shop_domain, access_token, meta_access_token, COALESCE(is_frozen, 0) as is_frozen FROM stores WHERE LOWER(shop_domain) = ? OR LOWER(shop_domain) LIKE ? LIMIT 1'
  ).get(clean, `%${clean}%`);
}

function getFirstActiveNonFrozenStore() {
  return db.prepare(
    `SELECT id, shop_domain, access_token, meta_access_token, COALESCE(is_frozen, 0) as is_frozen FROM stores WHERE ${ACTIVE_NON_FROZEN_STORE_SQL} ORDER BY id ASC LIMIT 1`
  ).get();
}

function formatE164Phone(rawPhone) {
  if (!rawPhone) return '';
  const digits = String(rawPhone).replace(/[^0-9]/g, '');
  if (digits.startsWith('92') && digits.length === 12) {
    return '+' + digits;
  }
  if (digits.startsWith('03') && digits.length === 11) {
    return '+92' + digits.substring(1);
  }
  if (digits.startsWith('3') && digits.length === 10) {
    return '+92' + digits;
  }
  return digits.length > 5 ? '+' + digits : String(rawPhone).trim();
}

// node-fetch v2 shim — use native fetch if available (Node 18+), fallback to require
const fetch = globalThis.fetch || require('node-fetch');

// GET /api/public/product-video?handle=...&shop=...
// Fast public API to return Shopify Video CDN URL for product_video metafield
router.get('/product-video', async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  const handle = req.query.handle;
  if (!handle) {
    return res.status(400).json({ success: false, error: 'Missing product handle' });
  }

  let store = null;
  const shopParam = String(req.query.shop || '').trim();
  if (shopParam) {
    if (shopParam.toLowerCase().includes('1i7tnb-bb.myshopify.com')) {
      return res.status(423).json({ success: false, frozen: true, error: 'Store is frozen', video_url: null });
    }
    const matched = findStoreByDomain(shopParam);
    if (matched) {
      if (isStoreFrozen(matched)) {
        return res.status(423).json({ success: false, frozen: true, error: 'Store is frozen', video_url: null });
      }
      if (matched.access_token && matched.access_token !== 'PENDING') {
        store = matched;
      }
    }
  }

  if (!store) {
    const origin = req.get('origin') || '';
    if (origin) {
      try {
        const hostname = new URL(origin).hostname;
        if (hostname.toLowerCase().includes('1i7tnb-bb.myshopify.com')) {
          return res.status(423).json({ success: false, frozen: true, error: 'Store is frozen', video_url: null });
        }
        const matched = findStoreByDomain(hostname);
        if (matched) {
          if (isStoreFrozen(matched)) {
            return res.status(423).json({ success: false, frozen: true, error: 'Store is frozen', video_url: null });
          }
          if (matched.access_token && matched.access_token !== 'PENDING') {
            store = matched;
          }
        }
      } catch (_) {}
    }
  }

  if (!store) {
    store = getFirstActiveNonFrozenStore();
  }

  if (!store || !store.shop_domain || !store.access_token) {
    return res.status(404).json({ success: false, error: 'No active store configuration found', video_url: null });
  }

  const shopDomain = store.shop_domain;
  const accessToken = store.access_token;

  const query = `
    query getProductVideo($handle: String!) {
      product(handle: $handle) {
        metafield(namespace: "custom", key: "product_video") {
          value
          type
          reference {
            ... on Video {
              sources {
                url
                mimeType
                format
              }
            }
            ... on GenericFile {
              url
            }
          }
        }
      }
    }
  `;

  try {
    const fetchRes = await fetch(`https://${shopDomain}/admin/api/2024-01/graphql.json`, {
      method: 'POST',
      headers: {
        'X-Shopify-Access-Token': accessToken,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ query, variables: { handle } })
    });

    const data = await fetchRes.json();
    const mf = data?.data?.product?.metafield;

    let videoUrl = null;
    if (mf) {
      if (mf.reference?.sources && mf.reference.sources.length > 0) {
        const mp4Src = mf.reference.sources.find(s => s.mimeType === 'video/mp4' || s.format === 'mp4');
        videoUrl = mp4Src ? mp4Src.url : mf.reference.sources[0].url;
      } else if (mf.reference?.url) {
        videoUrl = mf.reference.url;
      } else if (typeof mf.value === 'string' && mf.value.startsWith('http')) {
        videoUrl = mf.value;
      }
    }

    return res.json({ success: true, video_url: videoUrl });
  } catch (err) {
    console.error('Failed to fetch product video:', err);
    return res.json({ success: false, video_url: null });
  }
});

// ── Shopify API version — update here when upgrading ──
const SHOPIFY_API_VERSION = '2024-10';

// ── Ensure draft session log table exists at startup (runs once) ──
db.prepare(`
  CREATE TABLE IF NOT EXISTS whatsapp_draft_sessions (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    draft_order_id  TEXT,
    draft_order_name TEXT,
    phone           TEXT,
    name            TEXT,
    email           TEXT,
    city            TEXT,
    address         TEXT,
    invoice_url     TEXT,
    status          TEXT DEFAULT 'pending',
    created_at      TEXT DEFAULT (datetime('now'))
  )
`).run();

try {
  db.prepare('ALTER TABLE whatsapp_draft_sessions ADD COLUMN city TEXT').run();
} catch (_) {}

const DRAFT_ATTRIBUTION_COLUMNS = [
  'fbp TEXT',
  'fbc TEXT',
  'fbclid TEXT',
  'landing_site TEXT',
  'referring_site TEXT',
  'client_ip TEXT',
  'client_user_agent TEXT',
  'capi_event_id TEXT'
];
for (const colDef of DRAFT_ATTRIBUTION_COLUMNS) {
  try {
    db.prepare(`ALTER TABLE whatsapp_draft_sessions ADD COLUMN ${colDef}`).run();
  } catch (_) {}
}

const {
  resolveFbc,
  extractFbclidFromUrl,
  sendDraftOrderInitiateCheckout
} = require('../services/metaCapiService');

// ── Reviews public endpoints (sub-mount) ──
const reviewsRouter = require('./reviews');
router.use('/', reviewsRouter);

// SSE Endpoint for Global Progress and Notifications
router.get('/sse', (req, res) => addClient(req, res));

// Public Order Confirmation
router.get('/confirm-order/:token', (req, res) => {
  const { token } = req.params;
  if (!token) return res.status(400).send('Invalid Link');

  try {
    const order = db.prepare('SELECT id, store_id, shopify_order_id, ref_number, customer_name, delivery_status FROM orders WHERE confirmation_token = ?').get(token);
    
    if (!order) {
      return res.status(404).send('<h1>Order Not Found</h1><p>This link may have expired or is invalid.</p>');
    }

    const curStatus = String(order.delivery_status || '').trim();
    const curLower = curStatus.toLowerCase();

    if (curLower === 'confirmed' || curLower === 'confirmed on whatsapp') {
      return res.send(`
        <div style="font-family: sans-serif; text-align: center; padding: 50px;">
          <h1 style="color: #4CAF50;">✅ Already Confirmed</h1>
          <p>Hi ${order.customer_name}, your order #${order.ref_number || order.id} is already confirmed. We are processing it!</p>
        </div>
      `);
    }

    if (curLower && curLower !== 'pending') {
      return res.send(`
        <div style="font-family: sans-serif; text-align: center; padding: 50px;">
          <h1 style="color: #4CAF50;">✅ Order Already Processed</h1>
          <p>Hi ${order.customer_name}, your order #${order.ref_number || order.id} is currently <strong>${curStatus}</strong>.</p>
        </div>
      `);
    }

    // Attribute inbound source: ?source=wa|thankyou -> 'inbound_wa', default -> 'inbound_email'
    const srcParam = String(req.query?.source || '').trim().toLowerCase();
    const confirmSource = (srcParam === 'wa' || srcParam === 'whatsapp' || srcParam === 'thankyou')
      ? 'inbound_wa'
      : 'inbound_email';

    // Update the order status only when Pending or empty
    const upd = db.prepare(`
      UPDATE orders
      SET delivery_status = 'Confirmed',
          confirm_source = ?,
          confirmed_at = COALESCE(NULLIF(confirmed_at, ''), datetime('now', '+5 hours')),
          status_date = datetime('now', '+5 hours')
      WHERE id = ?
        AND (delivery_status IS NULL OR TRIM(delivery_status) = '' OR LOWER(TRIM(delivery_status)) = 'pending')
    `).run(confirmSource, order.id);

    if (upd.changes > 0) {
      try {
        const { broadcast } = require('../sse');
        broadcast('order_updated', { storeId: order.store_id, shopifyOrderId: order.shopify_order_id });
      } catch (_) {}
    }

    res.send(`
      <div style="font-family: sans-serif; text-align: center; padding: 50px;">
        <h1 style="color: #4CAF50;">✅ Order Confirmed!</h1>
        <p>Thank you ${order.customer_name}! Your order #${order.ref_number || order.id} has been confirmed.</p>
        <p>Our team will process it shortly.</p>
      </div>
    `);
  } catch (err) {
    console.error('Public confirmation error', err);
    res.status(500).send('Server Error');
  }
});

// ─── SMART INBOUND WHATSAPP CONFIRMATION BRIDGE (Option 1 — Email & Thank-You Page) ───
// Captures real-time inbound source ('inbound_email' | 'inbound_wa') in <15ms, auto-confirms Pending
// orders (or queues click if Thank-You click arrives before Shopify webhook), then 302 redirects to wa.me.
const INBOUND_BOT_UA_RE = /facebookexternalhit|whatsapp\/|slackbot|telegrambot|discordbot|linkedinbot|twitterbot|pinterest|safelinks|barracuda|proofpoint|mimecast|google-inspectiontool|mediapartners-google|bingbot|baiduspider|yandexbot/i;

function normalizeWaDigits(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('03') && digits.length === 11) return '92' + digits.slice(1);
  if (digits.startsWith('3') && digits.length === 10) return '92' + digits;
  return digits.length >= 8 && digits.length <= 15 ? digits : '';
}

router.head('/inbound-confirm-redirect', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.sendStatus(200);
});

router.get('/inbound-confirm-redirect', (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');

  const rawShop = String(req.query.shop || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  const rawOid = String(req.query.oid || req.query.order_id || '').replace(/\D/g, '');
  const rawOrder = String(req.query.order || req.query.ref || '').trim().slice(0, 64);
  const rawSource = String(req.query.source || 'email').trim().toLowerCase();
  const rawWa = normalizeWaDigits(req.query.wa || req.query.phone || '');
  const rawText = String(req.query.text || '').slice(0, 1500);
  const ua = String(req.headers['user-agent'] || '').slice(0, 240);

  const confirmSource = (rawSource === 'email' || rawSource === 'inbound_email')
    ? 'inbound_email'
    : 'inbound_wa';

  const isPreviewBot = INBOUND_BOT_UA_RE.test(ua);

  // Strict open-redirect protection: ONLY ever redirect to https://wa.me/<digits>
  const targetWaUrl = rawWa
    ? `https://wa.me/${rawWa}${rawText ? `?text=${encodeURIComponent(rawText)}` : ''}`
    : '';

  if (!isPreviewBot && (rawOid || rawOrder)) {
    try {
      // 1. Resolve store (strictly excluding frozen 1i7tnb-bb.myshopify.com / is_frozen = 1)
      let store = null;
      if (rawShop) {
        const matched = db.prepare(`
          SELECT id, store_name, shop_domain, COALESCE(is_frozen, 0) AS is_frozen
          FROM stores
          WHERE LOWER(TRIM(COALESCE(shop_domain, ''))) = ?
             OR LOWER(TRIM(COALESCE(store_name, ''))) = ?
          LIMIT 1
        `).get(rawShop, rawShop);
        if (matched && isStoreFrozen(matched)) {
          // Never mutate frozen stores — still redirect cleanly
          return targetWaUrl ? res.redirect(302, targetWaUrl) : res.send('<h1>Order Recorded</h1>');
        }
        store = matched || null;
      }

      // 2. Locate order in local DB (by shopify_order_id primary, ref_number fallback)
      const cleanRef = rawOrder.replace(/^#/, '');
      const withHash = cleanRef ? `#${cleanRef}` : '';
      let orderRow = null;

      if (rawOid) {
        orderRow = store
          ? db.prepare('SELECT id, store_id, shopify_order_id, ref_number, tags, tracking_number, delivery_status, confirm_source FROM orders WHERE store_id = ? AND shopify_order_id = ? LIMIT 1').get(store.id, rawOid)
          : db.prepare(`
              SELECT o.id, o.store_id, o.shopify_order_id, o.ref_number, o.tags, o.tracking_number, o.delivery_status, o.confirm_source
              FROM orders o JOIN stores s ON s.id = o.store_id
              WHERE o.shopify_order_id = ? AND COALESCE(s.is_frozen, 0) = 0 AND LOWER(COALESCE(s.shop_domain, '')) != '1i7tnb-bb.myshopify.com'
              LIMIT 1
            `).get(rawOid);
      }

      if (!orderRow && cleanRef) {
        orderRow = store
          ? db.prepare('SELECT id, store_id, shopify_order_id, ref_number, tags, tracking_number, delivery_status, confirm_source FROM orders WHERE store_id = ? AND (ref_number = ? OR ref_number = ?) ORDER BY id DESC LIMIT 1').get(store.id, withHash, cleanRef)
          : db.prepare(`
              SELECT o.id, o.store_id, o.shopify_order_id, o.ref_number, o.tags, o.tracking_number, o.delivery_status, o.confirm_source
              FROM orders o JOIN stores s ON s.id = o.store_id
              WHERE (o.ref_number = ? OR o.ref_number = ?) AND COALESCE(s.is_frozen, 0) = 0 AND LOWER(COALESCE(s.shop_domain, '')) != '1i7tnb-bb.myshopify.com'
              ORDER BY o.id DESC LIMIT 1
            `).get(withHash, cleanRef);
      }

      const pktNow = new Date(Date.now() + 5 * 60 * 60 * 1000).toISOString().replace('T', ' ').slice(0, 19);
      const resolvedStoreId = orderRow ? orderRow.store_id : (store ? store.id : null);

      // 3. Apply confirmation immediately if order exists; otherwise queue click for webhook arrival
      let matchedOrderId = null;
      if (orderRow) {
        const { applyInboundConfirmToOrder } = require('../services/readyTagSync');
        const applyRes = applyInboundConfirmToOrder(orderRow, confirmSource, pktNow, { pushToShopify: true });
        if (applyRes.applied) matchedOrderId = orderRow.id;
      }

      // 4. Persist audit / pending-match click row (idempotent deduplication within same minute)
      const hasClicksTable = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='inbound_confirm_clicks'").get();
      if (hasClicksTable) {
        const dup = db.prepare(`
          SELECT id FROM inbound_confirm_clicks
          WHERE source = ?
            AND ((? != '' AND shopify_order_id = ?) OR (? != '' AND order_ref = ?))
            AND substr(clicked_at, 1, 16) = substr(?, 1, 16)
          LIMIT 1
        `).get(confirmSource, rawOid, rawOid, rawOrder, rawOrder, pktNow);

        if (!dup) {
          db.prepare(`
            INSERT INTO inbound_confirm_clicks (store_id, shop_domain, shopify_order_id, order_ref, source, clicked_at, matched_order_id, user_agent)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          `).run(resolvedStoreId, rawShop || null, rawOid || null, rawOrder || null, confirmSource, pktNow, matchedOrderId, ua);
        }
      }
    } catch (err) {
      console.error('❌ [InboundBridge] Error processing click (still redirecting cleanly):', err.message);
    }
  }

  if (targetWaUrl) {
    return res.redirect(302, targetWaUrl);
  }

  return res.send(`
    <div style="font-family: sans-serif; text-align: center; padding: 50px;">
      <h1 style="color: #059669;">✅ Order Confirmed!</h1>
      <p>Thank you! Your order ${rawOrder || ''} confirmation has been received by our dispatch team.</p>
    </div>
  `);
});

// --- 🐞 PUBLIC CRASH REPORTING ---
router.post('/crash-report', (req, res) => {
  try {
    const { error, info, url } = req.body || {};
    console.error('🐞 [FRONTEND_CRASH]', url || '', String(error || '').substring(0, 500));
    try {
      const { logAction } = require('../utils/logger');
      if (typeof logAction === 'function') {
        logAction({
          action: 'FRONTEND_CRASH',
          level: 'ERROR',
          details: { url, error: String(error || '').substring(0, 500) },
          snapshot: info
        });
      }
    } catch (_) {}
  } catch (_) {}
  res.json({ success: true });
});

// GET /api/public/track - Track order by phone or order number / tracking number
router.get('/track', (req, res) => {
  const { query } = req.query;
  if (!query) {
    return res.status(400).json({ error: 'Search query is required' });
  }

  // Set CORS headers manually to guarantee it works from any Shopify front-end domain
  res.setHeader('Access-Control-Allow-Origin', req.headers.origin || '*');
  res.setHeader('Access-Control-Allow-Credentials', 'true');

  try {
    const cleanedQuery = query.trim();
    const cleanPhoneVal = cleanedQuery.replace(/\D/g, '');

    let whereClauses = [];
    let params = [];

    // 1. Phone number match (last 10 digits)
    if (cleanPhoneVal.length >= 10) {
      whereClauses.push('(phone IS NOT NULL AND phone != \'\' AND SUBSTR(phone, -10) = ?)');
      params.push(cleanPhoneVal.slice(-10));
    }

    // 2. Exact match on ref_number, tracking_number, shopify_order_id, etc.
    whereClauses.push('ref_number = ?');
    params.push(cleanedQuery);

    whereClauses.push('tracking_number = ?');
    params.push(cleanedQuery);

    // If query has '#' prefix or not, we also check the opposite
    if (cleanedQuery.startsWith('#')) {
      whereClauses.push('ref_number = ?');
      params.push(cleanedQuery.substring(1));
    } else {
      whereClauses.push('ref_number = ?');
      params.push('#' + cleanedQuery);
    }

    // Also match shopify_order_id
    whereClauses.push('shopify_order_id = ?');
    params.push(cleanedQuery);

    const querySql = `
      SELECT ref_number, shopify_order_id, customer_name, order_date, city, tracking_number, delivery_status, courier_status, courier, status_date, product_titles, COALESCE(price, total_price, 0) as price
      FROM orders
      WHERE ${whereClauses.join(' OR ')}
      ORDER BY order_date DESC
      LIMIT 5
    `;

    const rawOrders = db.prepare(querySql).all(...params);

    // If no orders found, return 404
    if (!rawOrders || rawOrders.length === 0) {
      return res.status(404).json({ error: 'No orders found matching the details provided.' });
    }

    const orders = rawOrders.map(o => {
      let finalStatus = (o.delivery_status || '').trim();
      if (!finalStatus) finalStatus = 'Pending';

      // Rule 12: If order has tracking number or active courier movement, never show Pending
      if (finalStatus.toLowerCase() === 'pending' && o.tracking_number && String(o.tracking_number).trim() !== '' && String(o.tracking_number).trim() !== '—') {
        finalStatus = 'In Transit';
      }
      return {
        ...o,
        delivery_status: finalStatus
      };
    });

    res.json({ success: true, orders });
  } catch (err) {
    console.error('Public order tracking error:', err);
    res.status(500).json({ error: 'Server error retrieving tracking information' });
  }
});

// OPTIONS preflight for tracking
router.options('/track', (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', req.headers.origin || '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.sendStatus(200);
});

// OPTIONS preflight for draft order
router.options('/create-draft-order', (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', req.headers.origin || '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.sendStatus(200);
});

// POST /api/public/create-draft-order
// Called from storefront JS (trace-cro-funnel.liquid) on WhatsApp checkout submit.
// Creates a Shopify Draft Order to lock stock and generate an instant payment link.
// The storefront enforces a 1500ms timeout — if this takes longer, it falls back
// gracefully to a plain WhatsApp redirect. This endpoint must always respond fast.
router.post('/create-draft-order', async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', req.headers.origin || '*');
  res.setHeader('Access-Control-Allow-Credentials', 'true');

  try {
    const {
      name,
      phone,
      email,
      city,
      address,
      target_total,
      items,
      fbp,
      fbc,
      fbclid,
      landing_site,
      referring_site,
      user_agent,
      event_id
    } = req.body;

    // 1. Validate required fields (email is optional for Pakistani mobile buyers)
    if (!name || !phone || !city || !address || !items || !items.length) {
      return res.status(400).json({ error: 'Missing required checkout details' });
    }

    // 2. Resolve the active non-frozen store from request origin (multi-store safe)
    const origin = req.get('origin') || '';
    let store = null;

    if (origin) {
      try {
        const hostname = new URL(origin).hostname;
        if (hostname.toLowerCase().includes('1i7tnb-bb.myshopify.com')) {
          return res.status(423).json({ success: false, frozen: true, error: 'Store is frozen' });
        }
        const matched = findStoreByDomain(hostname);
        if (matched) {
          if (isStoreFrozen(matched)) {
            return res.status(423).json({ success: false, frozen: true, error: 'Store is frozen' });
          }
          if (matched.access_token && matched.access_token !== 'PENDING') {
            store = matched;
          }
        }
      } catch (_) {}
    }

    if (!store) {
      store = getFirstActiveNonFrozenStore();
    }

    if (!store) {
      return res.status(500).json({ error: 'No active store configuration found.' });
    }

    const { shop_domain: shopDomain, access_token: accessToken } = store;

    // 3. Clean fields, format phone to E.164, and split customer name
    const cleanEmail   = (email || '').trim().toLowerCase();
    const cleanCity    = (city || '').trim();
    const cleanAddress = (address || '').trim();
    const rawPhone     = (phone || '').trim();
    const cleanPhone   = formatE164Phone(rawPhone) || rawPhone;

    const nameParts = name.trim().split(/\s+/);
    const firstName = nameParts[0] || 'Customer';
    const lastName  = nameParts.slice(1).join(' ') || '.';

    // 4. Resolve Shopify customer profile — PHONE FIRST so order.phone & customer.phone
    // are NEVER dropped when an email-only duplicate profile exists (fixes Meta CAPI match drops).
    let customerObj = {
      first_name: firstName,
      last_name:  lastName,
      phone:      cleanPhone
    };
    if (cleanEmail) customerObj.email = cleanEmail;

    async function searchShopifyCustomer(queryStr) {
      const searchRes = await fetch(
        `https://${shopDomain}/admin/api/${SHOPIFY_API_VERSION}/customers/search.json?query=${encodeURIComponent(queryStr)}`,
        { headers: { 'X-Shopify-Access-Token': accessToken } }
      );
      if (!searchRes.ok) return null;
      const searchData = await searchRes.json();
      return (searchData.customers && searchData.customers.length > 0) ? searchData.customers[0] : null;
    }

    async function updateShopifyCustomer(customerId, patchFields) {
      const putRes = await fetch(
        `https://${shopDomain}/admin/api/${SHOPIFY_API_VERSION}/customers/${customerId}.json`,
        {
          method:  'PUT',
          headers: { 'X-Shopify-Access-Token': accessToken, 'Content-Type': 'application/json' },
          body:    JSON.stringify({ customer: { id: customerId, ...patchFields } })
        }
      );
      return putRes.ok;
    }

    try {
      // 4a. Search by PHONE first (strongest Meta Customer Match key in Pakistan)
      let foundByPhone = cleanPhone ? await searchShopifyCustomer(`phone:${cleanPhone}`) : null;
      if (foundByPhone) {
        customerObj = {
          id:         foundByPhone.id,
          first_name: firstName,
          last_name:  lastName,
          phone:      cleanPhone
        };
        const patch = { first_name: firstName, last_name: lastName, phone: cleanPhone };
        if (cleanEmail && !foundByPhone.email) {
          patch.email = cleanEmail;
        }
        const ok = await updateShopifyCustomer(foundByPhone.id, patch).catch(() => false);
        if (!ok && patch.email) {
          // Email belonged to another profile — keep name + phone updated on the phone-owning profile
          await updateShopifyCustomer(foundByPhone.id, { first_name: firstName, last_name: lastName, phone: cleanPhone }).catch(() => false);
        }
      } else if (cleanEmail) {
        // 4b. Fallback to email lookup only if no customer owns this phone yet
        const foundByEmail = await searchShopifyCustomer(`email:${cleanEmail}`);
        if (foundByEmail) {
          const patch = { first_name: firstName, last_name: lastName, phone: cleanPhone };
          const phoneSaved = foundByEmail.phone
            ? true
            : await updateShopifyCustomer(foundByEmail.id, patch).catch(() => false);
          if (phoneSaved) {
            customerObj = {
              id:         foundByEmail.id,
              first_name: firstName,
              last_name:  lastName,
              email:      cleanEmail,
              phone:      cleanPhone
            };
          }
          // If phone could NOT be saved onto the email-only profile, omit customer.id so
          // Shopify preserves draft_order.phone instead of nulling order.phone!
        }
      }
    } catch (_) {}

    // 4c. Capture Meta click/browser attribution (_fbp, _fbc, fbclid, IP, UA)
    const cleanLandingSite   = String(landing_site || '').trim();
    const cleanReferringSite = String(referring_site || '').trim();
    const cleanFbp           = String(fbp || '').trim();
    const cleanFbclid        = String(fbclid || '').trim() || extractFbclidFromUrl(cleanLandingSite);
    const cleanFbc           = resolveFbc(fbc, cleanFbclid, cleanLandingSite);
    const clientIp           = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '';
    const clientUserAgent    = String(user_agent || req.get('user-agent') || '').trim();

    // 5. Clean & auto-heal target_total to prevent extra decimal zeros (e.g. 283800 -> 2838)
    let cleanTargetTotal = target_total ? Math.round(parseFloat(String(target_total).replace(/,/g, '').replace(/[^0-9.]/g, ''))) : 0;
    if (cleanTargetTotal > 50000 && cleanTargetTotal % 100 === 0) {
      cleanTargetTotal = Math.round(cleanTargetTotal / 100);
    }

    const noteText = `City: ${cleanCity} | Address: ${cleanAddress}${cleanEmail ? ` | Email: ${cleanEmail}` : ''}${cleanTargetTotal ? ` | Deal Total: Rs. ${cleanTargetTotal.toLocaleString('en-PK')}` : ''}`;
    const noteAttributes = [
      { name: 'Phone', value: cleanPhone },
      { name: 'City', value: cleanCity },
      { name: 'Delivery Address', value: cleanAddress }
    ];
    if (cleanEmail) {
      noteAttributes.push({ name: 'Email', value: cleanEmail });
    }
    if (cleanTargetTotal) {
      noteAttributes.push({ name: 'Deal Total', value: `Rs. ${cleanTargetTotal.toLocaleString('en-PK')}` });
    }
    if (cleanFbp) {
      noteAttributes.push({ name: '_fbp', value: cleanFbp });
    }
    if (cleanFbc) {
      noteAttributes.push({ name: '_fbc', value: cleanFbc });
    }
    if (cleanFbclid) {
      noteAttributes.push({ name: 'fbclid', value: cleanFbclid });
    }
    if (cleanLandingSite) {
      noteAttributes.push({ name: 'Landing URL', value: cleanLandingSite.slice(0, 500) });
    }
    if (cleanReferringSite) {
      noteAttributes.push({ name: 'Referring URL', value: cleanReferringSite.slice(0, 300) });
    }

    const draftOrderBody = {
      phone:      cleanPhone,
      line_items: items.map(item => ({
        variant_id: item.id,
        quantity:   item.quantity || 1
      })),
      customer: customerObj,
      shipping_address: {
        first_name:   firstName,
        last_name:    lastName,
        address1:     cleanAddress,
        city:         cleanCity,
        country:      'Pakistan',
        country_code: 'PK',
        phone:        cleanPhone
      },
      billing_address: {
        first_name:   firstName,
        last_name:    lastName,
        address1:     cleanAddress,
        city:         cleanCity,
        country:      'Pakistan',
        country_code: 'PK',
        phone:        cleanPhone
      },
      note:            noteText,
      note_attributes: noteAttributes,
      tags:            'WhatsApp-In-Funnel, Trace-CRO-Funnels',
      use_customer_default_address: false
    };
    if (cleanEmail) draftOrderBody.email = cleanEmail;

    const payload = {
      draft_order: draftOrderBody
    };

    // 6. POST to Shopify Admin API with 8-second AbortController timeout
    const controller = new AbortController();
    const abortTimer = setTimeout(() => controller.abort(), 8000);

    let response;
    try {
      response = await fetch(
        `https://${shopDomain}/admin/api/${SHOPIFY_API_VERSION}/draft_orders.json`,
        {
          method:  'POST',
          headers: { 'X-Shopify-Access-Token': accessToken, 'Content-Type': 'application/json' },
          body:    JSON.stringify(payload),
          signal:  controller.signal
        }
      );
    } finally {
      clearTimeout(abortTimer);
    }

    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`Shopify API ${response.status}: ${errText}`);
    }

    const { draft_order: draft } = await response.json();
    if (!draft) throw new Error('Empty draft_order in Shopify response');

    const capiEventId = (event_id && String(event_id).trim()) || `wa_ic_${draft.id}`;

    // 8. Log the session + Meta attribution to SQLite for recovery & tracking audit
    db.prepare(
      `INSERT INTO whatsapp_draft_sessions
         (draft_order_id, draft_order_name, phone, name, email, city, address, invoice_url,
          fbp, fbc, fbclid, landing_site, referring_site, client_ip, client_user_agent, capi_event_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      String(draft.id),
      draft.name || '',
      cleanPhone,
      name.trim(),
      cleanEmail,
      cleanCity,
      cleanAddress,
      draft.invoice_url || '',
      cleanFbp,
      cleanFbc,
      cleanFbclid,
      cleanLandingSite,
      cleanReferringSite,
      clientIp,
      clientUserAgent,
      capiEventId
    );

    // 9. Non-blocking Meta CAPI Identity Bridge (InitiateCheckout) — links _fbc/_fbp/IP/UA
    // with the buyer's WhatsApp phone & email in Meta's graph BEFORE draft order is marked Paid
    // (zero Purchase duplication: Shopify native Meta channel remains single Purchase emitter).
    sendDraftOrderInitiateCheckout({
      draftOrderId: draft.id,
      eventId: capiEventId,
      phone: cleanPhone,
      email: cleanEmail,
      firstName,
      lastName,
      city: cleanCity,
      fbp: cleanFbp,
      fbc: cleanFbc,
      fbclid: cleanFbclid,
      landingSite: cleanLandingSite,
      clientIp,
      clientUserAgent,
      value: cleanTargetTotal,
      items,
      accessToken: process.env.META_CAPI_ACCESS_TOKEN || store.meta_access_token || ''
    }).catch((capiErr) => {
      console.warn('[Draft Order Meta CAPI Bridge Error]:', capiErr.message);
    });

    res.json({
      success:          true,
      draft_order_id:   draft.id,
      draft_order_name: draft.name,
      invoice_url:      draft.invoice_url,
      capi_event_id:    capiEventId
    });

  } catch (err) {
    console.error('[Draft Order Error]:', err.message);
    res.status(500).json({ error: err.message });
  }
});


// OPTIONS preflight for cod order
router.options('/create-cod-order', (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', req.headers.origin || '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.sendStatus(200);
});

/**
 * POST /api/public/create-cod-order
 * 
 * Creates a real Shopify Order (not draft) for Cash on Delivery.
 * Called from the custom 1-page COD checkout modal in theme.
 * 
 * Body: { name, phone, city, address, items: [{variant_id, quantity}], shipping_amount }
 * Returns: { success, order_id, order_name, order_number }
 */
router.post('/create-cod-order', async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', req.headers.origin || '*');
  res.setHeader('Access-Control-Allow-Credentials', 'true');

  try {
    const { name, phone, email, city, address, items, shipping_amount, landing_site, referring_site, user_agent, browser_width, browser_height } = req.body;

    // Validate required fields
    if (!name || !phone || !city || !address || !items || !items.length) {
      return res.status(400).json({ success: false, error: 'Missing required fields: name, phone, city, address, items' });
    }

    // Resolve active non-frozen store from origin
    const origin = req.get('origin') || '';
    let store = null;
    if (origin) {
      try {
        const hostname = new URL(origin).hostname;
        if (hostname.toLowerCase().includes('1i7tnb-bb.myshopify.com')) {
          return res.status(423).json({ success: false, frozen: true, error: 'Store is frozen' });
        }
        const matched = findStoreByDomain(hostname);
        if (matched) {
          if (isStoreFrozen(matched)) {
            return res.status(423).json({ success: false, frozen: true, error: 'Store is frozen' });
          }
          if (matched.access_token && matched.access_token !== 'PENDING') {
            store = matched;
          }
        }
      } catch (_) {}
    }
    if (!store) {
      store = getFirstActiveNonFrozenStore();
    }
    if (!store) {
      return res.status(500).json({ success: false, error: 'No active store configuration found.' });
    }

    const { shop_domain: shopDomain, access_token: accessToken } = store;

    // Format & clean fields
    const cleanPhone = formatE164Phone((phone || '').trim()) || (phone || '').trim();
    const cleanCity = (city || '').trim();
    const cleanAddress = (address || '').trim();
    const cleanEmail = (email || '').trim().toLowerCase() || `${cleanPhone.replace(/\D/g, '')}@tracepk.com`;
    const nameParts = (name || '').trim().split(/\s+/);
    const firstName = nameParts[0] || 'Customer';
    const lastName = nameParts.slice(1).join(' ') || '.';

    const shippingPrice = typeof shipping_amount === 'number' ? shipping_amount : 299;

    const resolvedLandingSite = (landing_site || '').trim() || '/';
    const resolvedReferringSite = (referring_site || '').trim() || 'https://www.facebook.com';
    const resolvedUserAgent = (user_agent || '').trim() || req.get('user-agent') || 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15';
    const resolvedBrowserWidth = Number(browser_width) || 390;
    const resolvedBrowserHeight = Number(browser_height) || 844;

    const clientIp = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '119.160.118.1';

    // Build Shopify order payload (real order, COD)
    const orderPayload = {
      order: {
        landing_site: resolvedLandingSite,
        referring_site: resolvedReferringSite,
        browser_ip: clientIp,
        client_details: {
          accept_language: req.get('accept-language') || 'en-US,en;q=0.9',
          browser_height: resolvedBrowserHeight,
          browser_width: resolvedBrowserWidth,
          browser_ip: clientIp,
          session_hash: null,
          user_agent: resolvedUserAgent
        },
        email: cleanEmail,
        phone: cleanPhone,
        line_items: items.map(item => {
          const li = {
            variant_id: item.variant_id || item.id,
            quantity: item.quantity || 1,
            title: item.title || item.name || item.product_title || 'Product Item'
          };
          const parsedPrice = parseFloat(item.price);
          if (!isNaN(parsedPrice) && parsedPrice > 0) {
            li.price = String(parsedPrice.toFixed(2));
          }
          return li;
        }),
        customer: {
          first_name: firstName,
          last_name: lastName,
          email: cleanEmail
        },
        shipping_address: {
          first_name: firstName,
          last_name: lastName,
          address1: cleanAddress,
          city: cleanCity,
          country: 'Pakistan',
          country_code: 'PK',
          phone: cleanPhone
        },
        billing_address: {
          first_name: firstName,
          last_name: lastName,
          address1: cleanAddress,
          city: cleanCity,
          country: 'Pakistan',
          country_code: 'PK',
          phone: cleanPhone
        },
        shipping_lines: [
          {
            title: shippingPrice === 0 ? 'Free Shipping' : 'Standard Shipping',
            price: String(shippingPrice.toFixed(2)),
            code: shippingPrice === 0 ? 'FREE' : 'COD_STANDARD'
          }
        ],
        financial_status: 'pending',
        gateway: 'Cash on Delivery (COD)',
        payment_gateway_names: ['Cash on Delivery (COD)'],
        tags: 'COD, Trace-Custom-Checkout',
        note: '',
        note_attributes: [],
        send_receipt: true,
        send_fulfillment_receipt: true,
        inventory_behaviour: 'decrement_ignoring_policy'
      }
    };

    // POST to Shopify Admin API with 10-second timeout
    const controller = new AbortController();
    const abortTimer = setTimeout(() => controller.abort(), 10000);

    let response;
    try {
      response = await fetch(
        `https://${shopDomain}/admin/api/${SHOPIFY_API_VERSION}/orders.json`,
        {
          method: 'POST',
          headers: {
            'X-Shopify-Access-Token': accessToken,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify(orderPayload),
          signal: controller.signal
        }
      );
    } finally {
      clearTimeout(abortTimer);
    }

    if (!response.ok) {
      const errText = await response.text();
      console.error('[COD Order Error] Shopify API:', response.status, errText);
      throw new Error(`Shopify API ${response.status}: ${errText}`);
    }

    const { order } = await response.json();
    if (!order) throw new Error('Empty order in Shopify response');

    console.log(`[COD Order] Created: ${order.name} (#${order.id}) for ${cleanPhone}`);

    res.json({
      success: true,
      order_id: order.id,
      order_name: order.name,
      order_number: order.order_number,
      total_price: order.total_price
    });

  } catch (err) {
    console.error('[COD Order Error]:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// OPTIONS /api/public/extension-tag-order (CORS preflight)
router.options('/extension-tag-order', (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.sendStatus(204);
});

// POST /api/public/extension-tag-order
// Real-time tagging relay for CS Chrome Extension
router.post('/extension-tag-order', async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  const { shopify_order_id, tag, action = 'add' } = req.body;
  if (!shopify_order_id || !tag) {
    return res.status(400).json({ success: false, error: 'shopify_order_id and tag are required' });
  }

  try {
    const cleanOrderNum = String(shopify_order_id).replace(/\D/g, '');
    const localOrder = db.db.prepare('SELECT * FROM orders WHERE shopify_order_id = ? OR id = ? OR ref_number LIKE ? LIMIT 1').get(cleanOrderNum, cleanOrderNum, `%${cleanOrderNum}%`);

    let store = null;
    if (localOrder && localOrder.store_id) {
      const matchedStore = db.db.prepare('SELECT *, COALESCE(is_frozen, 0) as is_frozen FROM stores WHERE id = ?').get(localOrder.store_id);
      if (matchedStore && isStoreFrozen(matchedStore)) {
        return res.status(423).json({ success: false, frozen: true, error: 'Store is frozen — tagging is paused.' });
      }
      store = matchedStore;
    }

    if (!store || !store.access_token || store.access_token === 'PENDING') {
      store = db.db.prepare(`SELECT *, COALESCE(is_frozen, 0) as is_frozen FROM stores WHERE ${ACTIVE_NON_FROZEN_STORE_SQL} ORDER BY id ASC LIMIT 1`).get();
    }

    let shopDomain = store ? (store.shop_domain || store.myshopify_domain) : null;
    let token = store ? store.access_token : null;

    const orderGid = `gid://shopify/Order/${cleanOrderNum}`;
    const mutation = action === 'remove'
      ? `mutation tagsRemove($id: ID!, $tags: [String!]!) { tagsRemove(id: $id, tags: $tags) { userErrors { message } node { id } } }`
      : `mutation tagsAdd($id: ID!, $tags: [String!]!) { tagsAdd(id: $id, tags: $tags) { userErrors { message } node { id } } }`;

    let shopifyUpdated = false;
    if (token && shopDomain) {
      try {
        const shopifyRes = await fetch(`https://${shopDomain}/admin/api/2024-01/graphql.json`, {
          method: 'POST',
          headers: {
            'X-Shopify-Access-Token': token,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ query: mutation, variables: { id: orderGid, tags: [tag] } })
        });
        const graphResult = await shopifyRes.json();
        shopifyUpdated = true;
        console.log(`🏷️ [Extension Tag Relay] ${action.toUpperCase()} tag '${tag}' on ${cleanOrderNum} via ${shopDomain}:`, JSON.stringify(graphResult));
      } catch (shopErr) {
        console.warn(`⚠️ [Extension Tag Relay] Shopify live edit error:`, shopErr.message);
      }
    }

    // Update local DB tag list + immediate 2-way Ready to Book ⇄ Confirmed sync + Inbound attribution
    if (localOrder) {
      let currentTags = (localOrder.tags || '').split(',').map(t => t.trim()).filter(Boolean);
      const tagLower = String(tag || '').trim().toLowerCase();
      const isReadyTag = tagLower === 'ready to book';
      const isInboundEmailTag = tagLower.includes('email confirm');
      const isInboundWaTag = !isInboundEmailTag && (
        tagLower.includes('inbound confirm') ||
        tagLower.includes('wa inbound') ||
        tagLower.includes('whatsapp confirm')
      );
      const hasTracking = Boolean(localOrder.tracking_number && String(localOrder.tracking_number).trim() !== '' && String(localOrder.tracking_number).trim() !== '—');
      const curStatusLower = String(localOrder.delivery_status || '').trim().toLowerCase();

      if (action === 'add') {
        if (!currentTags.some(t => t.toLowerCase() === tagLower)) currentTags.push(tag);
      } else {
        currentTags = currentTags.filter(t => t.toLowerCase() !== tagLower);
      }
      const newTagsStr = currentTags.join(', ');

      if ((isInboundEmailTag || isInboundWaTag) && action === 'add') {
        const inboundSrc = isInboundEmailTag ? 'inbound_email' : 'inbound_wa';
        if (!hasTracking && ['pending', ''].includes(curStatusLower)) {
          db.db.prepare(`
            UPDATE orders
            SET tags = ?, delivery_status = 'Confirmed', confirm_source = ?,
                confirmed_at = COALESCE(NULLIF(confirmed_at, ''), datetime('now', '+5 hours')),
                status_date = datetime('now', '+5 hours')
            WHERE id = ?
          `).run(newTagsStr, inboundSrc, localOrder.id);
        } else {
          db.db.prepare(`
            UPDATE orders
            SET tags = ?, confirm_source = ?,
                confirmed_at = COALESCE(NULLIF(confirmed_at, ''), datetime('now', '+5 hours'))
            WHERE id = ?
          `).run(newTagsStr, inboundSrc, localOrder.id);
        }
      } else if (isReadyTag && !hasTracking && action === 'add' && ['pending', ''].includes(curStatusLower)) {
        db.db.prepare(`
          UPDATE orders
          SET tags = ?, delivery_status = 'Confirmed',
              confirm_source = COALESCE(NULLIF(confirm_source, ''), 'shopify_ext'),
              confirmed_at = COALESCE(NULLIF(confirmed_at, ''), datetime('now', '+5 hours')),
              status_date = datetime('now', '+5 hours')
          WHERE id = ?
        `).run(newTagsStr, localOrder.id);
      } else if (isReadyTag && !hasTracking && action === 'remove' && curStatusLower === 'confirmed') {
        db.db.prepare(`
          UPDATE orders
          SET tags = ?, delivery_status = 'Pending',
              confirm_source = CASE WHEN LOWER(COALESCE(confirm_source, '')) IN ('shopify_ext', 'manual', '') THEN NULL ELSE confirm_source END,
              confirmed_at = CASE WHEN LOWER(COALESCE(confirm_source, '')) IN ('shopify_ext', 'manual', '') THEN NULL ELSE confirmed_at END,
              status_date = datetime('now', '+5 hours')
          WHERE id = ?
        `).run(newTagsStr, localOrder.id);
      } else {
        db.db.prepare('UPDATE orders SET tags = ? WHERE id = ?').run(newTagsStr, localOrder.id);
      }
      
      const { broadcast } = require('../sse');
      broadcast('order_updated', { storeId: localOrder.store_id, shopifyOrderId: localOrder.shopify_order_id });
    }

    res.json({ success: true, shopify_order_id: cleanOrderNum, tag, action });
  } catch (err) {
    console.error('❌ [Extension Tag Relay Error]:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// OPTIONS /api/public/extension-order-info
router.options('/extension-order-info', (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.sendStatus(204);
});

// GET /api/public/extension-order-info?shopify_order_id=...
router.get('/extension-order-info', async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  const { shopify_order_id } = req.query;
  if (!shopify_order_id) return res.status(400).json({ success: false, error: 'shopify_order_id required' });

  try {
    const rawShopifyId = String(shopify_order_id).trim();
    const refNum = req.query.ref_number ? String(req.query.ref_number).trim() : '';
    const cleanRef = refNum.replace(/^#/, '');

    // STRICT Exact Search ONLY — NEVER match legacy orders without TR prefix
    let order = null;
    if (refNum) {
      const targetExact = refNum.startsWith('#') ? refNum : `#${refNum}`;
      const targetNoHash = refNum.replace(/^#/, '');

      order = db.db.prepare(`
        SELECT * FROM orders 
        WHERE ref_number = ? 
           OR ref_number = ? 
           OR (shopify_order_id = ? AND shopify_order_id != '')
        LIMIT 1
      `).get(targetExact, targetNoHash, rawShopifyId);
    } else if (rawShopifyId && /^\d{10,}$/.test(rawShopifyId)) {
      order = db.db.prepare(`
        SELECT * FROM orders 
        WHERE shopify_order_id = ?
        LIMIT 1
      `).get(rawShopifyId);
    }

    // Fallback: If not found in TRACE ERP database yet, live fetch from Shopify Admin API!
    if (!order) {
      try {
        let store = db.db.prepare(`SELECT *, COALESCE(is_frozen, 0) as is_frozen FROM stores WHERE ${ACTIVE_NON_FROZEN_STORE_SQL} ORDER BY id ASC LIMIT 1`).get();
        if (store && store.access_token) {
          const shopDomain = store.shop_domain || store.myshopify_domain;
          const axios = require('axios');
          let shopifyRes = null;

          // 1. Try fetching by numeric Shopify Order ID if passed
          if (/^\d{10,}$/.test(rawShopifyId)) {
            try {
              shopifyRes = await axios.get(
                `https://${shopDomain}/admin/api/2024-01/orders/${rawShopifyId}.json`,
                { headers: { 'X-Shopify-Access-Token': store.access_token }, timeout: 5000 }
              );
            } catch (_) {}
          }

          // 2. Search Shopify API by name (e.g. TR33766 or TR33966)
          const targetName = cleanRef || rawShopifyId;
          if (!shopifyRes?.data?.order && targetName) {
            try {
              const searchRes = await axios.get(
                `https://${shopDomain}/admin/api/2024-01/orders.json?name=${encodeURIComponent(targetName)}&status=any`,
                { headers: { 'X-Shopify-Access-Token': store.access_token }, timeout: 5000 }
              );
              if (searchRes.data?.orders?.length) {
                const match = searchRes.data.orders.find(o => 
                  String(o.name).toLowerCase() === targetName.toLowerCase() ||
                  String(o.name).toLowerCase() === `#${targetName}`.toLowerCase() ||
                  String(o.order_number) === targetName.replace(/\D/g, '')
                );
                if (match) shopifyRes = { data: { order: match } };
              }
            } catch (_) {}
          }

          const so = shopifyRes?.data?.order;
          if (so) {
            const addr = so.shipping_address || {};
            const cust = so.customer || {};
            const phone = addr.phone || so.phone || cust.phone || '';
            let cleanPhone = phone.replace(/\D/g, '');
            if (cleanPhone.startsWith('0')) cleanPhone = '92' + cleanPhone.slice(1);
            if (cleanPhone.length === 10 && cleanPhone.startsWith('3')) cleanPhone = '92' + cleanPhone;

            const itemsStr = (so.line_items || []).map(i => `${i.title}${i.variant_title ? ` - ${i.variant_title}` : ''} (x${i.quantity})`).join(', ');

            return res.json({
              success: true,
              order: {
                id: so.id,
                shopify_order_id: String(so.id),
                ref_number: so.name || `#${so.order_number}`,
                customer_name: (cust.first_name ? `${cust.first_name} ${cust.last_name || ''}`.trim() : addr.first_name ? `${addr.first_name} ${addr.last_name || ''}`.trim() : 'Customer'),
                customer_orders_count: cust.orders_count || 1,
                phone,
                clean_phone: cleanPhone,
                price: so.current_total_price || so.total_price || '',
                product_titles: itemsStr,
                address: [addr.address1, addr.address2].filter(Boolean).join(', '),
                city: addr.city || '',
                tracking_number: '',
                courier_name: '',
                delivery_status: (so.fulfillment_status === 'fulfilled' ? 'In Transit' : 'Pending'),
                courier_status: (so.fulfillment_status === 'fulfilled' ? 'Fulfilled' : 'Unfulfilled'),
                tags: so.tags || '',
                notes: so.note || ''
              }
            });
          }
        }
      } catch (liveErr) {
        console.warn('[Extension Live Shopify Fetch Error]:', liveErr.message);
      }

      return res.json({ success: false, error: 'Order not found in TRACE ERP or Shopify' });
    }

    if (order.store_id) {
      const orderStore = db.db.prepare('SELECT id, shop_domain, COALESCE(is_frozen, 0) as is_frozen FROM stores WHERE id = ?').get(order.store_id);
      if (orderStore && isStoreFrozen(orderStore)) {
        return res.status(423).json({ success: false, frozen: true, error: 'Store is frozen' });
      }
    }

    let phone = order.phone || '';
    let liveCustName = null;
    let liveOrdersCount = 1;

    // Live fetch from Shopify to get exact customer profile name & orders count for this specific order
    if (order.shopify_order_id) {
      try {
        let store = null;
        if (order.store_id) store = db.db.prepare('SELECT *, COALESCE(is_frozen, 0) as is_frozen FROM stores WHERE id = ?').get(order.store_id);
        if (!store || !store.access_token || store.access_token === 'PENDING') {
          store = db.db.prepare(`SELECT *, COALESCE(is_frozen, 0) as is_frozen FROM stores WHERE ${ACTIVE_NON_FROZEN_STORE_SQL} ORDER BY id ASC LIMIT 1`).get();
        }
        if (store && store.access_token) {
          const shopDomain = store.shop_domain || store.myshopify_domain;
          const axios = require('axios');
          const shopifyRes = await axios.get(
            `https://${shopDomain}/admin/api/2024-01/orders/${order.shopify_order_id}.json?fields=id,phone,shipping_address,customer`,
            { headers: { 'X-Shopify-Access-Token': store.access_token }, timeout: 4000 }
          );
          const so = shopifyRes.data && shopifyRes.data.order;
          if (so) {
            const addr = so.shipping_address || {};
            const cust = so.customer || {};
            if (!phone) phone = addr.phone || so.phone || cust.phone || '';
            if (cust.first_name) liveCustName = `${cust.first_name} ${cust.last_name || ''}`.trim();
            if (cust.orders_count !== undefined) liveOrdersCount = cust.orders_count;

            if (cust.id) {
              try {
                const custRes = await axios.get(
                  `https://${shopDomain}/admin/api/2024-01/customers/${cust.id}.json`,
                  { headers: { 'X-Shopify-Access-Token': store.access_token }, timeout: 3000 }
                );
                if (custRes.data?.customer) {
                  const c = custRes.data.customer;
                  if (c.orders_count !== undefined) liveOrdersCount = c.orders_count;
                  const full = [c.first_name, c.last_name].filter(Boolean).join(' ').trim();
                  if (full) liveCustName = full;
                }
              } catch (_) {}
            }

            if (phone && !order.phone) {
              try { db.db.prepare('UPDATE orders SET phone = ? WHERE id = ?').run(phone, order.id); } catch (_) {}
            }
          }
        }
      } catch (fetchErr) {
        console.warn('[Extension Live Customer Fetch Warn]:', fetchErr.message);
      }
    }

    let cleanPhone = phone.replace(/\D/g, '');
    if (cleanPhone.startsWith('0')) cleanPhone = '92' + cleanPhone.slice(1);
    if (cleanPhone.length === 10 && cleanPhone.startsWith('3')) cleanPhone = '92' + cleanPhone;

    res.json({
      success: true,
      order: {
        id: order.id,
        shopify_order_id: order.shopify_order_id,
        ref_number: order.ref_number || `#${order.shopify_order_id}`,
        customer_name: liveCustName || order.customer_name || 'Customer',
        customer_orders_count: liveOrdersCount || 1,
        phone,
        clean_phone: cleanPhone,
        price: order.price || order.total_price || '',
        product_titles: order.product_titles || '',
        address: order.address || '',
        city: order.city || '',
        tracking_number: order.tracking_number,
        courier_name: order.courier || order.courier_name || '',
        delivery_status: order.delivery_status || 'Pending',
        courier_status: order.courier_status || 'N/A',
        line_items: (function() {
          try {
            return typeof order.line_items === 'string' ? JSON.parse(order.line_items) : (order.line_items || []);
          } catch(e) { return []; }
        })(),
        tags: order.tags || '',
        notes: [order.notes, order.cs_notes].filter(Boolean).join(' | ') || ''
      }
    });
  } catch (err) {
    console.error('❌ [Extension Order Info Error]:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// OPTIONS /api/public/extension-add-note
router.options('/extension-add-note', (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.sendStatus(204);
});

// POST /api/public/extension-add-note
router.post('/extension-add-note', async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  const { shopify_order_id, note, mode, remove_keyword } = req.body;
  if (!shopify_order_id) {
    return res.status(400).json({ success: false, error: 'shopify_order_id required' });
  }

  try {
    const cleanNum = String(shopify_order_id).replace(/\D/g, '');
    const localOrder = db.db.prepare('SELECT * FROM orders WHERE shopify_order_id = ? OR id = ? OR ref_number LIKE ? LIMIT 1').get(cleanNum, cleanNum, `%${cleanNum}%`);

    let store = null;
    if (localOrder && localOrder.store_id) {
      const matchedStore = db.db.prepare('SELECT *, COALESCE(is_frozen, 0) as is_frozen FROM stores WHERE id = ?').get(localOrder.store_id);
      if (matchedStore && isStoreFrozen(matchedStore)) {
        return res.status(423).json({ success: false, frozen: true, error: 'Store is frozen' });
      }
      store = matchedStore;
    }
    if (!store || !store.access_token || store.access_token === 'PENDING') {
      store = db.db.prepare(`SELECT *, COALESCE(is_frozen, 0) as is_frozen FROM stores WHERE ${ACTIVE_NON_FROZEN_STORE_SQL} ORDER BY id ASC LIMIT 1`).get();
    }

    const shopDomain = store ? (store.shop_domain || store.myshopify_domain) : null;
    const token = store ? store.access_token : null;

    if (token && shopDomain) {
      try {
        const axios = require('axios');
        const shopifyRes = await axios.get(
          `https://${shopDomain}/admin/api/2024-01/orders/${cleanNum}.json?fields=id,note`,
          { headers: { 'X-Shopify-Access-Token': token }, timeout: 4000 }
        );
        const existingShopifyNote = shopifyRes.data?.order?.note || '';
        let updatedShopifyNote = existingShopifyNote;

        if (mode === 'remove_keyword' || remove_keyword) {
          const kw = remove_keyword || 'Sent WhatsApp Confirmation';
          const lines = existingShopifyNote.split('\n').filter(l => !l.includes(kw));
          updatedShopifyNote = lines.join('\n').trim();
        } else if (note) {
          if (!existingShopifyNote.includes(note)) {
            updatedShopifyNote = existingShopifyNote ? `${existingShopifyNote}\n[CS]: ${note}` : `[CS]: ${note}`;
          }
        }

        await fetch(`https://${shopDomain}/admin/api/2024-01/orders/${cleanNum}.json`, {
          method: 'PUT',
          headers: {
            'X-Shopify-Access-Token': token,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ order: { id: cleanNum, note: updatedShopifyNote } })
        });
      } catch (shopErr) {
        console.warn('⚠️ [Extension Note Relay] Shopify Note update error:', shopErr.message);
      }
    }

    if (localOrder) {
      let updatedLocalNote = localOrder.notes || '';
      if (mode === 'remove_keyword' || remove_keyword) {
        const kw = remove_keyword || 'Sent WhatsApp Confirmation';
        const lines = updatedLocalNote.split('\n').filter(l => !l.includes(kw));
        updatedLocalNote = lines.join('\n').trim();
      } else if (note) {
        if (!updatedLocalNote.includes(note)) {
          updatedLocalNote = updatedLocalNote ? `${updatedLocalNote}\n[CS]: ${note}` : `[CS]: ${note}`;
        }
      }
      db.db.prepare('UPDATE orders SET notes = ? WHERE id = ?').run(updatedLocalNote, localOrder.id);
      
      const { broadcast } = require('../sse');
      broadcast('order_updated', { storeId: localOrder.store_id, shopifyOrderId: localOrder.shopify_order_id });
    }

    res.json({ success: true, shopify_order_id: cleanNum, note });
  } catch (err) {
    console.error('❌ [Extension Add Note Error]:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// OPTIONS /api/public/extension-cancel-booking
router.options('/extension-cancel-booking', (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.sendStatus(204);
});

// POST /api/public/extension-cancel-booking
// Mutual 1-click booking cancel from Chrome Extension (Courier API + Shopify Fulfillment + ERP Pending + FIFO Restore)
router.post('/extension-cancel-booking', async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  const { shopify_order_id, ref_number } = req.body || {};
  if (!shopify_order_id && !ref_number) {
    return res.status(400).json({ success: false, error: 'shopify_order_id or ref_number is required' });
  }

  try {
    const cleanShopifyId = shopify_order_id ? String(shopify_order_id).replace(/\D/g, '') : '';
    const cleanRef = ref_number ? String(ref_number).trim() : '';
    let localOrder = null;

    if (cleanShopifyId) {
      localOrder = db.db.prepare('SELECT id, store_id FROM orders WHERE shopify_order_id = ? LIMIT 1').get(cleanShopifyId);
    }
    if (!localOrder && cleanRef) {
      const withHash = cleanRef.startsWith('#') ? cleanRef : `#${cleanRef}`;
      const noHash = cleanRef.replace(/^#/, '');
      localOrder = db.db.prepare('SELECT id, store_id FROM orders WHERE ref_number = ? OR ref_number = ? LIMIT 1').get(withHash, noHash);
    }

    if (!localOrder) {
      return res.status(404).json({ success: false, error: 'Order not found in TRACE ERP database' });
    }

    if (localOrder.store_id) {
      const orderStore = db.db.prepare('SELECT id, shop_domain, COALESCE(is_frozen, 0) as is_frozen FROM stores WHERE id = ?').get(localOrder.store_id);
      if (orderStore && isStoreFrozen(orderStore)) {
        return res.status(423).json({ success: false, frozen: true, error: 'Store is frozen — booking cancellation is paused.' });
      }
    }

    const { cancelOrderBookingCore } = require('../controllers/ordersController');
    const result = await cancelOrderBookingCore(localOrder.id, 'ChromeExtension', { strictBookedOnly: true });
    if (!result.ok) {
      return res.status(result.status || 500).json({ success: false, error: result.error });
    }

    console.log(`🚫 [Extension Cancel Booking] Order ${result.refNumber} (CN: ${result.cancelledTracking}) cancelled mutually.`);
    res.json({ success: true, ...result });
  } catch (err) {
    console.error('❌ [Extension Cancel Booking Error]:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
