const express = require('express');
const router = express.Router();
const db = require('../../db');
const fetch = typeof globalThis.fetch === 'function' ? globalThis.fetch : require('node-fetch');
const { broadcast } = require('../../sse');
const { getOrderFilters } = require('../../services/orderFilterBuilder');

const ALLOWED_IMAGE_PROXY_HOSTS = ['cdn.shopify.com'];
const IMAGE_PROXY_TIMEOUT_MS = 6500;
const IMAGE_PROXY_MAX_BYTES = 5 * 1024 * 1024; // 5MB cap to protect Railway RAM

function isAllowedImageHost(hostname) {
  const host = String(hostname || '').toLowerCase();
  return (
    ALLOWED_IMAGE_PROXY_HOSTS.includes(host) ||
    host.endsWith('.shopify.com') ||
    host.endsWith('.myshopify.com')
  );
}

// Helper: Fill missing item image_url from local product_master_costs & products tables (3-tier: variant_id -> sku -> title)
function enrichItemsWithLocalImages(storeId, items) {
  if (!Array.isArray(items) || items.length === 0) return items;
  const needsLookup = items.some(it => !(it.image_url || it.image || it.src || it.variant_image_url));
  if (!needsLookup || !storeId) return items;

  const sid = Number(storeId);
  const byVariant = new Map();
  const bySku = new Map();
  const byFullTitle = new Map();
  const byTitle = new Map();

  const register = (img, variantId, sku, parentTitle, variantTitle) => {
    if (!img) return;
    if (variantId) {
      const cleanV = String(variantId).includes('/') ? String(variantId).split('/').pop() : String(variantId);
      if (cleanV && !byVariant.has(cleanV)) byVariant.set(cleanV, img);
    }
    if (sku) {
      const s = String(sku).trim().toLowerCase();
      if (s && !bySku.has(s)) bySku.set(s, img);
    }
    const p = String(parentTitle || '').trim().toLowerCase();
    const v = String(variantTitle || '').trim().toLowerCase();
    if (p && v && v !== 'default title') {
      const full = `${p} ${v}`;
      if (!byFullTitle.has(full)) byFullTitle.set(full, img);
    }
    if (p && !byTitle.has(p)) byTitle.set(p, img);
  };

  try {
    const pmcRows = db.prepare(`
      SELECT shopify_variant_id, sku, parent_title, variant_title, variant_image_url
      FROM product_master_costs
      WHERE store_id = ? AND variant_image_url IS NOT NULL AND variant_image_url != ''
    `).all(sid);
    for (const r of pmcRows) {
      register(r.variant_image_url, r.shopify_variant_id, r.sku, r.parent_title, r.variant_title);
    }
  } catch (_) {}

  try {
    const prodRows = db.prepare(`
      SELECT shopify_variant_id, sku, title, image_url
      FROM products
      WHERE store_id = ? AND image_url IS NOT NULL AND image_url != ''
    `).all(sid);
    for (const r of prodRows) {
      const baseTitle = String(r.title || '').replace(/\s*\([^)]*\)\s*$/, '').trim();
      register(r.image_url, r.shopify_variant_id, r.sku, baseTitle || r.title, '');
      register(r.image_url, r.shopify_variant_id, r.sku, r.title, '');
    }
  } catch (_) {}

  return items.map(it => {
    const existing = it.image_url || it.image || it.src || it.variant_image_url;
    if (existing) return { ...it, image_url: existing };

    const rawV = it.variant_id ? String(it.variant_id) : '';
    const cleanV = rawV.includes('/') ? rawV.split('/').pop() : rawV;
    const skuKey = String(it.sku || '').trim().toLowerCase();
    const titleKey = String(it.title || it.name || '').trim().toLowerCase();
    const variantKey = String(it.variant_title || '').trim().toLowerCase();
    const fullKey = (titleKey && variantKey && variantKey !== 'default title') ? `${titleKey} ${variantKey}` : '';

    const resolved =
      (cleanV && byVariant.get(cleanV)) ||
      (skuKey && bySku.get(skuKey)) ||
      (fullKey && byFullTitle.get(fullKey)) ||
      (titleKey && byTitle.get(titleKey)) ||
      null;

    return resolved ? { ...it, image_url: resolved } : it;
  });
}

// GET /api/orders/image-proxy?url=... - Same-origin CORS-safe proxy strictly for Shopify CDN product images
router.get('/image-proxy', async (req, res) => {
  const rawUrl = String(req.query.url || '').trim();
  if (!rawUrl) return res.status(400).json({ error: 'url query param required' });

  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch (_) {
    return res.status(400).json({ error: 'Invalid image URL' });
  }

  if (parsed.protocol !== 'https:' || !isAllowedImageHost(parsed.hostname)) {
    return res.status(403).json({ error: 'Host not allowed for image proxy' });
  }

  // Request resized ~600px version from Shopify CDN for fast & lightweight collage rendering
  if (parsed.hostname.toLowerCase() === 'cdn.shopify.com' && !parsed.searchParams.has('width')) {
    parsed.searchParams.set('width', '600');
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), IMAGE_PROXY_TIMEOUT_MS);
    let upstream;
    try {
      upstream = await fetch(parsed.toString(), {
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; TraceERP/1.0)',
          'Accept': 'image/png,image/jpeg,image/webp,image/*;q=0.8'
        }
      });
    } finally {
      clearTimeout(timer);
    }

    if (!upstream.ok) {
      return res.status(upstream.status).json({ error: `Upstream image HTTP ${upstream.status}` });
    }

    const contentType = upstream.headers.get('content-type') || 'image/jpeg';
    if (!contentType.toLowerCase().startsWith('image/')) {
      return res.status(415).json({ error: 'Upstream resource is not an image' });
    }

    const contentLen = parseInt(upstream.headers.get('content-length') || '0', 10);
    if (contentLen > IMAGE_PROXY_MAX_BYTES) {
      return res.status(413).json({ error: 'Image exceeds size limit' });
    }

    const arrayBuf = await upstream.arrayBuffer();
    const buf = Buffer.from(arrayBuf);
    if (buf.length > IMAGE_PROXY_MAX_BYTES) {
      return res.status(413).json({ error: 'Image exceeds size limit' });
    }

    res.setHeader('Content-Type', contentType);
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    return res.send(buf);
  } catch (err) {
    return res.status(502).json({ error: `Image proxy failed: ${err.message}` });
  }
});

// GET /api/orders/tags - Fetch unique Shopify tags for active store
router.get('/tags', (req, res) => {
  const { store_id } = req.query;
  if (!store_id) return res.status(400).json({ error: 'store_id required' });

  try {
    const rows = db.prepare(`
      SELECT tags FROM orders 
      WHERE store_id = ? AND tags IS NOT NULL AND tags != ''
    `).all(Number(store_id));

    const tagSet = new Set();
    rows.forEach(r => {
      if (r.tags) {
        r.tags.split(',').forEach(t => {
          const cleaned = t.trim();
          if (cleaned) tagSet.add(cleaned);
        });
      }
    });

    res.json(Array.from(tagSet).sort());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});



// GET /api/orders/history-search - Deep search customer history across ALL stores
router.get('/history-search', (req, res) => {
  const { phone, email, name } = req.query;
  if (!phone && !email && !name) return res.status(400).json({ error: 'Search term required' });

  try {
    let whereClauses = [];
    let params = [];

    // Dual-Key Lookup logic (phone OR email)
    let dualKeys = [];
    if (phone && phone.trim() && phone.trim() !== 'null' && phone.trim() !== 'undefined') {
      const cleanPhoneVal = phone.trim().replace(/\D/g, '');
      if (cleanPhoneVal.length >= 10) {
        dualKeys.push('(o.phone IS NOT NULL AND o.phone != \'\' AND SUBSTR(REPLACE(REPLACE(REPLACE(REPLACE(o.phone, \' \', \'\'), \'-\', \'\'), \'+\', \'\'), \'(\', \'\'), -10) = ?)');
        params.push(cleanPhoneVal.slice(-10));
      } else {
        dualKeys.push('o.phone = ?');
        params.push(phone.trim());
      }
    }
    if (email && email.trim() && email.trim() !== 'null' && email.trim() !== 'undefined') {
      dualKeys.push('o.email = ?');
      params.push(email.trim());
    }

    if (dualKeys.length > 0) {
      whereClauses.push(`(${dualKeys.join(' OR ')})`);
    } else if (name && name.trim()) {
      whereClauses.push('o.customer_name LIKE ?');
      params.push(`%${name.trim()}%`);
    }

    if (whereClauses.length === 0) {
      return res.status(400).json({ error: 'Valid search term required' });
    }

    const orders = db.prepare(`
      SELECT o.*, s.shop_domain, s.store_name 
      FROM orders o 
      JOIN stores s ON o.store_id = s.id 
      WHERE ${whereClauses.join(' AND ')}
      ORDER BY o.order_date DESC
    `).all(...params);
    res.json({ orders });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /api/orders/all-ids?store_id=1&... (same filters as /)
router.get('/all-ids', (req, res) => {
  const { store_id } = req.query;
  if (!store_id) return res.status(400).json({ error: 'store_id required' });
  const { where, queryParams } = getOrderFilters(req);
  const rows = db.prepare(`SELECT o.id FROM orders o WHERE ${where}`).all(...queryParams);
  res.json({ ids: rows.map(r => r.id) });
});

// GET /api/orders/backlog-dates?store_id=1
router.get('/backlog-dates', (req, res) => {
  const { store_id } = req.query;
  if (!store_id) return res.status(400).json({ error: 'store_id required' });
  try {
    const rows = db.prepare(`
      SELECT order_date
      FROM orders
      WHERE store_id = ?
        AND LOWER(delivery_status) LIKE '%pending%'
        AND (tracking_number IS NULL OR tracking_number = '' OR tracking_number = '—' OR LENGTH(tracking_number) <= 3)
        AND (courier IS NULL OR courier = '' OR courier = '—')
        AND LOWER(delivery_status) NOT LIKE '%booked%'
        AND LOWER(delivery_status) NOT LIKE '%picked%'
        AND LOWER(delivery_status) NOT LIKE '%transit%'
        AND LOWER(delivery_status) NOT LIKE '%attempt%'
        AND LOWER(delivery_status) NOT LIKE '%delivered%'
        AND LOWER(delivery_status) NOT LIKE '%return%'
        AND LOWER(delivery_status) NOT LIKE '%cancel%'
        AND LOWER(delivery_status) NOT LIKE '%warehouse%'
        AND LOWER(delivery_status) NOT LIKE '%available%'
    `).all(Number(store_id));
    res.json({ dates: rows.map(r => r.order_date).filter(Boolean) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});


// GET /api/orders/:id/customer-intelligence
router.get('/:id/customer-intelligence', (req, res) => {
  const { id } = req.params;
  try {
    const order = db.prepare(`SELECT store_id, phone, customer_name FROM orders WHERE id = ?`).get(id);
    if (!order || !order.phone) {
      return res.json({ total: 0, delivered: 0, returned: 0, rto_rate: 0, blacklist: false });
    }

    const cleanPhone = order.phone.replace(/\D/g, '').slice(-10);
    const history = db.prepare(`
      SELECT delivery_status 
      FROM orders 
      WHERE store_id = ? AND phone LIKE ?
    `).all(order.store_id, `%${cleanPhone}%`);

    let total = history.length;
    let delivered = history.filter(h => (h.delivery_status || '').toLowerCase().includes('delivered')).length;
    let returned = history.filter(h => (h.delivery_status || '').toLowerCase().includes('returned') || (h.delivery_status || '').toLowerCase().includes('refused')).length;
    let rto_rate = total > 0 ? Math.round((returned / total) * 100) : 0;

    const bl = db.prepare(`SELECT id FROM blacklist WHERE store_id = ? AND tracking_number IN (SELECT tracking_number FROM orders WHERE store_id = ? AND phone LIKE ?)`).get(order.store_id, order.store_id, `%${cleanPhone}%`);

    res.json({ total, delivered, returned, rto_rate, blacklist: !!bl });
  } catch (err) {
    console.error('Customer intelligence error:', err);
    res.status(500).json({ error: 'Server error fetching customer intelligence' });
  }
});

// Simple in-memory count cache (10s TTL) to avoid double COUNT(*) on same filters
const _countCache = new Map();
const COUNT_CACHE_TTL = 10000; // 10 seconds

// GET /api/orders?store_id=1&page=1&limit=100&status=&search=&start_date=&end_date=
router.get('/', (req, res) => {
  try {
    const { store_id, page = 1, limit = 100 } = req.query;
    if (!store_id) return res.status(400).json({ error: 'store_id required' });
    
    const { where, queryParams } = getOrderFilters(req);
    const offset = (parseInt(page) - 1) * parseInt(limit);

    // Dynamic Sorting
    const allowedSortCols = [
      'order_date', 
      'created_timestamp', 
      'price', 
      'delivery_status', 
      'customer_name', 
      'cost', 
      'courier_fee', 
      'profit',
      'ref_number',
      'phone',
      'address',
      'city',
      'tracking_number',
      'courier',
      'courier_status',
      'payment_status',
      'paid_amount',
      'order_source',
      'status_date',
      'payment_ref',
      'payment_date',
      'postex_weight',
      'notes'
    ];
    const { sort: sortCol = 'created_timestamp', sort_dir = 'DESC' } = req.query;
    const safeSort = allowedSortCols.includes(sortCol) ? sortCol : 'created_timestamp';
    const safeDir = sort_dir.toUpperCase() === 'ASC' ? 'ASC' : 'DESC';

    let sortExpression = `o.${safeSort}`;
    if (safeSort === 'profit') {
      sortExpression = `(COALESCE(o.price, 0) - COALESCE(o.cost, 0) - COALESCE(o.courier_fee, 0))`;
    }

    // COUNT cache: avoid hitting DB on every page change for same filter
    const cacheKey = `${where}::${JSON.stringify(queryParams)}`;
    const now = Date.now();
    let totalCount;
    const cached = _countCache.get(cacheKey);
    if (cached && (now - cached.ts) < COUNT_CACHE_TTL) {
      totalCount = cached.count;
    } else {
      const countRow = db.prepare(`SELECT COUNT(*) as count FROM orders o WHERE ${where}`).get(...queryParams);
      totalCount = countRow.count;
      _countCache.set(cacheKey, { count: totalCount, ts: now });
      if (_countCache.size > 100) {
        const oldestKey = _countCache.keys().next().value;
        _countCache.delete(oldestKey);
      }
    }

    // ⚡ High-Speed Main Page Query (ZERO per-row correlated subqueries — avoids 250×34k full table scans)
    const orders = db.prepare(`
      SELECT o.*, s.shop_domain, s.store_name
      FROM orders o
      JOIN stores s ON o.store_id = s.id
      WHERE ${where}
      ORDER BY ${sortExpression} ${safeDir}
      LIMIT ? OFFSET ?
    `).all(...queryParams, parseInt(limit), offset);

    // ── Batched Enrichment (Customer Order Count only — WA Bot queries removed) ──
    // Runs only for the 50–250 returned rows using indexed IN (...) batches instead of correlated subqueries.
    if (orders.length > 0) {
      const CHUNK_SIZE = 400;
      const normPhone10 = (p) => (p ? String(p).replace(/[\s\-+(]/g, '').slice(-10) : '');

      // Batched customer_order_count (matches normalized phone last-10 OR exact email, deduped by order id)
      try {
        const uniquePhone10s = [];
        const phone10Seen = new Set();
        const uniqueEmails = [];
        const emailSeen = new Set();

        for (const o of orders) {
          if (o.phone && o.phone !== '') {
            const p10 = normPhone10(o.phone);
            if (p10 && !phone10Seen.has(p10)) {
              phone10Seen.add(p10);
              uniquePhone10s.push(p10);
            }
          }
          if (o.email && o.email !== '') {
            if (!emailSeen.has(o.email)) {
              emailSeen.add(o.email);
              uniqueEmails.push(o.email);
            }
          }
        }

        const phoneOrderIds = new Map();
        for (let i = 0; i < uniquePhone10s.length; i += CHUNK_SIZE) {
          const chunk = uniquePhone10s.slice(i, i + CHUNK_SIZE);
          const ph = chunk.map(() => '?').join(',');
          const rows = db.prepare(`
            SELECT id, SUBSTR(REPLACE(REPLACE(REPLACE(REPLACE(phone, ' ', ''), '-', ''), '+', ''), '(', ''), -10) AS p10
            FROM orders
            WHERE SUBSTR(REPLACE(REPLACE(REPLACE(REPLACE(phone, ' ', ''), '-', ''), '+', ''), '(', ''), -10) IN (${ph})
          `).all(...chunk);
          for (const r of rows) {
            let set = phoneOrderIds.get(r.p10);
            if (!set) { set = new Set(); phoneOrderIds.set(r.p10, set); }
            set.add(r.id);
          }
        }

        const emailOrderIds = new Map();
        for (let i = 0; i < uniqueEmails.length; i += CHUNK_SIZE) {
          const chunk = uniqueEmails.slice(i, i + CHUNK_SIZE);
          const ph = chunk.map(() => '?').join(',');
          const rows = db.prepare(`
            SELECT id, email
            FROM orders
            WHERE email IN (${ph})
          `).all(...chunk);
          for (const r of rows) {
            let set = emailOrderIds.get(r.email);
            if (!set) { set = new Set(); emailOrderIds.set(r.email, set); }
            set.add(r.id);
          }
        }

        for (const o of orders) {
          const pSet = (o.phone && o.phone !== '') ? phoneOrderIds.get(normPhone10(o.phone)) : null;
          const eSet = (o.email && o.email !== '') ? emailOrderIds.get(o.email) : null;
          if (pSet && eSet) {
            const merged = new Set(pSet);
            for (const id of eSet) merged.add(id);
            o.customer_order_count = merged.size;
          } else if (pSet) {
            o.customer_order_count = pSet.size;
          } else if (eSet) {
            o.customer_order_count = eSet.size;
          } else {
            o.customer_order_count = 0;
          }
        }
      } catch (cntErr) {
        console.warn('[Customer Count Merge] Skipped:', cntErr.message);
        for (const o of orders) o.customer_order_count = 1;
      }
    }

    res.json({ 
      orders, 
      total: totalCount, 
      page: parseInt(page), 
      limit: parseInt(limit),
      debugWhere: where
    });
  } catch (err) {
    console.error('Error fetching orders:', err);
    res.status(500).json({ error: 'Failed to fetch orders due to database error' });
  }
});

// GET /api/orders/:id/history - Fetch version history for an order
router.get('/:id/history', (req, res) => {
  try {
    const history = db.db.prepare(`
      SELECT h.*, u.username 
      FROM order_history h
      LEFT JOIN users u ON h.user_id = u.id
      WHERE h.order_id = ?
      ORDER BY h.created_at DESC
    `).all(req.params.id);
    res.json({ history });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/orders/:id/details - Fetch full order from Shopify (on-demand)
router.get('/:id/details', async (req, res) => {
  const order = db.prepare('SELECT o.*, s.shop_domain, s.access_token FROM orders o JOIN stores s ON o.store_id = s.id WHERE o.id = ?').get(req.params.id);
  if (!order) return res.status(404).json({ error: 'Order not found' });

  try {
    const shopifyUrl = `https://${order.shop_domain}/admin/api/2024-10/orders/${order.shopify_order_id}.json`;
    const sRes = await fetch(shopifyUrl, { headers: { 'X-Shopify-Access-Token': order.access_token } });
    const sData = await sRes.json();
    if (!sData.order) throw new Error('Shopify order not found');

    const shopifyOrder = sData.order;
    const { mapShopifyStatus } = require('../../engines/shopify');
    const newStatus = mapShopifyStatus(shopifyOrder);
    
    // Check if we should update the status (never downgrade Confirmed/Booked or tracked orders to Pending)
    const { isFinalStatus } = require('../../engines/tracking/statusMapper');
    const isProtected = isFinalStatus(order.delivery_status);
    const currentLower = String(order.delivery_status || '').toLowerCase();
    const isLocallyAdvanced = Boolean(order.tracking_number) || Boolean(order.confirmed_at) || ['confirmed', 'booked'].includes(currentLower);
    
    if (!isProtected && !isLocallyAdvanced && newStatus !== order.delivery_status) {
      db.prepare('UPDATE orders SET delivery_status = ?, status_date = datetime("now") WHERE id = ?').run(newStatus, order.id);
      order.delivery_status = newStatus;
    }

    // 🚀 GOD-TIER IMAGE RESOLVER: Use GraphQL for batch accuracy & speed
    const { fetchVariantImagesGraphQL } = require('../../engines/shopify');
    const variantIds = shopifyOrder.line_items.map(li => li.variant_id);
    const imageMap = await fetchVariantImagesGraphQL(order.shop_domain, order.access_token, variantIds);

    let lineItems = shopifyOrder.line_items.map(item => {
      const qty = item.current_quantity !== undefined ? item.current_quantity : item.quantity;
      return {
        id: item.id,
        variant_id: item.variant_id,
        product_id: item.product_id,
        title: item.title,
        sku: item.sku,
        quantity: qty,
        price: item.price,
        variant_title: item.variant_title,
        image_url: imageMap[String(item.variant_id)] || null
      };
    }).filter(item => item.quantity > 0);

    // Fallback: fill any remaining missing images from local product_master_costs / products catalog
    lineItems = enrichItemsWithLocalImages(order.store_id, lineItems);

    // 💾 SMART PERSISTENCE: Save to local DB so next time is INSTANT
    db.prepare("UPDATE orders SET line_items = ? WHERE id = ?").run(JSON.stringify(lineItems), order.id);

    // Extract and flatten customer/price info from Shopify
    const sa = shopifyOrder.shipping_address || {};
    const customer_name = sa.name || `${sa.first_name || ''} ${sa.last_name || ''}`.trim() || order.customer_name;
    const phone = sa.phone || order.phone;
    const address = `${sa.address1 || ''} ${sa.address2 || ''}`.trim() || order.address;
    const city = sa.city || order.city;
    const price = order.is_cs_edited === 1 
      ? order.price 
      : (parseFloat(shopifyOrder.current_total_price || shopifyOrder.total_price) || order.price);
    const ref_number = shopifyOrder.name || order.ref_number;
    const notes = shopifyOrder.note !== undefined && shopifyOrder.note !== null ? shopifyOrder.note : (order.notes || '');

    // Update local database with full fresh info
    db.prepare(`
      UPDATE orders SET 
        customer_name = ?, 
        phone = ?, 
        address = ?, 
        city = ?, 
        price = ?, 
        ref_number = ?,
        notes = ?,
        line_items = ?
      WHERE id = ?
    `).run(customer_name, phone, address, city, price, ref_number, notes, JSON.stringify(lineItems), order.id);

    // Return the flattened object for the frontend (strip store access_token!)
    const { access_token: _strippedToken, ...safeOrder } = order;
    const updatedOrder = {
      ...shopifyOrder,
      ...safeOrder,
      tags: shopifyOrder.tags !== undefined ? shopifyOrder.tags : safeOrder.tags,
      shopify_order_id: shopifyOrder.id || safeOrder.shopify_order_id,
      customer_name,
      phone,
      address,
      city,
      price,
      ref_number,
      notes,
      line_items: lineItems,
      line_items_parsed: lineItems
    };

    res.json(updatedOrder);
  } catch (err) {
    console.warn(`Shopify live fetch failed for order ${order.id}: ${err.message}. Returning local SQLite order.`);
    let parsedItems = [];
    try {
      parsedItems = typeof order.line_items === 'string' ? JSON.parse(order.line_items) : (order.line_items || []);
    } catch(e) {}
    if ((!parsedItems || parsedItems.length === 0) && order.product_titles) {
      parsedItems = String(order.product_titles).split(',').map(raw => {
        const clean = raw.trim();
        const qtyMatch = clean.match(/\(x(\d+)\)$/i);
        const qty = qtyMatch ? parseInt(qtyMatch[1], 10) : 1;
        const title = clean.replace(/\s*\(x\d+\)$/i, '').trim();
        return { title, quantity: qty };
      }).filter(it => it.title);
    }
    parsedItems = enrichItemsWithLocalImages(order.store_id, parsedItems);
    const { access_token: _strippedFallbackToken, ...safeOrder } = order;
    res.json({
      ...safeOrder,
      line_items: parsedItems,
      line_items_parsed: parsedItems,
      fallback_local: true
    });
  }
});

// GET /api/orders/export?store_id=1 - Export all orders as JSON for CSV download
router.get('/export', (req, res) => {
  const { store_id } = req.query;
  if (!store_id) return res.status(400).json({ error: 'store_id required' });
  const orders = db.prepare('SELECT * FROM orders WHERE store_id = ? ORDER BY created_timestamp DESC').all(store_id);
  res.json(orders);
});

// GET /api/orders/by-shopify/:id - Fetch single order quickly by shopify ID for live UI updates
router.get('/by-shopify/:id', (req, res) => {
  const order = db.prepare(`
    SELECT o.*, s.shop_domain,
           (
             SELECT COUNT(*) FROM (
               SELECT id FROM orders 
               WHERE phone IS NOT NULL AND phone != '' AND o.phone IS NOT NULL AND o.phone != ''
                 AND SUBSTR(REPLACE(REPLACE(REPLACE(REPLACE(phone, ' ', ''), '-', ''), '+', ''), '(', ''), -10)
                   = SUBSTR(REPLACE(REPLACE(REPLACE(REPLACE(o.phone, ' ', ''), '-', ''), '+', ''), '(', ''), -10)
               UNION
               SELECT id FROM orders 
               WHERE email = o.email AND o.email IS NOT NULL AND o.email != ''
             )
           ) as customer_order_count
    FROM orders o 
    JOIN stores s ON o.store_id = s.id 
    WHERE o.shopify_order_id = ?
  `).get(req.params.id);

  res.json(order);
});

// GET /api/logistics/couriers - Fetch unique couriers active in the database
router.get('/logistics/couriers', (req, res) => {
  try {
    const rows = db.prepare("SELECT DISTINCT courier FROM orders WHERE courier IS NOT NULL AND courier != '' AND courier != '—' ORDER BY courier ASC").all();
    res.json(rows.map(r => r.courier));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/orders/logistics/cities - Fetch official active operational cities for a specific courier (auto-syncs live every 24h & on ?refresh=1)
router.get('/logistics/cities', async (req, res) => {
  try {
    const rawCourier = String(req.query.courier || 'PostEx').trim();
    const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
    const wantMeta = req.query.meta === '1' || req.query.meta === 'true';
    const storeId = req.query.store_id ? Number(req.query.store_id) : null;

    const { getCourierCitiesWithAutoSync } = require('../../engines/logistics');
    const result = await getCourierCitiesWithAutoSync(rawCourier, { storeId, forceRefresh });

    res.set('X-Cities-Count', String(result.count || 0));
    res.set('X-Cities-Source', String(result.source || 'cache'));
    if (result.lastSyncedAt) res.set('X-Cities-Synced-At', String(result.lastSyncedAt));

    if (wantMeta) {
      return res.json({
        success: true,
        courier: result.courier,
        count: result.count,
        source: result.source,
        lastSyncedAt: result.lastSyncedAt,
        cities: result.cities,
      });
    }
    return res.json(result.cities);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
