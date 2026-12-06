const DEAD_STATUSES = ['return received', 'delivered', 'cancelled'];
const EARLY_STATUSES = ['pending', 'confirmed', 'booked', 'picked up', 'unassigned'];
const ATTEMPT_FAILURE_STATUSES = ['attempted', 'shipper advice', 'refused', 'delivery under review', 'failed'];

function getDbSafe() {
  try {
    const dbModule = require('../../db');
    return dbModule.db || dbModule;
  } catch (_) {
    return null;
  }
}

function loadStatusMaps() {
  try {
    const activeDb = getDbSafe();
    if (!activeDb || typeof activeDb.prepare !== 'function') {
      return { exact: {}, wildcard: [], regex: [], rawRows: [] };
    }
    const rows = activeDb.prepare(`SELECT id, courier, courier_status, erp_status, matching_type FROM status_mappings WHERE is_active = 1`).all();
    const exact = {};

    rows.forEach(r => {
      const courier = r.courier.toLowerCase();
      const pattern = r.courier_status.toLowerCase().trim();
      const key = `${courier}:${pattern}`;
      exact[key] = r.erp_status;
      exact[`all:${pattern}`] = r.erp_status;
    });

    return { exact, wildcard: [], regex: [], rawRows: rows };
  } catch (e) {
    console.error('⚠️ Failed to load status maps from DB, using empty map:', e.message);
    return { exact: {}, wildcard: [], regex: [], rawRows: [] };
  }
}

function applyMap(statusMap, courier, rawStatus) {
  if (!rawStatus) return null;
  const raw = rawStatus.toLowerCase().trim();
  const targetCourier = (courier || 'all').toLowerCase().trim();

  // 1. Try DB EXACT match first (O(1) lookup)
  if (statusMap && statusMap.exact) {
    const exactKey = `${targetCourier}:${raw}`;
    if (statusMap.exact[exactKey]) return statusMap.exact[exactKey];

    // Instaworld sub-courier fallback: Leopards/LCS/TCS dispatched via Instaworld network
    // Check 'instaworld' mapping BEFORE global 'all' wildcard
    const INSTAWORLD_SUBCOURIERS = ['leopards', 'lcs', 'tcs', 'private rider', 'instalogistics'];
    if (INSTAWORLD_SUBCOURIERS.includes(targetCourier)) {
      const instaworldKey = `instaworld:${raw}`;
      if (statusMap.exact[instaworldKey]) return statusMap.exact[instaworldKey];
    }

    const exactAllKey = `all:${raw}`;
    if (statusMap.exact[exactAllKey]) return statusMap.exact[exactAllKey];
  }

  // 2. Standard ERP Hardcoded Rules Fallback (7 Core Status Model per Rule 12)
  if (raw === 'delivered' || raw.includes('delivered to customer')) return 'Delivered';
  if (raw === 'cancelled' || raw === 'canceled' || raw === 'void' || raw === 'voided') return 'Cancelled';

  // Physical return to merchant warehouse / shipper = 'Returned'
  if (raw.includes('returned at merchant') || raw.includes('returned to merchant') || raw.includes('returned to shipper') || raw.includes('returned at warehouse') || raw === 'returned' || raw === 'rto') {
    return 'Returned';
  }

  // Exact manual restock = 'Return Received'
  if (raw === 'return received') return 'Return Received';

  // All active parcel movements (Forward Transit, Return Transit, Out for Delivery, "Return received at hub/origin", Attempts, Advice, etc.) map to 'In Transit'
  return 'In Transit';
}

function isFinalStatus(status) {
  if (!status) return false;
  const clean = String(status).toLowerCase().trim();
  const defaultFinals = ['return received', 'delivered', 'cancelled'];
  if (defaultFinals.includes(clean)) return true;

  try {
    const activeDb = getDbSafe();
    if (!activeDb || typeof activeDb.prepare !== 'function') return false;
    const row = activeDb.prepare(`SELECT 1 FROM status_mappings WHERE is_final = 1 AND LOWER(erp_status) = ?`).get(clean);
    return !!row;
  } catch (e) {
    return false;
  }
}

const isDeadStatus = isFinalStatus;

// Extract courier's booked COD amount from live tracking API payloads (PostEx invoicePayment, Instaworld/Leopards/TCS cod_amount).
// Only returns a value when it differs from Shopify orderPrice by > 0.9 PKR (indicating advance / custom COD).
function extractCourierCodAmount(payload, orderPrice) {
  const price = Number(orderPrice) || 0;
  if (!payload || price <= 0.9) return null;
  const sources = [payload?.dist, payload?.data, payload];
  const keys = ['invoicePayment', 'codAmount', 'cod_amount', 'booked_packet_collect_amount', 'collect_amount'];
  for (const src of sources) {
    if (!src || typeof src !== 'object' || Array.isArray(src)) continue;
    for (const k of keys) {
      const raw = src[k];
      if (raw !== undefined && raw !== null && String(raw).trim() !== '') {
        const num = Number(raw);
        if (Number.isFinite(num) && num >= 0) {
          const rounded = Math.round(num * 100) / 100;
          return Math.abs(rounded - price) > 0.9 ? rounded : null;
        }
      }
    }
  }
  return null;
}

// Count REAL distinct delivery failure attempts from tracking_history (idempotent — never inflates on repeated sync polls).
// Deduplicates multiple scans on the same calendar day (e.g. "Attempted" + "Delivery Under Review" 2 mins apart = 1 attempt).
const FAILED_ATTEMPT_PATTERNS = [
  'attempted', 'attempt', 'refused', 'refusal', 'not answer', 'not available',
  'cna', 'unreachable', 'undelivered', 'delivery failed', 'unable to deliver',
  'door closed', 'office closed', 'shop closed', 'incomplete address', 'wrong address',
  'consignee not', 'delivery under review', 'shipper advice', 'call not answer',
  'powered off', 'switched off', 'no response', 'reschedule', 'hold on consignee'
];

function extractDateKeyForAttempt(ev) {
  const raw = ev?.transactionStatusDate || ev?.statusDate || ev?.entryDate || ev?.createdDate ||
    ev?.transactionDate || ev?.dateTime || ev?.date_time || ev?.created_at || ev?.date ||
    ev?.timestamp || ev?.time || ev?.createdAt || ev?.updatedAt || '';
  const str = String(raw || '').trim();
  if (!str) return null;
  const iso = str.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (iso) return `${iso[1]}-${iso[2].padStart(2, '0')}-${iso[3].padStart(2, '0')}`;
  const pak = str.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/);
  if (pak) return `${pak[3]}-${pak[2].padStart(2, '0')}-${pak[1].padStart(2, '0')}`;
  const d = new Date(str);
  if (!isNaN(d.getTime())) return d.toISOString().slice(0, 10);
  return null;
}

function countRealFailedAttempts(trackingHistory, fallbackStatus = '') {
  let arr = [];
  if (Array.isArray(trackingHistory)) {
    arr = trackingHistory;
  } else if (typeof trackingHistory === 'string' && trackingHistory.trim()) {
    try {
      const parsed = JSON.parse(trackingHistory);
      if (Array.isArray(parsed)) arr = parsed;
    } catch (_) {}
  }

  const isFailedMsg = (msg) => {
    const low = String(msg || '').toLowerCase();
    if (!low) return false;
    if (low.includes('reattempt') || low.includes('re-attempt') || low.includes('booked') || low.includes('picked up')) return false;
    return FAILED_ATTEMPT_PATTERNS.some(p => low.includes(p));
  };

  if (arr.length > 0) {
    const datedKeys = new Set();
    let undatedCount = 0;
    let prevUndatedMsg = '';
    for (const ev of arr) {
      if (!ev || typeof ev !== 'object') continue;
      const msg = String(
        ev.transactionStatusMessage || ev.statusMessage || ev.message ||
        ev.transactionStatus || ev.status || ev.activity ||
        ev.description || ev.Description || ev.remarks || ''
      ).trim();
      if (!isFailedMsg(msg)) continue;
      const dayKey = extractDateKeyForAttempt(ev);
      if (dayKey) {
        datedKeys.add(dayKey);
      } else {
        const norm = msg.toLowerCase();
        if (norm !== prevUndatedMsg) {
          undatedCount++;
          prevUndatedMsg = norm;
        }
      }
    }
    const total = datedKeys.size + undatedCount;
    if (total > 0) return Math.min(total, 15);
  }

  return isFailedMsg(fallbackStatus) ? 1 : 0;
}

module.exports = {
  DEAD_STATUSES,
  EARLY_STATUSES,
  ATTEMPT_FAILURE_STATUSES,
  loadStatusMaps,
  applyMap,
  isFinalStatus,
  isDeadStatus,
  extractCourierCodAmount,
  countRealFailedAttempts
};

