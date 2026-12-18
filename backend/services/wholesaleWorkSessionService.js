// Wholesale Team Work Session Tracker (Sales & Day Book)
// Refresh-safe server-persisted timing: Hybrid Manual + Auto-Start, 3-min Auto-Pause, Auto-Resume,
// Business-Date attachment, Day-Close auto-finalize, Bill Tracker date map & Super Admin Performance Dashboard.

const { db } = require('../db');

const IDLE_AUTO_PAUSE_SECONDS = 180; // 3 minutes inactivity triggers auto-pause
const LONG_IDLE_AUTO_END_SECONDS = 1800; // 30 minutes silence auto-finalizes abandoned session
const MAX_HEARTBEAT_DELTA_SECONDS = 90; // safety cap per heartbeat chunk

function nowPktDate() {
  return new Date(Date.now() + 5 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function nowPktDateTime(offsetSeconds = 0) {
  const ms = Date.now() + 5 * 60 * 60 * 1000 + offsetSeconds * 1000;
  return new Date(ms).toISOString().replace('T', ' ').slice(0, 19);
}

function shiftDateIso(ymd, deltaDays) {
  const [y, m, d] = String(ymd || nowPktDate()).split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + deltaDays));
  return dt.toISOString().slice(0, 10);
}

function sanitizeDate(raw) {
  const s = String(raw || '').trim().slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  return nowPktDate();
}

function sanitizeType(raw) {
  return String(raw || '').trim().toLowerCase() === 'daybook' ? 'daybook' : 'sales';
}

function parsePktMs(dtStr) {
  const s = String(dtStr || '').trim();
  if (!s) return 0;
  const iso = s.includes('T') ? s : s.replace(' ', 'T');
  const ms = Date.parse(iso.endsWith('Z') ? iso : `${iso}Z`);
  return Number.isFinite(ms) ? ms : 0;
}

function diffSeconds(fromStr, toStr) {
  const a = parsePktMs(fromStr);
  const b = parsePktMs(toStr);
  if (!a || !b || b <= a) return 0;
  return Math.floor((b - a) / 1000);
}

// Reconcile any stale open/paused sessions lazily on read/write (zero background loops -> Railway RAM friendly)
function reconcileStaleSessions(filterSql = '', params = []) {
  const nowStr = nowPktDateTime();
  const rows = db.prepare(`
    SELECT * FROM wholesale_work_sessions
    WHERE status IN ('active', 'paused') ${filterSql ? `AND (${filterSql})` : ''}
  `).all(...params);

  const updPause = db.prepare(`
    UPDATE wholesale_work_sessions
    SET status = 'paused', paused_at = ?, pause_count = pause_count + 1, updated_at = ?
    WHERE id = ?
  `);
  const updComplete = db.prepare(`
    UPDATE wholesale_work_sessions
    SET status = 'completed', ended_at = ?, paused_at = '', end_mode = 'auto_idle', updated_at = ?
    WHERE id = ?
  `);

  for (const r of rows) {
    if (r.status === 'active') {
      const idleGap = diffSeconds(r.last_activity_at, nowStr);
      if (idleGap >= LONG_IDLE_AUTO_END_SECONDS) {
        updComplete.run(r.last_activity_at || nowStr, nowStr, r.id);
      } else if (idleGap >= IDLE_AUTO_PAUSE_SECONDS) {
        updPause.run(r.last_activity_at || nowStr, nowStr, r.id);
      }
    } else if (r.status === 'paused') {
      const pauseGap = diffSeconds(r.paused_at || r.last_activity_at, nowStr);
      if (pauseGap >= LONG_IDLE_AUTO_END_SECONDS) {
        updComplete.run(r.last_activity_at || nowStr, nowStr, r.id);
      }
    }
  }
}

function enrichLiveSession(row, nowStr = nowPktDateTime()) {
  if (!row) return null;
  let liveActive = Number(row.active_seconds) || 0;
  let livePaused = Number(row.paused_seconds) || 0;
  if (row.status === 'active') {
    const delta = diffSeconds(row.last_activity_at, nowStr);
    if (delta > 0 && delta < IDLE_AUTO_PAUSE_SECONDS) {
      liveActive += delta;
    }
  } else if (row.status === 'paused' && row.paused_at) {
    const pDelta = diffSeconds(row.paused_at, nowStr);
    if (pDelta > 0 && pDelta < LONG_IDLE_AUTO_END_SECONDS) {
      livePaused += pDelta;
    }
  }
  return {
    ...row,
    active_seconds: Number(row.active_seconds) || 0,
    paused_seconds: Number(row.paused_seconds) || 0,
    live_active_seconds: liveActive,
    live_paused_seconds: livePaused
  };
}

function startOrResumeSession({
  work_date,
  session_type,
  operator_username = '',
  operator_role = 'staff',
  start_mode = 'manual'
}) {
  const d = sanitizeDate(work_date);
  const stype = sanitizeType(session_type);
  const op = String(operator_username || 'operator').trim() || 'operator';
  const role = String(operator_role || 'staff').trim() || 'staff';
  const nowStr = nowPktDateTime();

  reconcileStaleSessions('work_date = ? AND session_type = ? AND operator_username = ?', [d, stype, op]);

  const open = db.prepare(`
    SELECT * FROM wholesale_work_sessions
    WHERE work_date = ? AND session_type = ? AND operator_username = ? AND status IN ('active', 'paused')
    ORDER BY id DESC LIMIT 1
  `).get(d, stype, op);

  if (open) {
    if (open.status === 'active') {
      const delta = Math.min(diffSeconds(open.last_activity_at, nowStr), IDLE_AUTO_PAUSE_SECONDS);
      const nextActive = (Number(open.active_seconds) || 0) + delta;
      db.prepare(`
        UPDATE wholesale_work_sessions
        SET active_seconds = ?, last_activity_at = ?, updated_at = ?
        WHERE id = ?
      `).run(nextActive, nowStr, nowStr, open.id);
      return enrichLiveSession(db.prepare('SELECT * FROM wholesale_work_sessions WHERE id = ?').get(open.id), nowStr);
    }

    // Resume from paused -> commit paused duration into paused_seconds
    const pausedGap = diffSeconds(open.paused_at || open.last_activity_at, nowStr);
    const nextPaused = (Number(open.paused_seconds) || 0) + pausedGap;
    db.prepare(`
      UPDATE wholesale_work_sessions
      SET status = 'active', paused_seconds = ?, paused_at = '', last_activity_at = ?, updated_at = ?
      WHERE id = ?
    `).run(nextPaused, nowStr, nowStr, open.id);
    return enrichLiveSession(db.prepare('SELECT * FROM wholesale_work_sessions WHERE id = ?').get(open.id), nowStr);
  }

  const info = db.prepare(`
    INSERT INTO wholesale_work_sessions (
      work_date, session_type, operator_username, operator_role, status,
      started_at, last_activity_at, active_seconds, paused_seconds, pause_count,
      items_recorded, start_mode, updated_at
    )
    VALUES (?, ?, ?, ?, 'active', ?, ?, 0, 0, 0, 0, ?, ?)
  `).run(d, stype, op, role, nowStr, nowStr, start_mode === 'auto' ? 'auto' : 'manual', nowStr);

  return enrichLiveSession(db.prepare('SELECT * FROM wholesale_work_sessions WHERE id = ?').get(info.lastInsertRowid), nowStr);
}

// Hybrid Auto-Backup: called when an operator saves a bill, saves a Day Book entry, or runs AI scan
function recordAutoActivity({
  work_date,
  session_type,
  operator_username = '',
  operator_role = 'staff',
  itemsDelta = 0
}) {
  try {
    const sess = startOrResumeSession({
      work_date,
      session_type,
      operator_username,
      operator_role,
      start_mode: 'auto'
    });
    if (sess && Number(itemsDelta) > 0) {
      db.prepare(`
        UPDATE wholesale_work_sessions
        SET items_recorded = items_recorded + ?, updated_at = ?
        WHERE id = ?
      `).run(Math.max(1, Math.floor(Number(itemsDelta))), nowPktDateTime(), sess.id);
    }
    return sess;
  } catch (err) {
    console.error('[WorkSession] recordAutoActivity error:', err.message);
    return null;
  }
}

function heartbeatSession({ id, work_date, session_type, operator_username = '', idle_seconds = 0 }) {
  const nowStr = nowPktDateTime();
  const op = String(operator_username || '').trim();
  const row = id
    ? db.prepare('SELECT * FROM wholesale_work_sessions WHERE id = ?').get(Number(id))
    : db.prepare(`
        SELECT * FROM wholesale_work_sessions
        WHERE work_date = ? AND session_type = ? AND operator_username = ? AND status IN ('active', 'paused')
        ORDER BY id DESC LIMIT 1
      `).get(sanitizeDate(work_date), sanitizeType(session_type), op);

  if (!row || row.status === 'completed') return null;

  const clientIdle = Math.max(0, Math.floor(Number(idle_seconds) || 0));
  if (row.status === 'paused') {
    reconcileStaleSessions('id = ?', [row.id]);
    return enrichLiveSession(db.prepare('SELECT * FROM wholesale_work_sessions WHERE id = ?').get(row.id), nowStr);
  }

  const delta = diffSeconds(row.last_activity_at, nowStr);
  if (delta >= LONG_IDLE_AUTO_END_SECONDS) {
    db.prepare(`
      UPDATE wholesale_work_sessions
      SET status = 'completed', ended_at = ?, paused_at = '', end_mode = 'auto_idle', updated_at = ?
      WHERE id = ?
    `).run(row.last_activity_at || nowStr, nowStr, row.id);
    return enrichLiveSession(db.prepare('SELECT * FROM wholesale_work_sessions WHERE id = ?').get(row.id), nowStr);
  }

  if (clientIdle >= IDLE_AUTO_PAUSE_SECONDS || delta >= IDLE_AUTO_PAUSE_SECONDS) {
    const pauseBack = Math.min(clientIdle, Math.max(delta, IDLE_AUTO_PAUSE_SECONDS));
    const pausedAt = clientIdle >= IDLE_AUTO_PAUSE_SECONDS
      ? nowPktDateTime(-pauseBack)
      : (row.last_activity_at || nowStr);
    db.prepare(`
      UPDATE wholesale_work_sessions
      SET status = 'paused', paused_at = ?, pause_count = pause_count + 1, updated_at = ?
      WHERE id = ?
    `).run(pausedAt, nowStr, row.id);
    return enrichLiveSession(db.prepare('SELECT * FROM wholesale_work_sessions WHERE id = ?').get(row.id), nowStr);
  }

  const addSec = Math.min(delta, MAX_HEARTBEAT_DELTA_SECONDS);
  const nextActive = (Number(row.active_seconds) || 0) + addSec;
  db.prepare(`
    UPDATE wholesale_work_sessions
    SET active_seconds = ?, last_activity_at = ?, updated_at = ?
    WHERE id = ?
  `).run(nextActive, nowStr, nowStr, row.id);
  return enrichLiveSession(db.prepare('SELECT * FROM wholesale_work_sessions WHERE id = ?').get(row.id), nowStr);
}

function pauseSession({ id, work_date, session_type, operator_username = '', reason = 'manual', idle_tail_seconds = 0 }) {
  const nowStr = nowPktDateTime();
  const op = String(operator_username || '').trim();
  const row = id
    ? db.prepare('SELECT * FROM wholesale_work_sessions WHERE id = ?').get(Number(id))
    : db.prepare(`
        SELECT * FROM wholesale_work_sessions
        WHERE work_date = ? AND session_type = ? AND operator_username = ? AND status = 'active'
        ORDER BY id DESC LIMIT 1
      `).get(sanitizeDate(work_date), sanitizeType(session_type), op);

  if (!row || row.status !== 'active') return enrichLiveSession(row, nowStr);

  if (reason === 'auto_idle') {
    const tail = Math.min(Math.max(0, Math.floor(Number(idle_tail_seconds) || IDLE_AUTO_PAUSE_SECONDS)), LONG_IDLE_AUTO_END_SECONDS);
    const pausedAt = nowPktDateTime(-tail);
    // Keep active_seconds untouched (exclude idle tail!)
    db.prepare(`
      UPDATE wholesale_work_sessions
      SET status = 'paused', paused_at = ?, pause_count = pause_count + 1, updated_at = ?
      WHERE id = ?
    `).run(pausedAt, nowStr, row.id);
  } else {
    const delta = Math.min(diffSeconds(row.last_activity_at, nowStr), IDLE_AUTO_PAUSE_SECONDS);
    const nextActive = (Number(row.active_seconds) || 0) + delta;
    db.prepare(`
      UPDATE wholesale_work_sessions
      SET status = 'paused', active_seconds = ?, last_activity_at = ?, paused_at = ?, pause_count = pause_count + 1, updated_at = ?
      WHERE id = ?
    `).run(nextActive, nowStr, nowStr, nowStr, row.id);
  }
  return enrichLiveSession(db.prepare('SELECT * FROM wholesale_work_sessions WHERE id = ?').get(row.id), nowStr);
}

function endSession({ id, work_date, session_type, operator_username = '', end_mode = 'manual' }) {
  const nowStr = nowPktDateTime();
  const op = String(operator_username || '').trim();
  const row = id
    ? db.prepare('SELECT * FROM wholesale_work_sessions WHERE id = ?').get(Number(id))
    : db.prepare(`
        SELECT * FROM wholesale_work_sessions
        WHERE work_date = ? AND session_type = ? AND operator_username = ? AND status IN ('active', 'paused')
        ORDER BY id DESC LIMIT 1
      `).get(sanitizeDate(work_date), sanitizeType(session_type), op);

  if (!row) return null;
  if (row.status === 'completed') return enrichLiveSession(row, nowStr);

  let nextActive = Number(row.active_seconds) || 0;
  let nextPaused = Number(row.paused_seconds) || 0;
  let endedAt = nowStr;

  if (row.status === 'active') {
    const delta = diffSeconds(row.last_activity_at, nowStr);
    if (delta < IDLE_AUTO_PAUSE_SECONDS) {
      nextActive += delta;
    } else {
      endedAt = row.last_activity_at || nowStr;
    }
  } else if (row.status === 'paused') {
    const pGap = diffSeconds(row.paused_at || row.last_activity_at, nowStr);
    if (pGap < LONG_IDLE_AUTO_END_SECONDS) {
      nextPaused += pGap;
    }
    endedAt = row.last_activity_at || nowStr;
  }

  db.prepare(`
    UPDATE wholesale_work_sessions
    SET status = 'completed', active_seconds = ?, paused_seconds = ?, ended_at = ?, paused_at = '', end_mode = ?, updated_at = ?
    WHERE id = ?
  `).run(nextActive, nextPaused, endedAt, end_mode || 'manual', nowStr, row.id);

  return enrichLiveSession(db.prepare('SELECT * FROM wholesale_work_sessions WHERE id = ?').get(row.id), nowStr);
}

function autoFinalizeDateSessions(workDate, endMode = 'auto_day_close') {
  try {
    const d = sanitizeDate(workDate);
    const openRows = db.prepare(`
      SELECT id FROM wholesale_work_sessions
      WHERE work_date = ? AND status IN ('active', 'paused')
    `).all(d);
    for (const r of openRows) {
      endSession({ id: r.id, end_mode: endMode });
    }
    return openRows.length;
  } catch (err) {
    console.error('[WorkSession] autoFinalizeDateSessions error:', err.message);
    return 0;
  }
}

function getActiveSessions({ work_date, operator_username = '' }) {
  const d = sanitizeDate(work_date);
  const op = String(operator_username || '').trim();
  const nowStr = nowPktDateTime();

  reconcileStaleSessions('work_date = ?', [d]);

  const rows = db.prepare(`
    SELECT * FROM wholesale_work_sessions
    WHERE work_date = ? AND operator_username = ?
    ORDER BY id ASC
  `).all(d, op);

  let salesOpen = null;
  let daybookOpen = null;
  let salesTotalSec = 0;
  let daybookTotalSec = 0;
  let pausedTotalSec = 0;
  let salesRounds = 0;
  let daybookRounds = 0;

  for (const r of rows) {
    const e = enrichLiveSession(r, nowStr);
    if (e.session_type === 'sales') {
      salesTotalSec += e.live_active_seconds;
      salesRounds += 1;
      if (e.status === 'active' || e.status === 'paused') salesOpen = e;
    } else {
      daybookTotalSec += e.live_active_seconds;
      daybookRounds += 1;
      if (e.status === 'active' || e.status === 'paused') daybookOpen = e;
    }
    pausedTotalSec += e.live_paused_seconds;
  }

  return {
    work_date: d,
    idle_pause_seconds: IDLE_AUTO_PAUSE_SECONDS,
    sales: salesOpen,
    daybook: daybookOpen,
    date_totals: {
      sales_seconds: salesTotalSec,
      daybook_seconds: daybookTotalSec,
      total_seconds: salesTotalSec + daybookTotalSec,
      paused_seconds: pausedTotalSec,
      sales_rounds: salesRounds,
      daybook_rounds: daybookRounds
    }
  };
}

function getDateTimingMap({ fromDate = '', toDate = '', dates = [] } = {}) {
  const nowStr = nowPktDateTime();
  reconcileStaleSessions();

  let rows = [];
  if (Array.isArray(dates) && dates.length > 0) {
    const clean = dates.map((x) => String(x || '').slice(0, 10)).filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x));
    if (clean.length === 0) return {};
    const ph = clean.map(() => '?').join(',');
    rows = db.prepare(`SELECT * FROM wholesale_work_sessions WHERE work_date IN (${ph}) ORDER BY started_at ASC, id ASC`).all(...clean);
  } else if (fromDate && toDate) {
    rows = db.prepare(`
      SELECT * FROM wholesale_work_sessions
      WHERE work_date >= ? AND work_date <= ?
      ORDER BY started_at ASC, id ASC
    `).all(sanitizeDate(fromDate), sanitizeDate(toDate));
  } else {
    const cutoff = shiftDateIso(nowPktDate(), -45);
    rows = db.prepare(`
      SELECT * FROM wholesale_work_sessions
      WHERE work_date >= ?
      ORDER BY started_at ASC, id ASC
    `).all(cutoff);
  }

  const byDate = {};
  for (const r of rows) {
    const e = enrichLiveSession(r, nowStr);
    const d = e.work_date;
    if (!byDate[d]) {
      byDate[d] = {
        work_date: d,
        sales_seconds: 0,
        daybook_seconds: 0,
        total_seconds: 0,
        paused_seconds: 0,
        sales_rounds: 0,
        daybook_rounds: 0,
        first_start: '',
        last_end: '',
        has_live: false,
        live_status: '',
        operators: [],
        sessions: []
      };
    }
    const bucket = byDate[d];
    if (e.session_type === 'sales') {
      bucket.sales_seconds += e.live_active_seconds;
      bucket.sales_rounds += 1;
    } else {
      bucket.daybook_seconds += e.live_active_seconds;
      bucket.daybook_rounds += 1;
    }
    bucket.total_seconds = bucket.sales_seconds + bucket.daybook_seconds;
    bucket.paused_seconds += e.live_paused_seconds;

    if (e.started_at && (!bucket.first_start || e.started_at < bucket.first_start)) {
      bucket.first_start = e.started_at;
    }
    const endCandidate = e.ended_at || e.last_activity_at || e.started_at;
    if (endCandidate && (!bucket.last_end || endCandidate > bucket.last_end)) {
      bucket.last_end = endCandidate;
    }
    if (e.status === 'active' || e.status === 'paused') {
      bucket.has_live = true;
      bucket.live_status = e.status === 'active' ? 'active' : (bucket.live_status || 'paused');
    }
    if (e.operator_username && !bucket.operators.includes(e.operator_username)) {
      bucket.operators.push(e.operator_username);
    }
    bucket.sessions.push({
      id: e.id,
      session_type: e.session_type,
      operator_username: e.operator_username,
      operator_role: e.operator_role,
      status: e.status,
      started_at: e.started_at,
      ended_at: e.ended_at,
      last_activity_at: e.last_activity_at,
      active_seconds: e.live_active_seconds,
      paused_seconds: e.live_paused_seconds,
      pause_count: Number(e.pause_count) || 0,
      items_recorded: Number(e.items_recorded) || 0,
      start_mode: e.start_mode,
      end_mode: e.end_mode
    });
  }

  return byDate;
}

function getTeamPerformanceDashboard({ days = 14, operator = '' } = {}) {
  const numDays = Math.min(60, Math.max(3, Number(days) || 14));
  const today = nowPktDate();
  const fromDate = shiftDateIso(today, -(numDays - 1));
  const nowStr = nowPktDateTime();
  const opFilter = String(operator || '').trim();

  reconcileStaleSessions();

  // Distinct operator list across recent history
  const opRows = db.prepare(`
    SELECT DISTINCT operator_username
    FROM wholesale_work_sessions
    WHERE operator_username != ''
    ORDER BY operator_username COLLATE NOCASE ASC
  `).all();
  const operators = opRows.map((r) => r.operator_username);

  // Live active/paused sessions across ALL dates (so Super Admin can monitor live team right now!)
  const liveRaw = db.prepare(`
    SELECT * FROM wholesale_work_sessions
    WHERE status IN ('active', 'paused')
      ${opFilter ? 'AND operator_username = ?' : ''}
    ORDER BY updated_at DESC
  `).all(...(opFilter ? [opFilter] : []));
  const liveSessions = liveRaw.map((r) => enrichLiveSession(r, nowStr));

  // Sessions within the date range
  const sessRows = db.prepare(`
    SELECT * FROM wholesale_work_sessions
    WHERE work_date >= ? AND work_date <= ?
      ${opFilter ? 'AND operator_username = ?' : ''}
    ORDER BY work_date DESC, started_at ASC, id ASC
  `).all(...(opFilter ? [fromDate, today, opFilter] : [fromDate, today]));

  // Actual Sale Book bills & Day Book entries count per date
  const billCounts = new Map();
  const billRows = db.prepare(`
    SELECT bill_date AS dt, COUNT(*) AS cnt
    FROM wholesale_bills
    WHERE bill_date >= ? AND bill_date <= ?
      AND bill_category IN ('sale', 'sale_return')
      AND COALESCE(is_void, 0) = 0
    GROUP BY bill_date
  `).all(fromDate, today);
  for (const b of billRows) billCounts.set(b.dt, Number(b.cnt) || 0);

  const dbCounts = new Map();
  const dbRows = db.prepare(`
    SELECT entry_date AS dt, COUNT(*) AS cnt
    FROM wholesale_daybook
    WHERE entry_date >= ? AND entry_date <= ?
    GROUP BY entry_date
  `).all(fromDate, today);
  for (const r of dbRows) dbCounts.set(r.dt, Number(r.cnt) || 0);

  // Build dense chronological array of the last numDays dates
  const dayMap = new Map();
  for (let i = 0; i < numDays; i++) {
    const dt = shiftDateIso(fromDate, i);
    dayMap.set(dt, {
      date: dt,
      sales_seconds: 0,
      daybook_seconds: 0,
      total_seconds: 0,
      paused_seconds: 0,
      pause_count: 0,
      bills_count: billCounts.get(dt) || 0,
      daybook_count: dbCounts.get(dt) || 0,
      sec_per_bill: 0,
      sec_per_daybook: 0,
      first_start: '',
      last_end: '',
      has_live: false,
      operators: [],
      rounds: []
    });
  }

  for (const r of sessRows) {
    const e = enrichLiveSession(r, nowStr);
    const day = dayMap.get(e.work_date);
    if (!day) continue;

    if (e.session_type === 'sales') day.sales_seconds += e.live_active_seconds;
    else day.daybook_seconds += e.live_active_seconds;
    day.total_seconds = day.sales_seconds + day.daybook_seconds;
    day.paused_seconds += e.live_paused_seconds;
    day.pause_count += Number(e.pause_count) || 0;

    if (e.started_at && (!day.first_start || e.started_at < day.first_start)) day.first_start = e.started_at;
    const endCand = e.ended_at || e.last_activity_at || e.started_at;
    if (endCand && (!day.last_end || endCand > day.last_end)) day.last_end = endCand;
    if (e.status === 'active' || e.status === 'paused') day.has_live = true;
    if (e.operator_username && !day.operators.includes(e.operator_username)) day.operators.push(e.operator_username);

    day.rounds.push({
      id: e.id,
      session_type: e.session_type,
      operator_username: e.operator_username,
      operator_role: e.operator_role,
      status: e.status,
      started_at: e.started_at,
      ended_at: e.ended_at,
      last_activity_at: e.last_activity_at,
      active_seconds: e.live_active_seconds,
      paused_seconds: e.live_paused_seconds,
      pause_count: Number(e.pause_count) || 0,
      items_recorded: Number(e.items_recorded) || 0,
      start_mode: e.start_mode,
      end_mode: e.end_mode
    });
  }

  const daily = Array.from(dayMap.values()).map((d) => ({
    ...d,
    sec_per_bill: d.bills_count > 0 && d.sales_seconds > 0 ? Math.round(d.sales_seconds / d.bills_count) : 0,
    sec_per_daybook: d.daybook_count > 0 && d.daybook_seconds > 0 ? Math.round(d.daybook_seconds / d.daybook_count) : 0
  }));

  const trackedDays = daily.filter((d) => d.total_seconds > 0 || d.rounds.length > 0);
  const sumSales = trackedDays.reduce((s, d) => s + d.sales_seconds, 0);
  const sumDaybook = trackedDays.reduce((s, d) => s + d.daybook_seconds, 0);
  const sumTotal = sumSales + sumDaybook;
  const sumPaused = trackedDays.reduce((s, d) => s + d.paused_seconds, 0);
  const sumBillsTracked = trackedDays.reduce((s, d) => s + (d.sales_seconds > 0 ? d.bills_count : 0), 0);
  const sumDbTracked = trackedDays.reduce((s, d) => s + (d.daybook_seconds > 0 ? d.daybook_count : 0), 0);

  return {
    range: { from_date: fromDate, to_date: today, days: numDays },
    operators,
    live_sessions: liveSessions,
    summary: {
      tracked_days_count: trackedDays.length,
      total_active_seconds: sumTotal,
      total_sales_seconds: sumSales,
      total_daybook_seconds: sumDaybook,
      total_paused_seconds: sumPaused,
      avg_daily_total_seconds: trackedDays.length > 0 ? Math.round(sumTotal / trackedDays.length) : 0,
      avg_sales_seconds: trackedDays.length > 0 ? Math.round(sumSales / trackedDays.length) : 0,
      avg_daybook_seconds: trackedDays.length > 0 ? Math.round(sumDaybook / trackedDays.length) : 0,
      avg_seconds_per_bill: sumBillsTracked > 0 ? Math.round(sumSales / sumBillsTracked) : 0,
      avg_seconds_per_daybook: sumDbTracked > 0 ? Math.round(sumDaybook / sumDbTracked) : 0,
      total_bills_tracked: sumBillsTracked,
      total_daybook_tracked: sumDbTracked
    },
    daily
  };
}

module.exports = {
  IDLE_AUTO_PAUSE_SECONDS,
  LONG_IDLE_AUTO_END_SECONDS,
  startOrResumeSession,
  recordAutoActivity,
  heartbeatSession,
  pauseSession,
  endSession,
  autoFinalizeDateSessions,
  getActiveSessions,
  getDateTimingMap,
  getTeamPerformanceDashboard
};
