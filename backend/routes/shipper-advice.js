const express = require('express');
const router = express.Router();
const { db } = require('../db');
const { broadcast } = require('../sse');
const { countRealFailedAttempts } = require('../engines/tracking/statusMapper');

// Helper: Parse flexible date helper for Pakistani API date formats (DD/MM/YYYY hh:mm AM/PM, ISO, etc.)
function parseFlexibleDate(dateVal) {
  if (!dateVal) return null;
  if (dateVal instanceof Date) return isNaN(dateVal.getTime()) ? null : dateVal;
  const str = String(dateVal).trim();
  if (!str) return null;

  // DD/MM/YYYY or DD-MM-YYYY format matching (Pakistani API standard)
  const pakMatch = str.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?/i);
  if (pakMatch) {
    let [, d, m, y, hh, mm, ss, ampm] = pakMatch;
    let hour = hh ? parseInt(hh, 10) : 0;
    if (ampm) {
      const isPm = ampm.toUpperCase() === 'PM';
      if (isPm && hour < 12) hour += 12;
      if (!isPm && hour === 12) hour = 0;
    }
    const parsed = new Date(parseInt(y, 10), parseInt(m, 10) - 1, parseInt(d, 10), hour, mm ? parseInt(mm, 10) : 0, ss ? parseInt(ss, 10) : 0);
    if (!isNaN(parsed.getTime())) return parsed;
  }

  const d = new Date(str);
  return isNaN(d.getTime()) ? null : d;
}

// Helper: Enrich product variant images from product_master_costs
function enrichOrderImages(orders, storeId) {
  try {
    const costMap = {};
    const costs = db.prepare('SELECT shopify_variant_id, parent_title, variant_title, variant_image_url FROM product_master_costs WHERE store_id = ?').all(Number(storeId));
    costs.forEach(c => {
      if (c.variant_image_url) {
        if (c.shopify_variant_id) costMap[String(c.shopify_variant_id)] = c.variant_image_url;
        const fullTitle = `${c.parent_title || ''} ${c.variant_title || ''}`.trim().toLowerCase();
        if (fullTitle) costMap[fullTitle] = c.variant_image_url;
        if (c.parent_title) costMap[c.parent_title.toLowerCase().trim()] = c.variant_image_url;
      }
    });

    orders.forEach(o => {
      let items = [];
      if (o.line_items) {
        try {
          items = typeof o.line_items === 'string' ? JSON.parse(o.line_items) : o.line_items;
        } catch (_) {}
      }
      if (Array.isArray(items)) {
        o.line_items_parsed = items.map(it => {
          let img = it.image || it.image_url || it.src || it.variant_image_url || null;
          if (!img && it.variant_id && costMap[String(it.variant_id)]) {
            img = costMap[String(it.variant_id)];
          }
          if (!img && (it.title || it.name)) {
            const key = (it.title || it.name).toLowerCase().trim();
            if (costMap[key]) img = costMap[key];
          }
          return {
            ...it,
            image: img
          };
        });
      }
    });
  } catch (err) {
    console.warn('Image enrichment warning in shipper advice:', err.message);
  }
}

// Problem Courier Status Keywords (Pakistan COD Couriers: PostEx, Instaworld, Leopards, TCS, Trax)
const ADVICE_COURIER_KEYWORDS = [
  'delivery under review',
  'shipper advice',
  'merchant request',
  'attempt made',
  'attempted',
  'undelivered',
  'unable to deliver',
  'delivery failed',
  'cna',
  'unreachable',
  'address incomplete',
  'incomplete address',
  'wrong address',
  'consignee refused',
  'refused by customer',
  'consignee not available',
  'consignee not',
  'customer not answering',
  'customer not responding',
  'not available',
  'not answering',
  'call not answer',
  'no response',
  'wrong phone number',
  'wrong number',
  'out of service',
  'phone off',
  'powered off',
  'switched off',
  'door closed',
  'office closed',
  'shop closed',
  'hold on consignee',
  'reschedule',
  'customer requested open parcel',
  'consignee wants open parcel'
];

const REFUSAL_KEYWORDS = [
  'refused to receive',
  'rfd(refused',
  'consignee refused delivery',
  'refused by customer',
  'customer refused',
  'consignee refused',
  'refusal',
  'rejected by customer'
];

const COURIER_RETURN_KEYWORDS = [
  'return requested',
  'merchant requested return',
  'merchant request for return',
  'waiting for return',
  'return process initiated',
  'return in process',
  'return initiated',
  'return in transit',
  'return to shipper',
  'return to origin',
  'rts'
];

const NON_POSTEX_COURIERS = ['insta', 'leopard', 'tcs', 'trax', 'lcs', 'callcourier', 'm&p', 'blueex', 'daewoo', 'self'];

function formatSqlDateTime(d) {
  if (!d || isNaN(d.getTime())) return null;
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function isPostExOrder(order) {
  const tn = String(order?.tracking_number || '').trim();
  const c = String(order?.courier || '').toLowerCase().trim();
  if (c && NON_POSTEX_COURIERS.some(k => c.includes(k))) return false;
  return c.includes('postex') || c === 'post ex' || tn.startsWith('27') || tn.startsWith('20') || (!c && tn.length >= 12);
}

// Extract the LATEST merchant [Shipper Advice - ...] tag from legacy notes (never traps Return behind an old Reattempt!)
function parseLastAdviceNoteMeta(notes) {
  if (!notes) return { action: null, postexError: '' };
  const tags = String(notes).match(/\[Shipper Advice[^\]]*\]/gi) || [];
  if (tags.length === 0) return { action: null, postexError: '' };
  const lastTag = tags[tags.length - 1];
  const low = lastTag.toLowerCase();
  const errMatch = lastTag.match(/⚠️\s*PostEx:\s*([^|\]]+)/i);
  const postexError = errMatch ? errMatch[1].trim() : '';

  if (low.includes('return:') || low.includes('return requested')) {
    return { action: postexError ? 'return_postex_failed' : 'return', postexError };
  }
  if (low.includes('reattempt') || low.includes('re-attempt')) {
    return { action: postexError ? 'postex_failed' : 'reattempt', postexError };
  }
  if (low.includes('urgent escalation') || low.includes('group sent') || low.includes('stuck report')) {
    return { action: 'escalated', postexError: '' };
  }
  if (low.includes('wa alert')) {
    return { action: 'wa_sent', postexError: '' };
  }
  return { action: null, postexError: '' };
}

// Single Source of Truth Zero-Leak State Machine used identically by Dashboard AND /api/shipper-advice
function classifyOrderAdviceState(o, histInfo, nowMs = Date.now()) {
  const courierStatusLower = (o.courier_status || '').toLowerCase().trim();
  const deliveryStatusLower = (o.delivery_status || '').toLowerCase().trim();
  const effectiveStatus = histInfo.latestHistStatusLower || courierStatusLower;
  const courierOnlyFeed = `${courierStatusLower} ${effectiveStatus}`;

  const effectiveLastDate = histInfo.effectiveLastDate;
  const hoursStuck = effectiveLastDate ? Math.max(0, Math.floor((nowMs - effectiveLastDate.getTime()) / (1000 * 60 * 60))) : 0;
  const daysStuck = Math.floor(hoursStuck / 24);
  const isStuck = hoursStuck >= 48;

  const isUnpicked = deliveryStatusLower === 'booked' ||
    effectiveStatus === 'booked' ||
    effectiveStatus === 'order created' ||
    effectiveStatus === 'unbooked' ||
    effectiveStatus.includes('label created') ||
    effectiveStatus.includes('pickup pending') ||
    effectiveStatus.includes('pending pickup');
  const stuckType = isStuck ? (isUnpicked ? 'unpicked' : 'transit') : null;

  const noteMeta = parseLastAdviceNoteMeta(o.notes);
  const lastAction = (o.advice_last_action && String(o.advice_last_action).trim()) ? String(o.advice_last_action).trim() : noteMeta.action;
  const actionedAtDate = parseFlexibleDate(o.advice_actioned_at);
  const postexError = noteMeta.postexError || '';

  const isCourierReturn = COURIER_RETURN_KEYWORDS.some(k => courierOnlyFeed.includes(k));
  const isRefusalReported = REFUSAL_KEYWORDS.some(k => courierOnlyFeed.includes(k));
  const matchesAdviceKeyword = ADVICE_COURIER_KEYWORDS.some(k => courierOnlyFeed.includes(k));
  const isCourierReattempt = effectiveStatus.includes('reattempt') || effectiveStatus.includes('re-attempt');

  // Detect if courier recorded a NEW scan >= 30 mins AFTER merchant submitted action
  const hasNewScanAfterAction = Boolean(
    actionedAtDate &&
    histInfo.latestHistDate &&
    histInfo.latestHistDate.getTime() > actionedAtDate.getTime() + 30 * 60 * 1000
  );

  // Automatic Re-Entry: if merchant sent Reattempt earlier, and courier later scanned a NEW failure/refusal -> bring back to Action Needed!
  const reenteredAfterAction = Boolean(
    (lastAction === 'reattempt' || lastAction === 'escalated') &&
    hasNewScanAfterAction &&
    (isRefusalReported || matchesAdviceKeyword) &&
    !isCourierReattempt
  );

  const hoursSinceAction = actionedAtDate
    ? Math.max(0, Math.floor((nowMs - actionedAtDate.getTime()) / (1000 * 60 * 60)))
    : hoursStuck;
  const daysSinceAction = Math.floor(hoursSinceAction / 24);
  const slaBreached = Boolean(
    (lastAction === 'reattempt' || lastAction === 'return' || lastAction === 'escalated') &&
    !hasNewScanAfterAction &&
    hoursSinceAction >= 24
  );

  const postexFailed = lastAction === 'postex_failed' || lastAction === 'return_postex_failed';

  // Linear Primary Stage Priority (Latest Action Wins — ZERO Reattempt Trap!)
  let primaryStage = null;
  if (isCourierReturn || lastAction === 'return') {
    primaryStage = 'returns';
  } else if (postexFailed) {
    // Honest PostEx failure: stays actionable in Refused Verify or Action Needed instead of silently hiding!
    primaryStage = isRefusalReported ? 'refused_verification' : 'advice_required';
  } else if (reenteredAfterAction) {
    primaryStage = isRefusalReported ? 'refused_verification' : 'advice_required';
  } else if (lastAction === 'reattempt' || lastAction === 'escalated' || isCourierReattempt) {
    primaryStage = 'reattempts';
  } else if (lastAction === 'wa_sent' && (isRefusalReported || matchesAdviceKeyword || isStuck)) {
    primaryStage = 'awaiting_customer';
  } else if (isRefusalReported) {
    primaryStage = 'refused_verification';
  } else if (matchesAdviceKeyword) {
    primaryStage = 'advice_required';
  }

  return {
    primaryStage,
    lastAction,
    actionedAtDate,
    hasNewScanAfterAction,
    reenteredAfterAction,
    postexFailed,
    postexError,
    isStuck,
    stuckType,
    hoursStuck,
    daysStuck,
    hoursSinceAction,
    daysSinceAction,
    slaBreached,
    isRefusalReported,
    matchesAdviceKeyword,
    isCourierReturn,
  };
}

// Parse ALL events in tracking_history regardless of ascending/descending API order and return the TRUE newest scan + status.
function extractLatestTrackingEvent(trackingHistory, fallbackStatusDate, fallbackOrderDate) {
  let fullHistFeedLower = '';
  let latestHistStatus = '';
  let latestHistDate = null;

  if (trackingHistory) {
    try {
      const hist = typeof trackingHistory === 'string' ? JSON.parse(trackingHistory) : trackingHistory;
      if (Array.isArray(hist) && hist.length > 0) {
        const messages = [];
        let bestTs = -1;
        let bestMsg = '';
        let bestDate = null;

        for (const h of hist) {
          if (!h || typeof h !== 'object') continue;
          const msg = String(
            h.transactionStatusMessage || h.statusMessage || h.message ||
            h.transactionStatus || h.status || h.activity ||
            h.description || h.Description || h.remarks || ''
          ).trim();
          if (msg) messages.push(msg);

          const rawDt = h.transactionStatusDate || h.statusDate || h.entryDate || h.createdDate ||
            h.transactionDate || h.dateTime || h.date_time || h.created_at || h.date ||
            h.timestamp || h.time || h.createdAt || h.updatedAt || '';
          const parsed = parseFlexibleDate(rawDt);
          const ts = parsed ? parsed.getTime() : -1;
          if (ts >= bestTs) {
            bestTs = ts;
            if (msg) bestMsg = msg;
            if (parsed) bestDate = parsed;
          }
        }

        fullHistFeedLower = messages.join(' ').toLowerCase().trim();
        if (bestMsg) {
          latestHistStatus = bestMsg;
        } else {
          const last = hist[hist.length - 1];
          latestHistStatus = String(
            last?.transactionStatusMessage || last?.statusMessage || last?.message ||
            last?.transactionStatus || last?.status || last?.activity ||
            last?.description || last?.remarks || ''
          ).trim();
        }
        latestHistDate = bestDate;
      }
    } catch (_) {}
  }

  const parsedStatusDate = parseFlexibleDate(fallbackStatusDate);
  const parsedOrderDate = parseFlexibleDate(fallbackOrderDate);

  // Pick the MOST RECENT valid timestamp across tracking_history and DB status_date so recently updated parcels never look stuck
  let effectiveLastDate = null;
  if (latestHistDate && parsedStatusDate) {
    effectiveLastDate = latestHistDate.getTime() >= parsedStatusDate.getTime() ? latestHistDate : parsedStatusDate;
  } else {
    effectiveLastDate = latestHistDate || parsedStatusDate || parsedOrderDate;
  }

  const latestLower = latestHistStatus.toLowerCase();
  const isDeliveredHist = (latestLower.includes('delivered') && !latestLower.includes('undeliver') && !latestLower.includes('not deliver') && !latestLower.includes('failed')) ||
    latestLower === 'delivered to customer';
  const isReturnedHist = latestLower.includes('returned at merchant') ||
    latestLower.includes('returned to shipper') ||
    latestLower === 'returned' ||
    latestLower === 'return received' ||
    latestLower === 'rto received';

  return {
    fullHistFeedLower,
    latestHistStatus,
    latestHistStatusLower: latestLower,
    latestHistDate,
    effectiveLastDate,
    isTerminalHistory: isDeliveredHist || isReturnedHist,
  };
}

function classifyNdrReason(statusText, watchdogVerdict, isStuck) {
  const s = String(statusText || '').toLowerCase();
  if (watchdogVerdict && String(watchdogVerdict).toUpperCase().includes('FAKE')) {
    return { code: 'watchdog_fake', label: '🚨 Watchdog FAKE' };
  }
  if (REFUSAL_KEYWORDS.some(k => s.includes(k))) {
    return { code: 'refused', label: '🛑 Refused' };
  }
  if (s.includes('not answer') || s.includes('not available') || s.includes('cna') || s.includes('unreachable') || s.includes('wrong phone') || s.includes('out of service') || s.includes('powered off') || s.includes('busy')) {
    return { code: 'unreachable', label: '📵 Unreachable / CNA' };
  }
  if (s.includes('address') || s.includes('incomplete') || s.includes('wrong area') || s.includes('location')) {
    return { code: 'address', label: '🏠 Address Issue' };
  }
  if (s.includes('door closed') || s.includes('office closed') || s.includes('shop closed') || s.includes('premises closed')) {
    return { code: 'door_closed', label: '🚪 Door Closed' };
  }
  if (s.includes('open parcel') || s.includes('cash') || s.includes('amount') || s.includes('payment')) {
    return { code: 'cash_issue', label: '💰 Cash / Open Parcel' };
  }
  if (isStuck) {
    return { code: 'hub_stuck', label: '⏳ Hub Stuck' };
  }
  return { code: 'advice', label: '⚠️ Delivery Review' };
}

// Shared lightweight Shipper Advice classifier so Dashboard & /advice stay 100% 1-to-1 in parity
function getShipperAdviceSummaryCounts(storeId) {
  const sid = Number(storeId) || 1;
  try {
    const blacklistSet = new Set(
      db.prepare('SELECT tracking_number FROM blacklist WHERE store_id = ?').all(sid).map(r => r.tracking_number)
    );
    const orders = db.prepare(`
      SELECT id, ref_number, tracking_number, delivery_status, courier_status, notes, status_date, order_date, tracking_history,
             advice_last_action, advice_actioned_at
      FROM orders
      WHERE store_id = ?
        AND +tracking_number IS NOT NULL AND +tracking_number != '' AND +tracking_number != '—'
        AND LOWER(COALESCE(courier_status, '')) NOT LIKE '%delivered%'
        AND LOWER(COALESCE(courier_status, '')) NOT IN ('return received', 'returned', 'rto received', 'return received at hub', 'return received at warehouse')
        AND LOWER(COALESCE(delivery_status, '')) NOT IN ('delivered', 'return received', 'returned', 'cancelled')
        AND datetime(COALESCE(status_date, order_date)) >= datetime('now', '-45 days')
    `).all(sid);

    let adviceRequired = 0;
    let awaitingCustomer = 0;
    let refusedVerification = 0;
    let stuckParcels = 0;
    let stuckUnpicked = 0;
    let stuckTransit = 0;
    const nowMs = Date.now();

    for (const o of orders) {
      if (
        (o.tracking_number && blacklistSet.has(o.tracking_number)) ||
        (o.ref_number && blacklistSet.has(o.ref_number)) ||
        (o.id && blacklistSet.has(String(o.id)))
      ) continue;

      const orderYear = String(o.order_date || '').trim().slice(0, 4);
      if (orderYear && /^\d{4}$/.test(orderYear) && Number(orderYear) < 2025) continue;

      const histInfo = extractLatestTrackingEvent(o.tracking_history, o.status_date, o.order_date);
      if (histInfo.isTerminalHistory) continue;

      const state = classifyOrderAdviceState(o, histInfo, nowMs);
      if (state.primaryStage === 'advice_required') adviceRequired++;
      else if (state.primaryStage === 'awaiting_customer') awaitingCustomer++;
      else if (state.primaryStage === 'refused_verification') refusedVerification++;

      if (state.isStuck) {
        stuckParcels++;
        if (state.stuckType === 'unpicked') stuckUnpicked++;
        else stuckTransit++;
      }
    }

    return {
      advice_required: adviceRequired,
      awaiting_customer: awaitingCustomer,
      refused_verification: refusedVerification,
      stuck_parcels: stuckParcels,
      stuck_unpicked: stuckUnpicked,
      stuck_transit: stuckTransit,
    };
  } catch (_) {
    return { advice_required: 0, awaiting_customer: 0, refused_verification: 0, stuck_parcels: 0, stuck_unpicked: 0, stuck_transit: 0 };
  }
}

router.getShipperAdviceSummaryCounts = getShipperAdviceSummaryCounts;

/**
 * GET /api/shipper-advice?store_id=1
 * ZERO-LEAK 5-STAGE NDR STATE MACHINE:
 * Latest merchant action wins, automatic re-entry on new failed scan after reattempt,
 * honest PostEx rejection handling, and unified Stuck Radar (Unpicked vs Transit).
 */
router.get('/', (req, res) => {
  const { store_id, month } = req.query;
  if (!store_id) return res.status(400).json({ error: 'store_id required' });

  try {
    const blacklistSet = new Set(
      db.prepare('SELECT tracking_number FROM blacklist WHERE store_id = ?').all(store_id).map(r => r.tracking_number)
    );

    // Load latest Watchdog Fake-Attempt verdicts for this store (O(1) lookup per tracking)
    const watchdogMap = new Map();
    try {
      const wdRows = db.prepare('SELECT tracking_number, verdict, evidence, duration FROM watchdog_results WHERE store_id = ?').all(store_id);
      for (const w of wdRows) {
        if (w.tracking_number) watchdogMap.set(String(w.tracking_number).trim(), w);
      }
    } catch (_) {}

    // Dynamic available months list for last 6 months
    const monthRows = db.prepare(`
      SELECT DISTINCT strftime('%Y-%m', COALESCE(status_date, order_date)) as m_val
      FROM orders
      WHERE store_id = ?
      AND COALESCE(status_date, order_date) IS NOT NULL AND COALESCE(status_date, order_date) != ''
      AND datetime(COALESCE(status_date, order_date)) >= datetime('now', '-180 days')
      AND datetime(COALESCE(status_date, order_date)) <= datetime('now')
      ORDER BY m_val DESC
      LIMIT 6
    `).all(store_id);

    const monthNames = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
    const availableMonths = [
      { value: 'all', label: '📅 All Active (Last 45 Days)' },
      ...monthRows.filter(r => r.m_val).map(r => {
        const [y, m] = r.m_val.split('-');
        const monthIndex = parseInt(m, 10) - 1;
        const name = monthNames[monthIndex] || m;
        return { value: r.m_val, label: `📅 ${name} ${y}` };
      })
    ];

    let dateWhereClause = "AND datetime(COALESCE(status_date, order_date)) >= datetime('now', '-45 days')";
    let queryParams = [store_id];

    if (month && month !== 'all' && /^\d{4}-\d{2}$/.test(month)) {
      dateWhereClause = "AND strftime('%Y-%m', COALESCE(status_date, order_date)) = ?";
      queryParams = [store_id, month];
    }

    // Fetch active tracked non-terminal parcels for store (uses store_id index first!)
    const orders = db.prepare(`
      SELECT id, ref_number, tracking_number, customer_name, phone, address, city, 
             delivery_status, courier_status, notes, price, product_titles, line_items, courier, 
             COALESCE(failed_attempts, 0) as failed_attempts, status_date, order_date, tracking_history,
             COALESCE(is_priority, 0) as is_priority, rider_contact,
             advice_last_action, advice_actioned_at
      FROM orders 
      WHERE store_id = ?
      AND +tracking_number IS NOT NULL AND +tracking_number != '' AND +tracking_number != '—'
      AND LOWER(COALESCE(courier_status, '')) NOT LIKE '%delivered%'
      AND LOWER(COALESCE(courier_status, '')) NOT IN ('return received', 'returned', 'rto received', 'return received at hub', 'return received at warehouse')
      AND LOWER(COALESCE(delivery_status, '')) NOT IN ('delivered', 'return received', 'returned', 'cancelled')
      ${dateWhereClause}
      ORDER BY COALESCE(status_date, order_date) DESC
    `).all(...queryParams);

    const adviceRequired = [];
    const awaitingCustomer = [];
    const stuckParcels = [];
    const reattemptsSent = [];
    const returnsRequested = [];
    const refusedVerification = [];
    const priorityParcels = [];
    const nowMs = Date.now();
    let stuckUnpickedCount = 0;
    let stuckTransitCount = 0;

    orders.forEach(o => {
      if (
        (o.tracking_number && blacklistSet.has(o.tracking_number)) ||
        (o.ref_number && blacklistSet.has(o.ref_number)) ||
        (o.id && blacklistSet.has(String(o.id)))
      ) return;

      const orderYear = String(o.order_date || '').trim().slice(0, 4);
      if (orderYear && /^\d{4}$/.test(orderYear) && Number(orderYear) < 2025) return;

      const histInfo = extractLatestTrackingEvent(o.tracking_history, o.status_date, o.order_date);
      if (histInfo.isTerminalHistory) return;

      const state = classifyOrderAdviceState(o, histInfo, nowMs);
      const notesLower = (o.notes || '').toLowerCase();
      const wd = watchdogMap.get(String(o.tracking_number || '').trim()) || null;
      const ndrReason = classifyNdrReason(histInfo.latestHistStatus || o.courier_status, wd?.verdict, state.isStuck);
      const postexSynced = !state.postexFailed && (notesLower.includes('postex portal synced') || notesLower.includes('postex portal updated'));
      const isPriority = Number(o.is_priority) === 1 || notesLower.includes('[priority]');
      const realFailedAttempts = countRealFailedAttempts(o.tracking_history, histInfo.latestHistStatus || o.courier_status);

      const enriched = {
        ...o,
        failed_attempts: realFailedAttempts,
        days_stuck: state.daysStuck,
        hours_stuck: state.hoursStuck,
        stuck_type: state.stuckType,
        hours_since_action: state.hoursSinceAction,
        days_since_action: state.daysSinceAction,
        sla_breached: state.slaBreached,
        reentered_after_action: state.reenteredAfterAction,
        postex_failed: state.postexFailed,
        postex_error: state.postexError,
        last_action: state.lastAction,
        latest_scan_status: histInfo.latestHistStatus || o.courier_status || o.delivery_status || '',
        latest_scan_date: histInfo.effectiveLastDate ? formatSqlDateTime(histInfo.effectiveLastDate) : (o.status_date || o.order_date || ''),
        is_priority: isPriority ? 1 : 0,
        watchdog_verdict: wd?.verdict || null,
        watchdog_evidence: wd?.evidence || null,
        ndr_reason: ndrReason,
        postex_synced: postexSynced,
      };

      if (isPriority) {
        priorityParcels.push({ ...enriched, advice_category: 'priority_parcels' });
      }

      if (state.primaryStage === 'advice_required') {
        adviceRequired.push({ ...enriched, advice_category: 'advice_required' });
      } else if (state.primaryStage === 'awaiting_customer') {
        awaitingCustomer.push({ ...enriched, advice_category: 'awaiting_customer' });
      } else if (state.primaryStage === 'refused_verification') {
        refusedVerification.push({ ...enriched, advice_category: 'refused_verification' });
      } else if (state.primaryStage === 'reattempts') {
        reattemptsSent.push({ ...enriched, advice_category: 'reattempts' });
      } else if (state.primaryStage === 'returns') {
        returnsRequested.push({ ...enriched, advice_category: 'returns' });
      }

      // Cross-cutting Stuck Radar (>48h without real courier scan — includes Unpicked & stuck Reattempts/Returns!)
      if (state.isStuck) {
        if (state.stuckType === 'unpicked') stuckUnpickedCount++;
        else stuckTransitCount++;
        stuckParcels.push({ ...enriched, advice_category: 'stuck_parcels' });
      }
    });

    // Sort stuck parcels by hours_stuck DESC; urgent re-entered/PostEx-rejected orders float to top of Advice Required
    stuckParcels.sort((a, b) => (b.hours_stuck || 0) - (a.hours_stuck || 0));
    adviceRequired.sort((a, b) => ((b.postex_failed ? 2 : 0) + (b.reentered_after_action ? 1 : 0)) - ((a.postex_failed ? 2 : 0) + (a.reentered_after_action ? 1 : 0)));
    reattemptsSent.sort((a, b) => (b.sla_breached ? 1 : 0) - (a.sla_breached ? 1 : 0) || (b.hours_since_action || 0) - (a.hours_since_action || 0));

    // Fetch History: Actioned parcels (via state column OR legacy notes/status)
    const history = db.prepare(`
      SELECT id, ref_number, tracking_number, customer_name, phone, address, city, 
             delivery_status, courier_status, notes, price, product_titles, line_items, courier, 
             COALESCE(failed_attempts, 0) as failed_attempts, status_date, order_date, tracking_history,
             COALESCE(is_priority, 0) as is_priority, rider_contact,
             advice_last_action, advice_actioned_at
      FROM orders 
      WHERE store_id = ?
      AND tracking_number IS NOT NULL AND tracking_number != '' AND tracking_number != '—'
      AND (
        advice_last_action IN ('reattempt', 'return', 'postex_failed', 'return_postex_failed', 'escalated') OR
        LOWER(COALESCE(notes, '')) LIKE '%reattempt%' OR 
        LOWER(COALESCE(notes, '')) LIKE '%return requested%' OR 
        LOWER(COALESCE(notes, '')) LIKE '%return:%' OR 
        LOWER(COALESCE(courier_status, '')) LIKE '%reattempt%' OR 
        LOWER(COALESCE(courier_status, '')) LIKE '%return requested%' OR
        LOWER(COALESCE(courier_status, '')) LIKE '%return process initiated%' OR
        LOWER(COALESCE(courier_status, '')) LIKE '%return initiated%' OR
        LOWER(COALESCE(courier_status, '')) LIKE '%merchant requested return%'
      )
      ${dateWhereClause}
      ORDER BY COALESCE(advice_actioned_at, status_date, order_date) DESC
      LIMIT 150
    `).all(...queryParams);

    let historyResolvedCount = 0;
    let historyReturnedCount = 0;
    let historyIgnoredCount = 0;
    let historyPendingCount = 0;

    const historyItems = history.map(o => {
      const histInfo = extractLatestTrackingEvent(o.tracking_history, o.status_date, o.order_date);
      const state = classifyOrderAdviceState(o, histInfo, nowMs);

      const courierStatusLower = (o.courier_status || '').toLowerCase().trim();
      const deliveryStatusLower = (o.delivery_status || '').toLowerCase().trim();
      const latestLower = histInfo.latestHistStatusLower || '';

      const isDelivered = deliveryStatusLower === 'delivered' ||
        (courierStatusLower.includes('delivered') && !courierStatusLower.includes('undeliver') && !courierStatusLower.includes('not deliver')) ||
        (latestLower.includes('delivered') && !latestLower.includes('undeliver') && !latestLower.includes('not deliver'));

      const isReturned = deliveryStatusLower === 'returned' ||
        deliveryStatusLower === 'return received' ||
        deliveryStatusLower === 'cancelled' ||
        courierStatusLower.includes('returned at merchant') ||
        courierStatusLower.includes('returned to shipper') ||
        courierStatusLower === 'returned' ||
        courierStatusLower === 'return received' ||
        latestLower.includes('returned at merchant') ||
        latestLower.includes('returned to shipper') ||
        latestLower === 'returned';

      let actionStatus = 'pending';
      if (isDelivered) {
        actionStatus = 'resolved';
        historyResolvedCount++;
      } else if (isReturned) {
        actionStatus = 'returned';
        historyReturnedCount++;
      } else if (state.slaBreached || (!state.hasNewScanAfterAction && state.hoursSinceAction >= 24)) {
        actionStatus = 'ignored';
        historyIgnoredCount++;
      } else {
        actionStatus = 'pending';
        historyPendingCount++;
      }

      const wd = watchdogMap.get(String(o.tracking_number || '').trim()) || null;
      const notesLow = (o.notes || '').toLowerCase();
      return {
        ...o,
        failed_attempts: countRealFailedAttempts(o.tracking_history, histInfo.latestHistStatus || o.courier_status),
        days_stuck: state.daysStuck,
        hours_stuck: state.hoursStuck,
        hours_since_action: state.hoursSinceAction,
        days_since_action: state.daysSinceAction,
        sla_breached: actionStatus === 'ignored',
        postex_failed: state.postexFailed,
        postex_error: state.postexError,
        last_action: state.lastAction,
        latest_scan_status: histInfo.latestHistStatus || o.courier_status || o.delivery_status || '',
        latest_scan_date: histInfo.effectiveLastDate ? formatSqlDateTime(histInfo.effectiveLastDate) : (o.status_date || o.order_date || ''),
        action_status: actionStatus,
        is_action_ignored: actionStatus === 'ignored',
        watchdog_verdict: wd?.verdict || null,
        watchdog_evidence: wd?.evidence || null,
        ndr_reason: classifyNdrReason(histInfo.latestHistStatus || o.courier_status, wd?.verdict, false),
        postex_synced: !state.postexFailed && (notesLow.includes('postex portal synced') || notesLow.includes('postex portal updated')),
        advice_category: 'history'
      };
    });

    enrichOrderImages([...adviceRequired, ...awaitingCustomer, ...stuckParcels, ...reattemptsSent, ...returnsRequested, ...refusedVerification, ...priorityParcels, ...historyItems], store_id);

    // Deduplicate problem orders for accurate zero-double-count financial & courier metrics
    const uniqueProblemOrderMap = new Map();
    [...adviceRequired, ...awaitingCustomer, ...stuckParcels, ...reattemptsSent, ...returnsRequested, ...refusedVerification, ...priorityParcels].forEach(o => {
      if (o.id) uniqueProblemOrderMap.set(String(o.id), o);
    });
    const uniqueProblemOrders = Array.from(uniqueProblemOrderMap.values());
    const totalCODAtRisk = uniqueProblemOrders.reduce((sum, o) => sum + (parseFloat(o.price) || 0), 0);
    const totalProblemParcels = uniqueProblemOrders.length;

    const recoveredCod = historyItems
      .filter(h => h.action_status === 'resolved')
      .reduce((sum, o) => sum + (parseFloat(o.price) || 0), 0);
    const concludedHistory = historyResolvedCount + historyReturnedCount;
    const recoveryRate = concludedHistory > 0
      ? Math.round((historyResolvedCount / concludedHistory) * 100)
      : (historyItems.length > 0 ? Math.round((historyResolvedCount / historyItems.length) * 100) : 0);

    // Dynamic couriers list across all active + history parcels (includes PostEx, Instaworld, TCS, Leopards, Trax, etc.)
    const courierCountMap = new Map();
    [...uniqueProblemOrders, ...historyItems].forEach(o => {
      const cName = String(o.courier || 'PostEx').trim() || 'PostEx';
      courierCountMap.set(cName, (courierCountMap.get(cName) || 0) + 1);
    });
    const availableCouriers = Array.from(courierCountMap.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([name, count]) => ({ name, count }));

    let ignoredDistinctCount = blacklistSet.size;
    try {
      const igRow = db.prepare(`
        SELECT COUNT(*) AS cnt FROM (
          SELECT 1
          FROM blacklist b
          LEFT JOIN orders o ON o.store_id = b.store_id
            AND (o.tracking_number = b.tracking_number OR o.ref_number = b.tracking_number OR CAST(o.id AS TEXT) = b.tracking_number)
          WHERE b.store_id = ?
          GROUP BY COALESCE(CAST(o.id AS TEXT), b.tracking_number)
        )
      `).get(store_id);
      if (igRow && typeof igRow.cnt === 'number') ignoredDistinctCount = igRow.cnt;
    } catch (_) {}

    res.json({
      success: true,
      available_months: availableMonths,
      available_couriers: availableCouriers,
      selected_month: month || 'all',
      financial_impact: {
        total_problem_parcels: totalProblemParcels,
        total_cod_at_risk: totalCODAtRisk,
        total_ignored_parcels: historyIgnoredCount,
        recovered_cod: Math.round(recoveredCod),
        recovery_rate: recoveryRate,
        concluded_count: concludedHistory,
      },
      counts: {
        advice_required: adviceRequired.length,
        awaiting_customer: awaitingCustomer.length,
        stuck_parcels: stuckParcels.length,
        stuck_unpicked: stuckUnpickedCount,
        stuck_transit: stuckTransitCount,
        reattempts_sent: reattemptsSent.length,
        returns_requested: returnsRequested.length,
        refused_verification: refusedVerification.length,
        priority_parcels: priorityParcels.length,
        ignored_blacklisted: ignoredDistinctCount,
        history: historyItems.length,
        history_resolved: historyResolvedCount,
        history_returned: historyReturnedCount,
        history_ignored: historyIgnoredCount,
        history_pending: historyPendingCount,
        total: totalProblemParcels
      },
      advice_required: adviceRequired,
      awaiting_customer: awaitingCustomer,
      stuck_parcels: stuckParcels,
      reattempts_sent: reattemptsSent,
      returns_requested: returnsRequested,
      refused_verification: refusedVerification,
      priority_parcels: priorityParcels,
      history: historyItems
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/shipper-advice/reattempt
 * Action: Log Reattempt Remark, optional address/phone update & submit official PostEx Save Shipper Advice API (statusId: 2)
 */
router.post('/reattempt', async (req, res) => {
  const { id, remarks, allow_open, updated_phone, updated_address, updated_city } = req.body;
  if (!id) return res.status(400).json({ error: 'order id required' });

  try {
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
    if (!order) return res.status(404).json({ error: 'Order not found' });

    const cleanPhone = updated_phone !== undefined && String(updated_phone).trim() ? String(updated_phone).trim() : null;
    const cleanAddr = updated_address !== undefined && String(updated_address).trim() ? String(updated_address).trim() : null;
    const cleanCity = updated_city !== undefined && String(updated_city).trim() ? String(updated_city).trim() : null;

    const contactSuffixParts = [];
    if (cleanPhone && cleanPhone !== order.phone) contactSuffixParts.push(`Alt Phone: ${cleanPhone}`);
    if (cleanAddr && cleanAddr !== order.address) contactSuffixParts.push(`Updated Addr: ${cleanAddr}`);
    const contactSuffix = contactSuffixParts.length ? ` (${contactSuffixParts.join(' | ')})` : '';
    const openSuffix = allow_open ? ' [Allow Open Parcel]' : '';
    const finalRemarks = `${(remarks || 'Customer requested reattempt').trim()}${openSuffix}${contactSuffix}`;

    // Call Official PostEx Save Shipper Advice API (statusId: 2 = Mark Retry Attempt)
    const trackingNum = (order.tracking_number || '').trim();
    const isPostEx = isPostExOrder(order);
    let postexSynced = false;
    let postexMessage = '';

    if (isPostEx && trackingNum) {
      try {
        const { savePostExShipperAdvice } = require('../engines/postex');
        const store = db.prepare('SELECT * FROM stores WHERE id = ?').get(order.store_id);
        const pxRes = await savePostExShipperAdvice(store, trackingNum, 2, finalRemarks);
        postexSynced = Boolean(pxRes.ok);
        postexMessage = pxRes.message || '';
      } catch (postexErr) {
        postexMessage = postexErr.message || 'PostEx API error';
        console.warn('[ShipperAdvice] PostEx SaveShipperAdvice (Reattempt) warning:', postexMessage);
      }
    }

    const portalTag = isPostEx && trackingNum
      ? (postexSynced ? ' | ✅ PostEx Portal Synced' : (postexMessage ? ` | ⚠️ PostEx: ${postexMessage}` : ''))
      : '';
    const actionNote = `[Shipper Advice - Reattempt: ${finalRemarks}${portalTag}]`;
    const newNotes = order.notes ? `${order.notes} | ${actionNote}` : actionNote;
    // Honest state: if PostEx rejected, keep actionable as 'postex_failed' instead of hiding it in Reattempts Sent!
    // NEVER overwrite orders.status_date or real courier_status — keep real courier scan timestamp intact!
    const nextActionState = (isPostEx && trackingNum && !postexSynced) ? 'postex_failed' : 'reattempt';

    db.prepare(`
      UPDATE orders 
      SET notes = ?,
          advice_last_action = ?,
          advice_actioned_at = datetime('now'),
          phone = COALESCE(?, phone),
          address = COALESCE(?, address),
          city = COALESCE(?, city)
      WHERE id = ?
    `).run(newNotes, nextActionState, cleanPhone, cleanAddr, cleanCity, id);

    // Also sync note directly to Shopify Admin order notes
    if (order.shopify_order_id && order.store_id) {
      try {
        const { appendShopifyNote } = require('../engines/shopify_finance');
        const store = db.prepare('SELECT * FROM stores WHERE id = ?').get(order.store_id);
        if (store && (store.shop_domain || store.shopify_domain) && (store.access_token || store.shopify_access_token)) {
          const shopifyStore = {
            ...store,
            shop_domain: store.shop_domain || store.shopify_domain,
            access_token: store.access_token || store.shopify_access_token
          };
          await appendShopifyNote(shopifyStore, order.shopify_order_id, actionNote);
        }
      } catch (shErr) {
        console.warn('[ShipperAdvice] Shopify note sync warning:', shErr.message);
      }
    }

    broadcast('order_updated', { storeId: order.store_id, orderId: order.id });
    const summaryMsg = isPostEx && trackingNum
      ? (postexSynced
          ? 'Reattempt saved directly on PostEx Portal & synced to Shopify!'
          : `Reattempt logged in ERP & Shopify (PostEx Portal: ${postexMessage || 'not eligible / rejected'})`)
      : 'Reattempt instruction logged & synced to Shopify';

    res.json({
      success: true,
      postex_synced: postexSynced,
      postex_message: postexMessage,
      message: summaryMsg,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/shipper-advice/return
 * Action: Mark Return Requested in Shipper Advice & submit official PostEx Save Shipper Advice API (statusId: 1)
 */
router.post('/return', async (req, res) => {
  const { id, reason } = req.body;
  if (!id) return res.status(400).json({ error: 'order id required' });

  try {
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
    if (!order) return res.status(404).json({ error: 'Order not found' });

    const cleanReason = String(reason || 'Return Requested by Merchant').trim();
    const trackingNum = (order.tracking_number || '').trim();
    const isPostEx = isPostExOrder(order);
    let postexSynced = false;
    let postexMessage = '';

    if (isPostEx && trackingNum) {
      try {
        const { savePostExShipperAdvice, cancelPostExOrder } = require('../engines/postex');
        const store = db.prepare('SELECT * FROM stores WHERE id = ?').get(order.store_id);
        const pxRes = await savePostExShipperAdvice(store, trackingNum, 1, cleanReason);
        postexSynced = Boolean(pxRes.ok);
        postexMessage = pxRes.message || '';

        // Fallback to cancel-order ONLY if parcel is still unpicked/unbooked on PostEx
        if (!postexSynced && /unbooked|not\s+picked|booked/i.test(postexMessage) && store?.postex_token) {
          try {
            const cancelled = await cancelPostExOrder(store, trackingNum);
            if (cancelled) {
              postexSynced = true;
              postexMessage = 'Cancelled on PostEx (unpicked parcel)';
            }
          } catch (_) {}
        }
      } catch (postexErr) {
        postexMessage = postexErr.message || 'PostEx API error';
        console.warn('[ShipperAdvice] PostEx SaveShipperAdvice (Return) warning:', postexMessage);
      }
    }

    const portalTag = isPostEx && trackingNum
      ? (postexSynced ? ' | ✅ PostEx Portal Synced' : (postexMessage ? ` | ⚠️ PostEx: ${postexMessage}` : ''))
      : '';
    const actionNote = `[Shipper Advice - Return: ${cleanReason}${portalTag}]`;
    const newNotes = order.notes ? `${order.notes} | ${actionNote}` : actionNote;
    // Latest action wins: Return overrides any earlier Reattempt; honest PostEx rejection stays visible if rejected
    const nextActionState = (isPostEx && trackingNum && !postexSynced) ? 'return_postex_failed' : 'return';

    db.prepare(`
      UPDATE orders 
      SET notes = ?,
          advice_last_action = ?,
          advice_actioned_at = datetime('now')
      WHERE id = ?
    `).run(newNotes, nextActionState, id);

    // Also sync note directly to Shopify Admin order notes
    if (order.shopify_order_id && order.store_id) {
      try {
        const { appendShopifyNote } = require('../engines/shopify_finance');
        const store = db.prepare('SELECT * FROM stores WHERE id = ?').get(order.store_id);
        if (store && (store.shop_domain || store.shopify_domain) && (store.access_token || store.shopify_access_token)) {
          const shopifyStore = {
            ...store,
            shop_domain: store.shop_domain || store.shopify_domain,
            access_token: store.access_token || store.shopify_access_token
          };
          await appendShopifyNote(shopifyStore, order.shopify_order_id, actionNote);
        }
      } catch (shErr) {
        console.warn('[ShipperAdvice] Shopify note sync warning:', shErr.message);
      }
    }

    broadcast('order_updated', { storeId: order.store_id, orderId: order.id });
    const summaryMsg = isPostEx && trackingNum
      ? (postexSynced
          ? 'Return request saved directly on PostEx Portal & synced to Shopify!'
          : `Return logged in ERP & Shopify (PostEx Portal: ${postexMessage || 'not eligible / rejected'})`)
      : 'Return requested & synced to Shopify';

    res.json({
      success: true,
      postex_synced: postexSynced,
      postex_message: postexMessage,
      message: summaryMsg,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/shipper-advice/ignore
 * Action: Blacklist parcel by tracking_number, ref_number, or order_id from Shipper Advice feed
 */
router.post('/ignore', (req, res) => {
  const { tracking_number, ref_number, order_id, store_id } = req.body;
  if (!store_id) return res.status(400).json({ error: 'store_id required' });

  const targets = Array.from(new Set([tracking_number, ref_number, order_id ? String(order_id) : null].filter(Boolean)));
  if (targets.length === 0) return res.status(400).json({ error: 'tracking_number, ref_number, or order_id required' });

  try {
    const stmt = db.prepare('INSERT OR IGNORE INTO blacklist (store_id, tracking_number) VALUES (?, ?)');
    targets.forEach(target => {
      stmt.run(store_id, target);
    });
    res.json({ success: true, message: 'Parcel ignored from Shipper Advice feed' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/shipper-advice/stuck-report
 * Action: Log Stuck Report instruction & sync note to Shopify
 */
router.post('/stuck-report', async (req, res) => {
  const { id, remarks } = req.body;
  if (!id) return res.status(400).json({ error: 'order id required' });

  try {
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
    if (!order) return res.status(404).json({ error: 'Order not found' });

    const actionNote = `[Shipper Advice - Stuck Report: ${remarks || 'Stuck Report Sent to Courier'}]`;
    const newNotes = order.notes ? `${order.notes} | ${actionNote}` : actionNote;

    db.prepare(`
      UPDATE orders 
      SET notes = ?,
          advice_last_action = CASE
            WHEN advice_last_action IS NULL OR advice_last_action IN ('', 'wa_sent', 'postex_failed', 'return_postex_failed') THEN 'escalated'
            ELSE advice_last_action
          END,
          advice_actioned_at = datetime('now')
      WHERE id = ?
    `).run(newNotes, id);

    // Sync note directly to Shopify Admin order notes
    if (order.shopify_order_id && order.store_id) {
      try {
        const { appendShopifyNote } = require('../engines/shopify_finance');
        const store = db.prepare('SELECT * FROM stores WHERE id = ?').get(order.store_id);
        if (store && (store.shop_domain || store.shopify_domain) && (store.access_token || store.shopify_access_token)) {
          const shopifyStore = {
            ...store,
            shop_domain: store.shop_domain || store.shopify_domain,
            access_token: store.access_token || store.shopify_access_token
          };
          console.log(`[ShipperAdvice] Appending Stuck Report note to Shopify order ${order.shopify_order_id}...`);
          await appendShopifyNote(shopifyStore, order.shopify_order_id, actionNote);
        } else {
          console.warn(`[ShipperAdvice] Missing store credentials for Shopify note sync (store_id: ${order.store_id})`);
        }
      } catch (shErr) {
        console.warn('[ShipperAdvice] Shopify note sync warning for stuck report:', shErr.message);
      }
    }

    broadcast('order_updated', { storeId: order.store_id, orderId: order.id });
    res.json({ success: true, message: 'Stuck report logged & synced to Shopify successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/shipper-advice/wa-alert
 * Action: Log WA Alert Sent in ERP order notes & sync note to Shopify Admin
 */
router.post('/wa-alert', async (req, res) => {
  const { id } = req.body;
  if (!id) return res.status(400).json({ error: 'order id required' });

  try {
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
    if (!order) return res.status(404).json({ error: 'Order not found' });

    const actionNote = `[Shipper Advice - WA Alert Sent]`;
    let newNotes = order.notes || '';
    if (!newNotes.toLowerCase().includes('wa alert sent')) {
      newNotes = newNotes ? `${newNotes} | ${actionNote}` : actionNote;
    }

    // Move untouched NDR into 'wa_sent' (Awaiting Customer Reply) without downgrading an already-sent Reattempt/Return
    db.prepare(`
      UPDATE orders 
      SET notes = ?,
          advice_last_action = CASE
            WHEN advice_last_action IS NULL OR advice_last_action IN ('', 'wa_sent') THEN 'wa_sent'
            ELSE advice_last_action
          END,
          advice_actioned_at = COALESCE(advice_actioned_at, datetime('now'))
      WHERE id = ?
    `).run(newNotes, id);

    // Sync note directly to Shopify Admin order notes (guaranteed sync even if local note existed)
    if (order.shopify_order_id && order.store_id) {
      try {
        const { appendShopifyNote } = require('../engines/shopify_finance');
        const store = db.prepare('SELECT * FROM stores WHERE id = ?').get(order.store_id);
        if (store && (store.shop_domain || store.shopify_domain) && (store.access_token || store.shopify_access_token)) {
          const shopifyStore = {
            ...store,
            shop_domain: store.shop_domain || store.shopify_domain,
            access_token: store.access_token || store.shopify_access_token
          };
          console.log(`[ShipperAdvice] Appending WA Alert note to Shopify order ${order.shopify_order_id}...`);
          await appendShopifyNote(shopifyStore, order.shopify_order_id, actionNote);
        } else {
          console.warn(`[ShipperAdvice] Missing store credentials for Shopify note sync (store_id: ${order.store_id})`);
        }
      } catch (shErr) {
        console.warn('[ShipperAdvice] Shopify note sync warning for WA alert:', shErr.message);
      }
    }

    broadcast('order_updated', { storeId: order.store_id, orderId: order.id });

    res.json({ success: true, message: 'WA Alert logged & synced to Shopify successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/shipper-advice/re-escalate
 * Action: Log Urgent Escalation instruction & sync note to Shopify
 */
router.post('/re-escalate', async (req, res) => {
  const { id, remarks } = req.body;
  if (!id) return res.status(400).json({ error: 'order id required' });

  try {
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
    if (!order) return res.status(404).json({ error: 'Order not found' });

    const actionNote = `[Shipper Advice - Urgent Escalation: ${remarks || 'Courier Ignored Action - Escalated to Management'}]`;
    const newNotes = order.notes ? `${order.notes} | ${actionNote}` : actionNote;

    db.prepare(`
      UPDATE orders 
      SET notes = ?,
          advice_last_action = CASE
            WHEN advice_last_action IS NULL OR advice_last_action IN ('', 'wa_sent', 'postex_failed', 'return_postex_failed') THEN 'escalated'
            ELSE advice_last_action
          END,
          advice_actioned_at = datetime('now')
      WHERE id = ?
    `).run(newNotes, id);

    // Sync note directly to Shopify Admin order notes
    if (order.shopify_order_id && order.store_id) {
      try {
        const { appendShopifyNote } = require('../engines/shopify_finance');
        const store = db.prepare('SELECT * FROM stores WHERE id = ?').get(order.store_id);
        if (store && (store.shop_domain || store.shopify_domain) && (store.access_token || store.shopify_access_token)) {
          const shopifyStore = {
            ...store,
            shop_domain: store.shop_domain || store.shopify_domain,
            access_token: store.access_token || store.shopify_access_token
          };
          console.log(`[ShipperAdvice] Appending Escalation note to Shopify order ${order.shopify_order_id}...`);
          await appendShopifyNote(shopifyStore, order.shopify_order_id, actionNote);
        } else {
          console.warn(`[ShipperAdvice] Missing store credentials for Shopify note sync (store_id: ${order.store_id})`);
        }
      } catch (shErr) {
        console.warn('[ShipperAdvice] Shopify note sync warning for escalation:', shErr.message);
      }
    }

    broadcast('order_updated', { storeId: order.store_id, orderId: order.id });
    res.json({ success: true, message: 'Urgent escalation logged & synced to Shopify successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/shipper-advice/group-report
 * Action: Log Group Escalation instruction & sync note to Shopify
 */
router.post('/group-report', async (req, res) => {
  const { id, remarks } = req.body;
  if (!id) return res.status(400).json({ error: 'order id required' });

  try {
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
    if (!order) return res.status(404).json({ error: 'Order not found' });

    const actionNote = `[Shipper Advice - Group Sent]`;
    const newNotes = order.notes ? `${order.notes} | ${actionNote}` : actionNote;

    db.prepare(`
      UPDATE orders 
      SET notes = ?,
          advice_last_action = CASE
            WHEN advice_last_action IS NULL OR advice_last_action IN ('', 'wa_sent', 'postex_failed', 'return_postex_failed') THEN 'escalated'
            ELSE advice_last_action
          END,
          advice_actioned_at = datetime('now')
      WHERE id = ?
    `).run(newNotes, id);

    // Sync note directly to Shopify Admin order notes
    if (order.shopify_order_id && order.store_id) {
      try {
        const { appendShopifyNote } = require('../engines/shopify_finance');
        const store = db.prepare('SELECT * FROM stores WHERE id = ?').get(order.store_id);
        if (store && (store.shop_domain || store.shopify_domain) && (store.access_token || store.shopify_access_token)) {
          const shopifyStore = {
            ...store,
            shop_domain: store.shop_domain || store.shopify_domain,
            access_token: store.access_token || store.shopify_access_token
          };
          console.log(`[ShipperAdvice] Appending Group Escalation note to Shopify order ${order.shopify_order_id}...`);
          await appendShopifyNote(shopifyStore, order.shopify_order_id, actionNote);
        } else {
          console.warn(`[ShipperAdvice] Missing store credentials for Shopify note sync (store_id: ${order.store_id})`);
        }
      } catch (shErr) {
        console.warn('[ShipperAdvice] Shopify note sync warning for group report:', shErr.message);
      }
    }

    broadcast('order_updated', { storeId: order.store_id, orderId: order.id });
    res.json({ success: true, message: 'Group escalation logged & synced to Shopify successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
/**
 * GET /api/shipper-advice/live-tracking-history
 * Live Multi-Courier Tracking Engine (Instaworld / Leopards / TCS / LCS / PostEx)
 */
router.get('/live-tracking-history', async (req, res) => {
  const { tracking_number, store_id } = req.query;
  if (!tracking_number) {
    return res.status(400).json({ error: 'tracking_number required' });
  }

  const tnClean = String(tracking_number).trim();

  try {
    const store = store_id ? db.prepare('SELECT * FROM stores WHERE id = ?').get(store_id) : null;
    const order = db.prepare('SELECT * FROM orders WHERE tracking_number = ? OR ref_number = ? LIMIT 1').get(tnClean, tnClean);

    let savedHistory = [];
    if (order?.tracking_history) {
      try {
        const parsed = typeof order.tracking_history === 'string' ? JSON.parse(order.tracking_history) : order.tracking_history;
        if (Array.isArray(parsed)) savedHistory = parsed;
      } catch (_) {}
    }

    const courierLower = (order?.courier || '').toLowerCase();
    const isInsta = courierLower.includes('insta') || courierLower.includes('leopard') || courierLower.includes('tcs') || courierLower.includes('lcs') || tnClean.toUpperCase().startsWith('LE') || tnClean.toUpperCase().startsWith('LCS') || tnClean.startsWith('17');

    let history = [];
    let rawCourierStatus = null;

    if (isInsta) {
      const { instaworldFetch } = require('../engines/instaworld_http');
      const apiKeys = Array.from(new Set([
        store?.instaworld_key,
        store?.instaworld_key_backup,
        store?.instaworld_key_3,
        'qxdpk08t2mhrf2ed1sym',
        'juehwqkpycnowff4spoh'
      ].filter(Boolean)));

      let trackUrl = 'https://one-be.instaworld.pk/logistics/v1/trackShipment';
      if (store?.instaworld_track_url && !store.instaworld_track_url.includes('app.instaworld.pk') && !store.instaworld_track_url.includes('one.instaworld.pk/track')) {
        trackUrl = store.instaworld_track_url;
      }

      for (const apiKey of apiKeys) {
        try {
          const fetchRes = await instaworldFetch(trackUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ tracking_number: tnClean, api_key: apiKey }),
            proxyUrl: store?.gas_proxy_url
          });

          if (fetchRes.ok) {
            const data = await fetchRes.json();
            const historyArray = Array.isArray(data) ? data : (Array.isArray(data?.tracking_history) ? data.tracking_history : (Array.isArray(data?.data) ? data.data : null));
            
            if (historyArray && historyArray.length > 0) {
              history = historyArray.map(item => {
                const rawDate = item.date_time || item.dateTime || item.date || item.created_at || item.timestamp || '';
                let normDate = rawDate;
                if (rawDate) {
                  const str = String(rawDate).trim();
                  const ddmmyyyyRegex = /^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?/i;
                  const match = str.match(ddmmyyyyRegex);
                  if (match) {
                    let [, day, month, year, hours, minutes, seconds, ampm] = match;
                    let hrs = hours ? parseInt(hours, 10) : 0;
                    if (ampm) {
                      const isPm = ampm.toUpperCase() === 'PM';
                      if (isPm && hrs < 12) hrs += 12;
                      if (!isPm && hrs === 12) hrs = 0;
                    }
                    const d = new Date(parseInt(year, 10), parseInt(month, 10) - 1, parseInt(day, 10), hrs, minutes ? parseInt(minutes, 10) : 0, seconds ? parseInt(seconds, 10) : 0);
                    if (!isNaN(d.getTime())) normDate = d.toISOString();
                  }
                }
                return {
                  transactionStatusMessage: item.status || item.statusDescription || item.status_description || item.activity || 'Status Update',
                  transactionStatusDate: normDate,
                  remarks: item.remarks || item.vendor_name || item.courier_name || '',
                  location: item.location || item.city || ''
                };
              });

              const lastEv = historyArray[historyArray.length - 1];
              rawCourierStatus = lastEv?.status || lastEv?.statusDescription || data?.status || null;

              if (order?.id && history.length > 0) {
                try {
                  const latestInfo = extractLatestTrackingEvent(history, null, null);
                  const latestDateSql = formatSqlDateTime(latestInfo.latestHistDate);
                  const { DEAD_STATUSES, loadStatusMaps, applyMap } = require('../engines/tracking/statusMapper');
                  const statusMap = loadStatusMaps();
                  const mappedStatus = (!DEAD_STATUSES.includes(String(order.delivery_status || '').toLowerCase()) && (rawCourierStatus || latestInfo.latestHistStatus))
                    ? applyMap(statusMap, order.courier || 'Instaworld', rawCourierStatus || latestInfo.latestHistStatus)
                    : null;
                  db.prepare(`
                    UPDATE orders
                    SET tracking_history = ?,
                        courier_status = COALESCE(?, courier_status),
                        status_date = COALESCE(?, status_date),
                        delivery_status = CASE
                          WHEN LOWER(COALESCE(delivery_status, '')) IN ('return received', 'delivered', 'cancelled') THEN delivery_status
                          WHEN ? IS NOT NULL THEN ?
                          ELSE delivery_status
                        END
                    WHERE id = ?
                  `).run(JSON.stringify(history), rawCourierStatus || latestInfo.latestHistStatus || null, latestDateSql, mappedStatus, mappedStatus, order.id);
                } catch (_) {}
              }
              break;
            }
          }
        } catch (e) {
          console.warn(`Instaworld track key error (${apiKey}):`, e.message);
        }
      }
    } else {
      const postexToken = store?.postex_token || store?.postex_api_key || process.env.POSTEX_API_KEY;
      let rawUrl = store?.postex_track_url || 'https://api.postex.pk/services/integration/api/order/v1/track-order/';
      const baseUrl = rawUrl.replace(/\/?$/, '/');

      try {
        const fetchFn = require('../engines/fetch');
        const response = await fetchFn(`${baseUrl}${encodeURIComponent(tnClean)}`, {
          method: 'GET',
          headers: { 'token': postexToken || '', 'Content-Type': 'application/json' },
          timeout: 5000,
        });

        if (response.ok) {
          const data = await response.json();
          const distData = data?.dist || data;
          const apiHistory = data?.dist?.transactionStatusHistory || data?.transactionStatusHistory || data?.data?.transactionStatusHistory || data?.trackingHistory || [];
          rawCourierStatus = distData?.transactionStatus || data?.transactionStatus || null;

          if (Array.isArray(apiHistory) && apiHistory.length > 0) {
            history = apiHistory;
            if (order?.id) {
              try {
                const latestInfo = extractLatestTrackingEvent(history, null, null);
                const latestDateSql = formatSqlDateTime(latestInfo.latestHistDate);
                const { DEAD_STATUSES, loadStatusMaps, applyMap, extractCourierCodAmount } = require('../engines/tracking/statusMapper');
                const statusMap = loadStatusMaps();
                const mappedStatus = (!DEAD_STATUSES.includes(String(order.delivery_status || '').toLowerCase()) && (rawCourierStatus || latestInfo.latestHistStatus))
                  ? applyMap(statusMap, 'PostEx', rawCourierStatus || latestInfo.latestHistStatus)
                  : null;
                const detectedCod = (order.booked_cod_amount === null || order.booked_cod_amount === undefined)
                  ? extractCourierCodAmount(data, order.price)
                  : null;
                db.prepare(`
                  UPDATE orders
                  SET tracking_history = ?,
                      courier_status = COALESCE(?, courier_status),
                      status_date = COALESCE(?, status_date),
                      booked_cod_amount = COALESCE(booked_cod_amount, ?),
                      delivery_status = CASE
                        WHEN LOWER(COALESCE(delivery_status, '')) IN ('return received', 'delivered', 'cancelled') THEN delivery_status
                        WHEN ? IS NOT NULL THEN ?
                        ELSE delivery_status
                      END
                  WHERE id = ?
                `).run(JSON.stringify(history), rawCourierStatus || latestInfo.latestHistStatus || null, latestDateSql, detectedCod, mappedStatus, mappedStatus, order.id);
              } catch (_) {}
            }
          }
        }
      } catch (e) {
        console.warn('PostEx track error:', e.message);
      }
    }

    // Also pull official saved shipper advice remarks from PostEx Portal
    let postexAdviceHistory = [];
    if (!isInsta && store) {
      try {
        const { getPostExShipperAdvice } = require('../engines/postex');
        const pa = await getPostExShipperAdvice(store, tnClean);
        if (pa.ok && Array.isArray(pa.items)) postexAdviceHistory = pa.items;
      } catch (_) {}
    }

    if (history.length === 0 && savedHistory.length > 0) {
      history = savedHistory;
    }

    if (history.length === 0 && order) {
      history = [{
        transactionStatusMessage: order.courier_status || order.delivery_status || 'Tracking Recorded',
        transactionStatusDate: order.status_date || order.order_date || '',
        remarks: order.notes || `Courier: ${order.courier || 'PostEx'}`,
        location: order.city || ''
      }];
    }

    // Sort timeline newest-first so latest scan is always at top
    const sortedHistory = [...history].sort((a, b) => {
      const dtA = parseFlexibleDate(a.transactionStatusDate || a.statusDate || a.entryDate || a.createdDate || a.dateTime || a.date || a.timestamp || a.updatedAt);
      const dtB = parseFlexibleDate(b.transactionStatusDate || b.statusDate || b.entryDate || b.createdDate || b.dateTime || b.date || b.timestamp || b.updatedAt);
      return (dtB ? dtB.getTime() : 0) - (dtA ? dtA.getTime() : 0);
    });

    const refreshedOrder = order?.id ? db.prepare('SELECT delivery_status, courier_status, status_date FROM orders WHERE id = ?').get(order.id) : null;

    res.json({
      success: true,
      courier_status: rawCourierStatus || refreshedOrder?.courier_status || order?.courier_status || null,
      delivery_status: refreshedOrder?.delivery_status || order?.delivery_status || null,
      status_date: refreshedOrder?.status_date || order?.status_date || null,
      tracking_history: sortedHistory,
      postex_advice_history: postexAdviceHistory,
    });
  } catch (err) {
    console.error('Live tracking fetch error:', err.message);
    res.status(500).json({ error: err.message, tracking_history: [] });
  }
});

/**
 * POST /api/shipper-advice/sync-live
 * Fast live courier sync ONLY for active Stuck / Advice / Refused parcels (up to 60 orders, 5-concurrent, 5s timeout).
 * Automatically updates tracking_history, courier_status, status_date & delivery_status so updated/delivered parcels clear from Stuck immediately!
 */
router.post('/sync-live', async (req, res) => {
  const storeId = Number(req.body?.store_id || req.query.store_id) || 1;
  const targetIds = Array.isArray(req.body?.ids) ? req.body.ids.map(Number).filter(Boolean) : [];

  try {
    const store = db.prepare('SELECT * FROM stores WHERE id = ?').get(storeId);
    if (!store) return res.status(404).json({ success: false, error: 'Store not found' });
    if (Number(store.is_frozen) === 1 || String(store.shop_domain || '').toLowerCase() === '1i7tnb-bb.myshopify.com') {
      return res.json({ success: true, synced: 0, cleared: 0, message: 'Store is frozen — live courier sync paused.' });
    }

    const blacklistSet = new Set(
      db.prepare('SELECT tracking_number FROM blacklist WHERE store_id = ?').all(storeId).map(r => r.tracking_number)
    );

    let candidates = [];
    if (targetIds.length > 0) {
      const ph = targetIds.slice(0, 60).map(() => '?').join(',');
      candidates = db.prepare(`
        SELECT id, ref_number, tracking_number, courier, delivery_status, courier_status, status_date, order_date, price, booked_cod_amount
        FROM orders
        WHERE store_id = ? AND id IN (${ph})
          AND tracking_number IS NOT NULL AND TRIM(tracking_number) NOT IN ('', '—')
      `).all(storeId, ...targetIds.slice(0, 60));
    } else {
      candidates = db.prepare(`
        SELECT id, ref_number, tracking_number, courier, delivery_status, courier_status, status_date, order_date, price, booked_cod_amount
        FROM orders
        WHERE store_id = ?
          AND +tracking_number IS NOT NULL AND +tracking_number != '' AND +tracking_number != '—'
          AND LOWER(COALESCE(delivery_status, '')) NOT IN ('delivered', 'return received', 'returned', 'cancelled', 'void', 'voided')
          AND datetime(COALESCE(status_date, order_date)) >= datetime('now', '-45 days')
        ORDER BY COALESCE(status_date, order_date) ASC
        LIMIT 60
      `).all(storeId).filter(o => !blacklistSet.has(o.tracking_number) && !blacklistSet.has(o.ref_number) && !blacklistSet.has(String(o.id)));
    }

    if (candidates.length === 0) {
      return res.json({ success: true, synced: 0, cleared: 0, delivered: 0, returned: 0, message: 'No active parcels to sync.' });
    }

    const fetchFn = require('../engines/fetch');
    const { instaworldFetch } = require('../engines/instaworld_http');
    const { DEAD_STATUSES, loadStatusMaps, applyMap, extractCourierCodAmount } = require('../engines/tracking/statusMapper');
    const statusMap = loadStatusMaps();

    let postexBaseUrl = store.postex_track_url;
    if (!postexBaseUrl || postexBaseUrl.includes('v3/get-multiple')) {
      postexBaseUrl = 'https://api.postex.pk/services/integration/api/order/v1/track-order/';
    }
    postexBaseUrl = postexBaseUrl.replace(/\/?$/, '/');

    let instaTrackUrl = 'https://one-be.instaworld.pk/logistics/v1/trackShipment';
    if (store.instaworld_track_url && !store.instaworld_track_url.includes('app.instaworld.pk') && !store.instaworld_track_url.includes('one.instaworld.pk/track')) {
      instaTrackUrl = store.instaworld_track_url;
    }
    const instaKeys = Array.from(new Set([store.instaworld_key, store.instaworld_key_backup, store.instaworld_key_3, 'qxdpk08t2mhrf2ed1sym', 'juehwqkpycnowff4spoh'].filter(Boolean)));

    const updateStmt = db.prepare(`
      UPDATE orders
      SET courier_status = COALESCE(?, courier_status),
          delivery_status = CASE
            WHEN LOWER(COALESCE(delivery_status, '')) IN ('return received', 'delivered', 'cancelled') THEN delivery_status
            WHEN ? IS NOT NULL THEN ?
            ELSE delivery_status
          END,
          status_date = COALESCE(?, status_date),
          failed_attempts = ?,
          tracking_history = COALESCE(?, tracking_history),
          booked_cod_amount = COALESCE(booked_cod_amount, ?)
      WHERE id = ?
    `);

    let synced = 0;
    let cleared = 0;
    let delivered = 0;
    let returned = 0;

    for (let i = 0; i < candidates.length; i += 5) {
      const batch = candidates.slice(i, i + 5);
      await Promise.allSettled(batch.map(async (ord) => {
        const tn = String(ord.tracking_number || '').trim();
        const isPx = isPostExOrder(ord);
        let rawStatus = null;
        let hist = null;
        let detectedCod = null;

        if (isPx && store.postex_token) {
          try {
            const r = await fetchFn(`${postexBaseUrl}${encodeURIComponent(tn)}`, {
              method: 'GET',
              headers: { token: store.postex_token, 'Content-Type': 'application/json' },
              timeout: 5000,
            });
            if (r && r.ok) {
              const data = await r.json();
              const dist = data?.dist || data;
              hist = dist?.transactionStatusHistory || data?.transactionStatusHistory || data?.data?.transactionStatusHistory || dist?.trackingHistory || [];
              rawStatus = dist?.transactionStatus || data?.transactionStatus || null;
              if (ord.booked_cod_amount === null || ord.booked_cod_amount === undefined) {
                detectedCod = extractCourierCodAmount(data, ord.price);
              }
            }
          } catch (_) {}
        } else if (!isPx && instaKeys.length > 0) {
          for (const key of instaKeys) {
            try {
              const r = await instaworldFetch(instaTrackUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ tracking_number: tn, api_key: key }),
                proxyUrl: store.gas_proxy_url,
                timeout: 5000,
              });
              if (r && r.ok) {
                const data = await r.json();
                const arr = Array.isArray(data) ? data : (Array.isArray(data?.tracking_history) ? data.tracking_history : (Array.isArray(data?.data) ? data.data : null));
                if (arr && arr.length > 0) {
                  hist = arr;
                  const last = arr[arr.length - 1];
                  rawStatus = last?.status || last?.statusDescription || data?.status || null;
                  break;
                }
              }
            } catch (_) {}
          }
        }

        if (!rawStatus && (!Array.isArray(hist) || hist.length === 0)) return;
        synced++;

        const latestInfo = extractLatestTrackingEvent(hist, ord.status_date, ord.order_date);
        const effStatus = rawStatus || latestInfo.latestHistStatus;
        const latestDateSql = formatSqlDateTime(latestInfo.latestHistDate);
        const isProtected = DEAD_STATUSES.includes(String(ord.delivery_status || '').toLowerCase());
        const mappedStatus = (!isProtected && effStatus) ? applyMap(statusMap, isPx ? 'PostEx' : (ord.courier || 'Instaworld'), effStatus) : null;

        const realAttempts = countRealFailedAttempts(hist, effStatus);
        updateStmt.run(
          effStatus || null,
          mappedStatus,
          mappedStatus,
          latestDateSql,
          realAttempts,
          Array.isArray(hist) && hist.length > 0 ? JSON.stringify(hist) : null,
          detectedCod,
          ord.id
        );

        const mappedLow = String(mappedStatus || '').toLowerCase();
        const freshHours = latestInfo.latestHistDate ? (Date.now() - latestInfo.latestHistDate.getTime()) / (1000 * 60 * 60) : 999;
        if (mappedLow === 'delivered' || latestInfo.isTerminalHistory) {
          if (mappedLow === 'delivered') delivered++;
          else returned++;
          cleared++;
        } else if (freshHours < 48) {
          cleared++;
        }
      }));
    }

    broadcast('orders_bulk_updated', { storeId, count: synced });
    res.json({
      success: true,
      synced,
      total: candidates.length,
      cleared,
      delivered,
      returned,
      message: `Synced ${synced}/${candidates.length} parcels · ${cleared} updated/cleared (${delivered} delivered, ${returned} returned)`,
    });
  } catch (err) {
    console.error('[ShipperAdvice sync-live] Error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * POST /api/shipper-advice/bulk-reattempt
 * Submits official PostEx Save Shipper Advice (statusId: 2) + logs ERP/Shopify notes for up to 50 selected parcels
 */
router.post('/bulk-reattempt', async (req, res) => {
  const { ids, remarks, allow_open } = req.body || {};
  if (!Array.isArray(ids) || ids.length === 0) return res.status(400).json({ error: 'ids array required' });

  try {
    const cleanIds = ids.slice(0, 50).map(Number).filter(Boolean);
    const { savePostExShipperAdvice } = require('../engines/postex');
    const { appendShopifyNote } = require('../engines/shopify_finance');

    const openSuffix = allow_open ? ' [Allow Open Parcel]' : '';
    const finalRemarks = `${String(remarks || 'Customer requested reattempt').trim()}${openSuffix}`;

    let postexSynced = 0;
    let postexFailed = 0;
    let processed = 0;
    const storeCache = new Map();

    for (let i = 0; i < cleanIds.length; i += 5) {
      const batch = cleanIds.slice(i, i + 5);
      await Promise.allSettled(batch.map(async (id) => {
        const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
        if (!order) return;
        let store = storeCache.get(order.store_id);
        if (!store) {
          store = db.prepare('SELECT * FROM stores WHERE id = ?').get(order.store_id);
          storeCache.set(order.store_id, store);
        }

        const tn = String(order.tracking_number || '').trim();
        let pxOk = false;
        let pxMsg = '';
        if (isPostExOrder(order) && tn) {
          const pxRes = await savePostExShipperAdvice(store, tn, 2, finalRemarks);
          pxOk = Boolean(pxRes.ok);
          pxMsg = pxRes.message || '';
          if (pxOk) postexSynced++;
          else postexFailed++;
        }

        const portalTag = isPostExOrder(order) && tn
          ? (pxOk ? ' | ✅ PostEx Portal Synced' : (pxMsg ? ` | ⚠️ PostEx: ${pxMsg}` : ''))
          : '';
        const actionNote = `[Shipper Advice - Reattempt: ${finalRemarks}${portalTag}]`;
        const newNotes = order.notes ? `${order.notes} | ${actionNote}` : actionNote;
        const nextActionState = (isPostExOrder(order) && tn && !pxOk) ? 'postex_failed' : 'reattempt';

        db.prepare(`
          UPDATE orders SET notes = ?, advice_last_action = ?, advice_actioned_at = datetime('now') WHERE id = ?
        `).run(newNotes, nextActionState, id);

        if (order.shopify_order_id && store && (store.shop_domain || store.shopify_domain) && (store.access_token || store.shopify_access_token)) {
          try {
            await appendShopifyNote({
              ...store,
              shop_domain: store.shop_domain || store.shopify_domain,
              access_token: store.access_token || store.shopify_access_token,
            }, order.shopify_order_id, actionNote);
          } catch (_) {}
        }
        processed++;
      }));
    }

    res.json({
      success: true,
      processed,
      postex_synced: postexSynced,
      postex_failed: postexFailed,
      message: `Bulk Reattempt done for ${processed} parcels · PostEx Portal Synced: ${postexSynced}${postexFailed > 0 ? `, Rejected/Other: ${postexFailed}` : ''}`,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/shipper-advice/ignored?store_id=1 — View ignored/blacklisted parcels with order metadata
 */
router.get('/ignored', (req, res) => {
  const storeId = Number(req.query.store_id) || 1;
  try {
    const rows = db.prepare(`
      SELECT b.tracking_number AS key_val,
             o.id AS order_id, o.ref_number, o.tracking_number, o.customer_name,
             o.phone, o.city, o.courier, o.courier_status, o.delivery_status, o.price
      FROM blacklist b
      LEFT JOIN orders o ON o.store_id = b.store_id
        AND (o.tracking_number = b.tracking_number OR o.ref_number = b.tracking_number OR CAST(o.id AS TEXT) = b.tracking_number)
      WHERE b.store_id = ?
      GROUP BY COALESCE(CAST(o.id AS TEXT), b.tracking_number)
      ORDER BY COALESCE(o.id, 0) DESC
      LIMIT 150
    `).all(storeId);
    res.json({ success: true, items: rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/shipper-advice/unignore — Restore an ignored parcel back to live Shipper Advice feed
 */
router.post('/unignore', (req, res) => {
  const { store_id, tracking_number, ref_number, order_id, key_val } = req.body || {};
  const storeId = Number(store_id) || 1;
  const keys = Array.from(new Set([tracking_number, ref_number, order_id ? String(order_id) : null, key_val].filter(Boolean)));
  if (keys.length === 0) return res.status(400).json({ error: 'tracking_number or key_val required' });

  try {
    const delStmt = db.prepare('DELETE FROM blacklist WHERE store_id = ? AND tracking_number = ?');
    let removed = 0;
    for (const k of keys) {
      removed += delStmt.run(storeId, String(k)).changes;
    }
    res.json({ success: true, removed, message: 'Parcel restored to live Shipper Advice feed' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/shipper-advice/toggle-priority
 * Body: { id: order_id, is_priority?: 0|1 }
 * Toggles or sets priority flag on an order
 */
router.post('/toggle-priority', (req, res) => {
  const { id, is_priority } = req.body;
  if (!id) return res.status(400).json({ error: 'Order ID required' });

  try {
    const existing = db.prepare('SELECT id, is_priority, notes FROM orders WHERE id = ?').get(id);
    if (!existing) return res.status(404).json({ error: 'Order not found' });

    let newPriority = is_priority !== undefined ? Number(is_priority) : (Number(existing.is_priority) === 1 ? 0 : 1);

    db.prepare('UPDATE orders SET is_priority = ? WHERE id = ?').run(newPriority, id);

    res.json({
      success: true,
      is_priority: newPriority,
      message: newPriority === 1 ? '⭐ Marked as Priority Parcel' : 'Unmarked from Priority'
    });
  } catch (err) {
    console.error('Toggle priority error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/shipper-advice/update-rider
 * Body: { id: order_id, rider_contact: 'Kashif (03001234567)' }
 * Saves rider contact info for a priority parcel
 */
router.post('/update-rider', (req, res) => {
  const { id, rider_contact } = req.body;
  if (!id) return res.status(400).json({ error: 'Order ID required' });

  try {
    const existing = db.prepare('SELECT id, notes FROM orders WHERE id = ?').get(id);
    if (!existing) return res.status(404).json({ error: 'Order not found' });

    const cleanContact = (rider_contact || '').trim();
    db.prepare('UPDATE orders SET rider_contact = ? WHERE id = ?').run(cleanContact || null, id);

    // If cleanContact is provided, append note tag [Rider: ...] to notes if not already tagged
    if (cleanContact && !existing.notes?.includes(`[Rider: ${cleanContact}]`)) {
      const updatedNotes = existing.notes ? `${existing.notes} | [Rider: ${cleanContact}]` : `[Rider: ${cleanContact}]`;
      db.prepare('UPDATE orders SET notes = ? WHERE id = ?').run(updatedNotes, id);
    }

    res.json({
      success: true,
      rider_contact: cleanContact,
      message: '✅ Rider contact saved successfully'
    });
  } catch (err) {
    console.error('Update rider contact error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
