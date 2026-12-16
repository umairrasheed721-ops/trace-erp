/**
 * 🏷️ Ready to Book Tag — 2-Way Shopify ⇄ ERP Sync & Auto-Cleanup Service
 *
 * Rules:
 *  1. Shopify order tagged "Ready to Book" + untracked + ERP Pending  → ERP auto-moves to `Confirmed`.
 *  2. Order fulfilled / tracked / Booked / In Transit / Delivered / Returned / Cancelled while still
 *     carrying "Ready to Book" → tag auto-removed from local DB immediately and from Shopify via a
 *     throttled background queue (no matter if booking happened in Shopify or in ERP).
 *  3. Frozen store (1i7tnb-bb.myshopify.com) is NEVER written to.
 *
 * Railway safety (Rule 9): single-flight queue, hard cap on queued jobs, 550ms throttle between
 * Shopify writes, explicit timeouts, and no unbounded in-memory arrays.
 */
const { db } = require('../db');
const tenantContext = require('../tenant-context');

const READY_TAG_LOWER = 'ready to book';
const FROZEN_STORE_DOMAINS = ['1i7tnb-bb.myshopify.com'];
const FINAL_REMOVAL_STATUSES = ['delivered', 'returned', 'return received', 'cancelled'];
const SHOPIFY_WRITE_DELAY_MS = 550; // Throttle between Shopify tag writes (stays under 2 req/s REST bucket)
const MAX_QUEUE_SIZE = 2000;        // Hard cap to prevent unbounded RAM growth
const SHOPIFY_TIMEOUT_MS = 8000;    // Per-request Shopify API timeout
const GQL_PAGE_SIZE = 100;
const GQL_MAX_PAGES = 30;           // Max 3000 orders scanned per store per cleanup run

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const lower = (v) => String(v || '').trim().toLowerCase();

function hasReadyTag(tags) {
  return String(tags || '').split(',').some(t => t.trim().toLowerCase() === READY_TAG_LOWER);
}

function detectInboundConfirmSource(tags) {
  const parts = String(tags || '').split(',').map(t => t.trim().toLowerCase()).filter(Boolean);
  if (parts.some(t => t.includes('email confirm'))) return 'inbound_email';
  if (parts.some(t => t.includes('inbound confirm') || t.includes('wa inbound') || t.includes('whatsapp confirm'))) return 'inbound_wa';
  return null;
}

function nowPktSql() {
  return new Date(Date.now() + 5 * 60 * 60 * 1000).toISOString().replace('T', ' ').slice(0, 19);
}

/**
 * Apply an inbound confirmation click (from Email button or Thank-You / Order Status bridge)
 * to a local order row:
 *  - Never writes to frozen store (1i7tnb-bb.myshopify.com / is_frozen = 1)
 *  - Never downgrades Booked / In Transit / Delivered / Returned / Cancelled
 *  - Upgrades Pending/empty untracked orders -> Confirmed + Ready to Book + Inbound tag
 *  - Always attributes confirm_source ('inbound_email' | 'inbound_wa') on non-cancelled orders
 */
function applyInboundConfirmToOrder(orderRow, source = 'inbound_wa', clickedAt = null, { pushToShopify = true } = {}) {
  if (!orderRow || !orderRow.id) return { applied: false, confirmed: false };
  const normSource = source === 'inbound_email' ? 'inbound_email' : 'inbound_wa';
  const stampAt = clickedAt || nowPktSql();

  const store = orderRow.store_id
    ? db.prepare('SELECT id, shop_domain, access_token, COALESCE(is_frozen, 0) AS is_frozen FROM stores WHERE id = ?').get(orderRow.store_id)
    : null;
  if (store && (Number(store.is_frozen) === 1 || isFrozenStore(store.shop_domain))) {
    return { applied: false, confirmed: false, frozen: true };
  }

  const curStatus = lower(orderRow.delivery_status);
  if (['cancelled', 'void', 'voided'].includes(curStatus)) {
    return { applied: false, confirmed: false };
  }

  const inboundTag = normSource === 'inbound_email' ? 'Email Confirmed' : 'Inbound Confirmed';
  const tagParts = String(orderRow.tags || '').split(',').map(t => t.trim()).filter(Boolean);
  const addTagIfMissing = (tagName) => {
    if (!tagParts.some(t => t.toLowerCase() === tagName.toLowerCase())) tagParts.push(tagName);
  };
  addTagIfMissing(inboundTag);

  const isPendingUntracked = !isTracked(orderRow.tracking_number) && ['pending', ''].includes(curStatus);
  if (isPendingUntracked) {
    addTagIfMissing('Ready to Book');
  }
  const nextTags = tagParts.join(', ');

  if (isPendingUntracked) {
    db.prepare(`
      UPDATE orders
      SET delivery_status = 'Confirmed',
          tags = ?,
          confirm_source = ?,
          confirmed_at = COALESCE(NULLIF(confirmed_at, ''), ?),
          status_date = ?
      WHERE id = ?
        AND (delivery_status IS NULL OR TRIM(delivery_status) = '' OR LOWER(TRIM(delivery_status)) = 'pending')
    `).run(nextTags, normSource, stampAt, stampAt, orderRow.id);
  } else {
    db.prepare(`
      UPDATE orders
      SET tags = ?,
          confirm_source = CASE
            WHEN LOWER(COALESCE(confirm_source, '')) IN ('inbound_email', 'inbound_wa') THEN confirm_source
            ELSE ?
          END,
          confirmed_at = COALESCE(NULLIF(confirmed_at, ''), ?)
      WHERE id = ?
    `).run(nextTags, normSource, stampAt, orderRow.id);
  }

  try {
    const { broadcast } = require('../sse');
    broadcast('order_updated', { storeId: orderRow.store_id, shopifyOrderId: orderRow.shopify_order_id });
  } catch (_) {}

  // Non-blocking Shopify tag push so redirect latency stays <15ms
  if (
    pushToShopify &&
    store &&
    store.access_token &&
    store.access_token !== 'PENDING' &&
    store.shop_domain &&
    !lower(store.shop_domain).endsWith('.local') &&
    orderRow.shopify_order_id
  ) {
    const tenantId = tenantContext.getStore() || 'default';
    const tagsToPush = isPendingUntracked ? ['Ready to Book', inboundTag] : [inboundTag];
    setImmediate(() => {
      tenantContext.run(tenantId, async () => {
        try {
          const { updateShopifyOrderTag } = require('../engines/shopify');
          for (const t of tagsToPush) {
            await updateShopifyOrderTag(store, orderRow.shopify_order_id, t, 'add').catch(() => {});
          }
        } catch (err) {
          console.warn('[InboundBridge] Shopify tag sync warning:', err.message);
        }
      });
    });
  }

  return { applied: true, confirmed: isPendingUntracked, source: normSource };
}

/**
 * Resolve any unmatched early inbound click (e.g. customer clicked Thank-You button 2s after checkout
 * before Shopify's orders/create webhook inserted the row into SQLite).
 */
function reconcilePendingInboundClicks(storeId, orderRow, { pushToShopify = true } = {}) {
  if (!orderRow || !orderRow.id) return false;
  try {
    const hasTable = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='inbound_confirm_clicks'").get();
    if (!hasTable) return false;

    const cleanOid = String(orderRow.shopify_order_id || '').replace(/\D/g, '');
    const cleanRef = String(orderRow.ref_number || '').trim().replace(/^#/, '').toUpperCase();
    if (!cleanOid && !cleanRef) return false;

    const click = db.prepare(`
      SELECT id, source, clicked_at
      FROM inbound_confirm_clicks
      WHERE matched_order_id IS NULL
        AND (store_id IS NULL OR store_id = ?)
        AND (
          (? != '' AND shopify_order_id = ?)
          OR (? != '' AND UPPER(LTRIM(TRIM(COALESCE(order_ref, '')), '#')) = ?)
        )
      ORDER BY id ASC
      LIMIT 1
    `).get(storeId, cleanOid, cleanOid, cleanRef, cleanRef);

    if (!click) return false;
    const res = applyInboundConfirmToOrder(orderRow, click.source, click.clicked_at, { pushToShopify });
    if (res.applied) {
      db.prepare('UPDATE inbound_confirm_clicks SET matched_order_id = ?, store_id = COALESCE(store_id, ?) WHERE id = ?')
        .run(orderRow.id, storeId, click.id);
      console.log(`⚡ [InboundBridge] Reconciled pending ${click.source} click #${click.id} -> order ${orderRow.ref_number || orderRow.id}`);
      return true;
    }
  } catch (err) {
    console.warn('[InboundBridge] reconcilePendingInboundClicks warning:', err.message);
  }
  return false;
}

function stripReadyTag(tags) {
  return String(tags || '')
    .split(',')
    .map(t => t.trim())
    .filter(t => t && t.toLowerCase() !== READY_TAG_LOWER)
    .join(', ');
}

function isTracked(trackingNumber) {
  const t = String(trackingNumber || '').trim();
  return t !== '' && t !== '—';
}

function isFrozenStore(shopDomain) {
  return FROZEN_STORE_DOMAINS.includes(lower(shopDomain));
}

function getShopifyOrderDoneState(shopifyOrder) {
  if (!shopifyOrder || typeof shopifyOrder !== 'object') return null;
  const activeFulfillments = (shopifyOrder.fulfillments || []).filter(f => lower(f?.status) !== 'cancelled');
  const fulStatus = lower(shopifyOrder.fulfillment_status);
  const isFulfilled = fulStatus === 'fulfilled' || fulStatus === 'partial' || activeFulfillments.length > 0;
  const isCancelled = Boolean(shopifyOrder.cancelled_at) || lower(shopifyOrder.financial_status) === 'voided';
  return { isFulfilled, isCancelled, isDone: isFulfilled || isCancelled };
}

/**
 * STRICT Source-of-Truth Guard:
 *  - When live Shopify order payload is available: ONLY remove if Shopify confirms fulfilled/partial or cancelled.
 *    NEVER auto-remove "Ready to Book" on an unfulfilled, uncancelled Shopify order!
 *  - When only local DB row is available: require an actual tracking_number OR a terminal final status
 *    (Delivered / Returned / Return Received / Cancelled). NEVER remove for untracked 'Booked' rows.
 */
function needsTagRemoval(row, shopifyOrder = null) {
  if (!row || !hasReadyTag(row.tags)) return false;
  const shopifyState = getShopifyOrderDoneState(shopifyOrder);
  if (shopifyState) {
    return shopifyState.isDone;
  }
  return isTracked(row.tracking_number) || FINAL_REMOVAL_STATUSES.includes(lower(row.delivery_status));
}

function needsAutoConfirm(row) {
  return hasReadyTag(row.tags) && !isTracked(row.tracking_number) && ['pending', ''].includes(lower(row.delivery_status));
}

// ─── Background Shopify Tag Removal Queue ────────────────────────────────────
const removalQueue = new Map(); // key: `${tenant}:${storeId}:${shopifyOrderId}` → job
let queueRunning = false;

function enqueueShopifyRemoval(storeId, shopifyOrderId, { reason = 'sync', allowUnfulfilled = false } = {}) {
  if (!storeId || !shopifyOrderId) return false;
  const tenantId = tenantContext.getStore() || 'default';
  const key = `${tenantId}:${storeId}:${shopifyOrderId}`;
  if (removalQueue.has(key)) return true;
  if (removalQueue.size >= MAX_QUEUE_SIZE) {
    console.warn(`⚠️ [ReadyTagSync] Queue full (${MAX_QUEUE_SIZE}) — skipping ${shopifyOrderId}; next refresh will retry.`);
    return false;
  }
  removalQueue.set(key, { tenantId, storeId, shopifyOrderId: String(shopifyOrderId), reason, allowUnfulfilled: Boolean(allowUnfulfilled) });
  if (!queueRunning) setImmediate(drainQueue);
  return true;
}

async function drainQueue() {
  if (queueRunning) return;
  queueRunning = true;
  const { READY_TO_BOOK_TAG, updateShopifyOrderTag } = require('../engines/shopify');
  try {
    while (removalQueue.size > 0) {
      const [key, job] = removalQueue.entries().next().value;
      removalQueue.delete(key);
      try {
        await tenantContext.run(job.tenantId, async () => {
          const store = db.prepare('SELECT id, shop_domain, access_token FROM stores WHERE id = ?').get(job.storeId);
          if (!store || isFrozenStore(store.shop_domain)) return;
          const res = await updateShopifyOrderTag(
            store,
            job.shopifyOrderId,
            READY_TO_BOOK_TAG,
            'remove',
            { onlyIfFulfilledOrCancelled: !job.allowUnfulfilled }
          );
          if (res?.blockedUnfulfilled) {
            // Self-heal local tags back from Shopify so ERP stays 100% consistent with unfulfilled Shopify order
            if (res.tags !== undefined) {
              db.prepare('UPDATE orders SET tags = ? WHERE store_id = ? AND shopify_order_id = ?')
                .run(res.tags, job.storeId, job.shopifyOrderId);
            }
            console.log(`🛡️ [ReadyTagSync] Blocked tag removal on UNFULFILLED Shopify order ${job.shopifyOrderId} (${store.shop_domain}, reason=${job.reason})`);
          } else if (res?.ok && res.changed) {
            console.log(`🏷️ [ReadyTagSync] Removed "Ready to Book" on Shopify order ${job.shopifyOrderId} (${store.shop_domain}, reason=${job.reason})`);
          } else if (!res?.ok && !res?.skipped) {
            console.warn(`⚠️ [ReadyTagSync] Shopify removal failed for ${job.shopifyOrderId}: ${res?.error}`);
          }
        });
      } catch (err) {
        console.warn(`⚠️ [ReadyTagSync] Job error for ${job.shopifyOrderId}:`, err.message);
      }
      await sleep(SHOPIFY_WRITE_DELAY_MS);
    }
  } finally {
    queueRunning = false;
  }
}

// ─── Local Reconciliation ───────────────────────────────────────────────────
/**
 * Reconcile a single local order row. Row must include:
 * id, store_id, shopify_order_id, tags, tracking_number, delivery_status
 */
function reconcileOrderRow(row, { pushToShopify = true, shopifyOrder = null, reason = 'sync', allowUnfulfilled = false } = {}) {
  if (!row) return { confirmed: false, removed: false };

  // Inbound confirmation tag attribution (runs even if "Ready to Book" is absent)
  const inboundSrc = detectInboundConfirmSource(row.tags);
  let inboundConfirmed = false;
  if (inboundSrc) {
    const isPendingUntracked = !isTracked(row.tracking_number) && ['pending', ''].includes(lower(row.delivery_status));
    if (isPendingUntracked) {
      const rIn = db.prepare(`
        UPDATE orders
        SET delivery_status = 'Confirmed',
            confirm_source = ?,
            confirmed_at = COALESCE(NULLIF(confirmed_at, ''), datetime('now', '+5 hours')),
            status_date = datetime('now', '+5 hours')
        WHERE id = ?
          AND (delivery_status IS NULL OR LOWER(delivery_status) IN ('pending', ''))
          AND (tracking_number IS NULL OR TRIM(tracking_number) IN ('', '—'))
      `).run(inboundSrc, row.id);
      inboundConfirmed = rIn.changes > 0;
    } else if (lower(row.confirm_source) !== inboundSrc) {
      db.prepare(`
        UPDATE orders
        SET confirm_source = ?,
            confirmed_at = COALESCE(NULLIF(confirmed_at, ''), NULLIF(status_date, ''), datetime('now', '+5 hours'))
        WHERE id = ?
      `).run(inboundSrc, row.id);
    }
  }

  if (!hasReadyTag(row.tags)) return { confirmed: inboundConfirmed, removed: false };

  if (needsTagRemoval(row, shopifyOrder)) {
    const nextTags = stripReadyTag(row.tags);
    db.prepare('UPDATE orders SET tags = ? WHERE id = ?').run(nextTags, row.id);
    if (pushToShopify) {
      enqueueShopifyRemoval(row.store_id, row.shopify_order_id, {
        reason: `${reason}:${lower(row.delivery_status) || 'unknown'}:${isTracked(row.tracking_number) ? 'tracked' : 'untracked'}`,
        allowUnfulfilled
      });
    }
    return { confirmed: inboundConfirmed, removed: true };
  }

  if (needsAutoConfirm(row)) {
    const res = db.prepare(`
      UPDATE orders
      SET delivery_status = 'Confirmed',
          confirm_source = COALESCE(NULLIF(confirm_source, ''), 'shopify_ext'),
          confirmed_at = COALESCE(NULLIF(confirmed_at, ''), datetime('now', '+5 hours')),
          status_date = datetime('now', '+5 hours')
      WHERE id = ?
        AND (delivery_status IS NULL OR LOWER(delivery_status) IN ('pending', ''))
        AND (tracking_number IS NULL OR TRIM(tracking_number) IN ('', '—'))
    `).run(row.id);
    return { confirmed: inboundConfirmed || res.changes > 0, removed: false };
  }

  return { confirmed: inboundConfirmed, removed: false };
}

const ROW_COLUMNS = 'id, store_id, shopify_order_id, ref_number, tags, tracking_number, delivery_status, confirm_source';

function reconcileByShopifyId(storeId, shopifyOrderId, shopifyOrder = null) {
  try {
    const row = db.prepare(`SELECT ${ROW_COLUMNS} FROM orders WHERE store_id = ? AND shopify_order_id = ?`)
      .get(storeId, String(shopifyOrderId));
    if (row) {
      reconcilePendingInboundClicks(storeId, row, { pushToShopify: true });
    }
    const freshRow = row
      ? db.prepare(`SELECT ${ROW_COLUMNS} FROM orders WHERE id = ?`).get(row.id)
      : null;
    return reconcileOrderRow(freshRow, { shopifyOrder, reason: 'webhook_sync' });
  } catch (err) {
    console.warn('[ReadyTagSync] reconcileByShopifyId error:', err.message);
    return { confirmed: false, removed: false };
  }
}

/** Call right after ANY successful ERP courier booking (PostEx / Instaworld / bulk). */
function clearReadyTagAfterBooking(orderId) {
  try {
    const row = db.prepare(`SELECT ${ROW_COLUMNS} FROM orders WHERE id = ?`).get(orderId);
    if (!row || !isTracked(row.tracking_number)) return { confirmed: false, removed: false };
    return reconcileOrderRow(row, { reason: 'erp_booking', allowUnfulfilled: true });
  } catch (err) {
    console.warn('[ReadyTagSync] clearReadyTagAfterBooking error:', err.message);
    return { confirmed: false, removed: false };
  }
}

/** Store-wide local reconcile (runs after every Shopify refresh). Only scans tagged rows + pending inbound clicks. */
function reconcileStore(storeId, shopifyMap = null) {
  let confirmed = 0, removed = 0;
  try {
    // 1. Drain any unmatched early inbound clicks for this store (e.g. Thank-You click before order sync)
    try {
      const hasClicks = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='inbound_confirm_clicks'").get();
      if (hasClicks) {
        const pendingClicks = db.prepare(`
          SELECT id, shopify_order_id, order_ref, source, clicked_at
          FROM inbound_confirm_clicks
          WHERE matched_order_id IS NULL AND (store_id IS NULL OR store_id = ?)
          ORDER BY id ASC
          LIMIT 100
        `).all(storeId);
        for (const click of pendingClicks) {
          const cleanOid = String(click.shopify_order_id || '').replace(/\D/g, '');
          const cleanRef = String(click.order_ref || '').trim().replace(/^#/, '');
          let matched = null;
          if (cleanOid) {
            matched = db.prepare(`SELECT ${ROW_COLUMNS} FROM orders WHERE store_id = ? AND shopify_order_id = ? LIMIT 1`).get(storeId, cleanOid);
          }
          if (!matched && cleanRef) {
            matched = db.prepare(`SELECT ${ROW_COLUMNS} FROM orders WHERE store_id = ? AND (ref_number = ? OR ref_number = ?) LIMIT 1`).get(storeId, `#${cleanRef}`, cleanRef);
          }
          if (matched) {
            const rIn = applyInboundConfirmToOrder(matched, click.source, click.clicked_at, { pushToShopify: true });
            if (rIn.applied) {
              db.prepare('UPDATE inbound_confirm_clicks SET matched_order_id = ?, store_id = COALESCE(store_id, ?) WHERE id = ?')
                .run(matched.id, storeId, click.id);
              if (rIn.confirmed) confirmed++;
            }
          }
        }
      }
    } catch (clickErr) {
      console.warn('[ReadyTagSync] pending inbound clicks sweep notice:', clickErr.message);
    }

    // 2. Scan Ready to Book / Inbound tagged rows
    const rows = db.prepare(`
      SELECT ${ROW_COLUMNS} FROM orders
      WHERE store_id = ? AND tags IS NOT NULL AND (
        LOWER(tags) LIKE '%ready to book%'
        OR LOWER(tags) LIKE '%inbound confirm%'
        OR LOWER(tags) LIKE '%email confirm%'
        OR LOWER(tags) LIKE '%wa inbound%'
        OR LOWER(tags) LIKE '%whatsapp confirm%'
      )
    `).all(storeId);
    for (const row of rows) {
      const shopifyOrder = shopifyMap ? shopifyMap[String(row.shopify_order_id)] || null : null;
      const r = reconcileOrderRow(row, { shopifyOrder, reason: 'store_refresh' });
      if (r.confirmed) confirmed++;
      if (r.removed) removed++;
    }
    if (confirmed || removed) {
      console.log(`🏷️ [ReadyTagSync] Store ${storeId}: auto-confirmed ${confirmed}, cleaned ${removed} fulfilled/tracked orders.`);
    }
  } catch (err) {
    console.warn('[ReadyTagSync] reconcileStore error:', err.message);
  }
  return { confirmed, removed };
}

// ─── Historical Cleanup (Shopify GraphQL = Source of Truth) ─────────────────
async function shopifyGraphQL(store, query, variables) {
  const fetch = require('../engines/fetch');
  const res = await fetch(`https://${store.shop_domain}/admin/api/2024-10/graphql.json`, {
    method: 'POST',
    headers: { 'X-Shopify-Access-Token': store.access_token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables }),
    timeout: SHOPIFY_TIMEOUT_MS,
    retries: 2
  });
  if (!res.ok) throw new Error(`Shopify GraphQL HTTP ${res.status}`);
  const data = await res.json();
  if (data.errors?.length) throw new Error(data.errors.map(e => e.message).join(', '));
  return data.data;
}

const TAGGED_ORDERS_QUERY = `
  query TaggedOrders($q: String!, $after: String) {
    orders(first: ${GQL_PAGE_SIZE}, query: $q, after: $after, sortKey: CREATED_AT, reverse: true) {
      edges {
        node {
          id
          legacyResourceId
          name
          tags
          cancelledAt
          displayFulfillmentStatus
        }
      }
      pageInfo { hasNextPage endCursor }
    }
  }
`;

const TAGS_REMOVE_MUTATION = `
  mutation RemoveReadyTag($id: ID!, $tags: [String!]!) {
    tagsRemove(id: $id, tags: $tags) {
      userErrors { field message }
    }
  }
`;

async function scanStoreTaggedOrders(store, days) {
  const since = new Date(Date.now() - Number(days) * 86400000).toISOString().slice(0, 10);
  const q = `tag:"Ready to Book" created_at:>=${since}`;
  const toRemove = [];
  const toConfirm = [];
  let after = null;

  for (let page = 0; page < GQL_MAX_PAGES; page++) {
    const data = await shopifyGraphQL(store, TAGGED_ORDERS_QUERY, { q, after });
    const conn = data?.orders;
    for (const { node } of (conn?.edges || [])) {
      const exactTags = (node.tags || []).filter(t => t.trim().toLowerCase() === READY_TAG_LOWER);
      if (exactTags.length === 0) continue;

      const local = db.prepare(`SELECT ${ROW_COLUMNS}, ref_number FROM orders WHERE store_id = ? AND shopify_order_id = ?`)
        .get(store.id, String(node.legacyResourceId));

      const fulfillment = String(node.displayFulfillmentStatus || '').toUpperCase();
      const shopifyDone = Boolean(node.cancelledAt) || ['FULFILLED', 'PARTIALLY_FULFILLED', 'IN_PROGRESS', 'RESTOCKED'].includes(fulfillment);
      const localDone = local ? (isTracked(local.tracking_number) || FINAL_REMOVAL_STATUSES.includes(lower(local.delivery_status))) : false;

      const entry = { gid: node.id, shopifyOrderId: String(node.legacyResourceId), name: node.name, exactTags, local };
      if (shopifyDone || localDone) toRemove.push(entry);
      else if (local && needsAutoConfirm({ ...local, tags: 'Ready to Book' })) toConfirm.push(entry);
    }
    if (!conn?.pageInfo?.hasNextPage) break;
    after = conn.pageInfo.endCursor;
  }
  return { toRemove, toConfirm };
}

function getEligibleStores(storeIds) {
  const all = db.prepare("SELECT id, store_name, shop_domain, access_token, COALESCE(is_frozen, 0) AS is_frozen FROM stores WHERE access_token IS NOT NULL AND access_token != '' AND access_token != 'PENDING'").all();
  const wanted = Array.isArray(storeIds) && storeIds.length ? new Set(storeIds.map(Number)) : null;
  return all.filter(s => !Number(s.is_frozen) && !isFrozenStore(s.shop_domain) && (!wanted || wanted.has(Number(s.id))));
}

/** Dry-run preview: per-store counts of fulfilled-but-tagged orders & tagged-unfulfilled orders. */
async function previewHistoricalCleanup({ storeIds, days = 30 } = {}) {
  const stores = getEligibleStores(storeIds);
  const results = [];
  for (const store of stores) {
    try {
      const { toRemove, toConfirm } = await scanStoreTaggedOrders(store, days);
      results.push({
        store_id: store.id,
        store_name: store.store_name,
        shop_domain: store.shop_domain,
        to_remove: toRemove.length,
        to_confirm: toConfirm.length,
        sample_remove: toRemove.slice(0, 8).map(e => e.name),
        sample_confirm: toConfirm.slice(0, 8).map(e => e.name)
      });
    } catch (err) {
      results.push({ store_id: store.id, store_name: store.store_name, shop_domain: store.shop_domain, error: err.message, to_remove: 0, to_confirm: 0 });
    }
  }
  return { days: Number(days), stores: results, frozen_excluded: FROZEN_STORE_DOMAINS };
}

/** Live execution (runs in background). Broadcasts progress via SSE sync_progress capsule. */
async function runHistoricalCleanup({ storeIds, days = 30, actor = 'ReadyTagCleanup' } = {}) {
  const { broadcast } = require('../sse');
  const stores = getEligibleStores(storeIds);
  const summary = [];

  for (const store of stores) {
    let removed = 0, confirmed = 0, failed = 0;
    global.syncProgress = global.syncProgress || {};
    try {
      const { toRemove, toConfirm } = await scanStoreTaggedOrders(store, days);
      const total = toRemove.length + toConfirm.length;
      global.syncProgress[store.id] = { status: '🏷️ Cleaning Ready to Book tags...', actionType: 'Ready Tag Cleanup', processed: 0, total, success: 0, failed: 0 };
      broadcast('sync_progress', { storeId: store.id, ...global.syncProgress[store.id] });

      let processed = 0;
      for (const entry of toRemove) {
        try {
          const data = await shopifyGraphQL(store, TAGS_REMOVE_MUTATION, { id: entry.gid, tags: entry.exactTags });
          const errs = data?.tagsRemove?.userErrors || [];
          if (errs.length) throw new Error(errs.map(e => e.message).join(', '));
          if (entry.local) {
            db.prepare('UPDATE orders SET tags = ? WHERE id = ?').run(stripReadyTag(entry.local.tags), entry.local.id);
          }
          removed++;
        } catch (err) {
          failed++;
          console.warn(`⚠️ [ReadyTagCleanup] ${entry.name} failed:`, err.message);
        }
        processed++;
        if (processed % 5 === 0 || processed === total) {
          global.syncProgress[store.id] = { ...global.syncProgress[store.id], status: `🏷️ Cleaning tags ${processed}/${total}...`, processed, success: removed + confirmed, failed };
          broadcast('sync_progress', { storeId: store.id, ...global.syncProgress[store.id] });
        }
        await sleep(SHOPIFY_WRITE_DELAY_MS);
      }

      for (const entry of toConfirm) {
        const r = reconcileOrderRow({ ...entry.local, tags: entry.local.tags && hasReadyTag(entry.local.tags) ? entry.local.tags : 'Ready to Book' }, { pushToShopify: false });
        if (r.confirmed) {
          if (!hasReadyTag(entry.local.tags)) {
            const merged = [String(entry.local.tags || '').trim(), 'Ready to Book'].filter(Boolean).join(', ');
            db.prepare('UPDATE orders SET tags = ? WHERE id = ?').run(merged, entry.local.id);
          }
          confirmed++;
        }
        processed++;
      }

      // Final local sweep for rows Shopify search might have missed (tracked locally but still tagged locally)
      const local = reconcileStore(store.id);
      removed += local.removed;
      confirmed += local.confirmed;

      global.syncProgress[store.id] = { status: 'Ready Tag Cleanup Complete', actionType: 'Ready Tag Cleanup', processed: total, total, success: removed + confirmed, failed };
      broadcast('sync_progress', { storeId: store.id, ...global.syncProgress[store.id] });
      setTimeout(() => { if (global.syncProgress) delete global.syncProgress[store.id]; }, 5000);
    } catch (err) {
      failed++;
      console.error(`❌ [ReadyTagCleanup] Store ${store.shop_domain} failed:`, err.message);
    }
    summary.push({ store_id: store.id, shop_domain: store.shop_domain, removed, confirmed, failed });
    try {
      const { recordSyncEvent } = require('./syncHistoryService');
      recordSyncEvent({
        storeId: store.id,
        storeName: store.store_name || store.shop_domain,
        type: 'Ready to Book Tag Cleanup',
        category: 'tags',
        total: removed + confirmed + failed,
        success: removed + confirmed,
        failed,
        summary: `${removed} stale tags removed, ${confirmed} auto-confirmed`
      });
    } catch (_) {}
    console.log(`✅ [ReadyTagCleanup] ${store.shop_domain} by ${actor}: removed ${removed}, confirmed ${confirmed}, failed ${failed}`);
  }
  return summary;
}

module.exports = {
  hasReadyTag,
  stripReadyTag,
  detectInboundConfirmSource,
  applyInboundConfirmToOrder,
  reconcilePendingInboundClicks,
  reconcileOrderRow,
  reconcileByShopifyId,
  reconcileStore,
  clearReadyTagAfterBooking,
  previewHistoricalCleanup,
  runHistoricalCleanup,
  FROZEN_STORE_DOMAINS
};
