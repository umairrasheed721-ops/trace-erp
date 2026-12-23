const express = require('express');
const router = express.Router();
const db = require('../../db');
const fetch = typeof globalThis.fetch === 'function' ? globalThis.fetch : require('node-fetch');
const { broadcast } = require('../../sse');

// POST /api/orders/bulk-confirm - Bulk mark as Confirmed + sync "Ready to Book" tag to Shopify (enforces Zero-Cost Guard)
router.post('/bulk-confirm', async (req, res) => {
  const { ids } = req.body;
  if (!ids || !Array.isArray(ids)) return res.status(400).json({ error: 'ids array required' });

  try {
    const { READY_TO_BOOK_TAG, mergeOrderTagString, updateShopifyOrderTag } = require('../../engines/shopify');
    const VALID_CONFIRM_SOURCES = new Set(['inbound_email', 'inbound_wa', 'cs_call', 'shopify_ext', 'manual']);
    const reqSource = String(req.body?.confirm_source || '').trim().toLowerCase();
    const confirmSource = VALID_CONFIRM_SOURCES.has(reqSource) ? reqSource : 'manual';
    const stmt = db.prepare(`
      UPDATE orders
      SET delivery_status = 'Confirmed',
          tags = ?,
          confirm_source = CASE WHEN ? IN ('inbound_email', 'inbound_wa') THEN ? ELSE COALESCE(NULLIF(confirm_source, ''), ?) END,
          confirmed_at = COALESCE(NULLIF(confirmed_at, ''), datetime('now', '+5 hours')),
          status_date = datetime('now', '+5 hours')
      WHERE id = ?
    `);
    const updateTagOnly = db.prepare('UPDATE orders SET tags = ? WHERE id = ?');
    let confirmedCount = 0;
    let skippedZeroCost = 0;
    let shopifySynced = 0;
    const confirmedIds = [];

    for (const id of ids) {
      const order = db.prepare(`
        SELECT o.id, o.store_id, o.shopify_order_id, o.cost, o.tags, s.shop_domain, s.access_token
        FROM orders o LEFT JOIN stores s ON o.store_id = s.id
        WHERE o.id = ?
      `).get(id);
      if (!order) continue;
      if (!order.cost || Number(order.cost) <= 0) {
        skippedZeroCost++;
        continue;
      }

      const { tags: localTags } = mergeOrderTagString(order.tags, READY_TO_BOOK_TAG, 'add');
      stmt.run(localTags, confirmSource, confirmSource, confirmSource, id);
      confirmedCount++;
      confirmedIds.push(id);

      if (order.shopify_order_id && order.shop_domain && order.access_token) {
        const tagRes = await updateShopifyOrderTag(order, order.shopify_order_id, READY_TO_BOOK_TAG, 'add');
        if (tagRes.ok) {
          shopifySynced++;
          if (tagRes.tags !== undefined) updateTagOnly.run(tagRes.tags, id);
        }
        await new Promise(r => setTimeout(r, 120));
      }

      broadcast('order_updated', { storeId: order.store_id, shopifyOrderId: order.shopify_order_id });
    }
    res.json({ success: true, count: confirmedCount, skippedZeroCost, shopifySynced, confirmedIds });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/orders/bulk-update-status - Generic bulk status update
router.post('/bulk-update-status', (req, res) => {
  const { ids, tracking_numbers, status } = req.body;
  if ((!ids && !tracking_numbers) || !status) return res.status(400).json({ error: 'ids or tracking_numbers and status required' });

  // 🛡️ Final Status Permission Check
  const finalStatuses = ['delivered', 'return received'];
  const targetStatus = status.toLowerCase();
  const isFinal = finalStatuses.includes(targetStatus);
  const hasPermission = req.user?.role === 'admin' || req.user?.can_set_final_status === 1;
  
  if (isFinal && !hasPermission) {
    return res.status(403).json({ error: `You do not have permission to mark orders as "${status}". Only authorized users or Super Admins can set final statuses.` });
  }

  try {
    let targetIds = Array.isArray(ids) ? ids : [];
    if (!targetIds.length && Array.isArray(tracking_numbers) && tracking_numbers.length > 0) {
      const placeholders = tracking_numbers.map(() => '?').join(',');
      const rows = db.prepare(`SELECT id FROM orders WHERE tracking_number IN (${placeholders})`).all(...tracking_numbers);
      targetIds = rows.map(r => r.id);
    }

    if (!targetIds.length) {
      return res.json({ success: true, count: 0 });
    }

    const stmt = db.prepare(`
      UPDATE orders
      SET delivery_status = ?,
          confirm_source = CASE WHEN LOWER(?) = 'confirmed' THEN COALESCE(NULLIF(confirm_source, ''), 'manual') ELSE confirm_source END,
          confirmed_at = CASE WHEN LOWER(?) = 'confirmed' THEN COALESCE(NULLIF(confirmed_at, ''), datetime('now', '+5 hours')) ELSE confirmed_at END,
          status_date = datetime('now', '+5 hours')
      WHERE id = ?
    `);
    const today = new Date().toISOString().split('T')[0];
    const updatePL = db.prepare("UPDATE orders SET payment_date = ? WHERE id = ?");

    const runBulkUpdate = db.transaction((idList) => {
      let updatedCount = 0;
      for (const id of idList) {
        const order = db.prepare('SELECT store_id, shopify_order_id, cost FROM orders WHERE id = ?').get(id);
        if (!order) continue;

        if ((targetStatus === 'confirmed' || targetStatus === 'booked') && (!order.cost || order.cost <= 0)) {
          continue; // Skip orders with missing costs during bulk updates to prevent leaks
        }

        stmt.run(status, status, status, id);
        updatedCount++;
        
        const s = status.toLowerCase();
        if (s.includes('delivered')) {
          updatePL.run(today, id);
        } else if (s.includes('return') || s.includes('cancel')) {
          updatePL.run(null, id);
        }

        broadcast('order_updated', { storeId: order.store_id, shopifyOrderId: order.shopify_order_id });
      }
      return updatedCount;
    });

    const updatedCount = runBulkUpdate(targetIds);
    res.json({ success: true, count: updatedCount });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/orders/bulk-revert - Bulk move untracked orders back to Pending + remove "Ready to Book" tag on Shopify
router.post('/bulk-revert', async (req, res) => {
  const { ids } = req.body;
  if (!ids || !Array.isArray(ids)) return res.status(400).json({ error: 'ids array required' });

  try {
    const { READY_TO_BOOK_TAG, mergeOrderTagString, updateShopifyOrderTag } = require('../../engines/shopify');
    const stmt = db.prepare("UPDATE orders SET delivery_status = 'Pending', tags = ?, confirm_source = NULL, confirmed_at = NULL, status_date = datetime('now', '+5 hours') WHERE id = ?");
    const updateTagOnly = db.prepare('UPDATE orders SET tags = ? WHERE id = ?');
    let count = 0;
    let skippedTracked = 0;
    let shopifySynced = 0;

    for (const id of ids) {
      const order = db.prepare(`
        SELECT o.id, o.store_id, o.shopify_order_id, o.tracking_number, o.tags, s.shop_domain, s.access_token
        FROM orders o LEFT JOIN stores s ON o.store_id = s.id
        WHERE o.id = ?
      `).get(id);
      if (!order) continue;
      if (order.tracking_number && String(order.tracking_number).trim() !== '') {
        skippedTracked++;
        continue;
      }

      const { tags: localTags } = mergeOrderTagString(order.tags, READY_TO_BOOK_TAG, 'remove');
      stmt.run(localTags, id);
      count++;

      if (order.shopify_order_id && order.shop_domain && order.access_token) {
        const tagRes = await updateShopifyOrderTag(order, order.shopify_order_id, READY_TO_BOOK_TAG, 'remove');
        if (tagRes.ok) {
          shopifySynced++;
          if (tagRes.tags !== undefined) updateTagOnly.run(tagRes.tags, id);
        }
        await new Promise(r => setTimeout(r, 120));
      }

      broadcast('order_updated', { storeId: order.store_id, shopifyOrderId: order.shopify_order_id });
    }
    res.json({ success: true, count, skippedTracked, shopifySynced });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/orders/bulk-book-postex
router.post('/bulk-book-postex', async (req, res) => {
  const { ids, pickup_address_code = '', default_remarks = '', per_order_remarks = {}, per_order_cod = {} } = req.body || {};
  const { createPostExOrder } = require('../../engines/postex');
  const { fulfillShopifyOrder } = require('../../engines/shopify');
  const { getBestMatch } = require('../../engines/logistics');

  let success = 0, failed = 0;
  for (const id of ids) {
    try {
      const order = db.prepare('SELECT o.*, s.shop_domain, s.access_token, s.postex_token, s.postex_pickup_code, s.default_courier_remarks FROM orders o JOIN stores s ON o.store_id = s.id WHERE o.id = ?').get(id);
      if (!order || (order.tracking_number && order.tracking_number.trim() !== '')) { failed++; continue; }
      if (!order.cost || Number(order.cost) <= 0 || !order.city || order.city.trim() === '') { failed++; continue; }

      const matchedCity = getBestMatch(order.city, 'PostEx');
      if (matchedCity) order.city = matchedCity;
      const originalPrice = parseFloat(order.price) || 0;
      const isPrepaid = ['paid', 'payment posted'].includes((order.payment_status || '').toLowerCase());
      const idKey = String(id);
      const rawCustomCod = Object.prototype.hasOwnProperty.call(per_order_cod || {}, idKey) ? per_order_cod[idKey] : undefined;
      const hasCustomCod = rawCustomCod !== undefined && rawCustomCod !== null && String(rawCustomCod).trim() !== '' && Number.isFinite(Number(rawCustomCod)) && Number(rawCustomCod) >= 0;
      const finalCod = hasCustomCod ? Math.round(Number(rawCustomCod) * 100) / 100 : (isPrepaid ? 0 : originalPrice);
      const bookedCodToSave = hasCustomCod && Math.abs(finalCod - originalPrice) > 0.01 ? finalCod : null;
      const bookingOrder = { ...order, price: finalCod, is_prepaid: finalCod === 0 };

      const resolvedRemarks = String(
        Object.prototype.hasOwnProperty.call(per_order_remarks || {}, idKey)
          ? per_order_remarks[idKey]
          : (order.courier_remarks || default_remarks || order.default_courier_remarks || '')
      ).trim();
      const resolvedPickup = String(pickup_address_code || order.pickup_address_code || order.postex_pickup_code || '').trim();

      const trackingNumber = await createPostExOrder(order, bookingOrder, {
        pickupAddressCode: resolvedPickup,
        remarks: resolvedRemarks,
        codAmount: finalCod,
      });
      db.prepare(`
        UPDATE orders
        SET tracking_number = ?, courier = ?, delivery_status = 'Booked',
            courier_remarks = ?, pickup_address_code = ?, booked_cod_amount = ?, status_date = datetime('now')
        WHERE id = ?
      `).run(trackingNumber, 'PostEx', resolvedRemarks, resolvedPickup, bookedCodToSave, id);
      try {
        const { allocateOrderFifoOnDispatch } = require('../../services/poLedgerService');
        allocateOrderFifoOnDispatch(id, req.user?.username || 'BulkPostEx');
      } catch (_) {}
      try {
        await fulfillShopifyOrder(order, order.shopify_order_id, trackingNumber, 'PostEx');
        db.prepare("UPDATE orders SET fulfillment_status = 'fulfilled' WHERE id = ?").run(id);
      } catch(e) {}
      try { require('../../services/readyTagSync').clearReadyTagAfterBooking(id); } catch (_) {}
      broadcast('order_updated', { storeId: order.store_id, shopifyOrderId: order.shopify_order_id });
      success++;
    } catch (e) { failed++; }
  }
  res.json({ success: true, count: success, failed });
});

// POST /api/orders/bulk-sync-status
router.post('/bulk-sync-status', async (req, res) => {
  const { ids } = req.body;
  if (!ids || !Array.isArray(ids)) return res.status(400).json({ error: 'ids array required' });
  
  try {
    const firstOrder = db.prepare('SELECT store_id FROM orders WHERE id = ?').get(ids[0]);
    if (!firstOrder) throw new Error('No orders found');
    const store = db.prepare('SELECT * FROM stores WHERE id = ?').get(firstOrder.store_id);
    const storeId = store.id;

    // Activate global Topbar capsule
    global.syncProgress = global.syncProgress || {};
    global.syncProgress[storeId] = { status: 'Bulk Shopify Status Sync...', processed: 0, total: ids.length };
    broadcast('sync_progress', { storeId, status: 'Bulk Shopify Status Sync...', processed: 0, total: ids.length });

    let updatedCount = 0;
    const batchSize = 50;
    
    for (let i = 0; i < ids.length; i += batchSize) {
      if (global.syncProgress && global.syncProgress[storeId] && global.syncProgress[storeId].abort) {
        console.log(`🛑 Bulk Shopify Sync aborted by user`);
        break;
      }

      const batchIds = ids.slice(i, i + batchSize);
      const ordersToSync = db.prepare(`SELECT shopify_order_id FROM orders WHERE id IN (${batchIds.map(() => '?').join(',')})`).all(...batchIds);
      const shopifyIds = ordersToSync.map(o => o.shopify_order_id);
      
      const { syncSpecificOrders } = require('../../engines/shopify');
      const count = await syncSpecificOrders(store, shopifyIds);
      updatedCount += count;

      const p = Math.min(i + batchSize, ids.length);
      global.syncProgress[storeId] = { status: `Syncing batch ${Math.ceil(p/batchSize)}...`, processed: p, total: ids.length };
      broadcast('sync_progress', { storeId, status: `Syncing batch ${Math.ceil(p/batchSize)}...`, processed: p, total: ids.length });
    }

    global.syncProgress[storeId] = { status: 'Sync Complete', processed: ids.length, total: ids.length };
    broadcast('sync_progress', { storeId, status: 'Sync Complete', processed: ids.length, total: ids.length });
    setTimeout(() => { if (global.syncProgress) delete global.syncProgress[storeId]; }, 5000);

    try {
      db.prepare('INSERT INTO sync_history (type, total, success, failed, log_data) VALUES (?, ?, ?, ?, ?)').run(
        'Bulk Shopify Sync', ids.length, updatedCount, 0, JSON.stringify([])
      );
      db.prepare("DELETE FROM sync_history WHERE created_at < datetime('now', '+5 hours', '-3 days')").run();
      broadcast('sync_history_updated', { type: 'Bulk Shopify Sync' });
    } catch(e) {}

    res.json({ success: true, count: updatedCount });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/orders/bulk-sync-courier
router.post('/bulk-sync-courier', async (req, res) => {
  const { ids } = req.body;
  if (!ids || !Array.isArray(ids)) return res.status(400).json({ error: 'ids array required' });

  const { syncSpecificCourierOrders } = require('../../engines/tracking');
  
  try {
    const firstOrder = db.prepare('SELECT store_id FROM orders WHERE id = ?').get(ids[0]);
    if (!firstOrder) throw new Error('No orders found');
    const store = db.prepare('SELECT * FROM stores WHERE id = ?').get(firstOrder.store_id);
    const storeId = store.id;

    global.syncProgress = global.syncProgress || {};
    global.syncProgress[storeId] = { status: 'Bulk Courier Sync...', processed: 0, total: ids.length };
    broadcast('sync_progress', { storeId, status: 'Bulk Courier Sync...', processed: 0, total: ids.length });

    const { updatedCount, logs } = await syncSpecificCourierOrders(store, ids, (current, total, message) => {
      const p = Number(current) || 0;
      const t = Number(total) || 0;
      global.syncProgress[storeId] = { status: message || 'Syncing...', processed: p, total: t };
      broadcast('sync_progress', { storeId, status: message || 'Syncing...', processed: p, total: t });
    });

    global.syncProgress[storeId] = { status: 'Sync Complete', processed: ids.length, total: ids.length };
    broadcast('sync_progress', { storeId, status: 'Sync Complete', processed: ids.length, total: ids.length });
    setTimeout(() => { if (global.syncProgress) delete global.syncProgress[storeId]; }, 5000);

    try {
      db.prepare('INSERT INTO sync_history (type, total, success, failed, log_data) VALUES (?, ?, ?, ?, ?)').run(
        'Bulk Courier Sync', ids.length, updatedCount, ids.length - updatedCount, JSON.stringify(logs || [])
      );
      db.prepare("DELETE FROM sync_history WHERE created_at < datetime('now', '+5 hours', '-3 days')").run();
      broadcast('sync_history_updated', { type: 'Bulk Courier Sync' });
    } catch(e) {}

    res.json({ success: true, count: updatedCount });
  } catch (err) {
    const storeId = db.prepare('SELECT store_id FROM orders WHERE id = ?').get(ids[0])?.store_id;
    if (storeId && global.syncProgress) delete global.syncProgress[storeId];
    res.status(500).json({ error: err.message });
  }
});

// POST /api/orders/bulk-book-instaworld
router.post('/bulk-book-instaworld', async (req, res) => {
  const { ids, courier_name, per_order_cod = {} } = req.body || {};
  const { createInstaworldOrder } = require('../../engines/instaworld');
  const { fulfillShopifyOrder } = require('../../engines/shopify');
  const { getBestMatch } = require('../../engines/logistics');

  let success = 0, failed = 0;
  for (const id of ids) {
    try {
      const order = db.prepare('SELECT o.*, s.shop_domain, s.access_token, s.instaworld_key, s.instaworld_key_backup, s.instaworld_key_3, s.gas_proxy_url, s.store_name, s.default_courier_remarks, s.instaworld_pickup_address FROM orders o JOIN stores s ON o.store_id = s.id WHERE o.id = ?').get(id);
      if (!order || (order.tracking_number && order.tracking_number.trim() !== '')) { failed++; continue; }
      if (!order.cost || Number(order.cost) <= 0 || !order.city || order.city.trim() === '') { failed++; continue; }

      const matchedCity = getBestMatch(order.city, 'Instaworld');
      if (matchedCity) order.city = matchedCity;
      const originalPrice = parseFloat(order.price) || 0;
      const isPrepaid = ['paid', 'payment posted'].includes((order.payment_status || '').toLowerCase());
      const idKey = String(id);
      const rawCustomCod = Object.prototype.hasOwnProperty.call(per_order_cod || {}, idKey) ? per_order_cod[idKey] : undefined;
      const hasCustomCod = rawCustomCod !== undefined && rawCustomCod !== null && String(rawCustomCod).trim() !== '' && Number.isFinite(Number(rawCustomCod)) && Number(rawCustomCod) >= 0;
      const finalCod = hasCustomCod ? Math.round(Number(rawCustomCod) * 100) / 100 : (isPrepaid ? 0 : originalPrice);
      const bookedCodToSave = hasCustomCod && Math.abs(finalCod - originalPrice) > 0.01 ? finalCod : null;
      const bookingOrder = { ...order, price: finalCod, is_prepaid: finalCod === 0 };

      const trackingNumber = await createInstaworldOrder(order, bookingOrder, courier_name, null, { codAmount: finalCod });
      db.prepare("UPDATE orders SET tracking_number = ?, courier = ?, delivery_status = 'Booked', booked_cod_amount = ?, status_date = datetime('now') WHERE id = ?").run(trackingNumber, courier_name, bookedCodToSave, id);
      try {
        const { allocateOrderFifoOnDispatch } = require('../../services/poLedgerService');
        allocateOrderFifoOnDispatch(id, req.user?.username || 'BulkInstaworld');
      } catch (_) {}
      try { require('../../services/readyTagSync').clearReadyTagAfterBooking(id); } catch (_) {}
      
      try {
        await fulfillShopifyOrder(order, order.shopify_order_id, trackingNumber, courier_name);
        db.prepare("UPDATE orders SET fulfillment_status = 'fulfilled' WHERE id = ?").run(id);
      } catch(e) {}
      broadcast('order_updated', { storeId: order.store_id, shopifyOrderId: order.shopify_order_id });
      success++;
    } catch (e) { failed++; }
  }
  res.json({ success: true, count: success, failed });
});

// GET /api/orders/ready-tag/preview - Admin dry-run scan of Shopify "Ready to Book" tags on fulfilled/unfulfilled orders
router.get('/ready-tag/preview', async (req, res) => {
  if (req.user?.role !== 'admin') {
    return res.status(403).json({ error: 'Admin access required' });
  }
  try {
    const days = Math.min(Math.max(parseInt(req.query.days, 10) || 30, 1), 90);
    const scope = String(req.query.scope || 'current').toLowerCase();
    const storeId = parseInt(req.query.store_id, 10) || null;
    const storeIds = scope === 'all' ? null : (storeId ? [storeId] : null);

    const { previewHistoricalCleanup } = require('../../services/readyTagSync');
    const preview = await previewHistoricalCleanup({ storeIds, days });
    res.json({ success: true, ...preview });
  } catch (err) {
    console.error('[ReadyTagPreview] Error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/orders/pick-list - Consolidated SKU-Wise Warehouse Pick-List for selected orders
router.post('/pick-list', (req, res) => {
  try {
    const rawIds = Array.isArray(req.body?.ids) ? req.body.ids : [];
    const ids = [...new Set(rawIds.map(x => Number(x)).filter(n => Number.isFinite(n) && n > 0))].slice(0, 500);
    if (ids.length === 0) return res.status(400).json({ error: 'ids array required' });

    const placeholders = ids.map(() => '?').join(',');
    const orders = db.prepare(`
      SELECT o.id, o.store_id, o.ref_number, o.shopify_order_id, o.customer_name,
             o.delivery_status, o.product_titles, o.line_items, o.items_count,
             s.store_name, s.shop_domain
      FROM orders o
      LEFT JOIN stores s ON o.store_id = s.id
      WHERE o.id IN (${placeholders})
      ORDER BY o.id DESC
    `).all(...ids);

    if (orders.length === 0) return res.status(404).json({ error: 'No matching orders found' });

    const storeIds = [...new Set(orders.map(o => o.store_id).filter(Boolean))];
    const byVariant = new Map();
    const bySku = new Map();
    const byTitleVar = new Map();

    if (storeIds.length > 0) {
      const sPh = storeIds.map(() => '?').join(',');
      const pmcCols = db.prepare('PRAGMA table_info(product_master_costs)').all().map(c => c.name);
      const imgExpr = pmcCols.includes('variant_image_url')
        ? 'variant_image_url AS image_url'
        : (pmcCols.includes('image_url') ? 'image_url' : 'NULL AS image_url');
      const pmcRows = db.prepare(`
        SELECT store_id, shopify_variant_id, sku, parent_title, variant_title, ${imgExpr},
               COALESCE(inventory_qty, 0) AS available_qty,
               COALESCE(on_hand_qty, COALESCE(inventory_qty, 0) + COALESCE(committed_qty, 0)) AS on_hand_qty
        FROM product_master_costs
        WHERE store_id IN (${sPh})
      `).all(...storeIds);

      for (const r of pmcRows) {
        const rawVid = String(r.shopify_variant_id || '').trim();
        const numVid = rawVid.includes('/') ? rawVid.split('/').pop() : rawVid;
        if (numVid) byVariant.set(`${r.store_id}:${numVid}`, r);
        const normSku = String(r.sku || '').trim().toLowerCase();
        if (normSku) bySku.set(`${r.store_id}:${normSku}`, r);
        const pKey = String(r.parent_title || '').trim().toLowerCase();
        const vKey = String(r.variant_title || '').trim().toLowerCase();
        if (pKey) byTitleVar.set(`${r.store_id}:${pKey}|||${vKey}`, r);
      }
    }

    const bucketMap = new Map();
    let totalUnits = 0;

    const addItem = (ord, { title, variantTitle, sku, variantId, qty, imageUrl }) => {
      const cleanQty = Math.max(0, Number(qty) || 0);
      if (cleanQty <= 0) return;

      const cleanTitle = String(title || 'Item').trim();
      const rawVar = String(variantTitle || '').trim();
      const cleanVar = rawVar === 'Default Title' ? '' : rawVar;
      const numVid = String(variantId || '').includes('/') ? String(variantId).split('/').pop() : String(variantId || '').trim();
      const cleanSku = String(sku || '').trim();

      const pmc = (numVid && byVariant.get(`${ord.store_id}:${numVid}`))
        || (cleanSku && bySku.get(`${ord.store_id}:${cleanSku.toLowerCase()}`))
        || byTitleVar.get(`${ord.store_id}:${cleanTitle.toLowerCase()}|||${cleanVar.toLowerCase()}`)
        || null;

      const finalSku = cleanSku || pmc?.sku || '';
      const finalTitle = pmc?.parent_title || cleanTitle;
      const finalVar = cleanVar || (pmc?.variant_title && pmc.variant_title !== 'Default Title' ? pmc.variant_title : '');
      const key = finalSku
        ? `sku:${finalSku.toLowerCase()}`
        : (numVid ? `vid:${numVid}` : `name:${finalTitle.toLowerCase()}|||${finalVar.toLowerCase()}`);

      let entry = bucketMap.get(key);
      if (!entry) {
        entry = {
          key,
          title: finalTitle,
          variant_title: finalVar || 'Default',
          sku: finalSku,
          image_url: imageUrl || pmc?.image_url || null,
          available_qty: pmc ? Number(pmc.available_qty) : null,
          on_hand_qty: pmc ? Number(pmc.on_hand_qty) : null,
          total_qty: 0,
          order_refs: [],
          _refSet: new Set(),
        };
        bucketMap.set(key, entry);
      }
      if (!entry.image_url && (imageUrl || pmc?.image_url)) entry.image_url = imageUrl || pmc?.image_url;
      entry.total_qty += cleanQty;
      totalUnits += cleanQty;
      const refLabel = ord.ref_number || `#${ord.id}`;
      if (!entry._refSet.has(refLabel)) {
        entry._refSet.add(refLabel);
        entry.order_refs.push({ ref: refLabel, qty: cleanQty, id: ord.id });
      } else {
        const existingRef = entry.order_refs.find(r => r.ref === refLabel);
        if (existingRef) existingRef.qty += cleanQty;
      }
    };

    for (const ord of orders) {
      let parsedItems = [];
      try {
        if (ord.line_items) {
          const arr = JSON.parse(ord.line_items);
          if (Array.isArray(arr)) parsedItems = arr;
        }
      } catch (_) {}

      if (parsedItems.length > 0) {
        for (const li of parsedItems) {
          if (!li) continue;
          const qty = li.current_quantity !== undefined && li.current_quantity !== null
            ? Number(li.current_quantity)
            : Number(li.quantity || 0);
          if (qty <= 0) continue;
          addItem(ord, {
            title: li.title || li.name || 'Item',
            variantTitle: li.variant_title || '',
            sku: li.sku || '',
            variantId: li.variant_id || li.shopify_variant_id || '',
            qty,
            imageUrl: li.image_url || null,
          });
        }
      } else if (ord.product_titles) {
        const parts = String(ord.product_titles).split(/,\s*(?=[^)]*(?:\(|$))/).filter(Boolean);
        for (const part of parts) {
          const m = part.match(/^(.*?)(?:\s*\(x(\d+)\))?$/i);
          const rawName = (m?.[1] || part).trim();
          const qty = m?.[2] ? parseInt(m[2], 10) : 1;
          const dashIdx = rawName.lastIndexOf(' - ');
          const title = dashIdx > 0 ? rawName.slice(0, dashIdx).trim() : rawName;
          const variantTitle = dashIdx > 0 ? rawName.slice(dashIdx + 3).trim() : '';
          addItem(ord, { title, variantTitle, sku: '', variantId: '', qty, imageUrl: null });
        }
      }
    }

    const items = Array.from(bucketMap.values())
      .map(({ _refSet, ...rest }) => ({
        ...rest,
        order_count: rest.order_refs.length,
        stock_shortfall: rest.available_qty !== null ? Math.max(0, rest.total_qty - rest.available_qty) : 0,
      }))
      .sort((a, b) => (b.total_qty - a.total_qty) || a.title.localeCompare(b.title));

    res.json({
      success: true,
      summary: {
        totalOrders: orders.length,
        totalUnits,
        uniqueSkus: items.length,
        storeName: orders[0]?.store_name || orders[0]?.shop_domain || 'TRACE Store',
        generatedAt: new Date().toISOString(),
      },
      items,
      orders: orders.map(o => ({ id: o.id, ref_number: o.ref_number || `#${o.id}`, customer_name: o.customer_name, delivery_status: o.delivery_status })),
    });
  } catch (err) {
    console.error('[PickList] Error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/orders/bulk-retry-fulfillment - Retry pushing tracking to Shopify for tracked orders still Unfulfilled
router.post('/bulk-retry-fulfillment', async (req, res) => {
  const { fulfillShopifyOrder } = require('../../engines/shopify');
  try {
    const rawIds = Array.isArray(req.body?.ids) ? req.body.ids : [];
    const storeId = req.body?.store_id ? Number(req.body.store_id) : null;
    const ids = [...new Set(rawIds.map(x => Number(x)).filter(n => Number.isFinite(n) && n > 0))].slice(0, 100);

    let targets = [];
    if (ids.length > 0) {
      const ph = ids.map(() => '?').join(',');
      targets = db.prepare(`
        SELECT o.*, s.shop_domain, s.access_token
        FROM orders o JOIN stores s ON o.store_id = s.id
        WHERE o.id IN (${ph})
      `).all(...ids);
    } else if (storeId) {
      targets = db.prepare(`
        SELECT o.*, s.shop_domain, s.access_token
        FROM orders o JOIN stores s ON o.store_id = s.id
        WHERE o.store_id = ?
          AND o.tracking_number IS NOT NULL AND TRIM(o.tracking_number) NOT IN ('', '—')
          AND LOWER(COALESCE(o.delivery_status, '')) != 'cancelled'
          AND LOWER(COALESCE(o.fulfillment_status, 'unfulfilled')) IN ('', 'unfulfilled', 'partial')
        ORDER BY o.id DESC
        LIMIT 50
      `).all(storeId);
    } else {
      return res.status(400).json({ error: 'ids or store_id required' });
    }

    let fulfilled = 0;
    let alreadyFulfilled = 0;
    let skipped = 0;
    let failed = 0;
    const details = [];

    for (const order of targets) {
      const ref = order.ref_number || `#${order.id}`;
      const track = String(order.tracking_number || '').trim();
      if (!track || track === '—') {
        skipped++;
        details.push({ id: order.id, ref_number: ref, status: 'skipped', message: 'No tracking number assigned' });
        continue;
      }
      if (!order.shopify_order_id || !order.shop_domain || !order.access_token) {
        skipped++;
        details.push({ id: order.id, ref_number: ref, status: 'skipped', message: 'Missing Shopify order ID or store token' });
        continue;
      }

      try {
        await fulfillShopifyOrder(order, order.shopify_order_id, track, order.courier || 'PostEx');
        db.prepare("UPDATE orders SET fulfillment_status = 'fulfilled' WHERE id = ?").run(order.id);
        try { require('../../services/readyTagSync').clearReadyTagAfterBooking(order.id); } catch (_) {}
        broadcast('order_updated', { storeId: order.store_id, shopifyOrderId: order.shopify_order_id });
        fulfilled++;
        details.push({ id: order.id, ref_number: ref, tracking_number: track, status: 'fulfilled', message: 'Fulfilled on Shopify' });
      } catch (err) {
        const msg = String(err?.message || 'Shopify fulfillment error');
        if (/already\s+fulfilled|no\s+fulfillable|no\s+open\s+fulfillment/i.test(msg)) {
          db.prepare("UPDATE orders SET fulfillment_status = 'fulfilled' WHERE id = ?").run(order.id);
          try { require('../../services/readyTagSync').clearReadyTagAfterBooking(order.id); } catch (_) {}
          broadcast('order_updated', { storeId: order.store_id, shopifyOrderId: order.shopify_order_id });
          alreadyFulfilled++;
          details.push({ id: order.id, ref_number: ref, tracking_number: track, status: 'already_fulfilled', message: 'Already fulfilled on Shopify (ERP synced)' });
        } else {
          failed++;
          details.push({ id: order.id, ref_number: ref, tracking_number: track, status: 'failed', message: msg });
        }
      }
      await new Promise(r => setTimeout(r, 220));
    }

    res.json({ success: true, total: targets.length, fulfilled, alreadyFulfilled, skipped, failed, details });
  } catch (err) {
    console.error('[BulkRetryFulfillment] Error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/orders/booking-risk-check - Fast batched pre-dispatch Risk Shield (Blacklist + High RTO + 48h Duplicates)
router.post('/booking-risk-check', (req, res) => {
  try {
    const rawIds = Array.isArray(req.body?.ids) ? req.body.ids : [];
    const ids = [...new Set(rawIds.map(x => Number(x)).filter(n => Number.isFinite(n) && n > 0))].slice(0, 300);
    if (ids.length === 0) return res.json({ success: true, risks: {}, highRiskCount: 0 });

    const norm10 = (p) => {
      const d = String(p || '').replace(/\D/g, '');
      return d.length >= 10 ? d.slice(-10) : '';
    };

    const ph = ids.map(() => '?').join(',');
    const targetOrders = db.prepare(`
      SELECT id, store_id, ref_number, phone, customer_name, order_date, created_timestamp
      FROM orders
      WHERE id IN (${ph})
    `).all(...ids);

    // 1. Load Blacklist normalized phones (supports both phone-based & tracking_number-based blacklist schemas)
    const blacklistMap = new Map();
    try {
      const blCols = db.prepare('PRAGMA table_info(blacklist)').all().map(c => c.name);
      if (blCols.includes('phone')) {
        const blRows = db.prepare('SELECT phone, reason FROM blacklist').all();
        for (const b of blRows) {
          const p10 = norm10(b.phone);
          if (p10) blacklistMap.set(p10, b.reason || 'Blacklisted phone');
        }
      }
      if (blCols.includes('tracking_number')) {
        const blTrackRows = db.prepare(`
          SELECT DISTINCT o.phone
          FROM blacklist b
          JOIN orders o ON o.tracking_number = b.tracking_number
          WHERE o.phone IS NOT NULL AND o.phone != ''
        `).all();
        for (const b of blTrackRows) {
          const p10 = norm10(b.phone);
          if (p10 && !blacklistMap.has(p10)) blacklistMap.set(p10, 'Blacklisted history');
        }
      }
    } catch (_) {}

    // 2. Batch-query customer history & 48h siblings using indexed normalized last-10 phone
    const phoneSet = new Set();
    for (const o of targetOrders) {
      const p10 = norm10(o.phone);
      if (p10) phoneSet.add(p10);
    }

    const historyByPhone = new Map();
    if (phoneSet.size > 0) {
      const phoneList = Array.from(phoneSet);
      const pPh = phoneList.map(() => '?').join(',');
      const histRows = db.prepare(`
        SELECT id, store_id, ref_number, delivery_status, order_date, created_timestamp,
               SUBSTR(REPLACE(REPLACE(REPLACE(REPLACE(phone, ' ', ''), '-', ''), '+', ''), '(', ''), -10) AS p10
        FROM orders
        WHERE phone IS NOT NULL AND phone != ''
          AND SUBSTR(REPLACE(REPLACE(REPLACE(REPLACE(phone, ' ', ''), '-', ''), '+', ''), '(', ''), -10) IN (${pPh})
      `).all(...phoneList);

      for (const h of histRows) {
        if (!h.p10) continue;
        if (!historyByPhone.has(h.p10)) historyByPhone.set(h.p10, []);
        historyByPhone.get(h.p10).push(h);
      }
    }

    const parseOrderTs = (ord) => {
      const raw = ord.created_timestamp || ord.order_date || '';
      if (!raw) return null;
      const t = Date.parse(raw.includes('T') ? raw : raw.replace(' ', 'T') + (raw.length === 10 ? 'T12:00:00Z' : 'Z'));
      return Number.isFinite(t) ? t : null;
    };

    const risks = {};
    let highRiskCount = 0;

    for (const ord of targetOrders) {
      const p10 = norm10(ord.phone);
      const flags = [];
      let level = 'clean';
      let autoUncheck = false;
      const duplicateRefs = [];
      let delivered = 0;
      let returned = 0;
      let totalHistory = 0;

      if (p10 && blacklistMap.has(p10)) {
        level = 'critical';
        autoUncheck = true;
        flags.push({ type: 'blacklist', label: `🚫 Blacklisted (${blacklistMap.get(p10)})` });
      }

      const siblings = (p10 && historyByPhone.get(p10)) ? historyByPhone.get(p10) : [];
      const ordTs = parseOrderTs(ord);

      for (const h of siblings) {
        if (h.id === ord.id) continue;
        const st = String(h.delivery_status || '').trim().toLowerCase();
        totalHistory++;
        if (st === 'delivered') delivered++;
        else if (st === 'returned' || st === 'return received' || st === 'rto') returned++;

        // Same-store non-cancelled order within ±48 hours = Duplicate Risk
        if (h.store_id === ord.store_id && st !== 'cancelled') {
          const hTs = parseOrderTs(h);
          if (ordTs && hTs && Math.abs(ordTs - hTs) <= 48 * 3600 * 1000) {
            duplicateRefs.push(h.ref_number || `#${h.id}`);
          }
        }
      }

      if (duplicateRefs.length > 0) {
        if (level !== 'critical') level = 'high';
        autoUncheck = true;
        flags.push({
          type: 'duplicate',
          label: `👯 Duplicate 48h (${duplicateRefs.slice(0, 2).join(', ')})`,
        });
      }

      if (returned >= 2 || (returned >= 1 && delivered === 0)) {
        if (level !== 'critical') level = 'high';
        autoUncheck = true;
        flags.push({
          type: 'rto',
          label: `⚠️ High RTO (${returned} Return${returned > 1 ? 's' : ''} / ${delivered} Del)`,
        });
      } else if (returned >= 1) {
        if (level === 'clean') level = 'warn';
        flags.push({
          type: 'rto_warn',
          label: `⚡ ${returned} Return / ${delivered} Del`,
        });
      }

      if (autoUncheck) highRiskCount++;
      risks[String(ord.id)] = {
        level,
        autoUncheck,
        flags,
        history: { total: totalHistory, delivered, returned },
        duplicateRefs,
      };
    }

    res.json({ success: true, risks, highRiskCount });
  } catch (err) {
    console.error('[BookingRiskCheck] Error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/orders/ready-tag/cleanup - Admin background cleanup removing stale "Ready to Book" tags on Shopify + ERP
router.post('/ready-tag/cleanup', async (req, res) => {
  if (req.user?.role !== 'admin') {
    return res.status(403).json({ error: 'Admin access required' });
  }
  try {
    const days = Math.min(Math.max(parseInt(req.body?.days, 10) || 30, 1), 90);
    const scope = String(req.body?.scope || 'current').toLowerCase();
    const storeId = parseInt(req.body?.store_id, 10) || null;
    const storeIds = scope === 'all' ? null : (storeId ? [storeId] : null);

    const tenantContext = require('../../tenant-context');
    const tenantId = tenantContext.getStore() || 'default';
    const actor = req.user?.username || 'Admin';

    res.status(202).json({
      success: true,
      message: `Background "Ready to Book" tag cleanup started (last ${days} days). Track progress in the top bar.`
    });

    setImmediate(() => {
      tenantContext.run(tenantId, () => {
        const { runHistoricalCleanup } = require('../../services/readyTagSync');
        runHistoricalCleanup({ storeIds, days, actor }).catch(err => {
          console.error('[ReadyTagCleanup] Background error:', err.message);
        });
      });
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// CS POWER DIALER & BULK CALL QUEUE (QR-to-SIM, Call Locks, Outcomes, Mobile Push)
// ═══════════════════════════════════════════════════════════════════════════════

// Strictly bounded in-memory call lock registry (Rule 9: max 200 entries, 5-min TTL)
const ACTIVE_CALL_LOCKS = new Map();
const MAX_CALL_LOCKS = 200;
const CALL_LOCK_TTL_MS = 5 * 60 * 1000;

function pruneCallLocks() {
  const now = Date.now();
  for (const [key, val] of ACTIVE_CALL_LOCKS.entries()) {
    if (!val || (now - val.ts) > CALL_LOCK_TTL_MS) {
      ACTIVE_CALL_LOCKS.delete(key);
    }
  }
  while (ACTIVE_CALL_LOCKS.size > MAX_CALL_LOCKS) {
    const oldestKey = ACTIVE_CALL_LOCKS.keys().next().value;
    ACTIVE_CALL_LOCKS.delete(oldestKey);
  }
}

function nowPktTimestamp() {
  const d = new Date(Date.now() + 5 * 60 * 60 * 1000);
  return `${d.toISOString().slice(0, 10)} ${d.toISOString().slice(11, 16)}`;
}

// GET /api/orders/dial-qr?text=tel:03001234567 — Instant offline ISO SVG QR code for Laptop -> Mobile SIM/WA dial
router.get('/dial-qr', async (req, res) => {
  try {
    const raw = String(req.query.text || '').trim();
    if (!raw || raw.length > 140 || (!raw.startsWith('tel:') && !raw.startsWith('https://wa.me/'))) {
      return res.status(400).json({ error: 'Valid tel: or https://wa.me/ URI required' });
    }
    const QRCode = require('qrcode');
    const svg = await QRCode.toString(raw, {
      type: 'svg',
      margin: 1,
      width: 136,
      color: { dark: '#0f172a', light: '#ffffff' }
    });
    res.json({ success: true, svg });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/orders/call-locks?store_id=1 — Active CS agent call locks
router.get('/call-locks', (req, res) => {
  pruneCallLocks();
  const storeId = String(req.query.store_id || '');
  const locks = {};
  for (const [, val] of ACTIVE_CALL_LOCKS.entries()) {
    if (!storeId || String(val.storeId) === storeId) {
      locks[String(val.orderId)] = {
        agent: val.agent,
        userId: val.userId,
        since: val.ts,
      };
    }
  }
  res.json({ success: true, locks });
});

// POST /api/orders/call-lock — Acquire or release live CS agent call lock (broadcast via SSE)
router.post('/call-lock', (req, res) => {
  pruneCallLocks();
  const { store_id, order_id, active = true } = req.body || {};
  const oid = Number(order_id);
  const sid = Number(store_id) || 1;
  if (!oid) return res.status(400).json({ error: 'order_id required' });

  const agent = req.user?.username || req.user?.name || req.user?.email || 'CS';
  const userId = req.user?.id || 0;
  const key = `${sid}:${oid}`;

  if (active) {
    const existing = ACTIVE_CALL_LOCKS.get(key);
    if (existing && String(existing.userId) !== String(userId) && existing.agent !== agent) {
      return res.json({ success: true, lockedByOther: true, lock: existing });
    }
    const lockObj = { storeId: sid, orderId: oid, agent, userId, ts: Date.now() };
    ACTIVE_CALL_LOCKS.set(key, lockObj);
    broadcast('cs_call_lock', { storeId: sid, orderId: oid, agent, userId, active: true });
    return res.json({ success: true, lockedByOther: false, lock: lockObj });
  } else {
    const existing = ACTIVE_CALL_LOCKS.get(key);
    if (!existing || String(existing.userId) === String(userId) || req.user?.role === 'admin') {
      ACTIVE_CALL_LOCKS.delete(key);
      broadcast('cs_call_lock', { storeId: sid, orderId: oid, agent, userId, active: false });
    }
    return res.json({ success: true });
  }
});

// Bounded in-memory last-push cache for Mobile SIM Companion fallback (Rule 9: max 50 users, 10m TTL)
const LATEST_DIAL_PUSHES = new Map();
const MAX_DIAL_PUSH_CACHE = 50;
const DIAL_PUSH_TTL_MS = 10 * 60 * 1000;

function getDialPushKeys(user) {
  const keys = [];
  if (user?.id !== undefined && user?.id !== null && String(user.id) !== '') {
    keys.push(`id:${user.id}`);
  }
  const uname = String(user?.username || user?.name || '').trim().toLowerCase();
  if (uname) keys.push(`u:${uname}`);
  return keys;
}

function saveLatestDialPush(user, payload) {
  const now = Date.now();
  if (LATEST_DIAL_PUSHES.size >= MAX_DIAL_PUSH_CACHE) {
    for (const [k, v] of LATEST_DIAL_PUSHES.entries()) {
      if (!v || (now - v.pushedAt) > DIAL_PUSH_TTL_MS) LATEST_DIAL_PUSHES.delete(k);
    }
    if (LATEST_DIAL_PUSHES.size >= MAX_DIAL_PUSH_CACHE) {
      const oldestKey = LATEST_DIAL_PUSHES.keys().next().value;
      if (oldestKey) LATEST_DIAL_PUSHES.delete(oldestKey);
    }
  }
  for (const k of getDialPushKeys(user)) {
    LATEST_DIAL_PUSHES.set(k, payload);
  }
}

// GET /api/orders/call-push-latest — Mobile Companion fallback fetch (handles sleep/reconnect or push-before-open)
router.get('/call-push-latest', (req, res) => {
  const since = Number(req.query.since) || 0;
  const now = Date.now();
  let match = null;
  for (const k of getDialPushKeys(req.user)) {
    const entry = LATEST_DIAL_PUSHES.get(k);
    if (entry && (now - entry.pushedAt) <= DIAL_PUSH_TTL_MS) {
      match = entry;
      break;
    }
  }
  if (!match || (since && match.pushedAt <= since)) {
    return res.json({ success: true, push: null });
  }
  return res.json({ success: true, push: match });
});

// POST /api/orders/call-push-phone — Push active Power Dialer order to same agent's open Mobile Companion screen via SSE + fallback cache
router.post('/call-push-phone', (req, res) => {
  const { store_id, order_id } = req.body || {};
  const oid = Number(order_id);
  if (!oid) return res.status(400).json({ error: 'order_id required' });

  try {
    const order = db.prepare(`
      SELECT o.*, s.store_name, s.shop_domain
      FROM orders o LEFT JOIN stores s ON s.id = o.store_id
      WHERE o.id = ?
    `).get(oid);
    if (!order) return res.status(404).json({ error: 'Order not found' });

    const payload = {
      storeId: Number(store_id) || Number(order.store_id) || 1,
      targetUserId: req.user?.id || 0,
      agent: req.user?.username || req.user?.name || 'CS',
      pushedAt: Date.now(),
      order: {
        id: order.id,
        store_id: order.store_id,
        store_name: order.store_name || '',
        ref_number: order.ref_number || order.shopify_order_id || `#${order.id}`,
        customer_name: order.customer_name || 'Customer',
        phone: order.phone || '',
        city: order.city || '',
        address: order.address || '',
        price: Number(order.price) || 0,
        product_titles: order.product_titles || '',
        notes: order.notes || '',
        delivery_status: order.delivery_status || 'Pending',
        call_attempts: Number(order.call_attempts) || 0,
        last_call_outcome: order.last_call_outcome || '',
      }
    };
    saveLatestDialPush(req.user, payload);
    broadcast('cs_dial_push', payload);
    res.json({ success: true, pushedAt: payload.pushedAt, message: `Pushed ${payload.order.ref_number} to Mobile Companion` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/orders/:id/call-outcome — Atomic 1-click Power Dialer disposition (Confirm/No Answer/Phone Off/Callback/Cancel + inline edit + audit log)
router.post('/:id/call-outcome', async (req, res) => {
  const oid = Number(req.params.id);
  const {
    outcome,
    channel = 'sim',
    note = '',
    cancel_reason = '',
    callback_label = '',
    duration_sec = 0,
    address,
    city,
    replace_notes,
  } = req.body || {};

  const validOutcomes = ['confirmed', 'no_answer', 'phone_off', 'callback', 'cancelled', 'note_only'];
  if (!oid || !validOutcomes.includes(outcome)) {
    return res.status(400).json({ error: `Valid outcome required (${validOutcomes.join(', ')})` });
  }

  try {
    const order = db.prepare(`
      SELECT o.*, s.shop_domain, s.access_token, s.store_name
      FROM orders o LEFT JOIN stores s ON s.id = o.store_id
      WHERE o.id = ?
    `).get(oid);
    if (!order) return res.status(404).json({ error: 'Order not found' });

    const agent = req.user?.username || req.user?.name || req.user?.email || 'CS';
    const pktNow = nowPktTimestamp();
    const nextAttempts = (Number(order.call_attempts) || 0) + (outcome === 'note_only' ? 0 : 1);

    // Zero-Cost Hard Guard on Confirm (Rule 13)
    if (outcome === 'confirmed' && (!order.cost || Number(order.cost) <= 0)) {
      return res.status(400).json({ error: '🛑 Zero Cost Block: Heal product cost in Cost Manager before confirming.' });
    }

    const OUTCOME_LABELS = {
      confirmed: 'Confirmed on call',
      no_answer: 'No Answer / Busy',
      phone_off: 'Phone Off / No WA',
      callback: callback_label ? `Callback (${callback_label})` : 'Callback Requested',
      cancelled: cancel_reason ? `Cancelled (${cancel_reason})` : 'Cancelled on call',
      note_only: 'CS Call Note',
    };
    const stampText = `[${pktNow} · ${agent} · Call #${Math.max(1, nextAttempts)}] ${OUTCOME_LABELS[outcome]}${note.trim() ? ` — ${note.trim()}` : ''}`;

    const baseNotes = replace_notes !== undefined ? String(replace_notes || '').trim() : String(order.notes || '').trim();
    const finalNotes = baseNotes ? `${baseNotes}\n${stampText}` : stampText;

    let nextStatus = order.delivery_status || 'Pending';
    let nextTags = order.tags || '';
    let shopifyTagSynced = false;
    let shopifyTagError = '';

    const { READY_TO_BOOK_TAG, mergeOrderTagString, updateShopifyOrderTag } = require('../../engines/shopify');

    if (outcome === 'confirmed') {
      nextStatus = 'Confirmed';
      const merged = mergeOrderTagString(nextTags, READY_TO_BOOK_TAG, 'add');
      nextTags = merged.tags;
    } else if (outcome === 'cancelled') {
      nextStatus = 'Cancelled';
      const merged = mergeOrderTagString(nextTags, READY_TO_BOOK_TAG, 'remove');
      nextTags = merged.tags;
    }

    const nextAddress = address !== undefined ? String(address).trim() : (order.address || '');
    const nextCity = city !== undefined ? String(city).trim() : (order.city || '');
    const nextCallback = outcome === 'callback' ? (callback_label || 'Later today') : '';

    const csSource = ['inbound', 'wa_inbound'].includes(String(channel || '').trim().toLowerCase()) ? 'inbound_wa' : 'cs_call';

    db.prepare(`
      UPDATE orders
      SET delivery_status = ?,
          tags = ?,
          notes = ?,
          address = ?,
          city = ?,
          call_attempts = ?,
          last_call_outcome = ?,
          last_call_at = ?,
          last_call_by = ?,
          callback_at = ?,
          confirm_source = CASE
            WHEN ? = 'confirmed' THEN CASE
              WHEN ? = 'inbound_wa' THEN 'inbound_wa'
              WHEN LOWER(COALESCE(confirm_source, '')) IN ('inbound_email', 'inbound_wa') THEN confirm_source
              ELSE 'cs_call'
            END
            ELSE confirm_source
          END,
          confirmed_at = CASE
            WHEN ? = 'confirmed' THEN COALESCE(NULLIF(confirmed_at, ''), ?)
            ELSE confirmed_at
          END,
          status_date = CASE WHEN ? IN ('confirmed', 'cancelled') THEN datetime('now', '+5 hours') ELSE status_date END
      WHERE id = ?
    `).run(
      nextStatus, nextTags, finalNotes, nextAddress, nextCity,
      nextAttempts, outcome, pktNow, agent, nextCallback,
      outcome, csSource, outcome, pktNow, outcome, oid
    );

    db.prepare(`
      INSERT INTO cs_call_logs (store_id, order_id, agent_name, channel, outcome, note, duration_sec, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(order.store_id, oid, agent, String(channel || 'sim'), outcome, stampText, Math.max(0, parseInt(duration_sec, 10) || 0), pktNow);

    // Non-blocking background Shopify Ready-to-Book tag sync so CS dialer advances in <15ms
    // Strictly exclude frozen store 1i7tnb-bb.myshopify.com and synthetic .local test domains
    const domainLower = String(order.shop_domain || '').toLowerCase();
    const shouldSyncShopify =
      (outcome === 'confirmed' || outcome === 'cancelled') &&
      order.shopify_order_id &&
      domainLower &&
      domainLower !== '1i7tnb-bb.myshopify.com' &&
      !domainLower.endsWith('.local') &&
      order.access_token;

    if (shouldSyncShopify) {
      shopifyTagSynced = true; // queued in background
      setImmediate(async () => {
        try {
          const tagRes = await updateShopifyOrderTag(
            order,
            order.shopify_order_id,
            READY_TO_BOOK_TAG,
            outcome === 'confirmed' ? 'add' : 'remove'
          );
          if (tagRes?.ok && tagRes.tags !== undefined) {
            db.prepare('UPDATE orders SET tags = ? WHERE id = ?').run(tagRes.tags, oid);
          }
        } catch (tagErr) {
          console.warn(`[PowerDialer] Background Shopify tag sync warning (${order.ref_number}):`, tagErr.message);
        }
      });
    }

    // Release active call lock & notify connected tabs via SSE
    const lockKey = `${order.store_id}:${oid}`;
    if (ACTIVE_CALL_LOCKS.has(lockKey)) {
      ACTIVE_CALL_LOCKS.delete(lockKey);
      broadcast('cs_call_lock', { storeId: order.store_id, orderId: oid, agent, userId: req.user?.id || 0, active: false });
    }
    broadcast('order_updated', { storeId: order.store_id, orderId: oid, shopifyOrderId: order.shopify_order_id });

    const updatedOrder = db.prepare(`
      SELECT o.*, s.shop_domain, s.store_name
      FROM orders o LEFT JOIN stores s ON s.id = o.store_id
      WHERE o.id = ?
    `).get(oid);

    res.json({
      success: true,
      order: updatedOrder,
      shopifyTagSynced,
      shopifyTagError,
    });
  } catch (err) {
    console.error('[PowerDialer] call-outcome error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// GET /api/orders/call-stats?store_id=1 — Today's PKT CS Power Dialer scorecard
router.get('/call-stats', (req, res) => {
  const sid = Number(req.query.store_id) || 1;
  try {
    const todayPkt = new Date(Date.now() + 5 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const summary = db.prepare(`
      SELECT
        COUNT(*) AS total_calls,
        SUM(CASE WHEN outcome = 'confirmed' THEN 1 ELSE 0 END) AS confirmed,
        SUM(CASE WHEN outcome = 'no_answer' THEN 1 ELSE 0 END) AS no_answer,
        SUM(CASE WHEN outcome = 'phone_off' THEN 1 ELSE 0 END) AS phone_off,
        SUM(CASE WHEN outcome = 'callback' THEN 1 ELSE 0 END) AS callback,
        SUM(CASE WHEN outcome = 'cancelled' THEN 1 ELSE 0 END) AS cancelled,
        ROUND(AVG(CASE WHEN duration_sec > 0 THEN duration_sec ELSE NULL END), 0) AS avg_duration_sec
      FROM cs_call_logs
      WHERE store_id = ? AND substr(created_at, 1, 10) = ?
    `).get(sid, todayPkt) || {};

    const byAgent = db.prepare(`
      SELECT
        agent_name,
        COUNT(*) AS total_calls,
        SUM(CASE WHEN outcome = 'confirmed' THEN 1 ELSE 0 END) AS confirmed,
        SUM(CASE WHEN outcome = 'no_answer' THEN 1 ELSE 0 END) AS no_answer,
        SUM(CASE WHEN outcome = 'cancelled' THEN 1 ELSE 0 END) AS cancelled,
        ROUND(AVG(CASE WHEN duration_sec > 0 THEN duration_sec ELSE NULL END), 0) AS avg_duration_sec
      FROM cs_call_logs
      WHERE store_id = ? AND substr(created_at, 1, 10) = ?
      GROUP BY agent_name
      ORDER BY total_calls DESC
      LIMIT 20
    `).all(sid, todayPkt);

    const total = Number(summary.total_calls) || 0;
    const conf = Number(summary.confirmed) || 0;
    res.json({
      success: true,
      date: todayPkt,
      totalCalls: total,
      confirmed: conf,
      noAnswer: Number(summary.no_answer) || 0,
      phoneOff: Number(summary.phone_off) || 0,
      callback: Number(summary.callback) || 0,
      cancelled: Number(summary.cancelled) || 0,
      confirmRate: total > 0 ? Math.round((conf / total) * 100) : 0,
      avgDurationSec: Number(summary.avg_duration_sec) || 0,
      byAgent,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/orders/backfill-booked-cod — Scan recent PostEx tracked orders (up to 60d) to auto-detect historical custom COD / Advance amounts
router.post('/backfill-booked-cod', async (req, res) => {
  try {
    const storeId = Number(req.body?.store_id || req.query.store_id) || 1;
    const days = Math.min(180, Math.max(7, Number(req.body?.days) || 60));
    const store = db.prepare('SELECT * FROM stores WHERE id = ?').get(storeId);
    if (!store) return res.status(404).json({ success: false, error: 'Store not found' });
    if (Number(store.is_frozen) === 1 || String(store.shop_domain || '').toLowerCase() === '1i7tnb-bb.myshopify.com') {
      return res.json({ success: true, scanned: 0, detected: 0, message: 'Store is frozen — courier scan skipped.' });
    }
    if (!store.postex_token) {
      return res.status(400).json({ success: false, error: 'PostEx API token not configured for this store.' });
    }

    const candidates = db.prepare(`
      SELECT id, ref_number, tracking_number, price, paid_amount, delivery_status
      FROM orders
      WHERE store_id = ?
        AND booked_cod_amount IS NULL
        AND tracking_number IS NOT NULL AND TRIM(tracking_number) NOT IN ('', '—')
        AND (LOWER(COALESCE(courier, '')) IN ('postex', 'post ex') OR courier IS NULL OR TRIM(courier) = '')
        AND LOWER(COALESCE(delivery_status, '')) NOT IN ('cancelled', 'returned', 'return received', 'void', 'voided')
        AND COALESCE(price, 0) > 0.9
        AND ABS(COALESCE(price, 0) - COALESCE(paid_amount, 0)) > 0.9
        AND date(COALESCE(NULLIF(order_date, ''), created_timestamp)) >= date('now', '+5 hours', ?)
      ORDER BY id DESC
      LIMIT 250
    `).all(storeId, `-${days} days`);

    if (!candidates.length) {
      return res.json({ success: true, scanned: 0, detected: 0, message: `All recent (${days}d) PostEx orders already checked.` });
    }

    const fetch = require('../../engines/fetch');
    const { extractCourierCodAmount } = require('../../engines/tracking/statusMapper');
    let rawUrl = store.postex_track_url;
    if (!rawUrl || rawUrl.includes('v3/get-multiple')) {
      rawUrl = 'https://api.postex.pk/services/integration/api/order/v1/track-order/';
    }
    const baseUrl = rawUrl.replace(/\/?$/, '/');

    const updateStmt = db.prepare('UPDATE orders SET booked_cod_amount = COALESCE(booked_cod_amount, ?) WHERE id = ?');
    const detectedList = [];
    let scanned = 0;

    // Safe 5-concurrent batches with explicit 5000ms timeout (Rule 21)
    for (let i = 0; i < candidates.length; i += 5) {
      const batch = candidates.slice(i, i + 5);
      await Promise.allSettled(batch.map(async (ord) => {
        try {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 5000);
          let r;
          try {
            r = await fetch(`${baseUrl}${encodeURIComponent(String(ord.tracking_number).trim())}`, {
              method: 'GET',
              headers: { token: store.postex_token, 'Content-Type': 'application/json' },
              signal: controller.signal,
            });
          } finally {
            clearTimeout(timer);
          }
          if (!r || !r.ok) return;
          scanned++;
          const data = await r.json();
          const detectedCod = extractCourierCodAmount(data, ord.price);
          if (detectedCod !== null) {
            updateStmt.run(detectedCod, ord.id);
            detectedList.push({
              id: ord.id,
              ref_number: ord.ref_number,
              price: ord.price,
              booked_cod_amount: detectedCod,
              advance_diff: Math.round((ord.price - detectedCod) * 100) / 100,
            });
          }
        } catch (_) {}
      }));
    }

    res.json({
      success: true,
      scanned,
      totalCandidates: candidates.length,
      detected: detectedList.length,
      orders: detectedList,
      message: detectedList.length > 0
        ? `Detected ${detectedList.length} advance/custom-COD order(s) out of ${scanned} scanned.`
        : `Scanned ${scanned} recent PostEx orders — no new unrecorded advances found.`,
    });
  } catch (err) {
    console.error('[backfill-booked-cod] Error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// City -> Pakistan Courier Hub Code dictionary (matches PostEx / Instaworld routing headers)
const PAK_CITY_HUB_CODES = {
  islamabad: 'ISB', rawalpindi: 'RWP', karachi: 'KHI', lahore: 'LHE', bhakkar: 'BKR',
  faisalabad: 'FSD', multan: 'MLT', hyderabad: 'HYD', peshawar: 'PEW', quetta: 'QTA',
  gujranwala: 'GUJ', sialkot: 'SKT', bahawalpur: 'BWP', sargodha: 'SGD', abbottabad: 'ATD',
  jhelum: 'JLM', sahiwal: 'SWL', mardan: 'MDN', gujrat: 'GRT', okara: 'OKR', kasur: 'KSR',
  sheikhupura: 'SKP', 'rahim yar khan': 'RYK', sukkur: 'SKZ', larkana: 'LKA', mirpur: 'MPR',
  muzaffarabad: 'MZD', 'dera ghazi khan': 'DGK', 'wah cantt': 'WAH', attock: 'ATK',
  chakwal: 'CWL', mianwali: 'MWI', khanewal: 'KWL', jhang: 'JHG', vehari: 'VHR',
  burewala: 'BRW', chiniot: 'CNT', hafizabad: 'HFB', 'mandi bahauddin': 'MBD', narowal: 'NRW',
  daska: 'DSK', kamoke: 'KMK', wazirabad: 'WZD', sadiqabad: 'SDQ', nawabshah: 'WNS',
  ghotki: 'GTK', dadu: 'DDU', jacobabad: 'JCB', kohat: 'KHT', swat: 'SWT', mingora: 'MGR',
  haripur: 'HRP', mansehra: 'MNS', bannu: 'BNU', 'dera ismail khan': 'DIK', gilgit: 'GIL',
  skardu: 'KDU', bahawalnagar: 'BWN', pakpattan: 'PKP', lodhran: 'LDR', layyah: 'LYH',
  muzaffargarh: 'MZG', 'toba tek singh': 'TTS', gojra: 'GJR', kamalia: 'KML',
  'mirpur khas': 'MPK', taxila: 'TXL', hasanabdal: 'HBL', nowshera: 'NSR', charsadda: 'CSD',
  swabi: 'SWB', kotli: 'KTL', bhimber: 'BMB', lalamusa: 'LLM', kharian: 'KHR',
  patoki: 'PTK', pattoki: 'PTK', murree: 'MRE', muridke: 'MRK', jarawala: 'JRW', jaranwala: 'JRW',
  arifwala: 'AFW', chichawatni: 'CCW', chishtian: 'CST', hasilpur: 'HSP',
};

function resolveCityHubCode(cityName) {
  const raw = String(cityName || '').trim();
  if (!raw) return 'PAK';
  const key = raw.toLowerCase().replace(/\s+/g, ' ');
  if (PAK_CITY_HUB_CODES[key]) return PAK_CITY_HUB_CODES[key];
  const letters = raw.replace(/[^a-zA-Z]/g, '').toUpperCase();
  return (letters.slice(0, 3) || 'PAK');
}

function normalizeLabelPhone(rawPhone) {
  const digits = String(rawPhone || '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('92')) return `0${digits.slice(2)}`;
  if (digits.length === 10 && digits.startsWith('3')) return `0${digits}`;
  return digits || String(rawPhone || '').trim();
}

function formatPktDateSlash(rawDateStr) {
  try {
    let d;
    if (rawDateStr && /^\d{4}-\d{2}-\d{2}/.test(String(rawDateStr).trim())) {
      const s = String(rawDateStr).trim();
      if (s.length === 10) {
        const [y, m, day] = s.split('-');
        return `${day}/${m}/${y}`;
      }
      const parsed = new Date(s.includes('T') || s.includes('Z') ? s : `${s.replace(' ', 'T')}Z`);
      if (!isNaN(parsed.getTime())) {
        d = new Date(parsed.getTime() + 5 * 60 * 60 * 1000);
      }
    }
    if (!d) d = new Date(Date.now() + 5 * 60 * 60 * 1000);
    const dd = String(d.getUTCDate()).padStart(2, '0');
    const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
    const yyyy = d.getUTCFullYear();
    return `${dd}/${mm}/${yyyy}`;
  } catch (_) {
    const now = new Date(Date.now() + 5 * 60 * 60 * 1000);
    return `${String(now.getUTCDate()).padStart(2, '0')}/${String(now.getUTCMonth() + 1).padStart(2, '0')}/${now.getUTCFullYear()}`;
  }
}

// Lightweight 10-min TTL cache for PostEx registered pickup addresses (keeps Railway RAM & latency tiny)
const postExPickupCache = new Map();
async function getCachedPostExPickups(store) {
  if (!store?.postex_token) return [];
  const key = String(store.id);
  const cached = postExPickupCache.get(key);
  if (cached && (Date.now() - cached.ts < 10 * 60 * 1000)) return cached.list;
  try {
    const { fetchPostExPickupAddresses } = require('../../engines/postex');
    const list = await Promise.race([
      fetchPostExPickupAddresses(store),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 4000))
    ]);
    const clean = Array.isArray(list) ? list : [];
    postExPickupCache.set(key, { ts: Date.now(), list: clean });
    return clean;
  } catch (_) {
    return cached?.list || [];
  }
}

// POST /api/orders/shipping-labels — Build A4 3-Up PostEx & Instaworld Shipping Label Data + ISO QR SVGs
router.post('/shipping-labels', async (req, res) => {
  try {
    const { ids, store_id, today_only = false } = req.body || {};
    let rows = [];

    if (Array.isArray(ids) && ids.length > 0) {
      const cleanIds = ids.map((x) => Number(x)).filter((n) => Number.isFinite(n) && n > 0).slice(0, 300);
      if (cleanIds.length === 0) return res.status(400).json({ success: false, error: 'Valid order IDs required' });
      const ph = cleanIds.map(() => '?').join(',');
      const fetched = db.prepare(`
        SELECT o.*,
               s.store_name, s.shop_domain, s.postex_token, s.postex_pickup_code,
               s.instaworld_pickup_address, s.default_courier_remarks
        FROM orders o
        LEFT JOIN stores s ON s.id = o.store_id
        WHERE o.id IN (${ph})
      `).all(...cleanIds);
      // Preserve selection order
      const byId = new Map(fetched.map((r) => [r.id, r]));
      rows = cleanIds.map((id) => byId.get(id)).filter(Boolean);
    } else if (today_only) {
      const targetStoreId = Number(store_id) || 1;
      const todayPkt = new Date(Date.now() + 5 * 60 * 60 * 1000).toISOString().slice(0, 10);
      rows = db.prepare(`
        SELECT o.*,
               s.store_name, s.shop_domain, s.postex_token, s.postex_pickup_code,
               s.instaworld_pickup_address, s.default_courier_remarks
        FROM orders o
        LEFT JOIN stores s ON s.id = o.store_id
        WHERE o.store_id = ?
          AND TRIM(COALESCE(o.tracking_number, '')) != ''
          AND LOWER(COALESCE(o.delivery_status, '')) NOT IN ('cancelled', 'delivered', 'returned', 'return received')
          AND (
            substr(datetime(o.status_date, '+5 hours'), 1, 10) = ?
            OR substr(COALESCE(o.order_date, ''), 1, 10) = ?
            OR LOWER(COALESCE(o.delivery_status, '')) = 'booked'
          )
        ORDER BY o.status_date DESC, o.id DESC
        LIMIT 200
      `).all(targetStoreId, todayPkt, todayPkt);
    } else {
      return res.status(400).json({ success: false, error: 'ids array or today_only=true required' });
    }

    // Fetch pickup address metadata per distinct store (PostEx registered contact + pickup/return address)
    const storeMap = new Map();
    for (const r of rows) {
      if (r.store_id && !storeMap.has(r.store_id)) {
        storeMap.set(r.store_id, {
          id: r.store_id,
          store_name: r.store_name,
          shop_domain: r.shop_domain,
          postex_token: r.postex_token,
          postex_pickup_code: r.postex_pickup_code,
          instaworld_pickup_address: r.instaworld_pickup_address,
          default_courier_remarks: r.default_courier_remarks,
        });
      }
    }
    const pickupsByStore = new Map();
    await Promise.all(Array.from(storeMap.values()).map(async (st) => {
      const list = await getCachedPostExPickups(st);
      pickupsByStore.set(st.id, list);
    }));

    const QRCode = require('qrcode');
    const labels = [];

    for (const o of rows) {
      const tracking = String(o.tracking_number || '').trim();
      const orderRef = String(o.ref_number || o.shopify_order_id || o.id).replace(/^#/, '').trim();
      const courierRaw = String(o.courier || '').trim();
      const cLow = courierRaw.toLowerCase();
      const courierKey = cLow.includes('insta') || ['trax', 'leopards', 'tcs', 'callcourier', 'm&p'].includes(cLow)
        ? 'instaworld'
        : cLow.includes('postex') || cLow.includes('post ex') || (tracking.length === 14 && tracking.startsWith('2'))
          ? 'postex'
          : (courierRaw ? 'other' : 'postex');

      // Parse line items for exact Pieces count and Order Details string
      let pieces = 0;
      let detailsParts = [];
      if (o.line_items) {
        try {
          const arr = typeof o.line_items === 'string' ? JSON.parse(o.line_items) : o.line_items;
          if (Array.isArray(arr) && arr.length > 0) {
            for (const it of arr) {
              const qty = Math.max(1, parseInt(it.quantity, 10) || 1);
              pieces += qty;
              const t = String(it.title || it.name || '').trim();
              const v = String(it.variant_title || it.variant || '').trim();
              const full = v && v.toLowerCase() !== 'default title' && v.toLowerCase() !== 'default'
                ? `${t} - ${v}`
                : t;
              if (full) detailsParts.push(`${full} (x${qty})`);
            }
          }
        } catch (_) {}
      }
      if (pieces <= 0) pieces = Math.max(1, parseInt(o.items_count, 10) || 1);
      const orderDetails = detailsParts.length > 0
        ? detailsParts.join(', ')
        : String(o.product_titles || 'General Items').trim();

      // Resolve exact COD Amount (matches booked_cod_amount if set, including 0.00/- for prepaid!)
      const finStatus = String(o.financial_status || '').toLowerCase();
      const isPrepaid = finStatus === 'paid' || finStatus === 'authorized';
      let amountNum = 0;
      if (o.booked_cod_amount !== null && o.booked_cod_amount !== undefined && o.booked_cod_amount !== '' && Number.isFinite(Number(o.booked_cod_amount))) {
        amountNum = Math.max(0, Number(o.booked_cod_amount));
      } else if (isPrepaid) {
        amountNum = 0;
      } else {
        amountNum = Math.max(0, parseFloat(o.price) || 0);
      }

      // Resolve Shipper Info from PostEx registered pickup location / Store config
      const pickups = pickupsByStore.get(o.store_id) || [];
      const targetCode = String(o.pickup_address_code || o.postex_pickup_code || '').trim().toLowerCase();
      const matchedPickup = (targetCode && pickups.find((p) => String(p.addressCode || '').toLowerCase() === targetCode)) || pickups[0] || null;

      const rawStoreName = String(o.store_name || '').trim();
      const defaultBrandName = rawStoreName.toLowerCase() === 'trace'
        ? 'TRACE.PK'
        : (rawStoreName ? rawStoreName.toUpperCase() : 'TRACE.PK');
      const shipperName = defaultBrandName;
      const shipperContact = matchedPickup?.phone1 || matchedPickup?.phone2 || '';
      const pickupAddress = courierKey === 'instaworld'
        ? (String(o.pickup_address_code || o.instaworld_pickup_address || matchedPickup?.address || '').trim())
        : (matchedPickup?.address || String(o.instaworld_pickup_address || '').trim());
      const returnAddress = matchedPickup?.address || pickupAddress;
      const originCity = matchedPickup?.cityName || 'Lahore';

      const qrPayload = tracking || orderRef;
      let qrSvg = '';
      try {
        qrSvg = await QRCode.toString(qrPayload, {
          type: 'svg',
          margin: 0,
          errorCorrectionLevel: 'M',
          color: { dark: '#000000', light: '#ffffff' }
        });
      } catch (_) {}

      labels.push({
        id: o.id,
        store_id: o.store_id,
        courier: courierRaw || (courierKey === 'instaworld' ? 'Instaworld' : 'PostEx'),
        courier_key: courierKey,
        delivery_status: o.delivery_status || '',
        has_tracking: Boolean(tracking),
        order_ref: orderRef,
        tracking_number: tracking,
        hub_code: resolveCityHubCode(o.city),
        consignee_name: String(o.customer_name || 'Customer').trim(),
        consignee_phone: normalizeLabelPhone(o.phone),
        delivery_address: String(o.address || '').trim(),
        shipper_name: shipperName,
        shipper_contact: shipperContact,
        pickup_address: pickupAddress,
        return_address: returnAddress,
        pieces,
        origin: originCity,
        destination: String(o.city || '').trim(),
        return_city: '',
        remarks: String(o.courier_remarks || o.default_courier_remarks || '').trim(),
        amount: amountNum,
        amount_formatted: `${amountNum.toFixed(2)}/-`,
        date_formatted: formatPktDateSlash(o.status_date || o.order_date),
        order_type: String(o.postex_order_type || 'Normal').trim() || 'Normal',
        order_details: orderDetails,
        qr_svg: qrSvg,
      });
    }

    res.json({
      success: true,
      total: labels.length,
      trackedCount: labels.filter((l) => l.has_tracking).length,
      untrackedCount: labels.filter((l) => !l.has_tracking).length,
      labels,
    });
  } catch (err) {
    console.error('[shipping-labels] Error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
