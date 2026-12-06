const fetch = require('../fetch');
const { db } = require('../../db');
const { postexBreaker } = require('../circuit_breaker');
const { DEAD_STATUSES, EARLY_STATUSES, ATTEMPT_FAILURE_STATUSES, loadStatusMaps, applyMap, extractCourierCodAmount, countRealFailedAttempts } = require('./statusMapper');
const { auditPostExOrder } = require('../watchdog');

const CONCURRENT = 5;
const BASE_SLEEP_MS = 600;

const sleep = ms => new Promise(r => setTimeout(r, ms));
const sleepWithJitter = async () => {
  const jitter = Math.floor(Math.random() * 400);
  await new Promise(r => setTimeout(r, BASE_SLEEP_MS + jitter));
};

function chunks(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

async function syncPostEx(store, syncType = 'FULL', onProgress) {
  const { id: storeId, postex_token, postex_track_url } = store;
  if (!postex_token) {
    console.log(`⚠️ PostEx: No token for store ${store.shop_domain}`);
    return { updated: 0 };
  }

  let rawUrl = postex_track_url;
  if (!rawUrl || rawUrl.includes('v3/get-multiple')) {
    rawUrl = 'https://api.postex.pk/services/integration/api/order/v1/track-order/';
  }
  const baseUrl = rawUrl.replace(/\/?$/, '/');

  const orders = db.prepare(`
    SELECT id, ref_number, tracking_number, delivery_status, status_date, order_date, price, booked_cod_amount FROM orders
    WHERE store_id = ? AND tracking_number IS NOT NULL AND tracking_number != ''
    AND (LOWER(courier) IN ('postex', 'post ex') OR courier IS NULL OR courier = '')
  `).all(storeId);

  const toProcess = orders.filter(o => {
    const st = (o.delivery_status || '').toLowerCase();
    if (DEAD_STATUSES.includes(st)) return false;
    if (syncType === 'SMART' && EARLY_STATUSES.includes(st)) {
      const tn = String(o.tracking_number || '').trim();
      const hasRealTracking = tn && tn !== '—';
      if (!hasRealTracking) return false;
    }
    return true;
  });

  if (!toProcess.length) {
    console.log(`ℹ️ PostEx [${store.shop_domain}]: No orders to sync`);
    return { updated: 0 };
  }

  console.log(`🔄 PostEx [${store.shop_domain}]: Syncing ${toProcess.length} orders...`);
  const updatesToApply = [];
  const auditLogs = [];
  let processed = 0;
  const statusMap = loadStatusMaps();

  const batchChunks = chunks(toProcess, CONCURRENT);
  for (let idx = 0; idx < batchChunks.length; idx++) {
    const batch = batchChunks[idx];
    if (global.syncProgress && global.syncProgress[storeId] && global.syncProgress[storeId].abort) {
      console.log(`🛑 PostEx Sync aborted by user`);
      auditLogs.push({ id: 'SYSTEM', status: 'ABORTED', message: 'Sync stopped by user', details: `Processed ${processed}/${toProcess.length}` });
      break;
    }

    const results = await Promise.allSettled(
      batch.map(async order => {
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            const res = await postexBreaker.execute(async () => {
              const fetchRes = await fetch(`${baseUrl}${order.tracking_number}`, {
                method: 'GET',
                headers: { 'token': postex_token, 'Content-Type': 'application/json' },
              });
              if (!fetchRes.ok && (fetchRes.status >= 500 || fetchRes.status === 429)) {
                throw new Error(`HTTP ${fetchRes.status}`);
              }
              return fetchRes;
            });

            if (res.status === 429 || res.status === 503) {
              await sleep(4000);
              continue;
            }

            if (!res.ok) {
              auditLogs.push({ id: order.tracking_number, status: 'FAILED', message: `API Error ${res.status}`, details: `Courier: PostEx` });
              return null;
            }
  
            const data = await res.json();
            const distData = data?.dist || data;
  
            let statusDate = null;
            let latestHistoryStatus = null;
            const history = data?.dist?.transactionStatusHistory 
              || data?.transactionStatusHistory 
              || data?.data?.transactionStatusHistory 
              || data?.dist?.trackingHistory 
              || data?.trackingHistory 
              || data?.data?.trackingHistory 
              || [];

            if (Array.isArray(history) && history.length > 0) {
              const parseEvDate = (ev) => {
                const raw = ev?.transactionStatusDate || ev?.statusDate || ev?.entryDate || ev?.createdDate || ev?.transactionDate || ev?.dateTime || ev?.date || ev?.timestamp || ev?.updatedAt || '';
                if (!raw) return 0;
                const str = String(raw).trim();
                const m = str.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?/i);
                if (m) {
                  let [, dd, mm, yyyy, hh, mi, ss, ap] = m;
                  let h = hh ? parseInt(hh, 10) : 0;
                  if (ap) {
                    if (ap.toUpperCase() === 'PM' && h < 12) h += 12;
                    if (ap.toUpperCase() === 'AM' && h === 12) h = 0;
                  }
                  const dt = new Date(parseInt(yyyy, 10), parseInt(mm, 10) - 1, parseInt(dd, 10), h, mi ? parseInt(mi, 10) : 0, ss ? parseInt(ss, 10) : 0);
                  if (!isNaN(dt.getTime())) return dt.getTime();
                }
                const dt = new Date(str);
                return isNaN(dt.getTime()) ? 0 : dt.getTime();
              };
              const sorted = [...history].sort((a, b) => parseEvDate(a) - parseEvDate(b));
              const latest = sorted[sorted.length - 1];
              const latestTs = parseEvDate(latest);
              statusDate = latestTs > 0 ? new Date(latestTs).toISOString() : (latest?.transactionStatusDate || latest?.dateTime || latest?.date || latest?.timestamp || latest?.updatedAt || null);
              latestHistoryStatus = latest?.transactionStatusMessage || latest?.statusMessage || latest?.message || latest?.transactionStatus || latest?.status || null;
            }

            let rawStatus = distData?.transactionStatus
              || data?.transactionStatus
              || data?.data?.transactionStatus
              || latestHistoryStatus
              || data?.statusDescription
              || null;
   
            if (!rawStatus) {
              auditLogs.push({ id: order.tracking_number, status: 'FAILED', message: 'Status Missing in Response', details: JSON.stringify(data).substring(0, 200) });
              return null;
            }
            
            const mappedStatus = applyMap(statusMap, 'PostEx', rawStatus);
            
            if (!statusDate) {
              statusDate = data?.dist?.statusDateTime 
                || data?.statusDateTime 
                || data?.dist?.transactionDateTime 
                || data?.transactionDateTime 
                || data?.dist?.dateTime 
                || data?.dateTime 
                || null;
            }
            let formattedStatusDate = null;
            if (statusDate) {
              const d = new Date(statusDate);
              if (!isNaN(d.getTime())) {
                const pad = n => String(n).padStart(2, '0');
                formattedStatusDate = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
              }
            }


            // Watchdog Rider Fraud Audit (PostEx candidate status match)
            let watchdogResult = null;
            const statusLower = (rawStatus || '').toLowerCase();
            const ADVICE_KEYWORDS = [
              'attempt', 'failed', 'refused', 'undelivered', 'reattempt', 
              'shipper advice', 'return', 'delivery under review', 
              'incomplete address', 'consignee not available', 'review'
            ];
            const needsWatchdog = ADVICE_KEYWORDS.some(kw => statusLower.includes(kw));
            if (needsWatchdog && distData) {
              try {
                const requestTime = new Date(order.status_date || order.order_date || Date.now());
                const auditRes = auditPostExOrder(distData, requestTime);
                watchdogResult = {
                  tracking_number: order.tracking_number,
                  request_time: requestTime.toISOString(),
                  latest_status: auditRes.latestStatus,
                  verdict: auditRes.verdict,
                  duration: auditRes.duration,
                  evidence: auditRes.evidence
                };
              } catch (e) {
                console.error(`[Watchdog Sync Audit Error] Exception for ${order.tracking_number}:`, e.message);
              }
            }

            const trackingHistoryJson = history && history.length > 0 ? JSON.stringify(history) : null;
            const detectedCod = (order.booked_cod_amount === null || order.booked_cod_amount === undefined)
              ? extractCourierCodAmount(data, order.price)
              : null;
            return { 
              id: order.id, 
              oldStatus: order.delivery_status, 
              rawStatus, 
              mappedStatus, 
              statusDate: formattedStatusDate,
              trackingHistoryJson,
              watchdogResult,
              detectedCod
            };
          } catch (err) {
            await sleep(1000);
          }
        }
        return null;
      })
    );

    for (const r of results) {
      if (r.status === 'fulfilled' && r.value) {
        const { id, rawStatus, mappedStatus, oldStatus, statusDate, trackingHistoryJson, watchdogResult, detectedCod } = r.value;
        if (!rawStatus) continue;
        const isProtected = DEAD_STATUSES.includes((oldStatus||'').toLowerCase());
        const isAttemptFailure = ATTEMPT_FAILURE_STATUSES.includes((rawStatus||'').toLowerCase());

        // Context-aware Return In Transit:
        // Ambiguous PostEx raw statuses appear both during normal delivery AND return journey.
        // Only map to 'Return In Transit' if order is ALREADY in a return state.
        const RETURN_STATES = ['return initiated', 'return in transit', 'shipper advice', 'refused', 'attempted', 'rto'];
        const isInReturnState = RETURN_STATES.includes((oldStatus||'').toLowerCase().trim());
        const rawLower = (rawStatus||'').toLowerCase();
        const isAmbiguousTransit = rawLower.includes('en route') || rawLower.includes('enroute') ||
                                    rawLower.includes('departed to') || rawLower.includes('arrived at transit hub') ||
                                    rawLower.includes('return to');

        let finalMappedStatus = mappedStatus;
        if (isAmbiguousTransit) {
          finalMappedStatus = isInReturnState
            ? 'In Transit'
            : (['', 'pending'].includes((oldStatus || '').toLowerCase().trim()) ? 'In Transit' : null);
        } else if (finalMappedStatus && ['return in transit', 'return initiated', 'shipper advice', 'attempted', 'refused', 'out for delivery'].includes(finalMappedStatus.toLowerCase())) {
          finalMappedStatus = 'In Transit';
        }

        const realAttempts = countRealFailedAttempts(trackingHistoryJson, rawStatus);
        updatesToApply.push({
          id,
          courier_status: rawStatus,
          erp_status: (!isProtected && finalMappedStatus) ? finalMappedStatus : null,
          failed_attempts: realAttempts,
          status_date: statusDate,
          tracking_history: trackingHistoryJson,
          watchdogResult,
          detectedCod
        });
      }
    }
    
    processed += batch.length;
    const currentOrder = batch[0]?.ref_number || '';
    if (onProgress) onProgress('Syncing PostEx Tracking', processed, toProcess.length, currentOrder);

    if (idx < batchChunks.length - 1) {
      await sleepWithJitter();
    }
  }

  const { logOrderStatusChange } = require('../../utils/historyLogger');
  const getStatusStmt = db.prepare('SELECT delivery_status FROM orders WHERE id = ?');
  const updateStmt = db.prepare(`
    UPDATE orders
    SET courier_status = ?,
        delivery_status = CASE 
          WHEN LOWER(delivery_status) IN ('return received', 'delivered') THEN delivery_status
          WHEN LOWER(delivery_status) = 'cancelled' AND (tracking_number IS NULL OR tracking_number = '' OR tracking_number = '—') THEN delivery_status
          WHEN EXISTS (SELECT 1 FROM status_mappings WHERE is_final = 1 AND LOWER(erp_status) = LOWER(orders.delivery_status)) THEN orders.delivery_status
          WHEN ? IS NOT NULL THEN ? 
          ELSE delivery_status 
        END,
        status_date = CASE WHEN ? IS NOT NULL THEN ? ELSE status_date END,
        failed_attempts = ?,
        tracking_history = ?,
        booked_cod_amount = COALESCE(booked_cod_amount, ?)
    WHERE id = ?
  `);
  const insertWatchdogStmt = db.prepare(`
    INSERT OR REPLACE INTO watchdog_results (store_id, tracking_number, request_time, latest_status, verdict, duration, evidence)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const { broadcast } = require('../../sse');
  const lookupStmt = db.prepare('SELECT shopify_order_id, store_id FROM orders WHERE id = ?');
  const updateMany = db.transaction(items => {
    for (const u of items) {
      const prevOrder = getStatusStmt.get(u.id);
      const oldStatus = prevOrder ? prevOrder.delivery_status : null;
      updateStmt.run(u.courier_status, u.erp_status, u.erp_status, u.status_date, u.status_date, u.failed_attempts || 0, u.tracking_history, u.detectedCod ?? null, u.id);
      const updatedOrder = getStatusStmt.get(u.id);
      if (updatedOrder && oldStatus && updatedOrder.delivery_status !== oldStatus) {
        logOrderStatusChange(db, u.id, oldStatus, updatedOrder.delivery_status, null, 'PostEx Sync');
      }
      if (u.watchdogResult) {
        const w = u.watchdogResult;
        insertWatchdogStmt.run(storeId, w.tracking_number, w.request_time, w.latest_status, w.verdict, w.duration, w.evidence);
      }
    }
  });
  updateMany(updatesToApply);
  if (updatesToApply.length > 5) {
    try {
      broadcast('orders_bulk_updated', {
        storeId,
        updates: updatesToApply.map(u => ({ orderId: u.id, erpStatus: u.erp_status }))
      });
    } catch(e) {}
  } else {
    for (const u of updatesToApply) {
      if (u.erp_status) {
        try {
          const row = lookupStmt.get(u.id);
          if (row) broadcast('order_updated', { storeId: row.store_id, shopifyOrderId: row.shopify_order_id });
        } catch(e) {}
      }
    }
  }

  console.log(`✅ PostEx [${store.shop_domain}] [${syncType}]: Updated ${updatesToApply.length} / ${toProcess.length} orders`);
  return { updated: updatesToApply.length, logs: auditLogs, total: toProcess.length, failed: auditLogs.length };
}

module.exports = { syncPostEx };
