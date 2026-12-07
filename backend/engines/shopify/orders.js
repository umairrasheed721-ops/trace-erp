const fetch = require('../fetch');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const db = require('../../db');
const { smokeTestShopify, getLiveShopifyCosts, fetchVariantImagesGraphQL } = require('./products');

const API_TIMEOUT = 15000;
const sleep = ms => new Promise(r => setTimeout(r, ms));

function mapShopifyFinancialStatus(financialStatus) {
  if (financialStatus === 'paid') return 'Paid';
  if (financialStatus === 'partially_paid') return 'Partially Paid';
  if (financialStatus === 'voided') return 'Voided';
  if (financialStatus === 'refunded') return 'Refunded';
  if (financialStatus === 'partially_refunded') return 'Partially Refunded';
  return 'Pending';
}

// Safely derive booked_cod_amount for Prepaid / Partially Paid Shopify orders (never flags delivered COD orders)
function deriveShopifyBookedCod(order, deliveryStatus, finalPrice) {
  const fs = String(order?.financial_status || '').toLowerCase().trim();
  const ds = String(deliveryStatus || '').toLowerCase().trim();
  const price = Number(finalPrice) || 0;
  if (price <= 0.9) return null;
  if (fs === 'partially_paid') {
    const out = parseFloat(order?.total_outstanding);
    if (Number.isFinite(out) && out >= 0 && Math.abs(out - price) > 0.9) {
      return Math.round(out * 100) / 100;
    }
    return null;
  }
  if (fs === 'paid' && !['delivered', 'cancelled', 'returned', 'return received'].includes(ds)) {
    return 0;
  }
  return null;
}

function normalizeShopifyFulfillmentStatus(order) {
  const raw = String(order?.fulfillment_status || '').trim().toLowerCase();
  if (raw === 'fulfilled' || raw === 'partial' || raw === 'restocked') return raw;
  const activeFuls = (order?.fulfillments || []).filter(f => f && f.status !== 'cancelled');
  if (activeFuls.length > 0) return 'fulfilled';
  return 'unfulfilled';
}

function saveRawPayload(type, payload) {
  try {
    const filename = `${type}-${Date.now()}.json`;
    const filepath = path.join(__dirname, '../../debug_storage', filename);
    fs.writeFileSync(filepath, JSON.stringify(payload, null, 2));
    console.log(`💾 [DebugStorage] Saved raw payload: ${filename}`);
  } catch (err) {
    console.error('Failed to save raw payload:', err.message);
  }
}

function logAudit(storeId, level, message, trackingNumber = null) {
  try {
    db.prepare('INSERT INTO sync_audit (store_id, level, message, tracking_number) VALUES (?, ?, ?, ?)').run(storeId, level, message, trackingNumber);
  } catch (e) { console.error('Audit Log Error:', e.message); }
}

function getDaysAgo(days) {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return d.toISOString();
}

function detectCourier(tracking, tags = '', shopifyCarrier = '') {
  const pvtTag = (tags || '').split(',').find(t => t.trim().toUpperCase().startsWith('PVT:'));
  if (pvtTag) return pvtTag.split(':')[1].trim();
  if (!tracking) return shopifyCarrier === 'Other' ? '' : shopifyCarrier;

  const cleanTracking = tracking.trim().toLowerCase();

  // 1. Detect Keyword Patterns (By Hand, Self, Local Rider, Pickup, etc.)
  const selfKeywords = ['hand', 'self', 'rider', 'local', 'office', 'pickup', 'personal'];
  if (selfKeywords.some(kw => cleanTracking.includes(kw))) {
    return 'Self Delivery';
  }

  // 2. Detect Date-based tracking numbers (e.g., 01/06/2026)
  const datePattern = /^(?:\d{1,4})[./-]\d{1,2}[./-](?:\d{1,4})$/;
  if (datePattern.test(cleanTracking)) {
    return 'Self Delivery';
  }

  if (/^2\d{13}$/.test(cleanTracking) || tracking.startsWith('28') || tracking.startsWith('21')) return 'PostEx';
  if (/^id\d{6,}$/i.test(cleanTracking)) return 'InstaLogistics';
  if (tracking.startsWith('LE')) return 'Leopards';
  if (tracking.startsWith('1730')) return 'TCS';
  if (tracking.startsWith('PVT')) return 'Private Rider';
  return shopifyCarrier === 'Other' ? '' : shopifyCarrier;
}

function detectOrderSource(order) {
  if (order.landing_site) {
    const ls = order.landing_site.toLowerCase();
    if (ls.includes('utm_source=tiktok')) return 'TikTok Ads';
    if (ls.includes('utm_source=facebook') || ls.includes('utm_source=fb')) return 'Facebook Ads';
    if (ls.includes('utm_source=ig') || ls.includes('utm_source=instagram')) return 'Instagram Ads';
  }
  if (order.referring_site) {
    const ref = order.referring_site.toLowerCase();
    if (ref.includes('instagram.com')) return 'Instagram Organic';
    if (ref.includes('facebook.com')) return 'Facebook Organic';
    if (ref.includes('tiktok.com')) return 'TikTok Organic';
  }
  return order.source_name || 'Direct / Web';
}

function extractTrackingFromOrder(order) {
  const fulfillments = (order.fulfillments || []).filter(f => f.status !== 'cancelled');
  const ful = fulfillments.length ? fulfillments[fulfillments.length - 1] : null;
  let tracking = (ful?.tracking_number || '').trim();

  const isPlausibleTracking = (val) => {
    const v = String(val || '').trim();
    if (!v || v.length < 5 || v.length > 40) return false;
    if (/^https?:\/\//i.test(v)) return false;
    if (/^(n\/a|na|none|null|undefined|pending|false|true)$/i.test(v)) return false;
    return /\d/.test(v);
  };

  if (!tracking && order.note_attributes && Array.isArray(order.note_attributes)) {
    const ALLOWED_TRACKING_ATTRS = new Set([
      'tracking', 'tracking_number', 'tracking_no', 'tracking_id', 'tracking_code',
      'courier_tracking', 'hxs_courier_tracking', 'cn_number', 'cn_no',
      'postex_tracking', 'tcs_tracking', 'leopards_tracking', 'instaworld_tracking', 'trax_tracking'
    ]);
    const attr = order.note_attributes.find(a => {
      const k = String(a?.name || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
      return ALLOWED_TRACKING_ATTRS.has(k) || k.includes('hxs_courier_tracking');
    });
    if (attr && isPlausibleTracking(attr.value)) tracking = String(attr.value).trim();
  }

  if (!tracking && order.note) {
    const match = order.note.match(/(?:^|[\s\n|])Tracking(?:\s*(?:Number|No\.?|#|ID))?\s*[:#-]\s*([A-Za-z0-9-]{5,30})/i) ||
                  order.note.match(/\b(2\d{13})\b/);
    if (match && isPlausibleTracking(match[1])) {
      tracking = match[1].trim();
    }
  }

  return tracking;
}

// STRICT COST LOOKUP: Tier 1 (SKU) -> Tier 2 (Shopify Variant ID) -> Tier 3 (Explicit Alias). Zero title guessing or shopify_cost estimation!
const registryLookupStmt = db.prepare(`
  SELECT landed_cost, shopify_cost, packaging_cost FROM product_master_costs 
  WHERE store_id = ? 
  AND (
    (sku != '' AND LOWER(TRIM(sku)) = LOWER(?))
    OR shopify_variant_id = ? 
    OR shopify_variant_id = ?
  )
  ORDER BY (CASE WHEN (sku != '' AND LOWER(TRIM(sku)) = LOWER(?)) THEN 0
                 WHEN shopify_variant_id = ? OR shopify_variant_id = ? THEN 1
                 ELSE 2 END) ASC,
           (CASE WHEN COALESCE(landed_cost, 0) > 0 THEN 0 ELSE 1 END) ASC
  LIMIT 1
`);

const aliasLookupStmt = db.prepare(`
  SELECT pa.*, pmc.landed_cost, pmc.shopify_cost, pmc.sku as master_sku, pmc.packaging_cost
  FROM product_aliases pa
  JOIN product_master_costs pmc ON (
    pmc.id = pa.target_master_cost_id 
    OR (pa.target_sku IS NOT NULL AND pa.target_sku != '' AND LOWER(TRIM(pmc.sku)) = LOWER(TRIM(pa.target_sku)) AND pmc.store_id = pa.store_id)
    OR (pa.target_variant_id IS NOT NULL AND pa.target_variant_id != '' AND pmc.shopify_variant_id = pa.target_variant_id AND pmc.store_id = pa.store_id)
  )
  WHERE pa.store_id = ?
  AND (
    (LOWER(pa.alias_title) = ? AND (LOWER(pa.alias_variant) = ? OR pa.alias_variant = ''))
    OR LOWER(pa.alias_title) = ?
    OR LOWER(pa.alias_title) = ?
  )
  LIMIT 1
`);

function getActiveLineItems(order) {
  let items = order.line_items || [];
  let activeCount = items.reduce((acc, item) => acc + (item.current_quantity !== undefined ? item.current_quantity : item.quantity), 0);

  if (activeCount === 0 && order.fulfillments && order.fulfillments.length > 0) {
    const fulfilledItems = [];
    order.fulfillments.forEach(f => {
      if (f.status !== 'cancelled' && f.line_items) {
        f.line_items.forEach(li => {
          fulfilledItems.push({
            ...li,
            current_quantity: li.quantity
          });
        });
      }
    });
    if (fulfilledItems.length > 0) {
      return fulfilledItems;
    }
  }
  return items;
}

function calculateOrderCost(storeId, lineItems, costMap) {
  let totalCost = 0;
  let totalPackaging = 0;
  let activeCount = 0;
  let productTitles = [];
  let hasMissingCostItem = false;

  for (const item of lineItems) {
    const qty = item.current_quantity !== undefined ? item.current_quantity : item.quantity;
    if (qty === 0) continue;

    const variantId = item.variant_id ? String(item.variant_id) : '';
    const numericVariantId = variantId.includes('/') ? variantId.split('/').pop() : variantId;
    const gidVariantId = numericVariantId ? `gid://shopify/ProductVariant/${numericVariantId}` : '';
    const sku = item.sku ? String(item.sku).trim() : '';

    const queryVariantId1 = numericVariantId || '__NONE__';
    const queryVariantId2 = gidVariantId || '__NONE__';
    const querySku = sku || '__NONE__';

    let unitCost = 0;
    let unitPkg = 0;
    const shopifyCost = costMap[variantId] || 0;

    const pName = item.title ? String(item.title).trim() : (item.name ? String(item.name).split(' - ')[0].trim() : '');
    const vName = item.variant_title ? String(item.variant_title).trim() : (item.name && item.name.includes(' - ') ? String(item.name).split(' - ').slice(1).join(' - ').trim() : '');

    const registry = registryLookupStmt.get(
      storeId,
      querySku,
      queryVariantId1,
      queryVariantId2,
      querySku,
      queryVariantId1,
      queryVariantId2
    );
    
    let aliasMatch = null;
    if (!registry || (registry.landed_cost || 0) <= 0) {
      try {
        aliasMatch = aliasLookupStmt.get(
          storeId,
          pName.toLowerCase(),
          vName.toLowerCase(),
          `${pName} - ${vName}`.toLowerCase(),
          pName.toLowerCase()
        );
      } catch (_) {}
    }

    // Strict verified ERP/PO landed_cost only — never fall back to unverified shopify_cost
    if (registry && (registry.landed_cost || 0) > 0) {
      unitCost = registry.landed_cost;
      unitPkg = parseFloat(registry.packaging_cost || 0);
      
      if (shopifyCost > 0 && Math.abs(shopifyCost - unitCost) > (unitCost * 0.05)) {
        logAudit(storeId, 'WARN', `Cost Drift: ${item.name} registry cost is ${unitCost} but Shopify says ${shopifyCost}. Difference: ${Math.round(Math.abs(shopifyCost - unitCost))}`);
      }
    } else if (aliasMatch && (aliasMatch.landed_cost || 0) > 0) {
      unitCost = aliasMatch.landed_cost;
      unitPkg = parseFloat(aliasMatch.packaging_cost || 0);
      if (!item.sku && aliasMatch.master_sku) {
        item.sku = aliasMatch.master_sku;
      }
    } else {
      unitCost = 0;
    }

    if (unitCost > 0) {
      totalCost += unitCost * qty;
      totalPackaging += unitPkg * qty;
    } else {
      hasMissingCostItem = true;
    }
    productTitles.push(`${item.name} (x${qty})`);
    activeCount++;
  }

  if (hasMissingCostItem) {
    totalCost = 0;
    totalPackaging = 0;
  }

  return {
    totalCost: Math.round(totalCost * 100) / 100,
    totalPackaging: Math.round(totalPackaging * 100) / 100,
    productTitles: productTitles.join(', '),
    activeCount
  };
}

async function fetchShopifyOrders(store, onProgress, options = {}) {
  const { id: storeId, shop_domain, access_token, sync_start_date } = store;
  if (!access_token || access_token === 'PENDING') return { added: 0 };

  const auditLogs = [];
  const isHealthy = await smokeTestShopify(shop_domain, access_token);
  if (!isHealthy) {
    const errorMsg = `🛑 [Sync Aborted] Shopify API unreachable or unauthorized.`;
    auditLogs.push({ id: 'API', status: 'FAILED', message: 'Connectivity check failed', details: shop_domain });
    console.error(errorMsg);
    if (onProgress) onProgress(errorMsg);
    logAudit(storeId, 'CRITICAL', errorMsg);
    return { added: 0, logs: auditLogs, failed: 1 };
  }

  const updateStatus = (status, progress, processed = 0, total = 0, currentOrder = '') => {
    try {
      db.prepare('UPDATE stores SET sync_status = ?, sync_progress = ?, sync_processed = ?, sync_total = ? WHERE id = ?')
        .run(status, progress, processed, total, storeId);
    } catch (e) { console.error('Status Error:', e.message); }
    if (onProgress) onProgress(status, progress, processed, total, currentOrder);
  };

  const insertOrder = db.prepare(`
    INSERT OR IGNORE INTO orders (
      store_id, shopify_order_id, ref_number, customer_name, order_date, phone,
      address, city, price, tracking_number, items_count, notes, product_titles, line_items,
      delivery_status, payment_status, postex_weight, courier, cost, packaging_cost, order_source, status_date, confirmation_token, tenant_id, shipping_fee, discount_amount, tags, fulfillment_status
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,datetime('now'),?,?,?,?,?,?)
  `);

  // Fast local variant -> image map so newly polled orders store line_items + image_url with zero extra API calls
  const localImgByVariant = new Map();
  try {
    const pmcImgs = db.prepare("SELECT shopify_variant_id, variant_image_url FROM product_master_costs WHERE store_id = ? AND variant_image_url IS NOT NULL AND variant_image_url != ''").all(storeId);
    for (const r of pmcImgs) {
      if (!r.shopify_variant_id) continue;
      const numId = String(r.shopify_variant_id).includes('/') ? String(r.shopify_variant_id).split('/').pop() : String(r.shopify_variant_id);
      if (numId) localImgByVariant.set(numId, r.variant_image_url);
    }
  } catch (_) {}

  const insertChunk = db.transaction((orders, costMap) => {
    let count = 0;
    for (const order of orders) {
      try {
        const addr = order.shipping_address || order.billing_address || {};
        const customer = order.customer || {};
        const finalPrice = parseFloat(order.current_total_price || order.total_price || 0);

        const activeItems = getActiveLineItems(order);
        const { totalCost, totalPackaging, productTitles, activeCount } = calculateOrderCost(storeId, activeItems, costMap);

        const lineItemsJson = JSON.stringify(activeItems.map(li => {
          const qty = li.current_quantity !== undefined ? li.current_quantity : li.quantity;
          const vId = li.variant_id ? String(li.variant_id) : '';
          const numVid = vId.includes('/') ? vId.split('/').pop() : vId;
          return {
            id: li.id,
            variant_id: li.variant_id,
            product_id: li.product_id,
            title: li.title || li.name || '',
            variant_title: li.variant_title || '',
            sku: li.sku || '',
            quantity: qty,
            fulfillable_quantity: li.fulfillable_quantity,
            price: li.price,
            image_url: (numVid && localImgByVariant.get(numVid)) || null
          };
        }).filter(it => (parseInt(it.quantity, 10) || 0) > 0));

        const fulfillments = (order.fulfillments || []).filter(f => f.status !== 'cancelled');
        const ful = fulfillments.length ? fulfillments[fulfillments.length - 1] : null;
        const tracking = extractTrackingFromOrder(order);
        const courier = detectCourier(tracking, order.tags, ful?.tracking_company);
        const source = detectOrderSource(order);
        const status = mapShopifyStatus(order);
        const token = crypto.randomBytes(16).toString('hex');

        const firstName = (addr.first_name || '').trim();
        const lastName = (addr.last_name || '').trim();
        const fullName = (firstName === lastName ? firstName : `${firstName} ${lastName}`.trim())
          || `${customer.first_name || ''} ${customer.last_name || ''}`.trim()
          || addr.name
          || customer.name
          || 'Customer';

        const rawCity = addr.city || '';
        const { getCorrectedCity } = require('../../routes/cities');
        const cleanCity = getCorrectedCity(rawCity);
        const phone = addr.phone || customer.phone || '';
        const addressStr = [addr.address1, addr.address2].filter(Boolean).join(', ').trim() || cleanCity;
        
        const shopifyShipping = order.shipping_lines?.[0]?.price ? parseFloat(order.shipping_lines[0].price) : 0;
        const shopifyDiscount = parseFloat(order.current_total_discounts || order.total_discounts || 0);

        insertOrder.run(
          storeId, String(order.id), order.name,
          fullName,
          (order.created_at || '').split('T')[0],
          phone,
          addressStr || '—',
          cleanCity,
          finalPrice, tracking, activeCount, order.note || '',
          productTitles, lineItemsJson,
          status,
          order.financial_status === 'paid' ? 'Paid' : 
          (order.financial_status === 'voided' ? 'Voided' : 'Pending'),
          0.5, courier, totalCost, totalPackaging, source, token,
          require('../../tenant-context').getStore() || 'default',
          shopifyShipping,
          shopifyDiscount,
          order.tags || '',
          normalizeShopifyFulfillmentStatus(order)
        );

        if (status === 'Pending' && (addr.phone || customer.phone)) {
          try {
            const settings = db.prepare('SELECT cod_verification_enabled FROM whatsapp_settings ORDER BY id DESC LIMIT 1').get() || {};
            if (settings.cod_verification_enabled !== 0) {
              if (insertedOrder) {
                let dispatchCODVerification = async () => {};
                try { ({ dispatchCODVerification } = require('../cod_verifier')); } catch (_) {}
                const tenantId = require('../../tenant-context').getStore() || 'default';
                setImmediate(() => {
                  require('../../tenant-context').run(tenantId, () => {
                    dispatchCODVerification(insertedOrder).catch(err => console.error('Failed to dispatch auto COD verification:', err));
                  });
                });
              }
            }
          } catch (err) {
            console.error('Failed to trigger COD verification in batch sync:', err.message);
          }
        }

        count++;
      } catch (e) {
        auditLogs.push({ id: order.name || order.id, status: 'SKIPPED', message: e.message, details: 'Order Processing Error' });
        console.error(`Skip order ${order.id}: ${e.message}`);
      }
    }
    return count;
  });

  try {
    const traceId = `SYNC-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
    updateStatus('syncing', 'Initializing sync...');
    console.log(`🆔 [TraceID: ${traceId}] Sync started.`);
    const { forceDeepSync = false } = options;
    const dateMin = forceDeepSync ? '2010-01-01T00:00:00Z' : (sync_start_date ? new Date(sync_start_date).toISOString() : getDaysAgo(70));
    let nextUrl = `https://${shop_domain}/admin/api/2024-10/orders.json?status=any&limit=250&order=created_at+desc&created_at_min=${dateMin}`;

    console.log(`🚀 [ShopifySync] Starting sync for ${shop_domain}`);
    console.log(`📅 [ShopifySync] Min Date: ${dateMin}, forceDeepSync: ${forceDeepSync}`);
    console.log(`🔗 [ShopifySync] Initial URL: ${nextUrl}`);

    const checkExists = db.prepare('SELECT 1 FROM orders WHERE store_id = ? AND shopify_order_id = ? LIMIT 1');
    let totalAdded = 0;
    let totalScanned = 0;
 
    while (nextUrl) {
      if (global.syncProgress && global.syncProgress[storeId] && global.syncProgress[storeId].abort) {
        console.log(`🛑 Shopify Fetch Sync aborted by user`);
        auditLogs.push({ id: 'SYSTEM', status: 'ABORTED', message: 'Sync stopped by user', details: `Added ${totalAdded}/${totalScanned}` });
        break;
      }
 
      const res = await fetch(nextUrl, { headers: { 'X-Shopify-Access-Token': access_token }, timeout: API_TIMEOUT });
 
      const rateLimit = res.headers.get('X-Shopify-Shop-Api-Call-Limit');
      if (rateLimit) {
        const [used, total] = rateLimit.split('/').map(Number);
        if (used >= total - 5) await sleep(2000);
      }
 
      const data = await res.json();
      const batch = data.orders || [];
      console.log(`📦 [ShopifySync] Batch received: ${batch.length} orders.`);
      
      if (!batch.length && totalScanned === 0) {
        console.warn(`⚠️ [ShopifySync] ZERO orders found for ${shop_domain}. Check API scopes!`);
        break;
      }
      if (!batch.length) break;
 
      totalScanned += batch.length;
      
      const newlyFoundInBatch = [];
      for (const o of batch) {
        const exists = checkExists.get(storeId, String(o.id));
        if (!exists) {
          newlyFoundInBatch.push(o);
        }
      }
      
      if (newlyFoundInBatch.length > 0) {
        const firstOrderName = newlyFoundInBatch[0]?.name || '';
        updateStatus('syncing', `Processing batch... ${totalScanned} scanned, ${totalAdded + newlyFoundInBatch.length} saved.`, totalAdded, totalAdded + 500, firstOrderName);
 
        const batchVariantIds = [...new Set(
          newlyFoundInBatch.flatMap(o => o.line_items.map(i => i.variant_id).filter(Boolean))
        )];
 
        const costMap = await getLiveShopifyCosts(
          shop_domain, access_token, batchVariantIds,
          (msg) => updateStatus('syncing', `Batch Progress: ${msg}`, totalAdded, totalAdded + 500, firstOrderName)
        );
 
        const added = insertChunk(newlyFoundInBatch.reverse(), costMap);
        totalAdded += added;
        
        db.prepare("UPDATE stores SET last_synced_at = datetime('now') WHERE id = ?").run(storeId);
        console.log(`✅ [ShopifySync] Batch processed: ${added} added. Total so far: ${totalAdded}`);
      }
 
      if (!forceDeepSync && newlyFoundInBatch.length < batch.length) {
        console.log(`🛑 [ShopifySync] Reached overlap with existing data. Stopping.`);
        break;
      }

      const linkHeader = res.headers.get('Link') || '';
      const nextMatch = linkHeader.match(/<([^>]+)>;\s*rel="next"/);
      nextUrl = nextMatch ? nextMatch[1] : null;
    }

    // 🏷️ Ready to Book 2-way sync on newly fetched orders
    try {
      const { reconcileStore } = require('../../services/readyTagSync');
      reconcileStore(storeId);
    } catch (tagErr) {
      console.warn('[ReadyTagSync Fetch Notice]:', tagErr.message);
    }

    console.log(`✅ Shopify Fetch [${shop_domain}]: Finished. Total added: ${totalAdded}`);
    updateStatus('idle', `Finished. Added ${totalAdded} orders.`);
    return { added: totalAdded, logs: auditLogs, total: totalScanned, failed: auditLogs.length };
  } catch (err) {
    auditLogs.push({ id: 'CRITICAL', status: 'FAILED', message: err.message, details: 'Fatal Sync Error' });
    console.error(`Sync error for ${shop_domain}:`, err.message);
    updateStatus('error', `Sync failed: ${err.message}`);
    return { added: totalAdded || 0, logs: auditLogs, total: totalScanned || 0, failed: auditLogs.length };
  }
}

async function refreshShopifyUpdates(store, onProgress, options = {}) {
  const { id: storeId, shop_domain, access_token } = store;
  const updateStatus = (status, progress, processed = 0, total = 0, currentOrder = '') => {
    try {
      db.prepare('UPDATE stores SET sync_status = ?, sync_progress = ?, sync_processed = ?, sync_total = ? WHERE id = ?')
        .run(status, progress, processed, total, storeId);
    } catch (e) { console.error('Status Error:', e.message); }
    if (onProgress) onProgress(status, progress, processed, total, currentOrder);
  };

  if (!access_token || access_token === 'PENDING') return { updated: 0 };
  
  const syncStatus = options.syncStatus !== undefined ? options.syncStatus : true;
  const syncCosts = options.syncCosts !== undefined ? options.syncCosts : (options.forceDeepSync ? true : false);

  try {
    const storeDb = db.prepare('SELECT last_synced_at, sync_start_date FROM stores WHERE id = ?').get(storeId);
    let dateMin;
    if (options.forceDeepSync) {
      dateMin = storeDb?.sync_start_date ? storeDb.sync_start_date + 'T00:00:00Z' : getDaysAgo(730);
    } else if (options.deepReconcile) {
      // Daily deep reconcile (scheduled once per night) — looks back 7 days
      dateMin = getDaysAgo(7);
    } else if (storeDb?.last_synced_at) {
      const lastSyncedStr = storeDb.last_synced_at.includes('Z') ? storeDb.last_synced_at : storeDb.last_synced_at.replace(' ', 'T') + 'Z';
      const lastSynced = new Date(lastSyncedStr);
      // Normal safety buffer: 30 minutes overlap to cover missed webhook gaps
      const safetyBufferTime = new Date(lastSynced.getTime() - 30 * 60 * 1000);
      dateMin = safetyBufferTime.toISOString();
    } else {
      dateMin = getDaysAgo(60);
    }
    let nextUrl = `https://${shop_domain}/admin/api/2024-10/orders.json?status=any&limit=250&order=updated_at+desc&updated_at_min=${dateMin}`;

    let updatedOrders = [];

    while (nextUrl) {
      if (global.syncProgress && global.syncProgress[storeId] && global.syncProgress[storeId].abort) {
        console.log(`🛑 Shopify Refresh Sync aborted by user`);
        break;
      }

      const res = await fetch(nextUrl, { headers: { 'X-Shopify-Access-Token': access_token }, timeout: API_TIMEOUT });
      const rateLimit = res.headers.get('X-Shopify-Shop-Api-Call-Limit');
      if (rateLimit) {
        const [used, total] = rateLimit.split('/').map(Number);
        if (used >= total - 5) await sleep(2000);
      }

      const data = await res.json();
      const batch = data.orders || [];
      if (!batch.length) break;
      updatedOrders = updatedOrders.concat(batch);
      updateStatus('syncing', `Scanning updates... Found ${updatedOrders.length}`, updatedOrders.length, updatedOrders.length + 100);

      const linkHeader = res.headers.get('Link') || '';
      const nextMatch = linkHeader.match(/<([^>]+)>;\s*rel="next"/);
      nextUrl = nextMatch ? nextMatch[1] : null;
    }

    if (!updatedOrders.length) {
      updateStatus('idle', 'Finished. No updates found.');
      return { updated: 0 };
    }

    const shopifyMap = {};
    const allVariantIds = [];
    
    const existingOrders = db.prepare('SELECT shopify_order_id, delivery_status FROM orders WHERE store_id = ?').all(storeId);
    const statusMap = {};
    existingOrders.forEach(o => { statusMap[String(o.shopify_order_id)] = o.delivery_status; });

    updatedOrders.forEach(o => {
      const oId = String(o.id);
      shopifyMap[oId] = o;
      const currentStatus = statusMap[oId] || 'Pending';
      const isCancelled = Boolean(o.cancelled_at);
      const isReturned = currentStatus === 'Returned' || currentStatus === 'RTO' || currentStatus === 'Returned to Origin';
      if (!isCancelled && !isReturned) {
        o.line_items.forEach(i => { if (i.variant_id) allVariantIds.push(i.variant_id); });
      }
    });

    const sheetOrders = db.prepare('SELECT id, shopify_order_id, delivery_status, tracking_number, courier, cost, courier_fee, cost_locked, courier_fee_locked FROM orders WHERE store_id = ?').all(storeId);
    let costMap = {};
    const firstUpdateName = sheetOrders && sheetOrders[0] ? (shopifyMap[String(sheetOrders[0].shopify_order_id)]?.name || '') : '';
    if (syncCosts) {
      updateStatus('syncing', `Fetching costs for ${[...new Set(allVariantIds)].length} variants...`, 0, 0, firstUpdateName);
      costMap = await getLiveShopifyCosts(shop_domain, access_token, [...new Set(allVariantIds)], (msg) => {
        updateStatus('syncing', msg, 50, 100, firstUpdateName);
      });
    } else {
      updateStatus('syncing', 'Skipping costs (Status Only mode)...', 0, 0, firstUpdateName);
    }

    let count = 0;
    const updateStmt = db.prepare(`
      UPDATE orders SET 
        customer_name = ?,
        address = ?,
        city = ?,
        phone = ?,
        price = CASE WHEN is_cs_edited = 1 THEN price ELSE ? END,
        items_count = ?,
        notes = ?,
        product_titles = ?,
        payment_status = CASE WHEN payment_status IN ('Paid', 'Payment Posted') THEN payment_status ELSE ? END,
        cost = ?,
        tracking_number = ?,
        courier = ?,
        tags = ?,
        delivery_status = CASE 
          WHEN LOWER(delivery_status) IN ('return received', 'delivered', 'cancelled') THEN delivery_status
          WHEN EXISTS (SELECT 1 FROM status_mappings WHERE is_final = 1 AND LOWER(erp_status) = LOWER(orders.delivery_status)) THEN delivery_status
          ELSE ? 
        END,
        shipping_fee = CASE WHEN is_cs_edited = 1 THEN shipping_fee ELSE ? END,
        discount_amount = CASE WHEN is_cs_edited = 1 THEN discount_amount ELSE ? END,
        email = CASE WHEN email IS NULL OR email = '' THEN ? ELSE email END,
        fulfillment_status = ?
      WHERE id = ?
    `);

    const cancelledOrderIds = [];
    const updateMany = db.transaction(rows => {
      for (const row of rows) {
        const fresh = shopifyMap[String(row.shopify_order_id)];
        if (!fresh) continue;

        const { isFinalStatus } = require('../tracking/statusMapper');
        const isProtected = isFinalStatus(row.delivery_status);

        const finalPrice = parseFloat(fresh.current_total_price || fresh.total_price || 0);
        let totalCost = 0, productTitles = [], activeCount = 0;

        const isCancelled = Boolean(fresh.cancelled_at);
        const dbStatus = (row.delivery_status || '').trim().toLowerCase();
        const isReturned = dbStatus === 'returned' || dbStatus === 'rto' || dbStatus === 'returned to origin';

        if (!isCancelled && !isReturned) {
          const activeItems = getActiveLineItems(fresh);
          for (const item of activeItems) {
            const qty = item.current_quantity !== undefined ? item.current_quantity : item.quantity;
            if (qty === 0) continue;
            
            let unitCost = 0;
            const variantId = item.variant_id ? String(item.variant_id) : '';
            const numericVariantId = variantId.includes('/') ? variantId.split('/').pop() : variantId;
            const gidVariantId = numericVariantId ? `gid://shopify/ProductVariant/${numericVariantId}` : '';
            const sku = item.sku ? String(item.sku).trim() : '';
            const pName = item.title ? String(item.title).trim() : (item.name ? String(item.name).split(' - ')[0].trim() : '');
            const vName = item.variant_title ? String(item.variant_title).trim() : (item.name && item.name.includes(' - ') ? String(item.name).split(' - ').slice(1).join(' - ').trim() : '');

            const queryVariantId1 = numericVariantId || '__NONE__';
            const queryVariantId2 = gidVariantId || '__NONE__';
            const querySku = sku || '__NONE__';

            const registry = registryLookupStmt.get(
              storeId,
              querySku,
              queryVariantId1,
              queryVariantId2,
              querySku,
              queryVariantId1,
              queryVariantId2
            );
            
            if (registry && (registry.landed_cost || 0) > 0) {
              unitCost = registry.landed_cost;
            } else {
              try {
                const aliasMatch = aliasLookupStmt.get(
                  storeId,
                  pName.toLowerCase(),
                  vName.toLowerCase(),
                  `${pName} - ${vName}`.toLowerCase(),
                  pName.toLowerCase()
                );
                if (aliasMatch && (aliasMatch.landed_cost || 0) > 0) {
                  unitCost = aliasMatch.landed_cost;
                  if (!item.sku && aliasMatch.master_sku) item.sku = aliasMatch.master_sku;
                }
              } catch (_) {}
            }

            totalCost += unitCost * qty;
            productTitles.push(`${item.name} (x${qty})`);
            activeCount++;
          }
        }

        const fulfillments = (fresh.fulfillments || []).filter(f => f.status !== 'cancelled');
        const ful = fulfillments.length ? fulfillments[fulfillments.length - 1] : null;
        const tracking = extractTrackingFromOrder(fresh);
        const courier = detectCourier(tracking, fresh.tags, ful?.tracking_company);

        let newDeliveryStatus = row.delivery_status;
        const mappedStatus = mapShopifyStatus(fresh);
        const shopifyFulfillmentCancelled = !isProtected
          && (row.delivery_status || '').toLowerCase() === 'booked'
          && !fresh.fulfillment_status
          && fulfillments.length === 0
          && !tracking
          && (fresh.fulfillments || []).some(f => f.status === 'cancelled');

        if (isProtected) {
          // Stay protected
        } else if (mappedStatus === 'Cancelled' || mappedStatus === 'Voided' || mappedStatus === 'Returned' || mappedStatus === 'Delivered') {
          newDeliveryStatus = mappedStatus;
        } else if (shopifyFulfillmentCancelled) {
          const hasReady = String(fresh.tags || '').toLowerCase().includes('ready to book');
          newDeliveryStatus = hasReady ? 'Confirmed' : 'Pending';
        } else if (fresh.fulfillment_status === 'fulfilled' || tracking) {
          // Fulfilled/tracked orders must leave Pending AND Confirmed (Shopify-side booking)
          if (!newDeliveryStatus || ['pending', 'confirmed'].includes(newDeliveryStatus.toLowerCase())) {
            newDeliveryStatus = 'Booked';
          }
        }

        const canReverseCancel = !['delivered', 'returned', 'return received'].includes(dbStatus);
        if (canReverseCancel && (isCancelled || mappedStatus === 'Cancelled' || shopifyFulfillmentCancelled)) {
          cancelledOrderIds.push(row.id);
        }

        const oldTracking = row.tracking_number || '';
        const newTracking = tracking || '';
        if (oldTracking && newTracking && oldTracking !== newTracking) {
          const { logOrderChange } = require('../../db');
          logOrderChange({
            order_id: row.id,
            user_id: 0,
            type: 'TRACKING_UPDATE',
            old_val: { tracking_number: oldTracking },
            new_val: { tracking_number: newTracking }
          });
        }

        const addr = fresh.shipping_address || fresh.billing_address || {};
        const customer = fresh.customer || {};
        const firstName = (addr.first_name || '').trim();
        const lastName = (addr.last_name || '').trim();
        const fullName = (firstName === lastName ? firstName : `${firstName} ${lastName}`.trim())
          || `${customer.first_name || ''} ${customer.last_name || ''}`.trim()
          || addr.name
          || customer.name
          || 'Customer';

        const rawCity = addr.city || '';
        const { getCorrectedCity } = require('../../routes/cities');
        const cleanCity = getCorrectedCity(rawCity);
        const phone = addr.phone || customer.phone || '';
        const fullAddress = [addr.address1, addr.address2].filter(Boolean).join(', ').trim() || cleanCity;

        const shopifyShipping = fresh.shipping_lines?.[0]?.price ? parseFloat(fresh.shipping_lines[0].price) : 0;
        const shopifyDiscount = parseFloat(fresh.current_total_discounts || fresh.total_discounts || 0);
        const customerEmail = fresh.email || fresh.contact_email || fresh.customer?.email || '';

        const existingValidCourier = row.courier && !/^\d+(\.\d+)?$/.test(String(row.courier).trim()) ? row.courier : '';
        const resolvedCourier = courier || existingValidCourier;

        updateStmt.run(
          fullName, fullAddress, cleanCity, phone,
          finalPrice, activeCount, fresh.note || '',
          productTitles.join(', '),
          mapShopifyFinancialStatus(fresh.financial_status),
          row.cost_locked ? row.cost : (totalCost > 0 ? totalCost : (row.cost || 0)),
          tracking, 
          resolvedCourier, 
          fresh.tags || '',
          newDeliveryStatus, 
          shopifyShipping,
          shopifyDiscount,
          customerEmail,
          normalizeShopifyFulfillmentStatus(fresh),
          row.id
        );
        count++;
      }
      return count;
    });

    updateMany(sheetOrders);

    // Autopilot FIFO restore if staff cancelled an already-booked order/fulfillment on Shopify
    if (cancelledOrderIds.length > 0) {
      try {
        const { reverseOrderFifoOnCancel } = require('../../services/poLedgerService');
        for (const oid of cancelledOrderIds) {
          try { reverseOrderFifoOnCancel(oid, 'ShopifyCancel'); } catch (_) {}
        }
      } catch (fifoErr) {
        console.warn('[ShopifyRefresh FIFO Cancel Notice]:', fifoErr.message);
      }
    }

    // Direct reconciliation for all pending/unfulfilled orders in local database
    try {
      const pendingOrders = db.prepare(`
        SELECT shopify_order_id, ref_number FROM orders 
        WHERE store_id = ? 
        AND (LOWER(delivery_status) IN ('pending', 'processing', 'unfulfilled') OR delivery_status IS NULL OR delivery_status = '')
        AND (tracking_number IS NULL OR tracking_number = '')
        LIMIT 50
      `).all(storeId);
      
      if (pendingOrders.length > 0) {
        console.log(`🔍 [Reconcile] Direct single-order sync for ${pendingOrders.length} pending orders...`);
        for (const pOrder of pendingOrders) {
          if (pOrder.shopify_order_id) {
            try {
              await syncSingleShopifyOrder(store, pOrder.shopify_order_id);
            } catch (pErr) {
              console.warn(`[Reconcile] Failed for ${pOrder.ref_number || pOrder.shopify_order_id}:`, pErr.message);
            }
          }
        }
      }
    } catch (recErr) {
      console.error('[Reconcile Error]:', recErr.message);
    }

    // 🏷️ Ready to Book 2-way sync: auto-confirm tagged unfulfilled orders & strip tag from fulfilled/tracked ones
    try {
      const { reconcileStore } = require('../../services/readyTagSync');
      reconcileStore(storeId, shopifyMap);
    } catch (tagErr) {
      console.warn('[ReadyTagSync Refresh Notice]:', tagErr.message);
    }

    db.prepare("UPDATE stores SET last_synced_at = datetime('now') WHERE id = ?").run(storeId);
    console.log(`✅ Shopify Refresh [${shop_domain}]: Synced ${count} orders`);
    updateStatus('idle', `Finished. Refreshed ${count} orders.`);
    return { updated: count };
  } catch (err) {
    updateStatus('error', `Refresh failed: ${err.message}`);
    throw err;
  }
}

function mapShopifyStatus(order) {
  if (order.cancelled_at || order.financial_status === 'voided') return 'Cancelled';
  
  if (order.return_status === 'returned' || order.financial_status === 'refunded' || order.financial_status === 'partially_refunded') {
    return 'Returned';
  }

  // Note: Never mark Paid + Fulfilled as 'Delivered' automatically — Prepaid orders are Paid BEFORE dispatch!
  // Real delivery is confirmed by courier tracking (PostEx/Instaworld) or explicit Shopify shipment_status === 'delivered'.
  const fulfillments = (order.fulfillments || []).filter(f => f.status !== 'cancelled');
  const lastFul = fulfillments[fulfillments.length - 1];
  if (lastFul?.shipment_status === 'delivered') return 'Delivered';

  if (order.fulfillment_status === 'fulfilled') return 'Booked';
  return 'Pending';
}

async function syncSingleShopifyOrder(store, shopifyOrderId) {
  const { id: storeId, shop_domain, access_token } = store;
  if (!access_token || access_token === 'PENDING') throw new Error('Missing Shopify API Access Token');

  try {
    const res = await fetch(`https://${shop_domain}/admin/api/2024-10/orders/${shopifyOrderId}.json`, {
      headers: { 'X-Shopify-Access-Token': access_token },
      timeout: API_TIMEOUT
    });
    if (!res.ok) throw new Error(`Shopify API returned HTTP ${res.status}`);
    const data = await res.json();
    const order = data.order;
    if (!order) throw new Error(`Order ${shopifyOrderId} not found in Shopify`);

    const activeItems = getActiveLineItems(order);
    const variantIds = [];
    activeItems.forEach(i => { if (i.variant_id) variantIds.push(i.variant_id); });
    
    let costMap = {};
    try {
      if (variantIds.length > 0) {
        costMap = await getLiveShopifyCosts(shop_domain, access_token, [...new Set(variantIds)]);
      }
    } catch (costErr) {
      console.warn(`[syncSingleShopifyOrder] Cost lookup skipped for ${shopifyOrderId}:`, costErr.message);
    }

    const addr = order.shipping_address || order.billing_address || {};
    const customer = order.customer || {};
    const finalPrice = parseFloat(order.current_total_price || order.total_price || 0);

    const firstName = (addr.first_name || '').trim();
    const lastName = (addr.last_name || '').trim();
    const fullName = (firstName === lastName ? firstName : `${firstName} ${lastName}`.trim())
      || `${customer.first_name || ''} ${customer.last_name || ''}`.trim()
      || addr.name
      || customer.name
      || 'Customer';

    const rawCity = addr.city || '';
    const { getCorrectedCity } = require('../../routes/cities');
    const cleanCity = getCorrectedCity(rawCity);
    const phone = addr.phone || customer.phone || '';
    const fullAddress = [addr.address1, addr.address2].filter(Boolean).join(', ').trim() || cleanCity;

    let totalCost = 0, productTitles = '', activeCount = 0;
    const isCancelled = Boolean(order.cancelled_at);
    
    const existing = db.prepare('SELECT id, delivery_status, cost, courier_fee, cost_locked, tracking_number FROM orders WHERE store_id = ? AND shopify_order_id = ?').get(storeId, String(shopifyOrderId));
    const { isFinalStatus } = require('../tracking/statusMapper');
    const isProtected = isFinalStatus(existing?.delivery_status);

    const dbStatus = (existing?.delivery_status || '').trim().toLowerCase();
    const isReturned = dbStatus === 'returned' || dbStatus === 'rto' || dbStatus === 'returned to origin';

    if (!isCancelled && !isReturned) {
      const { totalCost: tc, productTitles: titles, activeCount: count } = calculateOrderCost(storeId, activeItems, costMap);
      totalCost = tc;
      productTitles = titles;
      activeCount = count;
    }

    const fulfillments = (order.fulfillments || []).filter(f => f.status !== 'cancelled');
    const ful = fulfillments.length ? fulfillments[fulfillments.length - 1] : null;
    const tracking = extractTrackingFromOrder(order);
    const courier = detectCourier(tracking, order.tags, ful?.tracking_company);
    const source = detectOrderSource(order);

    let newDeliveryStatus = existing ? existing.delivery_status : 'Pending';
    const mappedStatus = mapShopifyStatus(order);
    const shopifyFulfillmentCancelled = Boolean(existing)
      && !isProtected
      && (existing.delivery_status || '').toLowerCase() === 'booked'
      && !order.fulfillment_status
      && fulfillments.length === 0
      && !tracking
      && (order.fulfillments || []).some(f => f.status === 'cancelled');

    if (isProtected) {
      // Stay protected
    } else if (mappedStatus === 'Cancelled' || mappedStatus === 'Voided' || mappedStatus === 'Returned' || mappedStatus === 'Delivered') {
      newDeliveryStatus = mappedStatus;
    } else if (shopifyFulfillmentCancelled) {
      const hasReady = String(order.tags || '').toLowerCase().includes('ready to book');
      newDeliveryStatus = hasReady ? 'Confirmed' : 'Pending';
    } else if ((order.fulfillment_status === 'fulfilled' || tracking) && ['pending', 'confirmed', ''].includes((newDeliveryStatus || '').toLowerCase())) {
      newDeliveryStatus = 'Booked';
    }

    const vIds = activeItems.map(li => li.variant_id);
    const imageMap = await fetchVariantImagesGraphQL(shop_domain, access_token, vIds);
    const lineItemsJson = JSON.stringify(activeItems.map(li => {
      const qty = li.current_quantity !== undefined ? li.current_quantity : li.quantity;
      return {
        id: li.id,
        variant_id: li.variant_id,
        title: li.title,
        variant_title: li.variant_title,
        sku: li.sku,
        quantity: qty,
        fulfillable_quantity: li.fulfillable_quantity,
        price: li.price,
        image_url: imageMap[String(li.variant_id)] || null
      };
    }).filter(item => item.quantity > 0));

    if (existing) {
      const oldTracking = existing.tracking_number || '';
      const newTracking = tracking || '';
      if (oldTracking && newTracking && oldTracking !== newTracking) {
        const { logOrderChange } = require('../../db');
        logOrderChange({
          order_id: existing.id,
          user_id: 0,
          type: 'TRACKING_UPDATE',
          old_val: { tracking_number: oldTracking },
          new_val: { tracking_number: newTracking }
        });
      }

      const shopifyShipping = order.shipping_lines?.[0]?.price ? parseFloat(order.shipping_lines[0].price) : 0;
      const shopifyDiscount = parseFloat(order.current_total_discounts || order.total_discounts || 0);

      db.prepare(`
        UPDATE orders SET 
          customer_name = ?,
          address = ?,
          city = ?,
          phone = ?,
          price = CASE WHEN is_cs_edited = 1 THEN price ELSE ? END,
          items_count = ?,
          notes = ?,
          product_titles = ?,
          payment_status = CASE WHEN payment_status IN ('Paid', 'Payment Posted') THEN payment_status ELSE ? END,
          cost = ?,
          tracking_number = ?,
          courier = ?,
          tags = ?,
          delivery_status = CASE 
            WHEN LOWER(delivery_status) IN ('return received', 'delivered', 'cancelled') THEN delivery_status
            WHEN EXISTS (SELECT 1 FROM status_mappings WHERE is_final = 1 AND LOWER(erp_status) = LOWER(orders.delivery_status)) THEN delivery_status
            ELSE ? 
          END, 
          line_items = ?,
          shipping_fee = CASE WHEN is_cs_edited = 1 THEN shipping_fee ELSE ? END,
          discount_amount = CASE WHEN is_cs_edited = 1 THEN discount_amount ELSE ? END,
          email = CASE WHEN email IS NULL OR email = '' THEN ? ELSE email END,
          fulfillment_status = ?,
          booked_cod_amount = COALESCE(booked_cod_amount, ?),
          status_date = datetime('now')
        WHERE id = ?
      `).run(
        fullName, fullAddress, cleanCity, phone,
        finalPrice, activeCount, order.note || '', productTitles,
        mapShopifyFinancialStatus(order.financial_status),
        existing.cost_locked ? existing.cost : (totalCost > 0 ? totalCost : (existing.cost || 0)),
        tracking, courier, order.tags || '', newDeliveryStatus, lineItemsJson, shopifyShipping, shopifyDiscount,
        order.email || order.contact_email || customer.email || addr.email || '',
        normalizeShopifyFulfillmentStatus(order),
        deriveShopifyBookedCod(order, newDeliveryStatus, finalPrice),
        existing.id
      );
      const canReverseCancel = !['delivered', 'returned', 'return received'].includes(dbStatus);
      if (canReverseCancel && (isCancelled || mappedStatus === 'Cancelled' || shopifyFulfillmentCancelled)) {
        try {
          const { reverseOrderFifoOnCancel } = require('../../services/poLedgerService');
          reverseOrderFifoOnCancel(existing.id, shopifyFulfillmentCancelled ? 'ShopifyFulfillmentCancel' : 'ShopifyCancel');
        } catch (fifoErr) {
          console.warn('[HybridSync FIFO Cancel Notice]:', fifoErr.message);
        }
      }
      console.log(`⚡ [Hybrid Sync] Updated order ${shopifyOrderId}`);
      try { require('../../sse').broadcast('order_updated', { storeId, shopifyOrderId }); } catch(e) {}
    } else {
      const token = crypto.randomBytes(16).toString('hex');
      const shopifyShipping = order.shipping_lines?.[0]?.price ? parseFloat(order.shipping_lines[0].price) : 0;
      const shopifyDiscount = parseFloat(order.current_total_discounts || order.total_discounts || 0);
      const customerEmail = order.email || order.contact_email || customer.email || addr.email || '';

      db.prepare(`
        INSERT INTO orders (
          store_id, shopify_order_id, ref_number, customer_name, order_date, phone,
          address, city, price, tracking_number, items_count, notes, product_titles,
          line_items, delivery_status, payment_status, postex_weight, courier, cost, order_source, status_date, confirmation_token, tenant_id, shipping_fee, discount_amount, email, tags, fulfillment_status, booked_cod_amount
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,datetime('now'),?,?,?,?,?,?,?,?)
      `).run(
        storeId, String(order.id), order.name,
        fullName,
        (order.created_at || '').split('T')[0],
        phone,
        fullAddress,
        cleanCity,
        finalPrice, tracking, activeCount, order.note || '', productTitles,
        lineItemsJson,
        newDeliveryStatus,
        mapShopifyFinancialStatus(order.financial_status),
        0.5, courier, totalCost, source, token,
        require('../../tenant-context').getStore() || 'default',
        shopifyShipping,
        shopifyDiscount,
        customerEmail,
        order.tags || '',
        normalizeShopifyFulfillmentStatus(order),
        deriveShopifyBookedCod(order, newDeliveryStatus, finalPrice)
      );

      if (newDeliveryStatus === 'Pending' && (addr.phone || customer.phone)) {
        try {
          const settings = db.prepare('SELECT cod_verification_enabled FROM whatsapp_settings ORDER BY id DESC LIMIT 1').get() || {};
          if (settings.cod_verification_enabled !== 0) {
            const insertedOrder = db.prepare('SELECT id, phone, customer_name, ref_number FROM orders WHERE shopify_order_id = ? LIMIT 1').get(String(order.id));
            if (insertedOrder) {
              let dispatchCODVerification = async () => {};
              try { ({ dispatchCODVerification } = require('../cod_verifier')); } catch (_) {}
              const tenantId = require('../../tenant-context').getStore() || 'default';
              setImmediate(() => {
                require('../../tenant-context').run(tenantId, () => {
                  dispatchCODVerification(insertedOrder).catch(err => console.error('Failed to dispatch auto COD verification:', err));
                });
              });
            }
          }
        } catch (err) {
          console.error('Failed to trigger COD verification in single sync:', err.message);
        }
      }

      console.log(`⚡ [Hybrid Sync] Inserted new order ${shopifyOrderId}`);
      try { require('../../sse').broadcast('message', { type: 'order_updated', storeId, shopifyOrderId }); } catch(e) {}
    }

    // 🏷️ Ready to Book 2-way sync (webhook path): Shopify tag → ERP Confirmed, fulfilled → strip tag everywhere
    try {
      const { reconcileByShopifyId } = require('../../services/readyTagSync');
      reconcileByShopifyId(storeId, shopifyOrderId, order);
    } catch (tagErr) {
      console.warn('[ReadyTagSync Hybrid Notice]:', tagErr.message);
    }
    return true;
  } catch (err) {
    console.error(`Hybrid Sync Error for ${shopifyOrderId}:`, err.message);
    return false;
  }
}

async function syncOrderByNumber(store, orderName) {
  const { shop_domain, access_token } = store;
  if (!access_token || access_token === 'PENDING') return null;

  try {
    const searchUrl = `https://${shop_domain}/admin/api/2024-10/orders.json?name=${encodeURIComponent(orderName)}&status=any`;
    const res = await fetch(searchUrl, {
      headers: { 'X-Shopify-Access-Token': access_token }
    });
    const data = await res.json();
    const order = data.orders?.[0];
    if (!order) throw new Error(`Order ${orderName} not found in Shopify`);

    return await syncSingleShopifyOrder(store, order.id);
  } catch (err) {
    console.error(`Error syncing order by number ${orderName}:`, err.message);
    throw err;
  }
}

async function syncSpecificOrders(store, shopifyIds) {
  const { shop_domain, access_token } = store;
  if (!shopifyIds.length) return 0;
  
  let updatedCount = 0;
  const idsParam = shopifyIds.join(',');
  const url = `https://${shop_domain}/admin/api/2024-10/orders.json?ids=${idsParam}&status=any`;

  try {
    const res = await fetch(url, { headers: { 'X-Shopify-Access-Token': access_token } });
    const data = await res.json();
    const shopifyOrders = data.orders || [];

    const updateStmt = db.prepare(`
      UPDATE orders SET 
        customer_name = ?,
        address = ?,
        city = ?,
        phone = ?,
        price = CASE WHEN is_cs_edited = 1 THEN price ELSE ? END,
        items_count = ?,
        notes = ?,
        product_titles = ?,
        payment_status = CASE WHEN payment_status IN ('Paid', 'Payment Posted') THEN payment_status ELSE ? END,
        tracking_number = ?,
        courier = ?,
        tags = ?,
        delivery_status = CASE 
          WHEN LOWER(delivery_status) IN ('return received', 'delivered', 'cancelled') THEN delivery_status
          WHEN EXISTS (SELECT 1 FROM status_mappings WHERE is_final = 1 AND LOWER(erp_status) = LOWER(orders.delivery_status)) THEN delivery_status
          ELSE ? 
        END,
        shipping_fee = CASE WHEN is_cs_edited = 1 THEN shipping_fee ELSE ? END,
        discount_amount = CASE WHEN is_cs_edited = 1 THEN discount_amount ELSE ? END,
        fulfillment_status = ?,
        status_date = datetime('now')
      WHERE shopify_order_id = ? AND store_id = ?
    `);

    for (const fresh of shopifyOrders) {
      const addr = fresh.shipping_address || fresh.billing_address || {};
      const customer = fresh.customer || {};
      const firstName = (addr.first_name || '').trim();
      const lastName = (addr.last_name || '').trim();
      const fullName = (firstName === lastName ? firstName : `${firstName} ${lastName}`.trim())
        || `${customer.first_name || ''} ${customer.last_name || ''}`.trim()
        || addr.name
        || customer.name
        || 'Customer';

      const rawCity = addr.city || '';
      const { getCorrectedCity } = require('../../routes/cities');
      const cleanCity = getCorrectedCity(rawCity);
      const phone = addr.phone || customer.phone || '';
      const fullAddress = [addr.address1, addr.address2].filter(Boolean).join(', ').trim() || cleanCity;

      const finalPrice = parseFloat(fresh.current_total_price || fresh.total_price || 0);
      let productTitles = [];
      fresh.line_items.forEach(item => {
        const qty = item.current_quantity !== undefined ? item.current_quantity : item.quantity;
        if (qty > 0) productTitles.push(`${item.name} (x${qty})`);
      });

      const fulfillments = (fresh.fulfillments || []).filter(f => f.status !== 'cancelled');
      const ful = fulfillments.length ? fulfillments[fulfillments.length - 1] : null;
      const tracking = ful?.tracking_number || '';
      const courier = detectCourier(tracking, fresh.tags, ful?.tracking_company);

      let newStatus = mapShopifyStatus(fresh);
      const shopifyShipping = fresh.shipping_lines?.[0]?.price ? parseFloat(fresh.shipping_lines[0].price) : 0;
      const shopifyDiscount = parseFloat(fresh.current_total_discounts || fresh.total_discounts || 0);

      updateStmt.run(
        fullName, fullAddress, cleanCity, phone,
        finalPrice, fresh.line_items.length, fresh.note || '',
        productTitles.join(', '),
        mapShopifyFinancialStatus(fresh.financial_status),
        tracking, courier, fresh.tags || '', newStatus,
        shopifyShipping, shopifyDiscount,
        normalizeShopifyFulfillmentStatus(fresh),
        String(fresh.id), store.id
      );
      try {
        const { reconcileByShopifyId } = require('../../services/readyTagSync');
        reconcileByShopifyId(store.id, fresh.id, fresh);
      } catch (_) {}
      if (newStatus === 'Cancelled' || (!fresh.fulfillment_status && !tracking && (fresh.fulfillments || []).some(f => f.status === 'cancelled'))) {
        try {
          const localOrd = db.prepare('SELECT id, delivery_status FROM orders WHERE shopify_order_id = ? AND store_id = ?').get(String(fresh.id), store.id);
          const localStatus = (localOrd?.delivery_status || '').trim().toLowerCase();
          if (localOrd && !['delivered', 'returned', 'return received'].includes(localStatus)) {
            const { reverseOrderFifoOnCancel } = require('../../services/poLedgerService');
            reverseOrderFifoOnCancel(localOrd.id, 'ShopifySyncCancel');
          }
        } catch (_) {}
      }
      updatedCount++;
    }
  } catch (e) {
    console.error('Bulk Specific Sync Error:', e.message);
  }
  return updatedCount;
}

async function editShopifyOrderGraphQL(store, shopifyOrderId, newLineItems, discountAmount, shippingFee) {
  const { shop_domain, access_token } = store;
  const graphqlUrl = `https://${shop_domain}/admin/api/2024-10/graphql.json`;
  
  const headers = {
    'X-Shopify-Access-Token': access_token,
    'Content-Type': 'application/json'
  };

  const runQuery = async (query, variables = {}) => {
    const res = await fetch(graphqlUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({ query, variables })
    });
    if (!res.ok) {
      throw new Error(`Shopify GraphQL error: ${res.statusText} (${res.status})`);
    }
    const data = await res.json();
    if (data.errors) {
      throw new Error(`Shopify GraphQL errors: ${data.errors.map(e => e.message).join(', ')}`);
    }
    return data.data;
  };

  // Ensure Shopify GID formats
  const orderGid = shopifyOrderId.startsWith('gid://') ? shopifyOrderId : `gid://shopify/Order/${shopifyOrderId}`;

  // 1. Begin Order Edit
  console.log(`[OrderEdit] Beginning edit session for order ${orderGid}`);
  const beginMutation = `
    mutation orderEditBegin($id: ID!) {
      orderEditBegin(id: $id) {
        calculatedOrder {
          id
          lineItems(first: 50) {
            edges {
              node {
                id
                quantity
                variant {
                  id
                }
                calculatedDiscountAllocations {
                  discountApplication {
                    id
                  }
                }
              }
            }
          }
        }
        userErrors {
          field
          message
        }
      }
    }
  `;

  const beginRes = await runQuery(beginMutation, { id: orderGid });
  const beginData = beginRes.orderEditBegin;
  if (beginData.userErrors?.length) {
    throw new Error(`orderEditBegin user error: ${beginData.userErrors.map(u => u.message).join(', ')}`);
  }

  const calculatedOrder = beginData.calculatedOrder;
  const calculatedOrderId = calculatedOrder.id;
  
  // Create a map of existing calculated line items by variant ID for easy comparison
  const existingItems = calculatedOrder.lineItems.edges.map(e => ({
    calculatedLineItemId: e.node.id,
    quantity: e.node.quantity,
    variantId: e.node.variant?.id ? e.node.variant.id.split('/').pop() : null
  })).filter(item => item.variantId && item.quantity > 0);

  console.log(`[OrderEdit] Found ${existingItems.length} existing line items in edit session`);

  let changeCount = 0;

  // Query existing discount applications on the order
  let existingDiscountIds = [];
  try {
    const getDiscountsQuery = `
      query getOrderDiscounts($id: ID!) {
        order(id: $id) {
          discountApplications(first: 50) {
            edges {
              node {
                id
              }
            }
          }
        }
      }
    `;
    const discountsRes = await runQuery(getDiscountsQuery, { id: orderGid });
    const orderDiscountIds = discountsRes.order?.discountApplications?.edges?.map(e => e.node.id) || [];
    existingDiscountIds = [...orderDiscountIds];
  } catch (discountsErr) {
    console.warn(`[OrderEdit] Warning fetching existing discounts:`, discountsErr.message);
  }

  // Also query existing calculated line-item discounts from the edit session
  if (calculatedOrder?.lineItems?.edges) {
    calculatedOrder.lineItems.edges.forEach(e => {
      e.node.calculatedDiscountAllocations?.forEach(da => {
        if (da.discountApplication?.id) {
          existingDiscountIds.push(da.discountApplication.id);
        }
      });
    });
  }

  // Ensure unique discount IDs to prevent redundant removals
  existingDiscountIds = [...new Set(existingDiscountIds)];

  // Remove existing manual discounts if we want to change or clear them
  if (existingDiscountIds.length > 0) {
    for (const discountId of existingDiscountIds) {
      changeCount++;
      console.log(`[OrderEdit] Removing existing discount application: ${discountId}`);
      const removeDiscountMutation = `
        mutation orderEditRemoveDiscount($id: ID!, $discountApplicationId: ID!) {
          orderEditRemoveDiscount(id: $id, discountApplicationId: $discountApplicationId) {
            userErrors { message }
          }
        }
      `;
      const removeDiscountRes = await runQuery(removeDiscountMutation, {
        id: calculatedOrderId,
        discountApplicationId: discountId
      });
      if (removeDiscountRes.orderEditRemoveDiscount?.userErrors?.length) {
        console.warn(`[OrderEdit] Warning removing discount ${discountId}:`, removeDiscountRes.orderEditRemoveDiscount.userErrors.map(u => u.message).join(', '));
      }
    }
  }

  // 2. Process Line Items: Add, Remove, or Update Quantities
  const targetItems = newLineItems.map(item => {
    const rawId = String(item.variant_id || '');
    const numId = rawId.includes('/') ? rawId.split('/').pop() : rawId;
    return {
      variantId: numId,
      quantity: parseInt(item.quantity) || 0
    };
  }).filter(item => item.variantId);

  const activeLineItems = [];

  // A. Determine items to update or remove
  for (const existing of existingItems) {
    const target = targetItems.find(t => t.variantId === existing.variantId);
    if (!target || target.quantity === 0) {
      changeCount++;
      // Remove item by setting quantity to 0
      console.log(`[OrderEdit] Removing line item: calculated ID ${existing.calculatedLineItemId}`);
      const setQtyMutation = `
        mutation orderEditSetQuantity($id: ID!, $lineItemId: ID!, $quantity: Int!) {
          orderEditSetQuantity(id: $id, lineItemId: $lineItemId, quantity: $quantity) {
            userErrors { message }
          }
        }
      `;
      const removeRes = await runQuery(setQtyMutation, { id: calculatedOrderId, lineItemId: existing.calculatedLineItemId, quantity: 0 });
      if (removeRes.orderEditSetQuantity?.userErrors?.length) {
        throw new Error(`orderEditSetQuantity (remove) error: ${removeRes.orderEditSetQuantity.userErrors.map(u => u.message).join(', ')}`);
      }
    } else if (target.quantity !== existing.quantity) {
      changeCount++;
      // Update quantity
      console.log(`[OrderEdit] Updating line item quantity: calculated ID ${existing.calculatedLineItemId} to ${target.quantity}`);
      const setQtyMutation = `
        mutation orderEditSetQuantity($id: ID!, $lineItemId: ID!, $quantity: Int!) {
          orderEditSetQuantity(id: $id, lineItemId: $lineItemId, quantity: $quantity) {
            userErrors { message }
          }
        }
      `;
      const qtyRes = await runQuery(setQtyMutation, { id: calculatedOrderId, lineItemId: existing.calculatedLineItemId, quantity: target.quantity });
      if (qtyRes.orderEditSetQuantity?.userErrors?.length) {
        throw new Error(`orderEditSetQuantity error: ${qtyRes.orderEditSetQuantity.userErrors.map(u => u.message).join(', ')}`);
      }
      activeLineItems.push({ calculatedLineItemId: existing.calculatedLineItemId });
    } else {
      activeLineItems.push({ calculatedLineItemId: existing.calculatedLineItemId });
    }
  }

  // B. Determine new items to add
  for (const target of targetItems) {
    const exists = existingItems.some(e => e.variantId === target.variantId);
    if (!exists && target.quantity > 0) {
      changeCount++;
      const variantGid = `gid://shopify/ProductVariant/${target.variantId}`;
      console.log(`[OrderEdit] Adding new variant: ${variantGid} with quantity ${target.quantity}`);
      const addMutation = `
        mutation orderEditAddVariant($id: ID!, $variantId: ID!, $quantity: Int!) {
          orderEditAddVariant(id: $id, variantId: $variantId, quantity: $quantity) {
            calculatedLineItem {
              id
            }
            userErrors { message }
          }
        }
      `;
      const addRes = await runQuery(addMutation, { id: calculatedOrderId, variantId: variantGid, quantity: target.quantity });
      if (addRes.orderEditAddVariant?.userErrors?.length) {
        throw new Error(`orderEditAddVariant error: ${addRes.orderEditAddVariant.userErrors.map(u => u.message).join(', ')}`);
      }
      if (addRes.orderEditAddVariant?.calculatedLineItem?.id) {
        activeLineItems.push({ calculatedLineItemId: addRes.orderEditAddVariant.calculatedLineItem.id });
      }
    }
  }

  // 3. Set Custom Discount
  if (discountAmount > 0 && activeLineItems.length > 0) {
    const N = activeLineItems.length;
    const discountPerLine = Math.floor(discountAmount / N);

    for (let i = 0; i < N; i++) {
      const lineItem = activeLineItems[i];
      let lineDiscount = discountPerLine;
      if (i === N - 1) {
        // Last item gets the remainder
        lineDiscount = discountAmount - (discountPerLine * (N - 1));
      }

      if (lineDiscount > 0) {
        changeCount++;
        console.log(`[OrderEdit] Applying discount of Rs ${lineDiscount} to line item ${lineItem.calculatedLineItemId}`);
        const discountMutation = `
          mutation orderEditAddLineItemDiscount($id: ID!, $lineItemId: ID!, $discount: OrderEditAppliedDiscountInput!) {
            orderEditAddLineItemDiscount(id: $id, lineItemId: $lineItemId, discount: $discount) {
              userErrors { message }
            }
          }
        `;
        const discountRes = await runQuery(discountMutation, {
          id: calculatedOrderId,
          lineItemId: lineItem.calculatedLineItemId,
          discount: {
            fixedValue: {
              amount: Number(lineDiscount).toFixed(2),
              currencyCode: "PKR"
            },
            description: "CS Discount"
          }
        });
        if (discountRes.orderEditAddLineItemDiscount?.userErrors?.length) {
          console.warn(`[OrderEdit] Discount mutation warning for line ${lineItem.calculatedLineItemId}:`, discountRes.orderEditAddLineItemDiscount.userErrors.map(u => u.message).join(', '));
        }
      }
    }
  } else if (discountAmount > 0) {
    console.warn(`[OrderEdit] Could not find any active line item to apply the discount of Rs ${discountAmount} to.`);
  }

  // Shipping edits are not supported in standard Shopify GraphQL Order Edit APIs without Plus, so we skip it to prevent crashes. The new total is logged in Shopify timeline notes.

  if (changeCount === 0) {
    console.log(`[OrderEdit] No line items or discount changes detected. Skipping Shopify commit.`);
    return true;
  }

  // 5. Commit Order Edit
  console.log(`[OrderEdit] Committing edit session: ${calculatedOrderId}`);
  const commitMutation = `
    mutation orderEditCommit($id: ID!) {
      orderEditCommit(id: $id) {
        order {
          id
        }
        userErrors {
          message
        }
      }
    }
  `;
  const commitRes = await runQuery(commitMutation, { id: calculatedOrderId });
  const commitData = commitRes.orderEditCommit;
  if (commitData.userErrors?.length) {
    const errorMsg = commitData.userErrors.map(u => u.message).join(', ');
    if (errorMsg.toLowerCase().includes('there must be at least one change')) {
      console.log(`[OrderEdit] Ignoring harmless no-op commit error: ${errorMsg}`);
      return true;
    }
    throw new Error(`orderEditCommit user error: ${errorMsg}`);
  }

  console.log(`[OrderEdit] Successfully committed edit for Shopify Order ${shopifyOrderId}`);
  return true;
}

module.exports = {
  fetchShopifyOrders,
  refreshShopifyUpdates,
  syncSingleShopifyOrder,
  syncOrderByNumber,
  syncSpecificOrders,
  mapShopifyStatus,
  editShopifyOrderGraphQL
};
