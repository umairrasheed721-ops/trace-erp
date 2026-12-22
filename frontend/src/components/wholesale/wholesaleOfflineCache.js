// Lightweight Read-Only Offline Snapshot Cache for TRACE Wholesale (Mobile PWA & Desktop)
// Stores bounded, quota-safe snapshots in localStorage so Parties, Balances, Recent Ledgers,
// Vasooli list, and recent Dates (Day Book + Bills + Summary) open instantly (<50ms) even in zero-signal basements.

const PARTIES_KEY = 'trace_ws_offline_parties_v1'
const VASOOLI_KEY = 'trace_ws_offline_vasooli_v1'
const DATES_KEY = 'trace_ws_offline_dates_v1'
const LEDGERS_KEY = 'trace_ws_offline_ledgers_v1'
const META_KEY = 'trace_ws_offline_meta_v1'

const MAX_CACHED_DATES = 5
const MAX_CACHED_LEDGERS = 30

function safeParse(raw, fallback = null) {
  if (!raw) return fallback
  try {
    return JSON.parse(raw)
  } catch (_) {
    return fallback
  }
}

function stripLargeInlineData(obj) {
  if (typeof obj === 'string') {
    return obj.startsWith('data:') ? '' : obj
  }
  if (Array.isArray(obj)) {
    return obj.map(stripLargeInlineData)
  }
  if (obj && typeof obj === 'object') {
    const out = {}
    for (const [k, v] of Object.entries(obj)) {
      if (typeof v === 'string' && v.startsWith('data:')) out[k] = ''
      else if (v && typeof v === 'object') out[k] = stripLargeInlineData(v)
      else out[k] = v
    }
    return out
  }
  return obj
}

function safeSetItem(key, value) {
  const payload = JSON.stringify(value)
  try {
    localStorage.setItem(key, payload)
    return true
  } catch (_) {
    // QuotaExceededError recovery: trim oldest ledgers & dates, then retry once
    try {
      const ledgers = safeParse(localStorage.getItem(LEDGERS_KEY), {})
      if (ledgers && typeof ledgers === 'object') {
        const sorted = Object.entries(ledgers).sort((a, b) => (b[1]?.savedAt || 0) - (a[1]?.savedAt || 0)).slice(0, 10)
        localStorage.setItem(LEDGERS_KEY, JSON.stringify(Object.fromEntries(sorted)))
      }
      const dates = safeParse(localStorage.getItem(DATES_KEY), {})
      if (dates && typeof dates === 'object') {
        const sorted = Object.entries(dates).sort((a, b) => (b[1]?.savedAt || 0) - (a[1]?.savedAt || 0)).slice(0, 2)
        localStorage.setItem(DATES_KEY, JSON.stringify(Object.fromEntries(sorted)))
      }
      localStorage.setItem(key, payload)
      return true
    } catch (__) {
      return false
    }
  }
}

function touchLastSynced(ts = Date.now()) {
  try {
    const prev = safeParse(localStorage.getItem(META_KEY), {}) || {}
    localStorage.setItem(META_KEY, JSON.stringify({ ...prev, lastSyncedAt: ts }))
  } catch (_) {}
}

export function getLastSyncedAt() {
  try {
    const meta = safeParse(localStorage.getItem(META_KEY), null)
    return Number(meta?.lastSyncedAt) || 0
  } catch (_) {
    return 0
  }
}

export function savePartiesSnapshot(parties) {
  if (!Array.isArray(parties)) return
  const savedAt = Date.now()
  safeSetItem(PARTIES_KEY, { data: parties, savedAt })
  touchLastSynced(savedAt)
}

export function readPartiesSnapshot() {
  try {
    const parsed = safeParse(localStorage.getItem(PARTIES_KEY), null)
    if (!parsed || !Array.isArray(parsed.data)) return null
    return parsed
  } catch (_) {
    return null
  }
}

export function saveVasooliSnapshot(vasooliData, managers = []) {
  if (!vasooliData) return
  const savedAt = Date.now()
  safeSetItem(VASOOLI_KEY, {
    data: vasooliData,
    managers: Array.isArray(managers) ? managers : [],
    savedAt
  })
  touchLastSynced(savedAt)
}

export function readVasooliSnapshot() {
  try {
    const parsed = safeParse(localStorage.getItem(VASOOLI_KEY), null)
    if (!parsed || !parsed.data) return null
    return parsed
  } catch (_) {
    return null
  }
}

export function saveDateSnapshot(dateStr, { summary = null, bills = [], daybookData = null } = {}) {
  if (!dateStr) return
  const savedAt = Date.now()
  const map = safeParse(localStorage.getItem(DATES_KEY), {}) || {}
  map[dateStr] = {
    summary: stripLargeInlineData(summary),
    bills: stripLargeInlineData(Array.isArray(bills) ? bills : []),
    daybookData: stripLargeInlineData(daybookData),
    savedAt
  }
  const entries = Object.entries(map)
    .sort((a, b) => (b[1]?.savedAt || 0) - (a[1]?.savedAt || 0))
    .slice(0, MAX_CACHED_DATES)
  safeSetItem(DATES_KEY, Object.fromEntries(entries))
  touchLastSynced(savedAt)
}

export function readDateSnapshot(dateStr) {
  if (!dateStr) return null
  try {
    const map = safeParse(localStorage.getItem(DATES_KEY), {}) || {}
    return map[dateStr] || null
  } catch (_) {
    return null
  }
}

export function listCachedDates() {
  try {
    const map = safeParse(localStorage.getItem(DATES_KEY), {}) || {}
    return Object.entries(map)
      .sort((a, b) => String(b[0]).localeCompare(String(a[0])))
      .map(([date, v]) => ({ date, savedAt: Number(v?.savedAt) || 0 }))
  } catch (_) {
    return []
  }
}

export function savePartyLedgerSnapshot(partyId, ledgerData) {
  if (!partyId || !ledgerData) return
  const pid = String(partyId)
  const savedAt = Date.now()
  const map = safeParse(localStorage.getItem(LEDGERS_KEY), {}) || {}
  map[pid] = {
    data: stripLargeInlineData(ledgerData),
    savedAt
  }
  const entries = Object.entries(map)
    .sort((a, b) => (b[1]?.savedAt || 0) - (a[1]?.savedAt || 0))
    .slice(0, MAX_CACHED_LEDGERS)
  safeSetItem(LEDGERS_KEY, Object.fromEntries(entries))
}

export function readPartyLedgerSnapshot(partyId) {
  if (!partyId) return null
  try {
    const map = safeParse(localStorage.getItem(LEDGERS_KEY), {}) || {}
    return map[String(partyId)] || null
  } catch (_) {
    return null
  }
}

export function getCachedLedgerPartyIds() {
  try {
    const map = safeParse(localStorage.getItem(LEDGERS_KEY), {}) || {}
    return new Set(Object.keys(map).map((k) => Number(k)))
  } catch (_) {
    return new Set()
  }
}

export function isNetworkError(err) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true
  if (!err) return false
  if (err.isNetworkError) return true
  if (err.name === 'AbortError' || err.name === 'TypeError') return true
  const msg = String(err.message || '').toLowerCase()
  return (
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('network request failed') ||
    msg.includes('load failed') ||
    msg.includes('internet off') ||
    msg.includes('offline') ||
    msg.includes('http 502') ||
    msg.includes('http 503') ||
    msg.includes('http 504') ||
    msg.includes('timed out')
  )
}

export function formatRelativeSyncTime(ts) {
  const n = Number(ts) || 0
  if (!n) return 'Unknown'
  const diffSec = Math.max(0, Math.floor((Date.now() - n) / 1000))
  if (diffSec < 45) return 'abhi'
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin}m pehle`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24) return `${diffHr}h pehle`
  const diffDays = Math.floor(diffHr / 24)
  return `${diffDays}d pehle`
}
