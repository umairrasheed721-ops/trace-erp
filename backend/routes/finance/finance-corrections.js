const express = require('express');
const router = express.Router();
const db = require('../../db');
const { 
  getPrimaryLocationId, 
  processSmartRestock,
  restockPartialItems,
  refundShippingOnly,
  removeShopifyTag,
  markShopifyOrderDelivered
} = require('../../engines/shopify_finance');
const { authenticateToken } = require('../auth');
const FinanceService = require('../../services/FinanceService');
const asyncHandler = require('../../middleware/async');
const FinanceAggregator = require('../../services/finance-aggregator');

// POST /api/finance/repair-legacy
router.post('/repair-legacy', asyncHandler(async (req, res) => {
  const result = await FinanceService.repairLegacy(req.body);
  res.success(result, 'Legacy data repaired successfully');
}));

// GET /api/finance/missing-product-list?store_id=1
router.get('/missing-product-list', asyncHandler(async (req, res) => {
  const { store_id } = req.query;
  if (!store_id) return res.status(400).json({ error: 'store_id required' });
  const result = await FinanceAggregator.getMissingProductList(store_id);
  res.json(result);
}));

// GET /api/finance/returns/pending?store_id=1
router.get('/returns/pending', asyncHandler(async (req, res) => {
  const { store_id, days = 7, start_date, end_date } = req.query;
  if (!store_id) return res.status(400).json({ error: 'store_id required' });
  const result = await FinanceAggregator.getReturnsPending(store_id, days, start_date, end_date);
  res.json(result);
}));

// GET /api/finance/returns/history
router.get('/returns/history', authenticateToken, asyncHandler(async (req, res) => {
  const { store_id, days = 7, start_date, end_date } = req.query;
  if (!store_id) return res.status(400).json({ error: 'store_id required' });
  const result = await FinanceAggregator.getReturnsHistory(store_id, days, start_date, end_date);
  res.json(result);
}));

// POST /api/finance/returns/bulk-verify
router.post('/returns/bulk-verify', authenticateToken, async (req, res) => {
  const { store_id, ids, restockShopify } = req.body;
  if (!store_id || !ids || !Array.isArray(ids)) {
    return res.status(400).json({ error: 'Missing required fields' });
  }

  const store = db.prepare('SELECT * FROM stores WHERE id = ?').get(store_id);
  if (!store) return res.status(404).json({ error: 'Store not found' });

  let shopifyLocationId = null;
  if (restockShopify) {
    try { shopifyLocationId = await getPrimaryLocationId(store); } catch (e) {}
  }

  const results = [];
  for (const id of ids) {
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
    if (!order) {
      results.push({ id, status: '❌ Not Found' });
      continue;
    }

    try {
      if (order.delivery_status === 'Return Received') {
        let shopifyStatus = '⏭️ Skipped';
        let restocked = 0;
        if (restockShopify && order.shopify_order_id) {
          shopifyStatus = await processSmartRestock(store, order.shopify_order_id, shopifyLocationId);
          if (shopifyStatus.includes('✅')) restocked = 1;
          
          db.prepare(`
            INSERT INTO returns_log (store_id, order_id, tracking_number, restocked_shopify, processed_by)
            VALUES (?, ?, ?, ?, ?)
          `).run(store_id, order.id, order.tracking_number, restocked, req.user?.username || 'system');
          
          results.push({ id, tracking: order.tracking_number, status: '✅ Re-Processed Shopify', shopifyStatus });
        } else {
          results.push({ id, tracking: order.tracking_number, status: '⚠️ Already Verified', shopifyStatus: '⏭️ Skipped' });
        }
        continue;
      }

      db.prepare("UPDATE orders SET delivery_status = 'Return Received', cs_notes = COALESCE(cs_notes, '') || ? WHERE id = ?")
        .run(`\n[Audit] Return verified on ${new Date().toLocaleDateString()}`, id);

      let shopifyStatus = '⏭️ Skipped';
      let restocked = 0;
      if (restockShopify && order.shopify_order_id) {
        shopifyStatus = await processSmartRestock(store, order.shopify_order_id, shopifyLocationId);
        if (shopifyStatus.includes('✅')) restocked = 1;
      }

      if (restocked || !restockShopify) {
        try {
          const { restoreOrderFifoOnReturn } = require('../../services/poLedgerService');
          restoreOrderFifoOnReturn(store_id, order, null, req.user?.username || 'ReturnsBulkVerify');
        } catch (fifoErr) { console.warn('[Returns Bulk FIFO Notice]:', fifoErr.message); }
      }

      db.prepare(`
        INSERT INTO returns_log (store_id, order_id, tracking_number, restocked_shopify, processed_by)
        VALUES (?, ?, ?, ?, ?)
      `).run(store_id, order.id, order.tracking_number, restocked, req.user?.username || 'system');

      results.push({ id, tracking: order.tracking_number, status: '✅ Verified', shopifyStatus });
    } catch (e) {
      results.push({ id, tracking: order.tracking_number, status: '❌ Error: ' + e.message });
    }
  }

  res.json({ success: true, results });
});

// POST /api/finance/returns/verify-by-tracking
router.post('/returns/verify-by-tracking', authenticateToken, async (req, res) => {
  const { store_id, tracking_number, restockShopify } = req.body;
  if (!store_id || !tracking_number) {
    return res.status(400).json({ error: 'Missing required fields' });
  }

  const cleanTracking = String(tracking_number).trim();
  if (!cleanTracking) return res.status(400).json({ error: 'Invalid tracking number' });

  try {
    const store = db.prepare('SELECT * FROM stores WHERE id = ?').get(store_id);
    if (!store) return res.status(404).json({ error: 'Store not found' });

    const order = db.prepare('SELECT * FROM orders WHERE store_id = ? AND tracking_number = ?').get(store_id, cleanTracking);
    if (!order) {
      return res.status(404).json({ error: `No order found with tracking number: ${cleanTracking}` });
    }

    let shopifyLocationId = null;
    if (restockShopify) {
      try { shopifyLocationId = await getPrimaryLocationId(store); } catch (e) {}
    }

    let shopifyStatus = '⏭️ Skipped';
    let restocked = 0;

    if (order.delivery_status === 'Return Received') {
      if (restockShopify && order.shopify_order_id) {
        shopifyStatus = await processSmartRestock(store, order.shopify_order_id, shopifyLocationId);
        if (shopifyStatus.includes('✅')) restocked = 1;

        db.prepare(`
          INSERT INTO returns_log (store_id, order_id, tracking_number, restocked_shopify, processed_by)
          VALUES (?, ?, ?, ?, ?)
        `).run(store_id, order.id, order.tracking_number, restocked, req.user?.username || 'system');

        return res.json({
          success: true,
          result: {
            id: order.id,
            tracking: order.tracking_number,
            ref_number: order.ref_number,
            status: '✅ Re-Processed Shopify',
            shopifyStatus
          }
        });
      } else {
        return res.json({
          success: true,
          result: {
            id: order.id,
            tracking: order.tracking_number,
            ref_number: order.ref_number,
            status: '⚠️ Already Verified',
            shopifyStatus: '⏭️ Skipped'
          }
        });
      }
    }

    db.prepare("UPDATE orders SET delivery_status = 'Return Received', cs_notes = COALESCE(cs_notes, '') || ? WHERE id = ?")
      .run(`\n[Audit] Return verified on ${new Date().toLocaleDateString()}`, order.id);

    if (restockShopify && order.shopify_order_id) {
      shopifyStatus = await processSmartRestock(store, order.shopify_order_id, shopifyLocationId);
      if (shopifyStatus.includes('✅')) restocked = 1;
    }

    try {
      const { restoreOrderFifoOnReturn } = require('../../services/poLedgerService');
      restoreOrderFifoOnReturn(store_id, order, null, req.user?.username || 'ReturnVerifyTrack');
    } catch (fifoErr) { console.warn('[Returns Track FIFO Notice]:', fifoErr.message); }

    db.prepare(`
      INSERT INTO returns_log (store_id, order_id, tracking_number, restocked_shopify, processed_by)
      VALUES (?, ?, ?, ?, ?)
    `).run(store_id, order.id, order.tracking_number, restocked, req.user?.username || 'system');

    res.json({
      success: true,
      result: {
        id: order.id,
        tracking: order.tracking_number,
        ref_number: order.ref_number,
        status: '✅ Verified',
        shopifyStatus
      }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/finance/returns
router.post('/returns', authenticateToken, async (req, res) => {
  const { store_id, trackingNumbers, updateERP, restockShopify } = req.body;
  if (!store_id || !trackingNumbers || !Array.isArray(trackingNumbers)) {
    return res.status(400).json({ error: 'Missing required fields' });
  }

  const store = db.prepare('SELECT * FROM stores WHERE id = ?').get(store_id);
  if (!store) return res.status(404).json({ error: 'Store not found' });

  let shopifyLocationId = null;
  if (restockShopify) {
    try {
      shopifyLocationId = await getPrimaryLocationId(store);
    } catch (e) {
      return res.status(500).json({ error: 'Shopify Location Error: ' + e.message });
    }
  }

  const results = [];
  
  for (let track of trackingNumbers) {
    track = String(track).trim();
    if (!track) continue;

    const order = db.prepare('SELECT * FROM orders WHERE store_id = ? AND tracking_number = ?').get(store_id, track);
    
    if (!order) {
      results.push({ tracking: track, erpStatus: '❌ Not Found', shopifyStatus: '❌ Not Found' });
      continue;
    }

    let erpStatus = '⏭️ Skipped';
    if (updateERP) {
      if (order.delivery_status === 'Return Received') {
        erpStatus = '⚠️ Already Updated';
      } else {
        db.prepare('UPDATE orders SET delivery_status = ? WHERE id = ?').run('Return Received', order.id);
        erpStatus = '✅ Updated';
      }
    }

    let shopifyStatus = '⏭️ Skipped';
    if (restockShopify) {
      if (!order.shopify_order_id) {
        shopifyStatus = '❌ No Order ID';
      } else {
        try {
          shopifyStatus = await processSmartRestock(store, order.shopify_order_id, shopifyLocationId);
        } catch (e) {
          shopifyStatus = '❌ API Error: ' + e.message;
        }
      }
    }

    results.push({ tracking: track, erpStatus, shopifyStatus });

    if (erpStatus === '✅ Updated' || (restockShopify && shopifyStatus.includes('✅'))) {
      if (erpStatus === '✅ Updated') {
        try {
          const { restoreOrderFifoOnReturn } = require('../../services/poLedgerService');
          restoreOrderFifoOnReturn(store_id, order, null, req.user?.username || 'ReturnsBatch');
        } catch (fifoErr) { console.warn('[Returns Batch FIFO Notice]:', fifoErr.message); }
      }
      db.prepare(`
        INSERT INTO returns_log (store_id, order_id, tracking_number, restocked_shopify, processed_by)
        VALUES (?, ?, ?, ?, ?)
      `).run(store_id, order.id, order.tracking_number, shopifyStatus.includes('✅') ? 1 : 0, req.user?.username || 'system');
    }
  }

  res.json({ success: true, results });
});

// Helper: parse order line_items JSON with fallback to product_titles
function parseOrderLineItemsSafe(order) {
  let items = [];
  if (order.line_items) {
    try {
      const parsed = JSON.parse(order.line_items);
      if (Array.isArray(parsed)) items = parsed;
    } catch (_) {}
  }
  if (items.length === 0 && order.product_titles) {
    const regex = /(.*?)\s\(x(\d+)\)(?:,\s|$)/g;
    let m;
    while ((m = regex.exec(order.product_titles)) !== null) {
      const fullName = m[1].trim();
      const qty = parseInt(m[2], 10) || 1;
      const parts = fullName.split(' - ');
      items.push({
        title: parts[0].trim(),
        variant_title: parts.length > 1 ? parts.slice(1).join(' - ').trim() : '',
        quantity: qty,
        price: 0,
        sku: '',
        variant_id: ''
      });
    }
  }
  return items;
}

const OVERDUE_REPLACEMENT_DAYS = 7; // Days after which an uncleared 'replacement' tag is flagged overdue

// GET /api/finance/returns/active-replacements?store_id=1
// Lists open 'replacement' tagged orders with overdue age flags + matched original order ref (single-pass lookup)
router.get('/returns/active-replacements', authenticateToken, (req, res) => {
  const { store_id } = req.query;
  if (!store_id) return res.status(400).json({ error: 'store_id required' });

  const sid = Number(store_id);
  try {
    const rows = db.prepare(`
      SELECT id, shopify_order_id, ref_number, customer_name, phone, tracking_number, courier,
             delivery_status, order_date, price, tags, product_titles, line_items, notes,
             CAST(julianday('now') - julianday(substr(order_date, 1, 10)) AS INTEGER) as age_days
      FROM orders
      WHERE store_id = ?
        AND LOWER(COALESCE(tags, '')) LIKE '%replacement%'
        AND LOWER(COALESCE(tags, '')) NOT LIKE '%replacement-cleared%'
        AND LOWER(COALESCE(tags, '')) NOT LIKE '%replacement_cleared%'
        AND LOWER(COALESCE(delivery_status, '')) NOT IN ('cancelled', 'voided')
      ORDER BY order_date ASC
      LIMIT 100
    `).all(sid);

    // Collect distinct normalized 10-digit phone suffixes to resolve original orders in a single DB scan
    const suffixSet = new Set();
    const rowSuffixes = rows.map(r => {
      const digits = String(r.phone || '').replace(/\D/g, '');
      const suffix = digits.length >= 9 ? digits.slice(-10) : '';
      if (suffix) suffixSet.add(suffix);
      return suffix;
    });

    const originalBySuffix = new Map();
    const suffixes = Array.from(suffixSet).slice(0, 40);
    if (suffixes.length > 0) {
      const normalizedPhoneSql = "REPLACE(REPLACE(REPLACE(COALESCE(phone, ''), ' ', ''), '-', ''), '+', '')";
      const orClauses = suffixes.map(() => `${normalizedPhoneSql} LIKE ?`).join(' OR ');
      const candidates = db.prepare(`
        SELECT id, ref_number, phone, order_date, price, delivery_status, tracking_number
        FROM orders
        WHERE store_id = ?
          AND LOWER(COALESCE(tags, '')) NOT LIKE '%replacement%'
          AND LOWER(COALESCE(delivery_status, '')) NOT IN ('cancelled', 'voided')
          AND (${orClauses})
        ORDER BY CASE WHEN LOWER(COALESCE(delivery_status, '')) = 'delivered' THEN 0 ELSE 1 END, order_date DESC
        LIMIT 250
      `).all(sid, ...suffixes.map(s => `%${s}%`));

      for (const c of candidates) {
        const cDigits = String(c.phone || '').replace(/\D/g, '');
        const cSuffix = cDigits.length >= 9 ? cDigits.slice(-10) : '';
        if (cSuffix && !originalBySuffix.has(cSuffix)) {
          originalBySuffix.set(cSuffix, {
            id: c.id,
            ref_number: c.ref_number,
            order_date: c.order_date,
            price: c.price,
            delivery_status: c.delivery_status,
            tracking_number: c.tracking_number
          });
        }
      }
    }

    const enriched = rows.map((r, idx) => {
      const age = Number.isFinite(Number(r.age_days)) ? Math.max(0, Number(r.age_days)) : 0;
      const suffix = rowSuffixes[idx];
      return {
        ...r,
        age_days: age,
        is_overdue: age >= OVERDUE_REPLACEMENT_DAYS,
        original_order: suffix ? (originalBySuffix.get(suffix) || null) : null
      };
    });

    const overdueCount = enriched.filter(r => r.is_overdue).length;
    res.json({
      success: true,
      overdue_days: OVERDUE_REPLACEMENT_DAYS,
      total: enriched.length,
      overdue_count: overdueCount,
      orders: enriched
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/finance/returns/exchange-lookup?store_id=1&q=...
// Lookup any order (typically Delivered) for Partial / Exchange item-level restocking
router.get('/returns/exchange-lookup', authenticateToken, (req, res) => {
  const { store_id, q } = req.query;
  if (!store_id || !q || !String(q).trim()) {
    return res.status(400).json({ error: 'store_id and q required' });
  }

  const sid = Number(store_id);
  const rawQ = String(q).trim();
  const cleanRef = rawQ.replace(/^#/, '');
  const digitsOnly = rawQ.replace(/\D/g, '');
  const phoneSuffix = digitsOnly.length >= 9 ? digitsOnly.slice(-10) : '';

  try {
    let orders = db.prepare(`
      SELECT id, shopify_order_id, ref_number, customer_name, phone, tracking_number, courier,
             delivery_status, order_date, status_date, price, tags, notes, cs_notes, line_items, product_titles
      FROM orders
      WHERE store_id = ?
      AND (
        tracking_number = ?
        OR ref_number = ?
        OR ref_number = ?
        OR shopify_order_id = ?
        OR LOWER(COALESCE(tracking_number, '')) LIKE ?
        OR LOWER(COALESCE(ref_number, '')) LIKE ?
        ${phoneSuffix ? "OR REPLACE(REPLACE(REPLACE(COALESCE(phone, ''), ' ', ''), '-', ''), '+', '') LIKE ?" : ''}
      )
      ORDER BY order_date DESC
      LIMIT 15
    `).all(
      sid,
      rawQ,
      cleanRef,
      '#' + cleanRef,
      cleanRef,
      `%${rawQ.toLowerCase()}%`,
      `%${cleanRef.toLowerCase()}%`,
      ...(phoneSuffix ? [`%${phoneSuffix}%`] : [])
    );

    // Enrich each order with parsed items, previously returned quantities, and active 'replacement' orders for same phone
    const enriched = orders.map(o => {
      const items = parseOrderLineItemsSafe(o);

      // Compute already-returned qty per item key from returns_log
      const pastLogs = db.prepare(`
        SELECT id, return_type, returned_items_json, restocked_shopify, notes, processed_by, created_at
        FROM returns_log
        WHERE store_id = ? AND order_id = ?
        ORDER BY id DESC
      `).all(sid, o.id);

      const returnedQtyByKey = {};
      for (const log of pastLogs) {
        if (!log.returned_items_json) continue;
        try {
          const loggedItems = JSON.parse(log.returned_items_json);
          if (Array.isArray(loggedItems)) {
            for (const li of loggedItems) {
              // Skip failed restock attempts so user can cleanly retry restocking that item
              if (li.restock && li.qc_status !== 'damaged' && !log.restocked_shopify) continue;
              const k = `${String(li.variant_id || '')}::${(li.sku || '').toLowerCase()}::${(li.title || '').toLowerCase()}::${(li.variant_title || '').toLowerCase()}`;
              returnedQtyByKey[k] = (returnedQtyByKey[k] || 0) + (parseInt(li.quantity, 10) || 0);
            }
          }
        } catch (_) {}
      }

      const normalizedItems = items.map((it, idx) => {
        const key = `${String(it.variant_id || '')}::${(it.sku || '').toLowerCase()}::${(it.title || '').toLowerCase()}::${(it.variant_title || '').toLowerCase()}`;
        const orderedQty = parseInt(it.quantity, 10) || 1;
        const alreadyReturned = returnedQtyByKey[key] || 0;
        return {
          idx,
          variant_id: it.variant_id ? String(it.variant_id) : '',
          sku: it.sku || '',
          title: it.title || it.name || 'Item',
          variant_title: it.variant_title || '',
          price: parseFloat(it.price || 0),
          ordered_qty: orderedQty,
          already_returned_qty: alreadyReturned,
          remaining_qty: Math.max(0, orderedQty - alreadyReturned)
        };
      });

      // Find any active 'replacement' tagged orders for the same customer phone (for 1-click tag clearing)
      let activeReplacements = [];
      const oDigits = String(o.phone || '').replace(/\D/g, '');
      const oPhoneSuffix = oDigits.length >= 9 ? oDigits.slice(-10) : '';
      if (oPhoneSuffix) {
        activeReplacements = db.prepare(`
          SELECT id, ref_number, shopify_order_id, order_date, delivery_status, tracking_number, price, tags,
                 CAST(julianday('now') - julianday(substr(order_date, 1, 10)) AS INTEGER) as age_days
          FROM orders
          WHERE store_id = ?
            AND LOWER(COALESCE(tags, '')) LIKE '%replacement%'
            AND LOWER(COALESCE(tags, '')) NOT LIKE '%replacement-cleared%'
            AND LOWER(COALESCE(tags, '')) NOT LIKE '%replacement_cleared%'
            AND REPLACE(REPLACE(REPLACE(COALESCE(phone, ''), ' ', ''), '-', ''), '+', '') LIKE ?
          ORDER BY order_date DESC
          LIMIT 5
        `).all(sid, `%${oPhoneSuffix}%`);
      }

      return {
        ...o,
        parsed_items: normalizedItems,
        past_partial_returns: pastLogs.filter(l => l.return_type === 'exchange_partial'),
        active_replacements: activeReplacements
      };
    });

    res.json({ success: true, orders: enriched });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/finance/returns/partial-exchange
// Item-level partial exchange return & Shopify inventory adjustment — keeps original order Delivered!
router.post('/returns/partial-exchange', authenticateToken, async (req, res) => {
  const { store_id, order_id, items, notes = '', clear_replacement_order_id = null, got_delivery_charges = true } = req.body;
  if (!store_id || !order_id || !Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'store_id, order_id, and at least one item are required' });
  }

  const sid = Number(store_id);
  const refundShipping = got_delivery_charges === false;
  try {
    const store = db.prepare('SELECT * FROM stores WHERE id = ?').get(sid);
    if (!store) return res.status(404).json({ error: 'Store not found' });

    const order = db.prepare('SELECT * FROM orders WHERE id = ? AND store_id = ?').get(Number(order_id), sid);
    if (!order) return res.status(404).json({ error: 'Order not found' });

    const validItems = items
      .map(it => ({
        variant_id: it.variant_id ? String(it.variant_id) : '',
        sku: it.sku ? String(it.sku).trim() : '',
        title: String(it.title || 'Item').trim(),
        variant_title: it.variant_title ? String(it.variant_title).trim() : '',
        quantity: parseInt(it.quantity, 10) || 0,
        qc_status: it.qc_status === 'damaged' ? 'damaged' : 'good',
        restock: it.qc_status === 'damaged' ? false : Boolean(it.restock)
      }))
      .filter(it => it.quantity > 0);

    if (validItems.length === 0) {
      return res.status(400).json({ error: 'No items with quantity > 0 selected' });
    }

    // Perform item-only Shopify partial restock via Orders Refunds API (uses write_orders scope)
    const itemsToRestock = validItems.filter(it => it.restock && it.qc_status === 'good');
    let shopifyResult = { success: true, restockedCount: 0, alreadyRestockedCount: 0, failedCount: 0, details: [], summary: '⏭️ Logged (No Restock)' };
    if (itemsToRestock.length > 0 && store.access_token) {
      try {
        shopifyResult = await restockPartialItems(store, order.shopify_order_id, validItems, null, { refundShipping });
      } catch (shopErr) {
        shopifyResult = { success: false, restockedCount: 0, alreadyRestockedCount: 0, failedCount: itemsToRestock.length, details: [], summary: `❌ ${shopErr.message}` };
      }
    }

    const restockSucceeded = (shopifyResult.restockedCount > 0 || shopifyResult.alreadyRestockedCount > 0);
    const restockFailed = itemsToRestock.length > 0 && !restockSucceeded && shopifyResult.failedCount > 0;

    // Immediately re-sync order from Shopify so ERP price & CGS reflect the partial refund right away
    if (restockSucceeded && order.shopify_order_id && store.access_token) {
      try {
        const { syncSingleShopifyOrder } = require('../../engines/shopify');
        await syncSingleShopifyOrder(store, order.shopify_order_id);
      } catch (syncErr) {
        console.warn(`[partial-exchange] Post-restock order sync notice for ${order.shopify_order_id}:`, syncErr.message);
      }
    }

    // Append concise audit stamp to ERP cs_notes WITHOUT touching delivery_status (stays Delivered!)
    const todayStr = new Date().toISOString().split('T')[0];
    const itemsSummaryText = validItems
      .map(it => {
        const statusWord = it.qc_status === 'damaged'
          ? 'Damaged'
          : (!it.restock ? 'Logged' : (restockSucceeded ? 'Restocked' : 'Restock Failed'));
        return `${it.title}${it.variant_title ? ` (${it.variant_title})` : ''} x${it.quantity} [${statusWord}]`;
      })
      .join(', ');
    const auditLine = `\n[Exchange Partial Return ${todayStr}] ${itemsSummaryText}${notes ? ` | Note: ${notes}` : ''}`;

    if (!restockFailed) {
      if (itemsToRestock.length > 0 && (restockSucceeded || !store.access_token)) {
        try {
          const { restoreOrderFifoOnReturn } = require('../../services/poLedgerService');
          restoreOrderFifoOnReturn(sid, order, itemsToRestock, req.user?.username || 'PartialExchange', String(Date.now()));
        } catch (fifoErr) { console.warn('[Partial Exchange FIFO Notice]:', fifoErr.message); }
      }
      db.prepare("UPDATE orders SET cs_notes = COALESCE(cs_notes, '') || ? WHERE id = ?")
        .run(auditLine, order.id);

      // Log into returns_log with item-level JSON only when logging or restock succeeded
      db.prepare(`
        INSERT INTO returns_log (store_id, order_id, tracking_number, restocked_shopify, processed_by, return_type, returned_items_json, notes)
        VALUES (?, ?, ?, ?, ?, 'exchange_partial', ?, ?)
      `).run(
        sid,
        order.id,
        order.tracking_number || order.ref_number || String(order.id),
        restockSucceeded ? 1 : 0,
        req.user?.username || 'system',
        JSON.stringify(validItems),
        notes || ''
      );
    }

    // Optional: 1-click clear 'replacement' tag from the linked replacement order (skip if restock failed)
    let replacementTagCleared = false;
    if (clear_replacement_order_id && !restockFailed) {
      const replOrder = db.prepare('SELECT id, shopify_order_id, tags FROM orders WHERE id = ? AND store_id = ?').get(Number(clear_replacement_order_id), sid);
      if (replOrder) {
        const cleanedTags = String(replOrder.tags || '')
          .split(',')
          .map(t => t.trim())
          .filter(t => t && t.toLowerCase() !== 'replacement')
          .join(', ');
        db.prepare('UPDATE orders SET tags = ? WHERE id = ?').run(cleanedTags, replOrder.id);
        if (replOrder.shopify_order_id && store.access_token) {
          await removeShopifyTag(store, replOrder.shopify_order_id, 'replacement').catch(() => {});
        }
        replacementTagCleared = true;
      }
    }

    res.json({
      success: !restockFailed,
      restockFailed,
      error: restockFailed ? shopifyResult.summary : undefined,
      order_id: order.id,
      ref_number: order.ref_number,
      shopifyStatus: shopifyResult.summary,
      shopifyDetails: shopifyResult.details,
      restockedUnits: shopifyResult.restockedCount,
      replacementTagCleared
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/finance/returns/clear-replacement-tag
// Standalone 1-click helper to strip 'replacement' tag from an order in ERP & Shopify
router.post('/returns/clear-replacement-tag', authenticateToken, async (req, res) => {
  const { store_id, order_id } = req.body;
  if (!store_id || !order_id) return res.status(400).json({ error: 'store_id and order_id required' });

  const sid = Number(store_id);
  try {
    const store = db.prepare('SELECT * FROM stores WHERE id = ?').get(sid);
    const order = db.prepare('SELECT id, ref_number, shopify_order_id, tags FROM orders WHERE id = ? AND store_id = ?').get(Number(order_id), sid);
    if (!order) return res.status(404).json({ error: 'Order not found' });

    const cleanedTags = String(order.tags || '')
      .split(',')
      .map(t => t.trim())
      .filter(t => t && t.toLowerCase() !== 'replacement')
      .join(', ');

    db.prepare('UPDATE orders SET tags = ? WHERE id = ?').run(cleanedTags, order.id);

    let shopifySynced = false;
    if (store?.access_token && order.shopify_order_id) {
      shopifySynced = await removeShopifyTag(store, order.shopify_order_id, 'replacement');
    }

    res.json({ success: true, ref_number: order.ref_number, tags: cleanedTags, shopifySynced });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/finance/returns/refund-shipping-only
// Zero out remaining shipping/delivery charges (e.g. Rs 299) on an already-restocked order
router.post('/returns/refund-shipping-only', authenticateToken, async (req, res) => {
  const { store_id, order_id } = req.body;
  if (!store_id || !order_id) return res.status(400).json({ error: 'store_id and order_id required' });

  const sid = Number(store_id);
  try {
    const store = db.prepare('SELECT * FROM stores WHERE id = ?').get(sid);
    if (!store) return res.status(404).json({ error: 'Store not found' });

    const order = db.prepare('SELECT * FROM orders WHERE id = ? AND store_id = ?').get(Number(order_id), sid);
    if (!order) return res.status(404).json({ error: 'Order not found' });

    let shopifyResult = { success: true, summary: '⏭️ Local update only (no Shopify Order ID)' };
    if (store.access_token && order.shopify_order_id) {
      shopifyResult = await refundShippingOnly(store, order.shopify_order_id);
      if (!shopifyResult.success) {
        return res.status(400).json({ success: false, error: shopifyResult.summary });
      }
      try {
        const { syncSingleShopifyOrder } = require('../../engines/shopify');
        await syncSingleShopifyOrder(store, order.shopify_order_id);
      } catch (_) {}
    }

    const todayStr = new Date().toISOString().split('T')[0];
    db.prepare("UPDATE orders SET cs_notes = COALESCE(cs_notes, '') || ? WHERE id = ?")
      .run(`\n[Delivery Charges Zeroed ${todayStr}]`, order.id);

    const refreshed = db.prepare('SELECT price FROM orders WHERE id = ?').get(order.id);
    res.json({
      success: true,
      ref_number: order.ref_number,
      newPrice: refreshed?.price ?? 0,
      shopifyStatus: shopifyResult.summary
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/finance/apply-bulk-product-costs
router.post('/apply-bulk-product-costs', async (req, res) => {
  const { store_id, mappings } = req.body;
  if (!store_id || !mappings) return res.status(400).json({ error: 'store_id and mappings required' });

  try {
    db.transaction(() => {
      for (const [pName, pCost] of Object.entries(mappings)) {
        db.prepare(`
          INSERT INTO product_master_costs (store_id, parent_title, variant_title, unit_cost, landed_cost, updated_at)
          VALUES (?, ?, '', ?, ?, datetime('now'))
          ON CONFLICT(store_id, parent_title, variant_title) DO UPDATE SET
            unit_cost = excluded.unit_cost,
            landed_cost = excluded.landed_cost,
            updated_at = datetime('now')
        `).run(Number(store_id), pName, pCost, pCost);
      }
    })();

    // Propagate cost updates using our robust helper function
    const healedCount = healCostsForStore(store_id);
    res.json({ success: true, count: healedCount });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/finance/master-costs?store_id=1
router.get('/master-costs', (req, res) => {
  const { store_id } = req.query;
  if (!store_id) return res.status(400).json({ error: 'store_id required' });
  try {
    const sid = Number(store_id);
    const costs = db.prepare('SELECT * FROM product_master_costs WHERE store_id = ? ORDER BY parent_title ASC, variant_title ASC').all(sid);

    // Single lightweight query to attach live FIFO PO batches + open PO Incoming qty per SKU (zero N+1)
    const batchMap = new Map();
    const poIncomingMap = new Map();
    try {
      const openBatches = db.prepare(`
        SELECT i.product_cost_id, i.remaining_qty,
               COALESCE(NULLIF(i.landed_unit_cost, 0), i.unit_cost, 0) AS batch_unit_cost,
               po.id AS po_id, po.po_number, po.received_date, po.order_date, po.is_baseline
        FROM purchase_order_items i
        JOIN purchase_orders po ON po.id = i.po_id
        WHERE i.store_id = ?
          AND COALESCE(i.remaining_qty, 0) > 0
          AND po.status != 'cancelled'
        ORDER BY COALESCE(po.received_date, po.order_date) ASC, po.id ASC, i.id ASC
      `).all(sid);

      for (const b of openBatches) {
        if (!b.product_cost_id) continue;
        let list = batchMap.get(b.product_cost_id);
        if (!list) {
          list = [];
          batchMap.set(b.product_cost_id, list);
        }
        list.push({
          po_id: b.po_id,
          po_number: b.po_number,
          remaining_qty: Number(b.remaining_qty) || 0,
          batch_unit_cost: Number(b.batch_unit_cost) || 0,
          received_date: b.received_date || b.order_date || '',
          is_baseline: Boolean(b.is_baseline),
        });
      }

      const incomingRows = db.prepare(`
        SELECT i.product_cost_id, SUM(MAX(0, COALESCE(i.ordered_qty, 0) - COALESCE(i.received_qty, 0))) AS pending_qty
        FROM purchase_order_items i
        JOIN purchase_orders po ON po.id = i.po_id
        WHERE i.store_id = ? AND po.status IN ('ordered', 'partial') AND i.product_cost_id IS NOT NULL
        GROUP BY i.product_cost_id
      `).all(sid);
      for (const r of incomingRows) {
        if (r.product_cost_id) poIncomingMap.set(r.product_cost_id, Number(r.pending_qty) || 0);
      }
    } catch (_) {
      // Safe fallback if purchase_orders tables not yet initialized
    }

    const enriched = costs.map((c) => {
      const batches = batchMap.get(c.id) || [];
      const active = batches[0] || null;
      const fifoRemainingQty = batches.reduce((s, b) => s + b.remaining_qty, 0);
      const avail = Number(c.inventory_qty) || 0;
      const committed = Number(c.committed_qty) || 0;
      const onHand = (c.on_hand_qty !== null && c.on_hand_qty !== undefined) ? Number(c.on_hand_qty) : (avail + committed);
      const shopifyIncoming = Number(c.incoming_qty) || 0;
      const poIncoming = poIncomingMap.get(c.id) || 0;
      return {
        ...c,
        committed_qty: committed,
        on_hand_qty: onHand,
        incoming_qty: Math.max(shopifyIncoming, poIncoming),
        po_incoming_qty: poIncoming,
        active_po_id: active ? active.po_id : null,
        active_po_number: active ? active.po_number : null,
        active_po_is_baseline: active ? active.is_baseline : false,
        fifo_unit_cost: active ? active.batch_unit_cost : 0,
        fifo_remaining_qty: fifoRemainingQty,
        fifo_batch_count: batches.length,
        fifo_batches: batches.slice(0, 5),
      };
    });

    res.json(enriched);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Helper to propagate cost changes from product_master_costs to orders matching by SKU/ID or Name (with appended variant handling)
function healCostsForStore(storeId) {
  const catalog = db.prepare('SELECT id, shopify_variant_id, sku, parent_title, variant_title, landed_cost, packaging_cost, shopify_cost FROM product_master_costs WHERE store_id = ?').all(Number(storeId));
  const aliases = db.prepare('SELECT * FROM product_aliases WHERE store_id = ?').all(Number(storeId));
  const orders = db.prepare('SELECT id, cost, line_items, product_titles, delivery_status FROM orders WHERE store_id = ? AND (cost = 0 OR cost IS NULL OR cost_locked = 0) AND items_count > 0').all(Number(storeId));
  let healedCount = 0;

  const updateStmt = db.prepare('UPDATE orders SET cost = ?, packaging_cost = ?, cost_locked = (CASE WHEN delivery_status IN (\'Delivered\', \'Return Received\') THEN 1 ELSE 0 END) WHERE id = ?');
  
  db.transaction(() => {
    for (const order of orders) {
      let totalLanded = 0;
      let totalPackaging = 0;
      let hasMissingCostItem = false;

      let parsedItems = [];
      try {
        if (order.line_items) parsedItems = JSON.parse(order.line_items);
      } catch (e) {}

      if (parsedItems.length > 0) {
        for (const item of parsedItems) {
          const qty = item.quantity || 0;
          if (qty === 0) continue;

          let matchRow = null;
          const vId = item.variant_id ? String(item.variant_id) : '';
          const numericVariantId = vId.includes('/') ? vId.split('/').pop() : vId;
          const gidVariantId = numericVariantId ? `gid://shopify/ProductVariant/${numericVariantId}` : '';
          const sku = item.sku ? String(item.sku).trim() : '';
          const pName = item.title ? String(item.title).trim() : '';
          const vName = item.variant_title ? String(item.variant_title).trim() : '';

          // STRICT MATCHING: 1. SKU -> 2. Shopify Variant ID -> 3. Explicit Admin Alias (zero title guessing, zero cost estimation)
          if (sku) {
            const skuMatches = catalog.filter(c => c.sku && String(c.sku).trim().toLowerCase() === sku.toLowerCase());
            if (skuMatches.length > 0) {
              skuMatches.sort((a, b) => ((b.landed_cost > 0 ? 1 : 0) - (a.landed_cost > 0 ? 1 : 0)));
              matchRow = skuMatches[0];
            }
          }

          if (!matchRow && numericVariantId) {
            matchRow = catalog.find(c => 
              c.shopify_variant_id && 
              (String(c.shopify_variant_id).includes(numericVariantId) || String(c.shopify_variant_id) === gidVariantId)
            );
          }

          // Explicit Admin Alias (Ghost title strictly mapped to a Master SKU / Variant ID)
          if (!matchRow && pName) {
            const alias = aliases.find(a => 
              a.alias_title.toLowerCase().trim() === pName.toLowerCase().trim() &&
              (!a.alias_variant || a.alias_variant.toLowerCase().trim() === vName.toLowerCase().trim())
            ) || aliases.find(a => 
              vName && a.alias_title.toLowerCase().trim() === `${pName} - ${vName}`.toLowerCase().trim()
            ) || aliases.find(a =>
              a.alias_title.toLowerCase().trim() === pName.toLowerCase().trim()
            );

            if (alias) {
              if (alias.target_master_cost_id) {
                matchRow = catalog.find(c => c.id === alias.target_master_cost_id);
              }
              if (!matchRow && alias.target_sku) {
                matchRow = catalog.find(c => c.sku && c.sku.toLowerCase().trim() === alias.target_sku.toLowerCase().trim());
              }
              if (!matchRow && alias.target_variant_id) {
                matchRow = catalog.find(c => c.shopify_variant_id && String(c.shopify_variant_id).includes(String(alias.target_variant_id)));
              }
            }
          }

          // STRICT VERIFIED COST ONLY: Never fall back to unverified shopify_cost or estimations
          if (matchRow && (matchRow.landed_cost || 0) > 0) {
            totalLanded += matchRow.landed_cost * qty;
            totalPackaging += (matchRow.packaging_cost || 0) * qty;
          } else {
            hasMissingCostItem = true;
          }
        }
      } else if (order.product_titles) {
        const regex = /(.*?)\s\(x(\d+)\)(?:,\s|$)/g;
        let match;
        let titlesCount = 0;
        while ((match = regex.exec(order.product_titles)) !== null) {
          titlesCount++;
          const fullName = match[1].trim();
          const qty = parseInt(match[2]) || 0;
          
          const parts = fullName.split(' - ');
          const pName = parts[0].trim();
          const vName = parts.length > 1 ? parts[1].trim() : '';
          
          // Legacy product_titles-only order: ONLY allow explicit Admin Alias -> Master SKU/Variant ID (zero loose title guessing)
          let matchRow = null;
          if (pName) {
            const alias = aliases.find(a => 
              a.alias_title.toLowerCase().trim() === pName.toLowerCase().trim() &&
              (!a.alias_variant || a.alias_variant.toLowerCase().trim() === vName.toLowerCase().trim())
            ) || aliases.find(a => 
              vName && a.alias_title.toLowerCase().trim() === `${pName} - ${vName}`.toLowerCase().trim()
            ) || aliases.find(a =>
              a.alias_title.toLowerCase().trim() === pName.toLowerCase().trim()
            );

            if (alias) {
              if (alias.target_master_cost_id) {
                matchRow = catalog.find(c => c.id === alias.target_master_cost_id);
              }
              if (!matchRow && alias.target_sku) {
                matchRow = catalog.find(c => c.sku && c.sku.toLowerCase().trim() === alias.target_sku.toLowerCase().trim());
              }
              if (!matchRow && alias.target_variant_id) {
                matchRow = catalog.find(c => c.shopify_variant_id && String(c.shopify_variant_id).includes(String(alias.target_variant_id)));
              }
            }
          }
          
          if (matchRow && (matchRow.landed_cost || 0) > 0) {
            totalLanded += matchRow.landed_cost * qty;
            totalPackaging += (matchRow.packaging_cost || 0) * qty;
          } else {
            hasMissingCostItem = true;
          }
        }
        if (titlesCount === 0) {
          hasMissingCostItem = true;
        }
      } else {
        hasMissingCostItem = true;
      }

      const currentCost = order.cost || 0;
      const finalCost = hasMissingCostItem ? 0 : totalLanded;
      const finalPackaging = hasMissingCostItem ? 0 : totalPackaging;

      if (finalCost !== currentCost || (finalCost === 0 && currentCost > 0)) {
        updateStmt.run(finalCost, finalPackaging, order.id);
        healedCount++;
      }
    }
  })();
  return healedCount;
}

// POST /api/finance/master-costs
router.post('/master-costs', (req, res) => {
  const { store_id, parent_title, variant_title, unit_cost, packaging_cost, packaging_only } = req.body;
  if (!store_id || !parent_title) return res.status(400).json({ error: 'store_id and parent_title required' });

  try {
    const sid = Number(store_id);
    const pkgCost = parseFloat(packaging_cost) || 0;
    const existing = db.prepare('SELECT id, unit_cost, packaging_cost, shopify_cost, shopify_variant_id FROM product_master_costs WHERE store_id = ? AND parent_title = ? AND variant_title = ?').get(sid, parent_title, variant_title || '');

    // Half-locked packaging-only update: preserve PO/FIFO-driven unit_cost strictly
    if (packaging_only && existing) {
      const preservedUnit = parseFloat(existing.unit_cost) || 0;
      const landed = preservedUnit + pkgCost;
      db.prepare(`
        UPDATE product_master_costs
        SET packaging_cost = ?, landed_cost = ?, updated_at = datetime('now')
        WHERE id = ?
      `).run(pkgCost, landed, existing.id);
      healCostsForStore(sid);
      return res.json({ success: true, unit_cost: preservedUnit, packaging_cost: pkgCost, landed_cost: landed });
    }

    const finalUnitCost = parseFloat(unit_cost) || 0;
    const landed_cost = finalUnitCost + pkgCost;
    db.prepare(`
      INSERT INTO product_master_costs (store_id, parent_title, variant_title, unit_cost, packaging_cost, landed_cost, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
      ON CONFLICT(store_id, parent_title, variant_title) DO UPDATE SET
        unit_cost = excluded.unit_cost,
        packaging_cost = excluded.packaging_cost,
        landed_cost = excluded.landed_cost,
        updated_at = datetime('now')
    `).run(sid, parent_title, variant_title || '', finalUnitCost, pkgCost, landed_cost);
    // Log cost change
    try {
      db.prepare(`INSERT INTO cost_change_log (store_id, parent_title, variant_title, shopify_variant_id, old_cost, new_cost, changed_by) VALUES (?,?,?,?,?,?,'manual')`)
        .run(sid, parent_title, variant_title || '', existing?.shopify_variant_id || null, existing?.unit_cost ?? null, finalUnitCost);
    } catch (_) {}

    // Auto-heal orders on master cost updates
    healCostsForStore(sid);

    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/finance/auto-heal-all
router.post('/auto-heal-all', (req, res) => {
  const { store_id } = req.body;
  if (!store_id) return res.status(400).json({ error: 'store_id required' });

  try {
    const healedCount = healCostsForStore(store_id);
    res.json({ success: true, count: healedCount });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/finance/sync-shopify-costs
router.post('/sync-shopify-costs', async (req, res) => {
  const { store_id } = req.body;
  if (!store_id) return res.status(400).json({ error: 'store_id required' });

  try {
    const { syncFullCatalog } = require('../../services/costSyncService');
    const result = await syncFullCatalog(store_id);
    if (!result.success) {
      return res.status(result.error?.includes('not found') ? 404 : 400).json({ error: result.error });
    }

    if (result.count === 0) {
      return res.json({ 
        success: true, 
        count: 0,
        warning: 'Shopify returned 0 variants. This usually means: (1) no products exist in this Shopify store, (2) the access token is missing read_products or read_inventory scopes, or (3) all products are archived/deleted.'
      });
    }

    res.json({ success: true, count: result.count });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/finance/diagnose-shopify-sync?store_id=1
// Full diagnostic: tests Shopify connection, checks scopes, returns sample data
router.get('/diagnose-shopify-sync', async (req, res) => {
  const { store_id } = req.query;
  if (!store_id) return res.status(400).json({ error: 'store_id required' });

  const report = { steps: [], passed: true };

  try {
    // Step 1: Check store exists
    const store = db.prepare('SELECT id, shop_domain, access_token FROM stores WHERE id = ?').get(Number(store_id));
    if (!store) {
      report.steps.push({ step: 'Store Lookup', status: '❌ FAIL', detail: `No store found with id=${store_id}` });
      report.passed = false;
      return res.json(report);
    }
    report.steps.push({ step: 'Store Lookup', status: '✅ OK', detail: `Found: ${store.shop_domain}` });

    // Step 2: Check access token exists
    if (!store.access_token) {
      report.steps.push({ step: 'Access Token', status: '❌ FAIL', detail: 'No access_token configured. Re-install the Shopify app.' });
      report.passed = false;
      return res.json(report);
    }
    report.steps.push({ step: 'Access Token', status: '✅ OK', detail: `Token present (${store.access_token.substring(0, 6)}...)` });

    // Step 3: Test basic REST connectivity (shop.json)
    const shopRes = await fetch(`https://${store.shop_domain}/admin/api/2025-10/shop.json`, {
      headers: { 'X-Shopify-Access-Token': store.access_token }
    });
    if (!shopRes.ok) {
      const errText = await shopRes.text();
      report.steps.push({ step: 'REST Connectivity', status: `❌ FAIL (HTTP ${shopRes.status})`, detail: errText.substring(0, 200) });
      report.passed = false;
      return res.json(report);
    }
    const shopData = await shopRes.json();
    report.steps.push({ step: 'REST Connectivity', status: '✅ OK', detail: `Shop: ${shopData.shop?.name} (${shopData.shop?.email})` });

    // Step 4: Test GraphQL with a tiny product query
    const gqlRes = await fetch(`https://${store.shop_domain}/admin/api/2025-10/graphql.json`, {
      method: 'POST',
      headers: { 'X-Shopify-Access-Token': store.access_token, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query: `{ productVariants(first: 5) { edges { node { id title price product { title } inventoryItem { unitCost { amount } } } } } }`
      })
    });

    const gqlJson = await gqlRes.json();

    if (!gqlRes.ok) {
      report.steps.push({ step: 'GraphQL Access', status: `❌ FAIL (HTTP ${gqlRes.status})`, detail: JSON.stringify(gqlJson).substring(0, 300) });
      report.passed = false;
      return res.json(report);
    }
    if (gqlJson.errors) {
      report.steps.push({ step: 'GraphQL Access', status: '❌ FAIL (GraphQL Errors)', detail: JSON.stringify(gqlJson.errors).substring(0, 300) });
      report.passed = false;
      return res.json(report);
    }

    const sampleVariants = gqlJson.data?.productVariants?.edges || [];
    report.steps.push({ 
      step: 'GraphQL Access', 
      status: '✅ OK', 
      detail: `GraphQL working. Sample variants found: ${sampleVariants.length}`,
      sample: sampleVariants.map(e => ({
        product: e.node.product?.title,
        variant: e.node.title,
        price: e.node.price,
        shopify_cost: e.node.inventoryItem?.unitCost?.amount || 'null (not set in Shopify)'
      }))
    });

    if (sampleVariants.length === 0) {
      report.steps.push({ step: 'Product Count', status: '⚠️ WARNING', detail: 'GraphQL returned 0 variants. This store may have no active products in Shopify, or all products are archived.' });
      report.passed = false;
    } else {
      // Step 5: Check current DB state
      const dbCount = db.prepare('SELECT COUNT(*) as cnt FROM product_master_costs WHERE store_id = ?').get(Number(store_id));
      report.steps.push({ step: 'DB Registry State', status: '✅ OK', detail: `${dbCount.cnt} variants currently saved for this store` });
    }

    return res.json(report);
  } catch (err) {
    report.steps.push({ step: 'Fatal Error', status: '❌ EXCEPTION', detail: err.message });
    report.passed = false;
    return res.json(report);
  }
});


// POST /api/finance/accept-shopify-cost

router.post('/accept-shopify-cost', (req, res) => {
  const { store_id, parent_title, variant_title } = req.body;
  if (!store_id || !parent_title) return res.status(400).json({ error: 'store_id and parent_title required' });

  try {
    const existing = db.prepare('SELECT unit_cost, shopify_cost, shopify_variant_id FROM product_master_costs WHERE store_id = ? AND parent_title = ? AND variant_title = ?').get(Number(store_id), parent_title, variant_title || '');
    db.prepare(`
      UPDATE product_master_costs 
      SET previous_unit_cost = unit_cost,
          unit_cost = shopify_cost, 
          landed_cost = shopify_cost + packaging_cost,
          updated_at = datetime('now')
      WHERE store_id = ? AND parent_title = ? AND variant_title = ?
    `).run(Number(store_id), parent_title, variant_title || '');
    // Log cost change
    try {
      db.prepare(`INSERT INTO cost_change_log (store_id, parent_title, variant_title, shopify_variant_id, old_cost, new_cost, old_shopify_cost, new_shopify_cost, changed_by) VALUES (?,?,?,?,?,?,?,?,'bulk_accept')`)
        .run(Number(store_id), parent_title, variant_title || '', existing?.shopify_variant_id || null, existing?.unit_cost ?? null, existing?.shopify_cost ?? null, existing?.shopify_cost ?? null, existing?.shopify_cost ?? null);
    } catch (_) {}
    
    // Auto-heal orders matching these variants
    healCostsForStore(store_id);

    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/finance/bulk-sync-parent-costs
router.post('/bulk-sync-parent-costs', (req, res) => {
  const { store_id, parent_title, unit_cost, packaging_cost, packaging_only } = req.body;
  if (!store_id || !parent_title) return res.status(400).json({ error: 'store_id and parent_title required' });

  try {
    const pkgCost = parseFloat(packaging_cost) || 0;
    if (packaging_only) {
      db.prepare(`
        UPDATE product_master_costs 
        SET packaging_cost = ?, landed_cost = COALESCE(unit_cost, 0) + ?, updated_at = datetime('now')
        WHERE store_id = ? AND parent_title = ?
      `).run(pkgCost, pkgCost, Number(store_id), parent_title);
    } else {
      const landed_cost = (parseFloat(unit_cost) || 0) + pkgCost;
      db.prepare(`
        UPDATE product_master_costs 
        SET unit_cost = ?, packaging_cost = ?, landed_cost = ?, updated_at = datetime('now')
        WHERE store_id = ? AND parent_title = ?
      `).run(unit_cost || 0, pkgCost, landed_cost, Number(store_id), parent_title);
    }

    // Auto-heal orders matching this parent title
    healCostsForStore(store_id);

    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/finance/bulk-accept-shopify-costs
router.post('/bulk-accept-shopify-costs', (req, res) => {
  try {
    const { store_id, parent_title } = req.body;
    if (!store_id || !parent_title) return res.status(400).json({ error: "Missing required fields" });

    // Capture before-state for logging
    const variants = db.prepare('SELECT parent_title, variant_title, shopify_variant_id, unit_cost, shopify_cost FROM product_master_costs WHERE store_id = ? AND parent_title = ? AND shopify_cost > 0').all(Number(store_id), parent_title);

    const result = db.prepare(`
      UPDATE product_master_costs 
      SET previous_unit_cost = unit_cost,
          unit_cost = shopify_cost,
          landed_cost = shopify_cost + packaging_cost,
          updated_at = datetime('now')
      WHERE store_id = ? AND parent_title = ? AND shopify_cost > 0
    `).run(Number(store_id), parent_title);

    // Log each variant's cost change
    try {
      for (const v of variants) {
        db.prepare(`INSERT INTO cost_change_log (store_id, parent_title, variant_title, shopify_variant_id, old_cost, new_cost, old_shopify_cost, new_shopify_cost, changed_by) VALUES (?,?,?,?,?,?,?,?,'bulk_accept')`)
          .run(Number(store_id), v.parent_title, v.variant_title || '', v.shopify_variant_id || null, v.unit_cost ?? null, v.shopify_cost ?? null, v.shopify_cost ?? null, v.shopify_cost ?? null);
      }
    } catch (_) {}

    // Auto-heal orders matching these parent variants
    healCostsForStore(store_id);

    res.json({ success: true, message: `Accepted costs for ${result.changes} variants` });
  } catch (error) {
    console.error("Bulk Accept Error:", error);
    res.status(500).json({ error: error.message });
  }
});

// POST /api/finance/revert-cost
router.post('/revert-cost', (req, res) => {
  const { store_id, parent_title, variant_title } = req.body;
  if (!store_id || !parent_title) return res.status(400).json({ error: 'store_id and parent_title required' });

  try {
    db.prepare(`
      UPDATE product_master_costs 
      SET unit_cost = previous_unit_cost,
          landed_cost = previous_unit_cost + packaging_cost,
          updated_at = datetime('now')
      WHERE store_id = ? AND parent_title = ? AND variant_title = ?
    `).run(Number(store_id), parent_title, variant_title || '');

    // Auto-heal orders matching these variants
    healCostsForStore(store_id);

    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/finance/bulk-revert-cost
router.post('/bulk-revert-cost', (req, res) => {
  const { store_id, parent_title } = req.body;
  if (!store_id || !parent_title) return res.status(400).json({ error: 'store_id and parent_title required' });

  try {
    const result = db.prepare(`
      UPDATE product_master_costs 
      SET unit_cost = previous_unit_cost,
          landed_cost = previous_unit_cost + packaging_cost,
          updated_at = datetime('now')
      WHERE store_id = ? AND parent_title = ? AND previous_unit_cost > 0
    `).run(Number(store_id), parent_title);

    // Auto-heal orders matching these parent variants
    healCostsForStore(store_id);

    res.json({ success: true, count: result.changes });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/finance/delete-master-cost
router.post('/delete-master-cost', (req, res) => {
  const { store_id, parent_title } = req.body;
  if (!store_id || !parent_title) return res.status(400).json({ error: 'store_id and parent_title required' });

  try {
    const result = db.prepare('DELETE FROM product_master_costs WHERE store_id = ? AND parent_title = ?')
      .run(Number(store_id), parent_title);
    res.json({ success: true, count: result.changes });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/finance/delete-master-variant
router.post('/delete-master-variant', (req, res) => {
  const { store_id, parent_title, variant_title } = req.body;
  if (!store_id || !parent_title) return res.status(400).json({ error: 'store_id and parent_title required' });

  try {
    const result = db.prepare('DELETE FROM product_master_costs WHERE store_id = ? AND parent_title = ? AND variant_title = ?')
      .run(Number(store_id), parent_title, variant_title || '');
    res.json({ success: true, count: result.changes });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/finance/bulk-delete-master-variants
router.post('/bulk-delete-master-variants', (req, res) => {
  const { store_id, ids } = req.body;
  if (!store_id || !Array.isArray(ids) || ids.length === 0) return res.status(400).json({ error: 'store_id and ids array required' });

  try {
    const placeholders = ids.map(() => '?').join(',');
    const result = db.prepare(`DELETE FROM product_master_costs WHERE store_id = ? AND id IN (${placeholders})`)
      .run(Number(store_id), ...ids);
    res.json({ success: true, count: result.changes });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/finance/bulk-sync-variants-costs
router.post('/bulk-sync-variants-costs', (req, res) => {
  const { store_id, ids, unit_cost, packaging_cost, packaging_only } = req.body;
  if (!store_id || !Array.isArray(ids) || ids.length === 0) return res.status(400).json({ error: 'store_id and ids array required' });

  try {
    const pkgCost = Number(packaging_cost || 0);
    const placeholders = ids.map(() => '?').join(',');
    let result;
    if (packaging_only) {
      result = db.prepare(`
        UPDATE product_master_costs 
        SET packaging_cost = ?,
            landed_cost = COALESCE(unit_cost, 0) + ?,
            updated_at = datetime('now')
        WHERE store_id = ? AND id IN (${placeholders})
      `).run(pkgCost, pkgCost, Number(store_id), ...ids);
    } else {
      const landed = Number(unit_cost || 0) + pkgCost;
      result = db.prepare(`
        UPDATE product_master_costs 
        SET unit_cost = ?,
            packaging_cost = ?,
            landed_cost = ?,
            updated_at = datetime('now')
        WHERE store_id = ? AND id IN (${placeholders})
      `).run(Number(unit_cost || 0), pkgCost, landed, Number(store_id), ...ids);
    }
    healCostsForStore(store_id);
    res.json({ success: true, count: result.changes });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// GET /api/finance/prevention-audit
router.get('/prevention-audit', asyncHandler(async (req, res) => {
  const { store_id } = req.query;
  if (!store_id) return res.status(400).json({ error: 'store_id required' });
  const result = await FinanceAggregator.getPreventionAudit(store_id);
  res.json(result);
}));

// POST /api/finance/heal-order-cost
router.post('/heal-order-cost', (req, res) => {
  const { store_id, shopify_order_id } = req.body;
  if (!store_id || !shopify_order_id) {
    return res.status(400).json({ error: 'store_id and shopify_order_id required' });
  }

  try {
    const order = db.prepare('SELECT id, line_items, delivery_status FROM orders WHERE store_id = ? AND shopify_order_id = ?').get(Number(store_id), String(shopify_order_id));
    if (!order) return res.status(404).json({ error: 'Order not found' });

    // Fetch catalog registry for matching
    const catalog = db.prepare('SELECT shopify_variant_id, sku, parent_title, variant_title, landed_cost, packaging_cost FROM product_master_costs WHERE store_id = ?').all(Number(store_id));

    let parsedItems = [];
    try {
      if (order.line_items) parsedItems = JSON.parse(order.line_items);
    } catch (e) {}

    let totalLanded = 0;
    let totalPackaging = 0;
    let hasMissingCostItem = false;

    if (parsedItems.length > 0) {
      for (const item of parsedItems) {
        const qty = item.quantity || 0;
        if (qty === 0) continue;

        let matchRow = null;
        const vId = item.variant_id ? String(item.variant_id) : '';
        const numericVariantId = vId.includes('/') ? vId.split('/').pop() : vId;
        const gidVariantId = numericVariantId ? `gid://shopify/ProductVariant/${numericVariantId}` : '';
        const sku = item.sku ? String(item.sku).trim() : '';
        const pName = item.title ? String(item.title).trim() : '';
        const vName = item.variant_title ? String(item.variant_title).trim() : '';

        // 1. Variant ID match (prioritized)
        if (numericVariantId) {
          matchRow = catalog.find(c => 
            c.shopify_variant_id && 
            (String(c.shopify_variant_id).includes(numericVariantId) || String(c.shopify_variant_id) === gidVariantId)
          );
        }

        // 2. SKU match
        if (!matchRow && sku) {
          const skuMatches = catalog.filter(c => c.sku && String(c.sku).trim().toLowerCase() === sku.toLowerCase());
          if (skuMatches.length > 0) {
            skuMatches.sort((a, b) => {
              const aCost = a.landed_cost || a.shopify_cost || 0;
              const bCost = b.landed_cost || b.shopify_cost || 0;
              if (aCost > 0 && bCost === 0) return -1;
              if (bCost > 0 && aCost === 0) return 1;
              const aStatus = a.status || 'active';
              const bStatus = b.status || 'active';
              if (aStatus === 'active' && bStatus !== 'active') return -1;
              if (bStatus === 'active' && aStatus !== 'active') return 1;
              return 0;
            });
            matchRow = skuMatches[0];
          }
        }

        // 3. Parent + Variant Name match
        if (!matchRow && pName) {
          matchRow = catalog.find(c => 
            c.parent_title && c.parent_title.toLowerCase() === pName.toLowerCase() && 
            (vName ? (c.variant_title && c.variant_title.toLowerCase() === vName.toLowerCase()) : true)
          );
        }

        if (matchRow) {
          const landed = matchRow.landed_cost || 0;
          const pkg = matchRow.packaging_cost || 0;
          totalLanded += (landed * qty);
          totalPackaging += (pkg * qty);
        } else {
          hasMissingCostItem = true;
        }
      }
    }

    if (hasMissingCostItem) {
      return res.status(400).json({ error: 'Cannot heal order cost because some line items do not have matching costing registry entries.' });
    }

    // Forcefully update the order cost and set cost_locked to 1
    db.prepare('UPDATE orders SET cost = ?, packaging_cost = ?, cost_locked = 1 WHERE id = ?')
      .run(totalLanded, totalPackaging, order.id);

    res.json({ success: true, landed_cost: totalLanded, packaging_cost: totalPackaging });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// GET /api/finance/marketing-metrics
router.get('/marketing-metrics', (req, res) => {
  const { store_id, days = 30 } = req.query;
  if (!store_id) return res.status(400).json({ error: 'store_id required' });

  try {
    const metrics = db.prepare(`
      SELECT * FROM daily_metrics 
      WHERE store_id = ? 
      AND date_string >= date('now', '-' || ? || ' days')
      ORDER BY date_string DESC
    `).all(Number(store_id), Number(days));
    res.json(metrics);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// POST /api/finance/marketing-metrics
router.post('/marketing-metrics', (req, res) => {
  const { store_id, date, meta_spend, google_spend, tiktok_spend } = req.body;
  if (!store_id || !date) return res.status(400).json({ error: 'store_id and date required' });

  try {
    const total = (parseFloat(meta_spend) || 0) + (parseFloat(google_spend) || 0) + (parseFloat(tiktok_spend) || 0);
    db.prepare(`
      INSERT INTO daily_metrics (store_id, date_string, marketing_spend, tiktok_marketing)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(store_id, date_string) DO UPDATE SET
        marketing_spend = excluded.marketing_spend,
        tiktok_marketing = excluded.tiktok_marketing
    `).run(Number(store_id), date, total, parseFloat(tiktok_spend) || 0);
    
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// GET /api/finance/courier-credentials
router.get('/courier-credentials', (req, res) => {
  const { store_id } = req.query;
  if (!store_id) return res.status(400).json({ error: 'store_id required' });

  try {
    const store = db.prepare('SELECT postex_token, leopards_token, tcs_token FROM stores WHERE id = ?').get(Number(store_id));
    if (!store) return res.status(404).json({ error: 'Store not found' });

    const mask = (token) => {
      if (!token) return '';
      if (token.length <= 8) return '****' + token.slice(-2);
      return token.slice(0, 4) + '********************' + token.slice(-4);
    };

    res.json({
      postex: { isSet: !!store.postex_token, masked: mask(store.postex_token) },
      leopards: { isSet: !!store.leopards_token, masked: mask(store.leopards_token) },
      tcs: { isSet: !!store.tcs_token, masked: mask(store.tcs_token) }
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// POST /api/finance/courier-credentials
router.post('/courier-credentials', (req, res) => {
  const { store_id, courier, token } = req.body;
  if (!store_id || !courier) return res.status(400).json({ error: 'store_id and courier required' });

  try {
    let col = '';
    if (courier === 'PostEx') col = 'postex_token';
    else if (courier === 'Leopards') col = 'leopards_token';
    else if (courier === 'TCS') col = 'tcs_token';
    else return res.status(400).json({ error: 'Invalid courier' });

    if (token && token.includes('****')) {
      return res.json({ success: true, message: 'Token unchanged' });
    }

    db.prepare(`UPDATE stores SET ${col} = ? WHERE id = ?`).run(token || null, Number(store_id));
    res.json({ success: true, message: `${courier} credentials updated successfully` });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// GET /api/finance/order-amount-lookup?ref=TR33520&store_id=1
router.get('/order-amount-lookup', async (req, res) => {
  const { ref, store_id } = req.query;
  if (!ref || !store_id) return res.status(400).json({ error: 'ref and store_id required' });
  try {
    const database = db.db || db;
    const cleanRef = String(ref).replace(/^#/, '');
    const order = database.prepare('SELECT price, paid_amount FROM orders WHERE (ref_number = ? OR tracking_number = ? OR id = ?) AND store_id = ?').get(cleanRef, cleanRef, parseInt(cleanRef, 10) || 0, Number(store_id));
    if (order && (order.price || order.paid_amount)) {
      return res.json({ success: true, price: order.price || order.paid_amount || 0 });
    }
    res.status(404).json({ error: 'Order not found' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * ⚡ Dual-Sync Settlement Endpoint
 * 1. Updates ERP database: payment_status = 'paid', delivery_status = 'Delivered', appends CPR note.
 * 2. If mark_shopify_paid = true, calls Shopify API (captures/marks order paid on Shopify Admin).
 */
router.post('/settle-payout-discrepancy', async (req, res) => {
  const { order_id, tracking_number, store_id, cpr_reference, cpr_date, settled_amount, mark_shopify_paid = true } = req.body;
  if (!store_id || (!order_id && !tracking_number)) {
    return res.status(400).json({ error: 'store_id and order_id or tracking_number required' });
  }

  try {
    const database = db.db || db;
    // Lookup by numeric id first, then fallback to ref_number (e.g. TR33520), then tracking_number
    let order = null;
    if (order_id) {
      const numId = parseInt(order_id, 10);
      if (!isNaN(numId)) {
        order = database.prepare('SELECT * FROM orders WHERE id = ? AND store_id = ?').get(numId, store_id);
      }
      if (!order) {
        // Treat order_id as ref_number (e.g. "TR33520" or "#TR33520")
        const cleanRef = String(order_id).replace(/^#/, '');
        order = database.prepare('SELECT * FROM orders WHERE ref_number = ? AND store_id = ?').get(cleanRef, store_id);
      }
    }
    if (!order && tracking_number) {
      order = database.prepare('SELECT * FROM orders WHERE tracking_number = ? AND store_id = ?').get(tracking_number, store_id);
    }
    if (!order) {
      return res.status(404).json({ error: `Order not found for id/ref: ${order_id || ''} / tracking: ${tracking_number || ''}` });
    }

    const finalPaidAmount = parseFloat(settled_amount) || parseFloat(order.price) || 0;
    const cprNote = `[CPR Settle: ${cpr_reference || 'Manual Settlement'} | Date: ${cpr_date || new Date().toISOString().split('T')[0]} | Settled: Rs ${finalPaidAmount}]`;
    const hasNoteAlready = order.notes && cpr_reference && order.notes.includes(cpr_reference);
    const updatedNotes = hasNoteAlready ? order.notes : (order.notes ? `${order.notes} | ${cprNote}` : cprNote);

    database.prepare(`
      UPDATE orders 
      SET payment_status = 'paid',
          delivery_status = CASE WHEN LOWER(COALESCE(delivery_status, '')) IN ('delivered', 'return in transit', 'return received') THEN delivery_status ELSE 'Delivered' END,
          paid_amount = ?,
          payment_ref = COALESCE(NULLIF(?, ''), payment_ref),
          payment_date = COALESCE(NULLIF(?, ''), payment_date, date('now')),
          notes = ?,
          status_date = datetime('now')
      WHERE id = ?
    `).run(finalPaidAmount, cpr_reference || null, cpr_date || null, updatedNotes, order.id);

    let shopifyStatus = 'skipped';
    let shopifyError = null;

    // Dual-Sync Shopify: Try 'sale' first (works for unpaid/COD), fallback to 'capture'
    if (mark_shopify_paid) {
      try {
        const store = database.prepare('SELECT shop_domain, access_token FROM stores WHERE id = ?').get(store_id);
        if (store && store.shop_domain && store.access_token) {
          const fetch = typeof globalThis.fetch === 'function' ? globalThis.fetch : require('node-fetch');
          const cleanDomain = store.shop_domain.replace(/^https?:\/\//, '').replace(/\/$/, '');
          const txHeaders = { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': store.access_token };

          let targetShopifyId = order.shopify_order_id;
          // Fallback: If shopify_order_id is missing, search Shopify API by ref_number
          if (!targetShopifyId && order.ref_number) {
            const cleanRef = String(order.ref_number).replace(/^#/, '');
            const searchResp = await fetch(`https://${cleanDomain}/admin/api/2024-01/orders.json?name=${encodeURIComponent('#' + cleanRef)}`, {
              headers: txHeaders
            });
            if (searchResp.ok) {
              const searchData = await searchResp.json();
              if (searchData.orders && searchData.orders.length > 0) {
                targetShopifyId = searchData.orders[0].id;
                // Backfill local db
                database.prepare('UPDATE orders SET shopify_order_id = ? WHERE id = ?').run(String(targetShopifyId), order.id);
              }
            }
          }

          if (targetShopifyId) {
            const txUrl = `https://${cleanDomain}/admin/api/2024-01/orders/${targetShopifyId}/transactions.json`;
            const amountStr = String(settled_amount || order.price || '0');

            // Try 'sale' kind first (works for COD / manual payment orders)
            let transactionResp = await fetch(txUrl, {
              method: 'POST', headers: txHeaders,
              body: JSON.stringify({ transaction: { kind: 'sale', status: 'success', amount: amountStr } })
            });

            // If sale fails, try 'capture' (works for pre-authorized orders)
            if (!transactionResp.ok) {
              transactionResp = await fetch(txUrl, {
                method: 'POST', headers: txHeaders,
                body: JSON.stringify({ transaction: { kind: 'capture', status: 'success', amount: amountStr } })
              });
            }

            if (transactionResp.ok) {
              shopifyStatus = 'success';
              // 🛍️ Auto-Mark Order as Delivered on Shopify Admin
              try {
                const targetOrdId = targetShopifyId || order.shopify_order_id || order.ref_number || order.id;
                await markShopifyOrderDelivered(store, targetOrdId);
              } catch (dErr) {
                console.warn(`[finance-corrections] Mark as delivered notice for ${targetShopifyId || order.ref_number}:`, dErr.message);
              }
            } else {
              const errJson = await transactionResp.json().catch(() => ({}));
              shopifyError = errJson.errors || `Shopify HTTP ${transactionResp.status}`;
              shopifyStatus = 'partial_success';
            }
          } else {
            shopifyStatus = 'skipped_no_shopify_id';
            shopifyError = 'No matching Shopify order ID found';
          }
        } else {
          shopifyStatus = 'skipped_no_credentials';
        }
      } catch (sErr) {
        console.warn('Shopify Mark Paid Warning:', sErr.message);
        shopifyError = sErr.message;
        shopifyStatus = 'partial_success';
      }
    }

    res.json({
      success: true,
      message: `Order #${order.ref_number || order.id} successfully settled & marked paid in ERP${shopifyStatus === 'success' ? ' & Shopify Admin!' : '.'}`,
      shopify_status: shopifyStatus,
      shopify_error: shopifyError
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.healCostsForStore = healCostsForStore;
module.exports = router;
module.exports.healCostsForStore = healCostsForStore;
