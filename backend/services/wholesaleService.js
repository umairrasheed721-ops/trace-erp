/**
 * services/wholesaleService.js
 *
 * Core business logic & zero-drift SQLite ledger engine for Trace Wholesale.
 * Signed balance convention:
 *   + (Positive) = Receivable from party ("Lene Hain" / Debit)
 *   - (Negative) = Payable to party ("Dene Hain" / Credit)
 */

const fs = require('fs');
const path = require('path');
const { db, DB_DIR } = require('../db');
const driveSvc = require('./wholesaleDriveService');
const workSessionSvc = require('./wholesaleWorkSessionService');

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function todayPkt() {
  return new Date(Date.now() + 5 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function todayWeekdayPkt() {
  const pktNow = new Date(Date.now() + 5 * 60 * 60 * 1000);
  return WEEKDAYS[pktNow.getUTCDay()];
}

function sanitizeDate(d) {
  const s = String(d || '').trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : todayPkt();
}

function daysBetweenDates(earlierYmd, laterYmd) {
  if (!earlierYmd || !laterYmd) return 0;
  const d1 = new Date(`${String(earlierYmd).slice(0, 10)}T00:00:00Z`);
  const d2 = new Date(`${String(laterYmd).slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(d1.getTime()) || Number.isNaN(d2.getTime())) return 0;
  return Math.max(0, Math.round((d2.getTime() - d1.getTime()) / 86400000));
}

function fmtNum(n) {
  return Math.round(Number(n) || 0).toLocaleString('en-US');
}

function parsePhotoList(photoUrl, extraPhotosJson) {
  const out = [];
  const pushUnique = (u) => {
    const s = String(u || '').trim();
    if (s && !out.includes(s)) out.push(s);
  };
  pushUnique(photoUrl);
  if (Array.isArray(extraPhotosJson)) {
    for (const u of extraPhotosJson) pushUnique(u);
  } else if (typeof extraPhotosJson === 'string' && extraPhotosJson.trim()) {
    try {
      const parsed = JSON.parse(extraPhotosJson);
      if (Array.isArray(parsed)) {
        for (const u of parsed) pushUnique(u);
      }
    } catch (_) {}
  }
  return out;
}

function normalizePhotoArrayInput(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const item of list) {
    const s = String(item || '').trim();
    if (s && !out.includes(s)) out.push(s);
  }
  return out;
}

function formatReadableDate(ymd) {
  try {
    const [y, m, d] = ymd.split('-').map(Number);
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return `${String(d).padStart(2, '0')}-${months[(m || 1) - 1]}-${y}`;
  } catch (_) {
    return ymd;
  }
}

// ── Tamper-Proof Audit Logger ────────────────────────────────────────────────
function writeAuditLog({ entity_type, entity_id = null, action, summary, old_snapshot = null, new_snapshot = null, actor = '' }) {
  try {
    db.prepare(`
      INSERT INTO wholesale_audit_logs (entity_type, entity_id, action, summary, old_snapshot, new_snapshot, actor)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      String(entity_type || 'system'),
      entity_id ? Number(entity_id) : null,
      String(action || 'INFO'),
      String(summary || '').slice(0, 500),
      old_snapshot ? JSON.stringify(old_snapshot) : '',
      new_snapshot ? JSON.stringify(new_snapshot) : '',
      String(actor || 'System')
    );
  } catch (err) {
    console.error('[WholesaleAudit] Log failed:', err.message);
  }
}

function listAuditLogs(limit = 200) {
  const safeLimit = Math.min(500, Math.max(20, Number(limit) || 200));
  return db.prepare(`
    SELECT * FROM wholesale_audit_logs
    ORDER BY id DESC
    LIMIT ?
  `).all(safeLimit);
}

// ── Closed-Date Guard ────────────────────────────────────────────────────────
function getDayClosing(dateStr) {
  const d = sanitizeDate(dateStr);
  return db.prepare('SELECT * FROM wholesale_day_closings WHERE close_date = ?').get(d) || null;
}

function assertDateOpen(dateStr) {
  const d = sanitizeDate(dateStr);
  const closing = getDayClosing(d);
  if (closing && closing.status === 'closed') {
    throw new Error(`Date ${d} close ho chuki hai. Kisi bhi tabdeeli ke liye pehle Day Reopen karein.`);
  }
}

// ── Photo Upload Helper (Persistent Railway Volume: DB_DIR/uploads/wholesale) ─
function saveBase64Photo(imageBase64, prefix = 'ws') {
  if (!imageBase64 || typeof imageBase64 !== 'string') {
    throw new Error('Image data missing');
  }

  const match = imageBase64.match(/^data:(image\/(?:jpeg|jpg|png|webp));base64,(.+)$/i);
  if (!match) {
    throw new Error('Only JPEG, PNG, or WebP images are supported');
  }

  const mime = match[1].toLowerCase();
  const b64Data = match[2];
  const buffer = Buffer.from(b64Data, 'base64');

  if (buffer.length > 1.5 * 1024 * 1024) {
    throw new Error('Image size exceeds 1.5 MB limit. Please upload a compressed image.');
  }

  const ext = mime.includes('png') ? 'png' : mime.includes('webp') ? 'webp' : 'jpg';
  const safePrefix = String(prefix || 'ws').replace(/[^a-z0-9_-]/gi, '').slice(0, 20) || 'ws';
  const uploadDir = path.join(DB_DIR, 'uploads', 'wholesale');
  if (!fs.existsSync(uploadDir)) {
    fs.mkdirSync(uploadDir, { recursive: true });
  }

  const filename = `${safePrefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${ext}`;
  const fullPath = path.join(uploadDir, filename);
  fs.writeFileSync(fullPath, buffer);

  return `/uploads/wholesale/${filename}`;
}

async function savePhotoSmart(imageBase64, prefix = 'ws', { fileName = '', monthYmd = '' } = {}) {
  if (!imageBase64 || typeof imageBase64 !== 'string') {
    throw new Error('Image data missing');
  }
  const driveSettings = driveSvc.getDriveSettings(false);
  if (driveSettings.active) {
    const match = imageBase64.match(/^data:(image\/(?:jpeg|jpg|png|webp));base64,(.+)$/i);
    if (!match) throw new Error('Only JPEG, PNG, or WebP images are supported');
    const mime = match[1].toLowerCase();
    const buffer = Buffer.from(match[2], 'base64');
    if (buffer.length > 1.5 * 1024 * 1024) {
      throw new Error('Image size exceeds 1.5 MB limit. Please upload a compressed image.');
    }
    const ext = mime.includes('png') ? 'png' : mime.includes('webp') ? 'webp' : 'jpg';
    const safePrefix = String(prefix || 'ws').replace(/[^a-z0-9_-]/gi, '').slice(0, 24) || 'ws';
    const targetName = String(fileName || `${safePrefix}_${Date.now()}.${ext}`).trim();
    const uploaded = await driveSvc.uploadBufferToDrive({
      buffer,
      mimeType: mime,
      fileName: targetName,
      monthYmd
    });
    return uploaded.photoUrl;
  }
  return saveBase64Photo(imageBase64, prefix);
}

// ── Parties & Zero-Drift Khata Balance Queries ───────────────────────────────
function listParties({ type = 'all', search = '', includeInactive = false, upToDate = null } = {}) {
  const dateClauseBills = upToDate ? 'AND bill_date <= ?' : '';
  const dateClauseDaybook = upToDate ? 'AND entry_date <= ?' : '';

  const sql = `
    SELECT
      p.*,
      CASE
        WHEN p.opening_balance_type = 'payable' THEN -ABS(p.opening_balance)
        ELSE ABS(p.opening_balance)
      END AS signed_opening,
      COALESCE(b.bill_impact, 0) AS bill_impact,
      COALESCE(b.total_credit_sales, 0) AS total_credit_sales,
      COALESCE(b.total_credit_purchases, 0) AS total_credit_purchases,
      COALESCE(b.total_cash_bills, 0) AS total_cash_bills,
      COALESCE(b.cash_bills_count, 0) AS cash_bills_count,
      COALESCE(b.first_bill_date, '') AS first_bill_date,
      COALESCE(b.last_bill_date, '') AS last_bill_date,
      COALESCE(d.daybook_impact, 0) AS daybook_impact,
      COALESCE(d.total_received, 0) AS total_received,
      COALESCE(d.total_paid, 0) AS total_paid,
      COALESCE(d.total_discount_in, 0) AS total_discount_in,
      COALESCE(d.last_payment_date, '') AS last_payment_date
    FROM wholesale_parties p
    LEFT JOIN (
      SELECT
        party_id,
        SUM(
          CASE
            WHEN COALESCE(is_void, 0) = 1 OR COALESCE(is_hold, 0) = 1 THEN 0
            WHEN bill_category = 'sale' AND payment_terms = 'cash' THEN
              CASE
                WHEN (COALESCE(paid_cash, 0) + COALESCE(paid_online, 0)) > 0
                  THEN MAX(0, total_amount - MIN(total_amount, COALESCE(paid_cash, 0) + COALESCE(paid_online, 0)))
                WHEN COALESCE(return_amount, 0) > 0
                  THEN MAX(0, total_amount - MAX(0, total_amount - COALESCE(return_amount, 0)))
                ELSE 0
              END
            WHEN payment_terms != 'credit' THEN 0
            WHEN bill_category = 'sale' THEN total_amount
            WHEN bill_category = 'purchase' THEN -total_amount
            WHEN bill_category = 'sale_return' THEN -total_amount
            WHEN bill_category = 'purchase_return' THEN total_amount
            ELSE 0
          END
        ) AS bill_impact,
        SUM(CASE WHEN COALESCE(is_void, 0) = 0 AND COALESCE(is_hold, 0) = 0 AND payment_terms = 'credit' AND bill_category = 'sale' THEN total_amount ELSE 0 END) AS total_credit_sales,
        SUM(CASE WHEN COALESCE(is_void, 0) = 0 AND COALESCE(is_hold, 0) = 0 AND payment_terms = 'credit' AND bill_category = 'purchase' THEN total_amount ELSE 0 END) AS total_credit_purchases,
        SUM(CASE WHEN COALESCE(is_void, 0) = 0 AND COALESCE(is_hold, 0) = 0 AND payment_terms = 'cash' THEN total_amount ELSE 0 END) AS total_cash_bills,
        COUNT(CASE WHEN COALESCE(is_void, 0) = 0 AND COALESCE(is_hold, 0) = 0 AND payment_terms = 'cash' THEN 1 END) AS cash_bills_count,
        MIN(CASE WHEN COALESCE(is_void, 0) = 0 AND COALESCE(is_hold, 0) = 0 THEN bill_date END) AS first_bill_date,
        MAX(CASE WHEN COALESCE(is_void, 0) = 0 AND COALESCE(is_hold, 0) = 0 THEN bill_date END) AS last_bill_date
      FROM wholesale_bills
      WHERE party_id IS NOT NULL ${dateClauseBills}
      GROUP BY party_id
    ) b ON b.party_id = p.id
    LEFT JOIN (
      SELECT
        party_id,
        SUM(CASE WHEN direction = 'in' THEN -amount WHEN direction = 'out' THEN amount ELSE 0 END) AS daybook_impact,
        SUM(CASE WHEN direction = 'in' AND payment_mode != 'discount' THEN amount ELSE 0 END) AS total_received,
        SUM(CASE WHEN direction = 'out' AND payment_mode != 'discount' THEN amount ELSE 0 END) AS total_paid,
        SUM(CASE WHEN direction = 'in' AND payment_mode = 'discount' THEN amount ELSE 0 END) AS total_discount_in,
        MAX(CASE WHEN direction = 'in' AND payment_mode != 'discount' THEN entry_date END) AS last_payment_date
      FROM wholesale_daybook
      WHERE party_id IS NOT NULL ${dateClauseDaybook}
      GROUP BY party_id
    ) d ON d.party_id = p.id
    WHERE (${includeInactive ? '1=1' : 'p.is_active = 1'})
    ORDER BY p.name COLLATE NOCASE ASC
  `;

  const params = [];
  if (upToDate) {
    params.push(sanitizeDate(upToDate), sanitizeDate(upToDate));
  }

  const today = todayPkt();
  // Lightweight single-query map of learned AI bill/nickname aliases per party (zero N+1 queries)
  const aliasMap = new Map();
  try {
    const aliasRows = db.prepare('SELECT party_id, raw_text FROM wholesale_ai_aliases ORDER BY hit_count DESC, id DESC').all();
    for (const ar of aliasRows) {
      const pid = Number(ar.party_id);
      const txt = String(ar.raw_text || '').trim();
      if (!pid || !txt) continue;
      if (!aliasMap.has(pid)) aliasMap.set(pid, []);
      const list = aliasMap.get(pid);
      if (list.length < 12 && !list.includes(txt)) list.push(txt);
    }
  } catch (_) {}

  let rows = db.prepare(sql).all(...params).map((r) => {
    const netBalance = Math.round(((Number(r.signed_opening) || 0) + (Number(r.bill_impact) || 0) + (Number(r.daybook_impact) || 0)) * 100) / 100;
    const lastActivity = [r.last_bill_date, r.last_payment_date].filter(Boolean).sort().pop() || '';
    const refDateForAging = r.last_payment_date || r.first_bill_date || String(r.created_at || '').slice(0, 10) || today;
    const daysSincePayment = netBalance > 0.01 ? daysBetweenDates(refDateForAging, today) : 0;

    return {
      ...r,
      aliases: aliasMap.get(Number(r.id)) || [],
      net_balance: netBalance,
      balance_status: netBalance > 0.01 ? 'receivable' : netBalance < -0.01 ? 'payable' : 'settled',
      abs_balance: Math.abs(netBalance),
      last_activity_date: lastActivity,
      days_since_payment: daysSincePayment,
      over_credit_limit: Number(r.credit_limit) > 0 && netBalance > Number(r.credit_limit),
      reminded_today: Boolean(r.last_reminded_at && String(r.last_reminded_at).slice(0, 10) === today)
    };
  });

  if (type && type !== 'all') {
    if (type === 'customer') {
      rows = rows.filter((r) => r.party_type === 'customer' || r.party_type === 'both');
    } else if (type === 'cash_customer') {
      rows = rows.filter((r) => r.party_type === 'cash_customer');
    } else if (type === 'vendor') {
      rows = rows.filter((r) => r.party_type === 'vendor' || r.party_type === 'both');
    } else if (type === 'receivable') {
      rows = rows.filter((r) => r.net_balance > 0.01);
    } else if (type === 'payable') {
      rows = rows.filter((r) => r.net_balance < -0.01);
    }
  }

  if (search && String(search).trim()) {
    const normSearch = (v) =>
      String(v || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/['’`]/g, '')
        .replace(/&/g, ' ')
        .replace(/[-_—–./(),+:;|\\[\]{}]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    const phonKey = (w) => {
      if (!w || /[^\x00-\x7F]/.test(w)) return w;
      let s = w
        .replace(/ph/g, 'f').replace(/kh/g, 'k').replace(/gh/g, 'g')
        .replace(/q/g, 'k').replace(/c(?!h)/g, 'k').replace(/v/g, 'w')
        .replace(/ee|ei|iy/g, 'i').replace(/oo|ou|uu/g, 'u').replace(/aa/g, 'a')
        .replace(/y/g, 'i').replace(/(.)\1+/g, '$1');
      if (s.length >= 5 && s.endsWith('e')) s = s.slice(0, -1);
      return s;
    };
    const cityExp = {
      lhr: ['lahore'], lahore: ['lhr'],
      isb: ['islamabad'], isl: ['islamabad'], islamabad: ['isb', 'isl'],
      rwp: ['rawalpindi', 'pindi'], pindi: ['rawalpindi', 'rwp'], rawalpindi: ['rwp', 'pindi'],
      fsd: ['faisalabad'], faisalabad: ['fsd'],
      grw: ['gujranwala'], gujranwala: ['grw'],
      sgi: ['sargodha'], sgd: ['sargodha'], sargodha: ['sgi', 'sgd'],
      khi: ['karachi'], karachi: ['khi'],
      mlt: ['multan'], multan: ['mlt'],
      psh: ['peshawar'], peshawar: ['psh'],
      skt: ['sialkot', 'shahkot'], sialkot: ['skt'], shahkot: ['skt'],
      bwp: ['bahawalpur'], bahawalpur: ['bwp'],
      hyd: ['hyderabad'], hyderabad: ['hyd'],
      ajk: ['kashmir'], kashmir: ['ajk'],
      okr: ['okara'], gjr: ['gojra'], jwl: ['jaranwala'], lqp: ['liaqatpur'],
      atd: ['abbottabad'], swl: ['sahiwal'], ksr: ['kasur'], gjt: ['gujrat']
    };
    const normQ = normSearch(search);
    const tokens = normQ.split(' ').filter(Boolean);
    const qDigits = String(search).replace(/[^\d]/g, '');
    rows = rows.filter((r) => {
      const aliasStr = Array.isArray(r.aliases) ? r.aliases.join(' ') : '';
      const hay = normSearch([r.name, r.city, r.phone, r.assigned_manager_name, r.secondary_manager_name, aliasStr].filter(Boolean).join(' '));
      const hayCompact = hay.replace(/\s+/g, '');
      const hayPhons = hay.split(' ').filter(Boolean).map(phonKey);
      if (tokens.length > 0 && tokens.every((t) => {
        if (hay.includes(t) || (t.length >= 3 && hayCompact.includes(t))) return true;
        const exp = cityExp[t];
        if (exp && exp.some((c) => hay.includes(c))) return true;
        const pk = phonKey(t);
        if (pk.length >= 3 && hayPhons.some((hp) => hp.startsWith(pk))) return true;
        return false;
      })) return true;
      if (qDigits.length >= 4) {
        const pDigits = String(r.phone || '').replace(/[^\d]/g, '');
        if (pDigits.includes(qDigits) || (qDigits.startsWith('03') && pDigits.includes(`92${qDigits.slice(1)}`))) return true;
      }
      return false;
    });
  }

  return rows;
}

function validatePartyInitialBalance(payload) {
  if (payload.party_type === 'cash_customer') {
    const bal = Math.max(0, Number(payload.opening_balance) || 0);
    return { openingBalance: Math.round(bal * 100) / 100, openingType: 'receivable' };
  }
  const rawBal = payload.opening_balance;
  if (rawBal === undefined || rawBal === null || String(rawBal).trim() === '') {
    throw new Error('Credit party ka Initial Balance (Purana Khata) درج karna zaroori hai');
  }
  const openingBalance = Number(rawBal);
  if (!Number.isFinite(openingBalance) || openingBalance < 0) {
    throw new Error('Initial Balance valid number (0 ya us se zyada) hona chahiye');
  }
  if (openingBalance > 0 && !['receivable', 'payable'].includes(payload.opening_balance_type)) {
    throw new Error('Initial Balance ke sath "Lene Hain" ya "Dene Hain" select karna zaroori hai');
  }
  if (openingBalance === 0 && !payload.confirm_zero_balance && !['receivable', 'payable'].includes(payload.opening_balance_type)) {
    throw new Error('Zero (Rs. 0) Initial Balance ke liye Naya Khata confirm karna zaroori hai');
  }
  const openingType = payload.opening_balance_type === 'payable' ? 'payable' : 'receivable';
  return { openingBalance: Math.round(openingBalance * 100) / 100, openingType };
}

function createParty(payload, actor = '') {
  const name = String(payload.name || '').trim();
  if (!name) throw new Error('Party name zaroori hai');

  const partyType = ['customer', 'cash_customer', 'vendor', 'both'].includes(payload.party_type)
    ? payload.party_type
    : 'customer';
  const { openingBalance, openingType } = validatePartyInitialBalance({ ...payload, party_type: partyType });
  const vasooliDay = String(payload.vasooli_day || '').trim();
  const creditLimit = Math.max(0, Number(payload.credit_limit) || 0);
  const managerName = String(payload.assigned_manager_name || '').trim();
  const managerPhone = String(payload.assigned_manager_phone || '').trim();
  let secondaryManagerName = String(payload.secondary_manager_name || '').trim();
  let secondaryManagerPhone = String(payload.secondary_manager_phone || '').trim();
  if (secondaryManagerName && managerName && secondaryManagerName.toLowerCase() === managerName.toLowerCase()) {
    secondaryManagerName = '';
    secondaryManagerPhone = '';
  }

  const res = db.prepare(`
    INSERT INTO wholesale_parties (
      name, phone, city, party_type, opening_balance, opening_balance_type,
      initial_balance_confirmed, vasooli_day, credit_limit, assigned_manager_name, assigned_manager_phone,
      secondary_manager_name, secondary_manager_phone, notes, created_by
    )
    VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    name,
    String(payload.phone || '').trim(),
    String(payload.city || '').trim(),
    partyType,
    openingBalance,
    openingType,
    vasooliDay,
    creditLimit,
    managerName,
    managerPhone,
    secondaryManagerName,
    secondaryManagerPhone,
    String(payload.notes || '').trim(),
    actor
  );

  const createdId = Number(res.lastInsertRowid);
  if (managerName) {
    try { upsertSavedManager({ name: managerName, phone: managerPhone }, actor); } catch (_) {}
  }
  if (secondaryManagerName) {
    try { upsertSavedManager({ name: secondaryManagerName, phone: secondaryManagerPhone }, actor); } catch (_) {}
  }
  if (payload.ai_raw_name) {
    learnAiPartyAlias(payload.ai_raw_name, createdId);
  }
  return listParties({ includeInactive: true }).find((p) => p.id === createdId);
}

function updateParty(id, payload, actor = '') {
  const partyId = Number(id);
  const existing = db.prepare('SELECT * FROM wholesale_parties WHERE id = ?').get(partyId);
  if (!existing) throw new Error('Party nahi mili');

  const name = String(payload.name ?? existing.name).trim();
  if (!name) throw new Error('Party name zaroori hai');

  const partyType = ['customer', 'cash_customer', 'vendor', 'both'].includes(payload.party_type)
    ? payload.party_type
    : existing.party_type;

  let openingBalance = existing.opening_balance;
  let openingType = existing.opening_balance_type;
  if (payload.opening_balance !== undefined || payload.opening_balance_type !== undefined) {
    const validated = validatePartyInitialBalance({
      party_type: partyType,
      opening_balance: payload.opening_balance !== undefined ? payload.opening_balance : existing.opening_balance,
      opening_balance_type: payload.opening_balance_type || existing.opening_balance_type,
      confirm_zero_balance: payload.confirm_zero_balance ?? true
    });
    openingBalance = validated.openingBalance;
    openingType = validated.openingType;
  }

  const vasooliDay = payload.vasooli_day !== undefined ? String(payload.vasooli_day || '').trim() : (existing.vasooli_day || '');
  const creditLimit = payload.credit_limit !== undefined ? Math.max(0, Number(payload.credit_limit) || 0) : (existing.credit_limit || 0);
  const managerName = payload.assigned_manager_name !== undefined ? String(payload.assigned_manager_name || '').trim() : (existing.assigned_manager_name || '');
  const managerPhone = payload.assigned_manager_phone !== undefined ? String(payload.assigned_manager_phone || '').trim() : (existing.assigned_manager_phone || '');
  let secondaryManagerName = payload.secondary_manager_name !== undefined ? String(payload.secondary_manager_name || '').trim() : (existing.secondary_manager_name || '');
  let secondaryManagerPhone = payload.secondary_manager_phone !== undefined ? String(payload.secondary_manager_phone || '').trim() : (existing.secondary_manager_phone || '');
  if (secondaryManagerName && managerName && secondaryManagerName.toLowerCase() === managerName.toLowerCase()) {
    secondaryManagerName = '';
    secondaryManagerPhone = '';
  }
  const isActive = payload.is_active !== undefined ? (payload.is_active ? 1 : 0) : existing.is_active;

  db.prepare(`
    UPDATE wholesale_parties
    SET name = ?, phone = ?, city = ?, party_type = ?, opening_balance = ?, opening_balance_type = ?,
        initial_balance_confirmed = 1, vasooli_day = ?, credit_limit = ?,
        assigned_manager_name = ?, assigned_manager_phone = ?,
        secondary_manager_name = ?, secondary_manager_phone = ?,
        notes = ?, is_active = ?,
        updated_at = datetime('now', '+5 hours')
    WHERE id = ?
  `).run(
    name,
    String(payload.phone ?? existing.phone).trim(),
    String(payload.city ?? existing.city).trim(),
    partyType,
    openingBalance,
    openingType,
    vasooliDay,
    creditLimit,
    managerName,
    managerPhone,
    secondaryManagerName,
    secondaryManagerPhone,
    String(payload.notes ?? existing.notes).trim(),
    isActive,
    partyId
  );

  if (managerName) {
    try { upsertSavedManager({ name: managerName, phone: managerPhone }, actor); } catch (_) {}
  }
  if (secondaryManagerName) {
    try { upsertSavedManager({ name: secondaryManagerName, phone: secondaryManagerPhone }, actor); } catch (_) {}
  }

  const newPhone = String(payload.phone ?? existing.phone).trim();
  const newCity = String(payload.city ?? existing.city).trim();
  const profileChanged =
    Number(existing.opening_balance) !== Number(openingBalance) ||
    existing.opening_balance_type !== openingType ||
    existing.name !== name ||
    (existing.phone || '') !== newPhone ||
    (existing.city || '') !== newCity ||
    existing.party_type !== partyType ||
    (existing.vasooli_day || '') !== vasooliDay ||
    Number(existing.credit_limit || 0) !== Number(creditLimit || 0);

  if (profileChanged) {
    writeAuditLog({
      entity_type: 'party',
      entity_id: partyId,
      action: 'UPDATE',
      summary: `Party "${name}" updated (${partyType}${newPhone ? `, ${newPhone}` : ''}, Initial Bal: Rs. ${fmtNum(existing.opening_balance)} ${existing.opening_balance_type} → Rs. ${fmtNum(openingBalance)} ${openingType})`,
      old_snapshot: existing,
      new_snapshot: { name, phone: newPhone, city: newCity, party_type: partyType, openingBalance, openingType, vasooliDay, creditLimit },
      actor
    });
  }

  return listParties({ includeInactive: true }).find((p) => p.id === partyId);
}

function markPartyReminded(id, actor = '') {
  const partyId = Number(id);
  const existing = db.prepare('SELECT id, name FROM wholesale_parties WHERE id = ?').get(partyId);
  if (!existing) throw new Error('Party nahi mili');
  db.prepare(`
    UPDATE wholesale_parties
    SET last_reminded_at = datetime('now', '+5 hours'), last_reminded_by = ?
    WHERE id = ?
  `).run(actor, partyId);
  return { id: partyId, reminded_today: true, last_reminded_by: actor };
}

function deleteParty(id, actor = '') {
  const partyId = Number(id);
  const existing = db.prepare('SELECT * FROM wholesale_parties WHERE id = ?').get(partyId);
  const billCount = db.prepare('SELECT COUNT(*) AS cnt FROM wholesale_bills WHERE party_id = ?').get(partyId)?.cnt || 0;
  const daybookCount = db.prepare('SELECT COUNT(*) AS cnt FROM wholesale_daybook WHERE party_id = ?').get(partyId)?.cnt || 0;

  if (Number(billCount) > 0 || Number(daybookCount) > 0) {
    db.prepare("UPDATE wholesale_parties SET is_active = 0, updated_at = datetime('now', '+5 hours') WHERE id = ?").run(partyId);
    writeAuditLog({
      entity_type: 'party',
      entity_id: partyId,
      action: 'ARCHIVE',
      summary: `Party "${existing?.name || partyId}" archived`,
      old_snapshot: existing,
      actor
    });
    return { archived: true, deleted: false };
  }

  db.prepare('DELETE FROM wholesale_parties WHERE id = ?').run(partyId);
  writeAuditLog({
    entity_type: 'party',
    entity_id: partyId,
    action: 'DELETE',
    summary: `Party "${existing?.name || partyId}" deleted`,
    old_snapshot: existing,
    actor
  });
  return { archived: false, deleted: true };
}

function getPartyLedger(partyId, { from = '', to = '' } = {}) {
  const id = Number(partyId);
  const party = listParties({ includeInactive: true }).find((p) => p.id === id);
  if (!party) throw new Error('Party nahi mili');

  const allBills = db.prepare(`
    SELECT
      id, bill_date AS tx_date, created_at,
      'bill' AS source, bill_category, payment_terms,
      bill_number AS ref_no, total_amount AS amount,
      COALESCE(return_amount, 0) AS return_amount,
      COALESCE(paid_cash, 0) AS paid_cash,
      COALESCE(paid_online, 0) AS paid_online,
      COALESCE(paid_online_ref, '') AS paid_online_ref,
      COALESCE(is_void, 0) AS is_void,
      notes AS description, photo_url, extra_photos, is_verified, created_by
    FROM wholesale_bills
    WHERE party_id = ? AND COALESCE(is_hold, 0) = 0
    ORDER BY bill_date ASC, id ASC
  `).all(id);

  const allPayments = db.prepare(`
    SELECT
      id, entry_date AS tx_date, created_at,
      'daybook' AS source, direction, payment_mode, entry_type,
      reference_no AS ref_no, amount,
      description, photo_url, extra_photos, cross_pair_id, is_verified, created_by
    FROM wholesale_daybook
    WHERE party_id = ?
    ORDER BY entry_date ASC, id ASC
  `).all(id);

  // Batch lookup counterpart names for any cross-paired Day Book entries on this party's ledger
  const crossPairIds = Array.from(new Set(allPayments.map((p) => Number(p.cross_pair_id || 0)).filter((n) => n > 0)));
  const crossCounterpartMap = new Map();
  if (crossPairIds.length > 0) {
    const ph = crossPairIds.map(() => '?').join(',');
    const pairRows = db.prepare(`
      SELECT
        cp.id AS pair_id,
        cp.in_entry_id,
        cp.out_entry_id,
        COALESCE(pi.name, wi.description, wi.reference_no, 'Cash Bill') AS in_label,
        COALESCE(po.name, wo.description, wo.reference_no, 'Vendor') AS out_label
      FROM wholesale_cross_slip_pairs cp
      LEFT JOIN wholesale_daybook wi ON wi.id = cp.in_entry_id
      LEFT JOIN wholesale_parties pi ON pi.id = wi.party_id
      LEFT JOIN wholesale_daybook wo ON wo.id = cp.out_entry_id
      LEFT JOIN wholesale_parties po ON po.id = wo.party_id
      WHERE cp.id IN (${ph})
    `).all(...crossPairIds);
    for (const pr of pairRows) {
      crossCounterpartMap.set(Number(pr.pair_id), pr);
    }
  }

  const combined = [];

  for (const b of allBills) {
    let debit = 0;
    let credit = 0;
    let impact = 0;
    let label = 'Sales Bill';
    const isVoid = Number(b.is_void) === 1;

    if (isVoid) {
      label = `${b.bill_category === 'purchase' ? 'Vendor Bill' : 'Sales Bill'} (🚫 VOID)`;
    } else if (b.bill_category === 'sale') {
      debit = Number(b.amount) || 0;
      if (b.payment_terms === 'cash') {
        const pCash = Math.max(0, Number(b.paid_cash) || 0);
        const pOnline = Math.max(0, Number(b.paid_online) || 0);
        const pTotal = pCash + pOnline;
        const retAmt = Math.max(0, Number(b.return_amount) || 0);
        credit = pTotal > 0 ? Math.min(debit, pTotal) : Math.max(0, debit - retAmt);
        const modeTag = pCash > 0 && pOnline > 0
          ? `Cash + Online${b.paid_online_ref ? ` ${b.paid_online_ref}` : ''}`
          : pOnline > 0
            ? `Online${b.paid_online_ref ? ` ${b.paid_online_ref}` : ''}`
            : 'Cash';
        label = `Sales Bill (${modeTag})`;
      } else {
        label = 'Sales Bill (Credit)';
        credit = 0;
      }
      impact = debit - credit;
    } else if (b.bill_category === 'purchase') {
      label = b.payment_terms === 'cash' ? 'Vendor Bill (Cash)' : 'Vendor Bill (Credit)';
      credit = Number(b.amount) || 0;
      debit = b.payment_terms === 'cash' ? credit : 0;
      impact = debit - credit;
    } else if (b.bill_category === 'sale_return') {
      label = 'Sales Return';
      credit = Number(b.amount) || 0;
      impact = -credit;
    } else if (b.bill_category === 'purchase_return') {
      label = 'Purchase Return';
      debit = Number(b.amount) || 0;
      impact = debit;
    }

    const billPhotos = parsePhotoList(b.photo_url, b.extra_photos);
    combined.push({
      uid: `bill-${b.id}`,
      id: b.id,
      source: 'bill',
      tx_date: b.tx_date,
      created_at: b.created_at,
      type_label: label,
      payment_badge: isVoid ? 'void' : b.payment_terms,
      ref_no: b.ref_no,
      description: b.description || '',
      debit,
      credit,
      impact,
      is_void: isVoid ? 1 : 0,
      photo_url: billPhotos[0] || '',
      all_photos: billPhotos,
      is_verified: b.is_verified,
      created_by: b.created_by
    });
  }

  for (const p of allPayments) {
    const amt = Number(p.amount) || 0;
    const isIn = p.direction === 'in';
    const debit = isIn ? 0 : amt;
    const credit = isIn ? amt : 0;
    const impact = debit - credit;
    const payPhotos = parsePhotoList(p.photo_url, p.extra_photos);
    const pairInfo = p.cross_pair_id ? crossCounterpartMap.get(Number(p.cross_pair_id)) : null;
    const counterpartName = pairInfo
      ? (isIn ? String(pairInfo.out_label || '').trim() : String(pairInfo.in_label || '').trim())
      : '';

    let typeLabel = '';
    if (p.payment_mode === 'discount') {
      typeLabel = isIn ? '🏷️ Discount / Kassar Allowed' : '🏷️ Supplier Discount Received';
    } else if (p.cross_pair_id) {
      typeLabel = isIn ? '🔁 Cross Online IN' : '🔁 Cross Online OUT';
    } else {
      const modeLabel = p.payment_mode === 'online' ? 'Online' : p.payment_mode === 'cross' ? 'Cross' : 'Cash';
      typeLabel = isIn ? `Payment IN (${modeLabel})` : `Payment OUT (${modeLabel})`;
    }

    combined.push({
      uid: `daybook-${p.id}`,
      id: p.id,
      source: 'daybook',
      tx_date: p.tx_date,
      created_at: p.created_at,
      type_label: typeLabel,
      payment_badge: p.cross_pair_id ? 'cross' : p.payment_mode,
      cross_pair_id: p.cross_pair_id || null,
      cross_counterpart_name: counterpartName,
      ref_no: p.ref_no || '',
      description: p.description || '',
      debit,
      credit,
      impact,
      photo_url: payPhotos[0] || '',
      all_photos: payPhotos,
      is_verified: p.is_verified,
      created_by: p.created_by
    });
  }

  combined.sort((a, b) => {
    if (a.tx_date !== b.tx_date) return a.tx_date.localeCompare(b.tx_date);
    return (a.created_at || '').localeCompare(b.created_at || '');
  });

  let running = Number(party.signed_opening) || 0;
  let broughtForward = running;
  const visibleRows = [];

  for (const row of combined) {
    if (from && row.tx_date < from) {
      running = Math.round((running + row.impact) * 100) / 100;
      broughtForward = running;
      continue;
    }
    if (to && row.tx_date > to) {
      continue;
    }
    running = Math.round((running + row.impact) * 100) / 100;
    visibleRows.push({
      ...row,
      running_balance: running,
      running_status: running > 0.01 ? 'receivable' : running < -0.01 ? 'payable' : 'settled'
    });
  }

  const periodDebit = visibleRows.reduce((acc, r) => acc + r.debit, 0);
  const periodCredit = visibleRows.reduce((acc, r) => acc + r.credit, 0);

  return {
    party,
    brought_forward: broughtForward,
    closing_balance: running,
    period_debit: periodDebit,
    period_credit: periodCredit,
    entries: visibleRows
  };
}

// ── Bill Book Sequence Gap & Duplicate Detector ──────────────────────────────
function analyzeBillSequence(dateStr) {
  const d = sanitizeDate(dateStr);
  const saleBills = db.prepare(`
    SELECT id, bill_number, COALESCE(is_void, 0) AS is_void
    FROM wholesale_bills
    WHERE bill_date = ?
      AND (bill_category IN ('sale', 'sale_return') OR (bill_category = 'purchase_return' AND COALESCE(from_sale_book, 0) = 1))
    ORDER BY id ASC
  `).all(d);

  const seenCounts = new Map();
  const seriesGroups = new Map(); // prefix -> { padLen, nums: Set }
  let voidCount = 0;

  for (const b of saleBills) {
    if (Number(b.is_void) === 1) voidCount += 1;
    const raw = String(b.bill_number || '').trim();
    if (!raw) continue;
    const keyUpper = raw.toUpperCase();
    seenCounts.set(keyUpper, (seenCounts.get(keyUpper) || 0) + 1);

    const m = raw.match(/^([A-Za-z-]*?)(\d+)$/);
    if (m) {
      const prefix = m[1].toUpperCase();
      const numStr = m[2];
      const num = parseInt(numStr, 10);
      if (Number.isFinite(num)) {
        if (!seriesGroups.has(prefix)) {
          seriesGroups.set(prefix, { padLen: numStr.length, nums: new Set() });
        }
        seriesGroups.get(prefix).nums.add(num);
      }
    }
  }

  const duplicates = [];
  for (const [billNo, count] of seenCounts.entries()) {
    if (count > 1) duplicates.push(billNo);
  }

  // Also check if any of today's bill numbers already appeared on an EARLIER date
  const crossDateDuplicates = [];
  if (seenCounts.size > 0) {
    const checkStmt = db.prepare(`
      SELECT bill_date FROM wholesale_bills
      WHERE UPPER(bill_number) = ? AND bill_date != ?
        AND (bill_category IN ('sale', 'sale_return') OR (bill_category = 'purchase_return' AND COALESCE(from_sale_book, 0) = 1))
      LIMIT 1
    `);
    for (const billNo of seenCounts.keys()) {
      const prev = checkStmt.get(billNo, d);
      if (prev) {
        crossDateDuplicates.push({ bill_number: billNo, other_date: prev.bill_date });
      }
    }
  }

  const missingNumbers = [];
  const seriesRanges = [];
  const largeJumps = [];

  for (const [prefix, group] of seriesGroups.entries()) {
    const sorted = Array.from(group.nums).sort((a, b) => a - b);
    if (sorted.length < 2) {
      if (sorted.length === 1) {
        const fmtSingle = `${prefix}${String(sorted[0]).padStart(group.padLen, '0')}`;
        seriesRanges.push({ prefix, min: fmtSingle, max: fmtSingle, count: 1 });
      }
      continue;
    }
    const minN = sorted[0];
    const maxN = sorted[sorted.length - 1];
    const fmt = (n) => `${prefix}${String(n).padStart(group.padLen, '0')}`;
    seriesRanges.push({ prefix, min: fmt(minN), max: fmt(maxN), count: sorted.length });

    const span = maxN - minN;
    if (span > 250) {
      largeJumps.push(`${fmt(minN)} → ${fmt(maxN)}`);
      continue;
    }
    for (let n = minN + 1; n < maxN; n++) {
      if (!group.nums.has(n) && missingNumbers.length < 100) {
        missingNumbers.push(fmt(n));
      }
    }
  }

  return {
    date: d,
    total_sale_bills: saleBills.length,
    void_count: voidCount,
    series_ranges: seriesRanges,
    missing_numbers: missingNumbers,
    duplicates,
    cross_date_duplicates: crossDateDuplicates,
    large_jumps: largeJumps,
    has_issues: missingNumbers.length > 0 || duplicates.length > 0 || crossDateDuplicates.length > 0
  };
}

// ── Sales & Vendor Purchase Bills ────────────────────────────────────────────
function parseExtraPhotos(raw) {
  if (Array.isArray(raw)) return raw.map((u) => String(u || '').trim()).filter(Boolean);
  if (!raw || typeof raw !== 'string') return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map((u) => String(u || '').trim()).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function buildAllPhotos(primaryUrl, extraPhotos) {
  const seen = new Set();
  const out = [];
  for (const u of [primaryUrl, ...parseExtraPhotos(extraPhotos)]) {
    const s = String(u || '').trim();
    if (s && !seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  }
  return out;
}

function organizeAllBillDrivePhotos(bill, billDate, billNumber) {
  const photos = buildAllPhotos(bill?.photo_url, bill?.extra_photos);
  photos.forEach((url, idx) => {
    if (driveSvc.extractDriveFileId(url)) {
      const suffix = photos.length > 1 ? ` (P${idx + 1})` : '';
      driveSvc.organizeBillDriveFile(url, {
        billNumber: `${billNumber}${suffix}`,
        billDate,
        partyName: bill?.party_name || ''
      }).catch(() => {});
    }
  });
}

function saveBillLineItems(billId, rawItems) {
  if (!Array.isArray(rawItems)) return [];
  db.prepare('DELETE FROM wholesale_bill_items WHERE bill_id = ?').run(Number(billId));
  const insert = db.prepare(`
    INSERT INTO wholesale_bill_items (bill_id, line_no, page_no, label, qty, rate, expected_amount, written_amount)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const saved = [];
  for (let i = 0; i < rawItems.length; i++) {
    const it = rawItems[i] || {};
    const label = String(it.label || `Line ${i + 1}`).trim();
    const pageNo = Math.max(1, Math.floor(Number(it.page_no) || 1));
    const qtyVal = Number(it.qty);
    const rateVal = Number(it.rate);
    const qty = Number.isFinite(qtyVal) && qtyVal > 0 ? Math.round(qtyVal * 100) / 100 : null;
    const rate = Number.isFinite(rateVal) && rateVal > 0 ? Math.round(rateVal * 100) / 100 : null;
    const written = Math.round((Number(it.written_amount) || 0) * 100) / 100;
    const expected = qty && rate ? Math.round(qty * rate * 100) / 100 : (Math.round((Number(it.expected_amount) || written) * 100) / 100);
    if (!label && !qty && !rate && written <= 0 && expected <= 0) continue;
    insert.run(Number(billId), saved.length + 1, pageNo, label || `Line ${saved.length + 1}`, qty, rate, expected, written);
    saved.push({ line_no: saved.length + 1, page_no: pageNo, label: label || `Line ${saved.length + 1}`, qty, rate, expected_amount: expected, written_amount: written });
  }
  return saved;
}

function attachLineItemsToBills(bills) {
  if (!Array.isArray(bills) || bills.length === 0) return bills || [];
  const ids = bills.map((b) => Number(b.id)).filter((id) => id > 0);
  if (ids.length === 0) {
    return bills.map((b) => {
      const extra = parseExtraPhotos(b.extra_photos);
      return { ...b, extra_photos: extra, all_photos: buildAllPhotos(b.photo_url, extra), line_items: [] };
    });
  }

  const placeholders = ids.map(() => '?').join(',');
  const itemRows = db.prepare(`
    SELECT id, bill_id, line_no, COALESCE(page_no, 1) AS page_no, label, qty, rate, expected_amount, written_amount
    FROM wholesale_bill_items
    WHERE bill_id IN (${placeholders})
    ORDER BY bill_id ASC, line_no ASC, id ASC
  `).all(...ids);

  const byBill = new Map();
  for (const r of itemRows) {
    if (!byBill.has(r.bill_id)) byBill.set(r.bill_id, []);
    byBill.get(r.bill_id).push(r);
  }

  // Batch-enrich linked -RET returns and linked Day Book IN payments so Edit view restores exact posted working
  const distinctDates = Array.from(new Set(bills.map((b) => String(b.bill_date || '').trim()).filter(Boolean)));
  const linkedRetMap = new Map(); // UPPER(baseBillNo) -> amount
  const linkedPayMap = new Map(); // `${date}|${cleanBillNo}` -> { cash, online, ref }

  if (distinctDates.length > 0 && distinctDates.length <= 120) {
    const datePh = distinctDates.map(() => '?').join(',');
    try {
      const retRows = db.prepare(`
        SELECT bill_number, total_amount
        FROM wholesale_bills
        WHERE bill_category = 'sale_return'
          AND COALESCE(is_void, 0) = 0
          AND bill_number LIKE '%-RET'
          AND bill_date IN (${datePh})
      `).all(...distinctDates);
      for (const rr of retRows) {
        const base = String(rr.bill_number || '').replace(/-RET$/i, '').trim().toUpperCase();
        if (base) linkedRetMap.set(base, (linkedRetMap.get(base) || 0) + (Number(rr.total_amount) || 0));
      }

      const dbRows = db.prepare(`
        SELECT entry_date, party_id, payment_mode, amount, reference_no, description
        FROM wholesale_daybook
        WHERE direction = 'in'
          AND payment_mode IN ('cash', 'online')
          AND entry_date IN (${datePh})
        ORDER BY id ASC
      `).all(...distinctDates);
      for (const dr of dbRows) {
        const bNo = extractBillNoFromDayBookText(dr.description, dr.reference_no, Boolean(dr.party_id));
        if (!bNo) continue;
        const key = `${dr.entry_date}|${bNo}`;
        if (!linkedPayMap.has(key)) linkedPayMap.set(key, { cash: 0, online: 0, ref: '' });
        const acc = linkedPayMap.get(key);
        const amt = Number(dr.amount) || 0;
        if (dr.payment_mode === 'online') {
          acc.online = Math.round((acc.online + amt) * 100) / 100;
          const rStr = String(dr.reference_no || '').trim();
          if (rStr && !/^Bill\s*#/i.test(rStr) && !acc.ref) acc.ref = rStr;
        } else {
          acc.cash = Math.round((acc.cash + amt) * 100) / 100;
        }
      }
    } catch (_) {
      // Non-fatal enrichment fallback
    }
  }

  return bills.map((b) => {
    const extra = parseExtraPhotos(b.extra_photos);
    const items = byBill.get(b.id) || [];
    const cleanNo = String(b.bill_number || '').trim();
    const linkedRet = linkedRetMap.get(cleanNo.toUpperCase()) || 0;
    const linkedPay = linkedPayMap.get(`${b.bill_date}|${cleanNo}`) || { cash: 0, online: 0, ref: '' };

    const linesSum = Math.round(items.reduce((sum, l) => {
      const q = Number(l.qty);
      const r = Number(l.rate);
      const hasQR = Number.isFinite(q) && Number.isFinite(r) && q > 0 && r > 0;
      const lineVal = hasQR ? Math.round(q * r * 100) / 100 : (Number(l.written_amount) || Number(l.expected_amount) || 0);
      return sum + lineVal;
    }, 0) * 100) / 100;

    const savedTotal = Number(b.total_amount) || 0;
    let effDiscount = Number(b.discount_amount) || 0;
    let effExtra = Number(b.extra_charges) || 0;
    const effReturn = Number(b.return_amount) > 0 ? Number(b.return_amount) : linkedRet;
    const effPaidCash = Number(b.paid_cash) > 0 ? Number(b.paid_cash) : linkedPay.cash;
    const effPaidOnline = Number(b.paid_online) > 0 ? Number(b.paid_online) : linkedPay.online;
    const effPaidOnlineRef = String(b.paid_online_ref || '').trim() || linkedPay.ref;

    // For legacy bills saved before Migration #19 where discount/extra column stayed 0 while line_items sum differs from saved total:
    if (
      b.bill_category === 'sale' &&
      Number(b.is_void || 0) === 0 &&
      Number(b.is_hold || 0) === 0 &&
      items.length > 0 &&
      savedTotal > 0 &&
      effDiscount === 0 &&
      effExtra === 0 &&
      effReturn === 0
    ) {
      const diff = Math.round((linesSum - savedTotal) * 100) / 100;
      if (diff > 1) {
        effDiscount = diff;
      } else if (diff < -1) {
        effExtra = Math.abs(diff);
      }
    }

    return {
      ...b,
      extra_photos: extra,
      all_photos: buildAllPhotos(b.photo_url, extra),
      line_items: items,
      saved_lines_sum: linesSum,
      effective_discount_amount: effDiscount,
      effective_extra_charges: effExtra,
      effective_return_amount: effReturn,
      effective_paid_cash: effPaidCash,
      effective_paid_online: effPaidOnline,
      effective_paid_online_ref: effPaidOnlineRef
    };
  });
}

function syncPartyPhoneIfProvided(party, customerPhone, allowOverwrite = false, actor = '') {
  const clean = String(customerPhone || '').trim();
  if (!party || !clean) return;
  const current = String(party.phone || '').trim();
  if (!current || (allowOverwrite && current !== clean)) {
    db.prepare(`
      UPDATE wholesale_parties
      SET phone = ?, updated_at = datetime('now', '+5 hours')
      WHERE id = ?
    `).run(clean, party.id);
    if (current && current !== clean) {
      writeAuditLog({
        entity_type: 'party',
        entity_id: party.id,
        action: 'UPDATE',
        summary: `Party "${party.name}" phone updated from bill (${current} → ${clean})`,
        old_snapshot: { phone: current },
        new_snapshot: { phone: clean },
        actor
      });
    }
  }
}

function listBills({ date = '', from = '', to = '', category = 'all', payment_terms = 'all', party_id = '', search = '' } = {}) {
  const clauses = ['1=1'];
  const params = [];

  if (date) {
    clauses.push('b.bill_date = ?');
    params.push(sanitizeDate(date));
  } else {
    if (from) {
      clauses.push('b.bill_date >= ?');
      params.push(sanitizeDate(from));
    }
    if (to) {
      clauses.push('b.bill_date <= ?');
      params.push(sanitizeDate(to));
    }
  }

  if (category && category !== 'all') {
    if (category === 'sale_all') {
      clauses.push("b.bill_category IN ('sale', 'sale_return')");
    } else if (category === 'purchase_all') {
      clauses.push("b.bill_category IN ('purchase', 'purchase_return')");
    } else {
      clauses.push('b.bill_category = ?');
      params.push(category);
    }
  }

  if (payment_terms && payment_terms !== 'all') {
    if (payment_terms === 'void') {
      clauses.push('COALESCE(b.is_void, 0) = 1');
    } else {
      clauses.push('b.payment_terms = ? AND COALESCE(b.is_void, 0) = 0');
      params.push(payment_terms);
    }
  }

  if (party_id) {
    clauses.push('b.party_id = ?');
    params.push(Number(party_id));
  }

  if (search && String(search).trim()) {
    const tokens = String(search).trim().split(/\s+/).filter(Boolean);
    for (const tok of tokens) {
      const q = `%${tok}%`;
      clauses.push(`(
        b.bill_number LIKE ?
        OR COALESCE(p.name, b.party_snapshot_name, '') LIKE ?
        OR COALESCE(p.city, '') LIKE ?
        OR COALESCE(b.notes, '') LIKE ?
        OR COALESCE(b.customer_phone, p.phone, '') LIKE ?
        OR EXISTS (SELECT 1 FROM wholesale_bill_items bi WHERE bi.bill_id = b.id AND bi.label LIKE ?)
      )`);
      params.push(q, q, q, q, q, q);
    }
  }

  const rows = db.prepare(`
    SELECT
      b.*,
      COALESCE(p.name, b.party_snapshot_name, CASE WHEN COALESCE(b.is_void, 0) = 1 THEN 'Cancelled / Void Bill' ELSE 'Walk-in Cash' END) AS party_name,
      COALESCE(p.city, '') AS party_city,
      COALESCE(NULLIF(b.customer_phone, ''), p.phone, '') AS party_phone
    FROM wholesale_bills b
    LEFT JOIN wholesale_parties p ON p.id = b.party_id
    WHERE ${clauses.join(' AND ')}
    ORDER BY b.bill_date DESC, b.id DESC
    LIMIT 1000
  `).all(...params);

  return attachLineItemsToBills(rows);
}

// Hard Party-Type vs Bill-Category Safety Lock:
// Pure Vendors can NEVER receive Sale / Sales Return bills; Pure Customers can NEVER receive Purchase / Vendor Return bills.
function assertPartyTypeMatchesBillCategory(party, category) {
  if (!party) return;
  const pt = String(party.party_type || '').toLowerCase();
  if ((category === 'sale' || category === 'sale_return') && pt === 'vendor') {
    throw new Error(`🚫 Safety Lock: "${party.name}" aik pure Vendor hai — Vendor ke ledger par Sale / Sales Return bill nahi lag sakta! Vendor ko Maal Wapsi bhejne ke liye "📦 Vendor Return" button use karein.`);
  }
  if ((category === 'purchase' || category === 'purchase_return') && (pt === 'customer' || pt === 'cash_customer')) {
    throw new Error(`🚫 Safety Lock: "${party.name}" aik Customer hai — Customer ke ledger par Purchase / Vendor Return bill nahi lag sakta!`);
  }
}

function createBill(payload, actor = '') {
  const billDate = sanitizeDate(payload.bill_date);
  assertDateOpen(billDate);

  const billNumber = String(payload.bill_number || '').trim();
  if (!billNumber) throw new Error('Bill number zaroori hai');

  const isVoid = payload.is_void ? 1 : 0;
  const isHold = !isVoid && payload.is_hold ? 1 : 0;
  let category = ['sale', 'purchase', 'sale_return', 'purchase_return'].includes(payload.bill_category)
    ? payload.bill_category
    : 'sale';
  const fromSaleBook = category === 'purchase_return' && payload.from_sale_book ? 1 : 0;

  // Hard-block duplicate shop Bill Book serial # across all dates (Sale, Sales Return, or Sale-Book Vendor Return) so khata kabhi double na ho
  if (category === 'sale' || category === 'sale_return' || (category === 'purchase_return' && fromSaleBook === 1)) {
    const dup = db.prepare(`
      SELECT id, bill_date, bill_category, COALESCE(is_void, 0) AS is_void, COALESCE(is_hold, 0) AS is_hold
      FROM wholesale_bills
      WHERE (bill_category IN ('sale', 'sale_return') OR (bill_category = 'purchase_return' AND COALESCE(from_sale_book, 0) = 1))
        AND UPPER(TRIM(bill_number)) = UPPER(?)
      LIMIT 1
    `).get(billNumber);
    if (dup) {
      const catLabel = dup.bill_category === 'purchase_return'
        ? 'Vendor Return (Sale Book)'
        : dup.bill_category === 'sale_return'
          ? 'Sales Return'
          : 'Sale Bill';
      const tag = Number(dup.is_void) === 1 ? 'VOID' : Number(dup.is_hold) === 1 ? 'HOLD' : 'Saved';
      throw new Error(`Duplicate Block: ${catLabel} #${billNumber} pehle se ${dup.bill_date} par (${tag}) maujood hai — dobara save nahi ho sakta!`);
    }
  }
  const requestedTerms = isVoid
    ? 'cash'
    : (category === 'purchase_return' ? 'credit' : (payload.payment_terms === 'cash' ? 'cash' : 'credit'));
  let amount = isVoid ? 0 : Math.max(0, Number(payload.total_amount) || 0);
  let returnAmount = (isVoid || category === 'purchase_return') ? 0 : Math.max(0, Number(payload.return_amount) || 0);
  let paidCash = Math.max(0, Number(payload.paid_cash) || 0);
  let paidOnline = Math.max(0, Number(payload.paid_online) || 0);

  // Auto-promote Pure Maal Wapsi (Sale = 0, Return > 0) to standalone sale_return so it never fails or sticks on Hold
  if (!isVoid && !isHold && category === 'sale' && amount <= 0 && returnAmount > 0) {
    category = 'sale_return';
    amount = returnAmount;
    returnAmount = 0;
  }

  if (!isVoid && !isHold && (!Number.isFinite(amount) || amount <= 0)) {
    throw new Error('Bill amount 0 se bari honi chahiye');
  }

  const partyId = payload.party_id ? Number(payload.party_id) : null;
  if (!isVoid && !isHold && category === 'purchase_return' && !partyId) {
    throw new Error('Vendor Return ke liye Vendor select karna zaroori hai');
  }
  if (!isVoid && !isHold && requestedTerms === 'credit' && !partyId) {
    throw new Error('Credit bill ke liye Party select karna zaroori hai');
  }

  // Single-Source-of-Truth Separation:
  // - Cash Bills stay 'cash': any Cash/Online payment entered on the Cash Bill hits that Party's Ledger directly (NO auto Day Book entry!).
  // - Credit Bills stay 'credit': ONLY the Sale Bill (+Lene) & linked Return (-Jama) hit Ledger; Credit party payments come strictly from Day Book!
  const paymentTerms = requestedTerms;
  if (paymentTerms === 'credit') {
    paidCash = 0;
    paidOnline = 0;
  }

  const customerPhone = String(payload.customer_phone ?? payload.phone ?? '').trim();
  let matchedParty = null;
  let partySnapshot = String(payload.party_snapshot_name || '').trim();
  if (partyId) {
    matchedParty = db.prepare('SELECT id, name, phone, party_type, COALESCE(initial_balance_confirmed, 1) AS initial_balance_confirmed FROM wholesale_parties WHERE id = ?').get(partyId);
    if (!matchedParty) throw new Error('Selected Party nahi mili');
    if (!isVoid) {
      assertPartyTypeMatchesBillCategory(matchedParty, category);
    }
    if (!isVoid && paymentTerms === 'credit' && !Number(matchedParty.initial_balance_confirmed)) {
      throw new Error(`Credit bill save karne se pehle "${matchedParty.name}" ka Initial Balance confirm karna zaroori hai`);
    }
    partySnapshot = matchedParty.name;
    syncPartyPhoneIfProvided(matchedParty, customerPhone, Boolean(payload.update_party_phone), actor);
    if (!isVoid && payload.ai_raw_name && !(category === 'purchase_return' && fromSaleBook === 1)) {
      learnAiPartyAlias(payload.ai_raw_name, partyId);
    }
  } else if (isVoid && !partySnapshot) {
    partySnapshot = 'Cancelled / Void Bill';
  }

  const extraCharges = isVoid ? 0 : Math.max(0, Number(payload.extra_charges) || 0);
  const discountAmount = isVoid ? 0 : Math.max(0, Number(payload.discount_amount) || 0);
  const paidOnlineRef = paymentTerms === 'cash' ? String(payload.paid_online_ref || '').trim() : '';
  const extraPhotosJson = JSON.stringify(parseExtraPhotos(payload.extra_photos));
  const res = db.prepare(`
    INSERT INTO wholesale_bills (
      bill_date, bill_number, bill_category, payment_terms, party_id,
      party_snapshot_name, customer_phone, total_amount, extra_charges, discount_amount, return_amount,
      paid_cash, paid_online, paid_online_ref, is_void, is_hold, from_sale_book, photo_url, extra_photos, notes, created_by
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    billDate,
    billNumber,
    category,
    paymentTerms,
    partyId,
    partySnapshot,
    customerPhone,
    Math.round(amount * 100) / 100,
    Math.round(extraCharges * 100) / 100,
    Math.round(discountAmount * 100) / 100,
    Math.round(returnAmount * 100) / 100,
    Math.round(paidCash * 100) / 100,
    Math.round(paidOnline * 100) / 100,
    paidOnlineRef,
    isVoid,
    isHold,
    fromSaleBook,
    String(payload.photo_url || '').trim(),
    extraPhotosJson,
    String(payload.notes || (isVoid ? 'Cancelled in physical bill book' : isHold ? 'Hold / Pending Finalization' : '')).trim(),
    actor
  );

  const newId = Number(res.lastInsertRowid);
  if (Array.isArray(payload.line_items) && payload.line_items.length > 0) {
    saveBillLineItems(newId, payload.line_items);
  }

  // ↩️ Linked Maal Wapsi / Sale Return: post as sale_return in Party Ledger so RB reflects return
  if (!isVoid && !isHold && partyId && category === 'sale' && returnAmount > 0) {
    const retBillNo = `${billNumber}-RET`;
    const dupRet = db.prepare(`SELECT id FROM wholesale_bills WHERE bill_category = 'sale_return' AND UPPER(TRIM(bill_number)) = UPPER(?) LIMIT 1`).get(retBillNo);
    if (!dupRet) {
      db.prepare(`
        INSERT INTO wholesale_bills (
          bill_date, bill_number, bill_category, payment_terms, party_id,
          party_snapshot_name, customer_phone, total_amount, is_void, is_hold, photo_url, extra_photos, notes, created_by
        )
        VALUES (?, ?, 'sale_return', 'credit', ?, ?, ?, ?, 0, 0, ?, ?, ?, ?)
      `).run(
        billDate,
        retBillNo,
        partyId,
        partySnapshot,
        customerPhone,
        Math.round(returnAmount * 100) / 100,
        String(payload.photo_url || '').trim(),
        extraPhotosJson,
        `Maal Wapsi / R-B (Bill #${billNumber})`,
        actor
      );
    }
  }

  // Clean up any legacy auto-posted Day Book rows ONLY if bill is voided (Bills NEVER auto-insert into Day Book!)
  syncBillPaymentsWithDayBook({
    billDate,
    billNumber,
    partyId,
    paymentTerms,
    category,
    isVoid,
    isHold,
    paidCash,
    paidOnline,
    onlineRef: paidOnlineRef
  }, actor);
  if (isVoid) {
    writeAuditLog({
      entity_type: 'bill',
      entity_id: newId,
      action: 'VOID',
      summary: `Bill #${billNumber} (${billDate}) recorded as VOID / Cancelled`,
      new_snapshot: { bill_date: billDate, bill_number: billNumber, is_void: 1 },
      actor
    });
  }

  const created = db.prepare(`
    SELECT b.*,
      COALESCE(p.name, b.party_snapshot_name, 'Walk-in Cash') AS party_name,
      COALESCE(p.city, '') AS party_city,
      COALESCE(NULLIF(b.customer_phone, ''), p.phone, '') AS party_phone
    FROM wholesale_bills b
    LEFT JOIN wholesale_parties p ON p.id = b.party_id
    WHERE b.id = ?
  `).get(newId);
  organizeAllBillDrivePhotos(created, billDate, billNumber);
  return attachLineItemsToBills([created])[0];
}

function updateBill(id, payload, actor = '') {
  const billId = Number(id);
  const existing = db.prepare('SELECT * FROM wholesale_bills WHERE id = ?').get(billId);
  if (!existing) throw new Error('Bill nahi mila');

  assertDateOpen(existing.bill_date);
  const billDate = payload.bill_date ? sanitizeDate(payload.bill_date) : existing.bill_date;
  assertDateOpen(billDate);

  const billNumber = String(payload.bill_number ?? existing.bill_number).trim();
  if (!billNumber) throw new Error('Bill number zaroori hai');

  const isVoid = payload.is_void !== undefined ? (payload.is_void ? 1 : 0) : Number(existing.is_void || 0);
  const isHold = isVoid ? 0 : (payload.is_hold !== undefined ? (payload.is_hold ? 1 : 0) : Number(existing.is_hold || 0));
  let category = ['sale', 'purchase', 'sale_return', 'purchase_return'].includes(payload.bill_category)
    ? payload.bill_category
    : existing.bill_category;
  const fromSaleBook = category === 'purchase_return'
    ? (payload.from_sale_book !== undefined ? (payload.from_sale_book ? 1 : 0) : Number(existing.from_sale_book || 0))
    : 0;
  const requestedTerms = category === 'purchase_return'
    ? 'credit'
    : payload.payment_terms
      ? (payload.payment_terms === 'cash' ? 'cash' : 'credit')
      : existing.payment_terms;

  let amount = isVoid
    ? 0
    : (payload.total_amount !== undefined ? Math.max(0, Number(payload.total_amount) || 0) : Number(existing.total_amount));
  let returnAmount = (isVoid || category === 'purchase_return') ? 0 : (payload.return_amount !== undefined ? Math.max(0, Number(payload.return_amount) || 0) : Number(existing.return_amount || 0));
  let paidCash = payload.paid_cash !== undefined ? Math.max(0, Number(payload.paid_cash) || 0) : Number(existing.paid_cash || 0);
  let paidOnline = payload.paid_online !== undefined ? Math.max(0, Number(payload.paid_online) || 0) : Number(existing.paid_online || 0);

  // Auto-promote Pure Maal Wapsi (Sale = 0, Return > 0) to standalone sale_return when finalized/active
  if (!isVoid && !isHold && category === 'sale' && amount <= 0 && returnAmount > 0) {
    category = 'sale_return';
    amount = returnAmount;
    returnAmount = 0;
  }

  if (!isVoid && !isHold && (!Number.isFinite(amount) || amount <= 0)) {
    throw new Error('Valid amount enter karein');
  }

  const partyId = payload.party_id !== undefined
    ? (payload.party_id ? Number(payload.party_id) : null)
    : existing.party_id;

  if (!isVoid && !isHold && category === 'purchase_return' && !partyId) {
    throw new Error('Vendor Return ke liye Vendor select karna zaroori hai');
  }
  if (!isVoid && !isHold && requestedTerms === 'credit' && !partyId) {
    throw new Error('Credit bill ke liye Party select karna zaroori hai');
  }

  // Single-Source-of-Truth Separation: keep requested Cash/Credit terms; Credit party payments come strictly from Day Book
  const paymentTerms = requestedTerms;
  if (paymentTerms === 'credit') {
    paidCash = 0;
    paidOnline = 0;
  }

  const customerPhone = (payload.customer_phone !== undefined || payload.phone !== undefined)
    ? String(payload.customer_phone ?? payload.phone ?? '').trim()
    : String(existing.customer_phone || '').trim();

  let partySnapshot = String(payload.party_snapshot_name ?? existing.party_snapshot_name).trim();
  if (partyId) {
    const party = db.prepare('SELECT id, name, phone, party_type FROM wholesale_parties WHERE id = ?').get(partyId);
    if (!party) throw new Error('Selected Party nahi mili');
    if (!isVoid) {
      assertPartyTypeMatchesBillCategory(party, category);
    }
    partySnapshot = party.name;
    syncPartyPhoneIfProvided(party, customerPhone, Boolean(payload.update_party_phone), actor);
  }

  const extraCharges = isVoid ? 0 : (payload.extra_charges !== undefined ? Math.max(0, Number(payload.extra_charges) || 0) : Number(existing.extra_charges || 0));
  const discountAmount = isVoid ? 0 : (payload.discount_amount !== undefined ? Math.max(0, Number(payload.discount_amount) || 0) : Number(existing.discount_amount || 0));
  const paidOnlineRef = paymentTerms === 'cash'
    ? (payload.paid_online_ref !== undefined ? String(payload.paid_online_ref || '').trim() : String(existing.paid_online_ref || ''))
    : '';
  const nextExtraPhotosJson = payload.extra_photos !== undefined
    ? JSON.stringify(parseExtraPhotos(payload.extra_photos))
    : (existing.extra_photos || '[]');
  db.prepare(`
    UPDATE wholesale_bills
    SET bill_date = ?, bill_number = ?, bill_category = ?, payment_terms = ?,
        party_id = ?, party_snapshot_name = ?, customer_phone = ?, total_amount = ?,
        extra_charges = ?, discount_amount = ?, return_amount = ?, paid_cash = ?, paid_online = ?, paid_online_ref = ?,
        is_void = ?, is_hold = ?, from_sale_book = ?, photo_url = ?, extra_photos = ?,
        notes = ?, updated_at = datetime('now', '+5 hours')
    WHERE id = ?
  `).run(
    billDate,
    billNumber,
    category,
    paymentTerms,
    partyId,
    partySnapshot,
    customerPhone,
    Math.round(amount * 100) / 100,
    Math.round(extraCharges * 100) / 100,
    Math.round(discountAmount * 100) / 100,
    Math.round(returnAmount * 100) / 100,
    Math.round(paidCash * 100) / 100,
    Math.round(paidOnline * 100) / 100,
    paidOnlineRef,
    isVoid,
    isHold,
    fromSaleBook,
    String(payload.photo_url ?? existing.photo_url).trim(),
    nextExtraPhotosJson,
    String(payload.notes ?? existing.notes).trim(),
    billId
  );

  if (Array.isArray(payload.line_items)) {
    saveBillLineItems(billId, payload.line_items);
  }

  // ↩️ Upsert linked Maal Wapsi / Sale Return if return_amount > 0; clean stale linked -RET row if converted to standalone sale_return
  if (category === 'sale_return' || isVoid || isHold || returnAmount <= 0) {
    const staleRetNo = `${billNumber}-RET`;
    db.prepare(`DELETE FROM wholesale_bills WHERE bill_category = 'sale_return' AND UPPER(TRIM(bill_number)) = UPPER(?)`).run(staleRetNo);
  }
  if (!isVoid && !isHold && partyId && category === 'sale' && returnAmount > 0) {
    const retBillNo = `${billNumber}-RET`;
    const existingRet = db.prepare(`SELECT id FROM wholesale_bills WHERE bill_category = 'sale_return' AND UPPER(TRIM(bill_number)) = UPPER(?) LIMIT 1`).get(retBillNo);
    if (existingRet) {
      db.prepare(`
        UPDATE wholesale_bills
        SET bill_date = ?, party_id = ?, party_snapshot_name = ?, total_amount = ?, updated_at = datetime('now', '+5 hours')
        WHERE id = ?
      `).run(billDate, partyId, partySnapshot, Math.round(returnAmount * 100) / 100, existingRet.id);
    } else {
      db.prepare(`
        INSERT INTO wholesale_bills (
          bill_date, bill_number, bill_category, payment_terms, party_id,
          party_snapshot_name, customer_phone, total_amount, is_void, is_hold, photo_url, extra_photos, notes, created_by
        )
        VALUES (?, ?, 'sale_return', 'credit', ?, ?, ?, ?, 0, 0, ?, ?, ?, ?)
      `).run(
        billDate,
        retBillNo,
        partyId,
        partySnapshot,
        customerPhone,
        Math.round(returnAmount * 100) / 100,
        String(payload.photo_url ?? existing.photo_url).trim(),
        nextExtraPhotosJson,
        `Maal Wapsi / R-B (Bill #${billNumber})`,
        actor
      );
    }
  }

  // 💵 Sync Split Cash / Online Paid into Day Book IN (merges existing register/auto rows, zero duplicates)
  syncBillPaymentsWithDayBook({
    billDate,
    billNumber,
    partyId,
    paymentTerms,
    category,
    isVoid,
    isHold,
    paidCash,
    paidOnline,
    onlineRef: String(payload.paid_online_ref ?? existing.paid_online_ref ?? '').trim()
  }, actor);

  const updated = db.prepare(`
    SELECT b.*,
      COALESCE(p.name, b.party_snapshot_name, 'Walk-in Cash') AS party_name,
      COALESCE(p.city, '') AS party_city,
      COALESCE(NULLIF(b.customer_phone, ''), p.phone, '') AS party_phone
    FROM wholesale_bills b
    LEFT JOIN wholesale_parties p ON p.id = b.party_id
    WHERE b.id = ?
  `).get(billId);

  writeAuditLog({
    entity_type: 'bill',
    entity_id: billId,
    action: 'UPDATE',
    summary: `Bill #${existing.bill_number} edited (Rs. ${fmtNum(existing.total_amount)} ${existing.payment_terms} → Rs. ${fmtNum(updated.total_amount)} ${updated.payment_terms})`,
    old_snapshot: existing,
    new_snapshot: updated,
    actor
  });

  return attachLineItemsToBills([updated])[0];
}

function toggleBillVoid(id, actor = '') {
  const billId = Number(id);
  const existing = db.prepare('SELECT * FROM wholesale_bills WHERE id = ?').get(billId);
  if (!existing) throw new Error('Bill nahi mila');
  assertDateOpen(existing.bill_date);

  const nextVoid = Number(existing.is_void) ? 0 : 1;
  if (nextVoid === 0 && Number(existing.total_amount) <= 0) {
    throw new Error('Zero amount wale void bill ko restore karne ke liye Edit karke amount likhein');
  }

  db.prepare(`
    UPDATE wholesale_bills
    SET is_void = ?, updated_at = datetime('now', '+5 hours')
    WHERE id = ?
  `).run(nextVoid, billId);

  writeAuditLog({
    entity_type: 'bill',
    entity_id: billId,
    action: nextVoid ? 'VOID' : 'UNVOID',
    summary: `Bill #${existing.bill_number} (${existing.bill_date}, Rs. ${fmtNum(existing.total_amount)}) marked as ${nextVoid ? 'VOID / Cancelled' : 'ACTIVE'}`,
    old_snapshot: existing,
    new_snapshot: { ...existing, is_void: nextVoid },
    actor
  });

  return { id: billId, is_void: nextVoid };
}

function toggleBillVerify(id, actor = '') {
  const billId = Number(id);
  const existing = db.prepare('SELECT id, bill_number, bill_category, is_verified FROM wholesale_bills WHERE id = ?').get(billId);
  if (!existing) throw new Error('Bill nahi mila');
  if (!['sale', 'sale_return'].includes(existing.bill_category)) {
    throw new Error('Verification sirf Sale Book bills ke liye hai');
  }
  const nextVal = existing.is_verified ? 0 : 1;
  const verifier = nextVal ? actor : '';
  db.prepare(`
    UPDATE wholesale_bills
    SET is_verified = ?, verified_by = ?, updated_at = datetime('now', '+5 hours')
    WHERE id = ?
  `).run(nextVal, verifier, billId);

  // Also sync verification status onto linked #<bill_number>-RET return row so it never stays stuck Pending
  if (existing.bill_category === 'sale' && existing.bill_number) {
    const retNo = `${String(existing.bill_number).trim()}-RET`;
    db.prepare(`
      UPDATE wholesale_bills
      SET is_verified = ?, verified_by = ?, updated_at = datetime('now', '+5 hours')
      WHERE bill_category = 'sale_return' AND UPPER(TRIM(bill_number)) = UPPER(?)
    `).run(nextVal, verifier, retNo);
  }
  return { id: billId, is_verified: nextVal };
}

function extractBillNoFromDayBookText(description, refNo, hasPartyId = false) {
  const combined = `${String(description || '')} ${String(refNo || '')}`;
  const explicit = combined.match(/\bBill\s*#?\s*(\d{3,6})\b/i);
  if (explicit) return explicit[1];
  if (!hasPartyId) {
    const bare = String(description || '').match(/(?:^|[\s—-])(\d{4,6})(?:$|[\s—-])/);
    if (bare) return bare[1];
  }
  return '';
}

// Bills NEVER auto-insert into Day Book (strict separation: Credit payments enter strictly via Day Book; Cash bill payments settle directly on Cash Bill Ledger).
// Only cleans up legacy auto-posted "Bill #N — ... Paid" rows if a bill is marked VOID.
function syncBillPaymentsWithDayBook({
  billDate,
  billNumber,
  isVoid
}) {
  const cleanNo = String(billNumber || '').trim();
  if (!cleanNo || !billDate) return;
  if (isVoid) {
    db.prepare(`
      DELETE FROM wholesale_daybook
      WHERE entry_date = ? AND direction = 'in' AND description LIKE ?
    `).run(billDate, `Bill #${cleanNo} — %Paid%`);
  }
}

function deleteBill(id, actor = '') {
  const billId = Number(id);
  const existing = db.prepare('SELECT * FROM wholesale_bills WHERE id = ?').get(billId);
  if (!existing) throw new Error('Bill nahi mila');
  assertDateOpen(existing.bill_date);
  db.prepare('DELETE FROM wholesale_bills WHERE id = ?').run(billId);
  if (existing.bill_category === 'sale' && existing.bill_number) {
    const cleanNo = String(existing.bill_number).trim();
    db.prepare(`DELETE FROM wholesale_daybook WHERE entry_date = ? AND direction = 'in' AND description LIKE ?`).run(existing.bill_date, `Bill #${cleanNo} — %Paid%`);
    db.prepare(`DELETE FROM wholesale_bills WHERE bill_category = 'sale_return' AND UPPER(TRIM(bill_number)) = UPPER(?)`).run(`${cleanNo}-RET`);
  }

  writeAuditLog({
    entity_type: 'bill',
    entity_id: billId,
    action: 'DELETE',
    summary: `Bill #${existing.bill_number} (${existing.bill_date}, Rs. ${fmtNum(existing.total_amount)} ${existing.payment_terms}) deleted`,
    old_snapshot: existing,
    actor
  });

  return { deleted: true, id: billId };
}

// ── Day Book (In / Out Cash, Online & Kassar/Discount) & Register Sheets ─────
function getDayBook(dateStr) {
  const d = sanitizeDate(dateStr);
  const rawEntries = db.prepare(`
    SELECT
      w.*,
      COALESCE(p.name, '') AS party_name,
      COALESCE(p.city, '') AS party_city
    FROM wholesale_daybook w
    LEFT JOIN wholesale_parties p ON p.id = w.party_id
    WHERE w.entry_date = ?
    ORDER BY CASE WHEN COALESCE(w.seq_no, 0) > 0 THEN w.seq_no ELSE w.id END ASC, w.id ASC
  `).all(d);

  // Batch lookup cross-slip pair metadata for this date (zero N+1 queries)
  const datePairs = db.prepare(`
    SELECT
      cp.id, cp.in_entry_id, cp.out_entry_id, cp.slip_photos,
      COALESCE(cp.slip_missing, 0) AS slip_missing,
      COALESCE(cp.slip_missing_reason, '') AS slip_missing_reason,
      COALESCE(pi.name, wi.description, wi.reference_no, 'Cash Bill') AS in_label,
      COALESCE(po.name, wo.description, wo.reference_no, 'Vendor') AS out_label
    FROM wholesale_cross_slip_pairs cp
    LEFT JOIN wholesale_daybook wi ON wi.id = cp.in_entry_id
    LEFT JOIN wholesale_parties pi ON pi.id = wi.party_id
    LEFT JOIN wholesale_daybook wo ON wo.id = cp.out_entry_id
    LEFT JOIN wholesale_parties po ON po.id = wo.party_id
    WHERE cp.entry_date = ?
  `).all(d);
  const pairById = new Map(datePairs.map((pr) => [Number(pr.id), pr]));

  const entries = rawEntries.map((e) => {
    const allPhotos = parsePhotoList(e.photo_url, e.extra_photos);
    const pair = e.cross_pair_id ? pairById.get(Number(e.cross_pair_id)) : null;
    const counterpartName = pair
      ? (e.direction === 'in' ? String(pair.out_label || '').trim() : String(pair.in_label || '').trim())
      : '';
    const pairSlipCount = pair ? parsePhotoList('', pair.slip_photos).length : allPhotos.length;
    return {
      ...e,
      photo_url: allPhotos[0] || '',
      all_photos: allPhotos,
      cross_counterpart_name: counterpartName,
      cross_slip_count: pairSlipCount,
      cross_slip_missing: Boolean(pair && Number(pair.slip_missing) === 1 && pairSlipCount === 0),
      cross_slip_missing_reason: pair?.slip_missing_reason || ''
    };
  });

  const sheets = db.prepare(`
    SELECT * FROM wholesale_daybook_sheets
    WHERE sheet_date = ?
    ORDER BY id ASC
  `).all(d);

  let cashIn = 0;
  let onlineIn = 0;
  let discountIn = 0;
  let crossIn = 0;
  let cashOut = 0;
  let onlineOut = 0;
  let discountOut = 0;
  let crossOut = 0;
  let inCount = 0;
  let outCount = 0;
  let crossCount = 0;

  for (const e of entries) {
    const amt = Number(e.amount) || 0;
    if (e.direction === 'in') {
      inCount += 1;
      if (e.payment_mode === 'online') onlineIn += amt;
      else if (e.payment_mode === 'discount') discountIn += amt;
      else if (e.payment_mode === 'cross') { crossIn += amt; crossCount += 1; }
      else cashIn += amt;
    } else {
      outCount += 1;
      if (e.payment_mode === 'online') onlineOut += amt;
      else if (e.payment_mode === 'discount') discountOut += amt;
      else if (e.payment_mode === 'cross') crossOut += amt;
      else cashOut += amt;
    }
  }

  const prevCashRow = db.prepare(`
    SELECT COALESCE(SUM(CASE WHEN direction = 'in' THEN amount ELSE -amount END), 0) AS bal
    FROM wholesale_daybook
    WHERE entry_date < ? AND payment_mode = 'cash'
  `).get(d);
  const openingCash = Math.round((Number(prevCashRow?.bal) || 0) * 100) / 100;
  const closingCash = Math.round((openingCash + cashIn - cashOut) * 100) / 100;

  return {
    date: d,
    closing: getDayClosing(d),
    cross_slips_summary: getCrossSlipCheckSummary(d),
    sheets,
    entries,
    totals: {
      cash_in: cashIn,
      online_in: onlineIn,
      discount_in: discountIn,
      cross_in: crossIn,
      total_in: cashIn + onlineIn,
      cash_out: cashOut,
      online_out: onlineOut,
      discount_out: discountOut,
      cross_out: crossOut,
      total_out: cashOut + onlineOut,
      net_daybook_cash: cashIn - cashOut,
      opening_cash: openingCash,
      closing_cash: closingCash,
      in_count: inCount,
      out_count: outCount,
      cross_count: crossCount
    }
  };
}

function createDayBookEntry(payload, actor = '') {
  const entryDate = sanitizeDate(payload.entry_date);
  assertDateOpen(entryDate);

  const direction = payload.direction === 'out' ? 'out' : 'in';
  const paymentMode = ['cash', 'online', 'discount', 'cross'].includes(payload.payment_mode) ? payload.payment_mode : 'cash';
  const amount = Number(payload.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error('Amount 0 se bari honi chahiye');
  }

  const partyId = payload.party_id ? Number(payload.party_id) : null;
  const toPartyId = payload.to_party_id ? Number(payload.to_party_id) : null;
  if (paymentMode === 'discount' && !partyId) {
    throw new Error('Discount / Kassar entry ke liye Party select karna zaroori hai');
  }
  if (paymentMode === 'cross') {
    if (!partyId || !toPartyId) {
      throw new Error('Cross Payment ke liye From Party aur To Party dono select karna zaroori hai');
    }
    if (partyId === toPartyId) {
      throw new Error('From Party aur To Party alag alag honi chahiye');
    }
  }
  if (partyId) {
    const party = db.prepare('SELECT id FROM wholesale_parties WHERE id = ?').get(partyId);
    if (!party) throw new Error('Selected Party nahi mili');
  }
  if (toPartyId) {
    const toParty = db.prepare('SELECT id, name FROM wholesale_parties WHERE id = ?').get(toPartyId);
    if (!toParty) throw new Error('Selected To Party nahi mili');
  }

  const entryType = paymentMode === 'discount'
    ? 'discount'
    : (partyId || paymentMode === 'cross')
      ? 'party_payment'
      : (['expense', 'cash_adjustment', 'other'].includes(payload.entry_type) ? payload.entry_type : (direction === 'out' ? 'expense' : 'other'));

  const description = String(payload.description || (paymentMode === 'discount' ? 'Kassar / Settlement Discount' : paymentMode === 'cross' ? 'Cross Payment (Direct Party-to-Vendor)' : '')).trim();
  if (!partyId && !description) {
    throw new Error('General/Expense entry ke liye tafseel (description) likhna zaroori hai');
  }

  const roundedAmt = Math.round(amount * 100) / 100;
  const refNo = String(payload.reference_no || '').trim();
  const photoUrl = String(payload.photo_url || '').trim();
  const seqNo = Number(payload.seq_no) > 0
    ? Math.floor(Number(payload.seq_no))
    : ((db.prepare('SELECT COALESCE(MAX(CASE WHEN COALESCE(seq_no, 0) > 0 THEN seq_no ELSE id END), 0) AS mx FROM wholesale_daybook WHERE entry_date = ?').get(entryDate)?.mx || 0) + 1);
  if (partyId && payload.ai_raw_name) {
    learnAiPartyAlias(payload.ai_raw_name, partyId);
  }

  // 🛡️ 4-Layer Zero-Duplicate Guard (Bill Scan ↔ Day Book Scan):
  // Prevents double Day Book entries & double Khata Ledger hits even when Day Book line has NO "Bill #" written!
  const forceDuplicate = Boolean(payload.force_duplicate);
  const fromAiScan = Boolean(payload.from_ai_scan);
  if (!forceDuplicate && direction === 'in' && (paymentMode === 'cash' || paymentMode === 'online')) {
    const extractedBillNo = extractBillNoFromDayBookText(description, refNo, Boolean(partyId));
    const isAutoRow = /^Bill #\d+ — .*Paid/i.test(description);

    if (!isAutoRow) {
      const sameDayInRows = db.prepare(`
        SELECT id, party_id, payment_mode, amount, reference_no, description, photo_url, seq_no
        FROM wholesale_daybook
        WHERE entry_date = ? AND direction = 'in' AND payment_mode IN ('cash', 'online') AND ABS(amount - ?) < 0.01
        ORDER BY id ASC
      `).all(entryDate, roundedAmt);

      let existingMatch = null;
      let matchReason = '';

      // Layer 1: Exact Bill # match (same date + amount + mode + bill number)
      if (extractedBillNo) {
        existingMatch = sameDayInRows.find((r) => {
          if (r.payment_mode !== paymentMode) return false;
          if (partyId && r.party_id && Number(r.party_id) !== Number(partyId)) return false;
          return extractBillNoFromDayBookText(r.description, r.reference_no, Boolean(r.party_id)) === extractedBillNo;
        });
        if (existingMatch) matchReason = 'bill_number_match';
      }

      // Layer 2: Same Date + Same Party + Same Amount matching an auto-posted Bill payment row (even WITHOUT Bill # in Day Book text!)
      if (!existingMatch && partyId) {
        existingMatch = sameDayInRows.find((r) => {
          if (Number(r.party_id) !== Number(partyId)) return false;
          if (!/^Bill #\d+ — .*Paid/i.test(String(r.description || ''))) return false;
          if (r.payment_mode === paymentMode) return true;
          // From AI Day Book scan: even if Bill scan marked Cash and Day Book has Online/Ref (or vice versa), same party + date + exact amount = same bill payment!
          return fromAiScan;
        });
        if (existingMatch) matchReason = 'bill_party_amount_match';
      }

      // Layer 3: From AI Day Book scan — exact same Date + Party + Mode + Amount already saved in Day Book (re-scan protection)
      if (!existingMatch && fromAiScan && partyId) {
        existingMatch = sameDayInRows.find((r) => (
          Number(r.party_id) === Number(partyId) && r.payment_mode === paymentMode
        ));
        if (existingMatch) matchReason = 'daybook_rescan_match';
      }

      if (existingMatch) {
        const nextRef = (refNo && !/^Bill\s*#/i.test(refNo)) ? refNo : existingMatch.reference_no;
        let nextDesc = existingMatch.description;
        if (/^Bill #\d+ — Online Paid$/i.test(nextDesc) && refNo && !/^Bill\s*#/i.test(refNo)) {
          nextDesc = `${nextDesc} (${refNo})`;
        }
        const nextSeq = Number(payload.seq_no) > 0 ? Math.floor(Number(payload.seq_no)) : existingMatch.seq_no;
        const nextPhoto = existingMatch.photo_url || photoUrl;
        // Preserve explicit online mode + bank ref from physical Day Book register if Bill auto-row was default cash
        const nextMode = (matchReason === 'bill_party_amount_match' && paymentMode === 'online' && refNo && !/^Bill\s*#/i.test(refNo))
          ? 'online'
          : existingMatch.payment_mode;
        db.prepare('UPDATE wholesale_daybook SET payment_mode = ?, reference_no = ?, description = ?, photo_url = ?, seq_no = ? WHERE id = ?')
          .run(nextMode, nextRef, nextDesc, nextPhoto, nextSeq, existingMatch.id);
        return db.prepare(`
          SELECT w.*, COALESCE(p.name, '') AS party_name, 1 AS merged_duplicate, ? AS merged_reason
          FROM wholesale_daybook w
          LEFT JOIN wholesale_parties p ON p.id = w.party_id
          WHERE w.id = ?
        `).get(matchReason, existingMatch.id);
      }

      // Layer 4: Cash Sale Bill Double-Credit Guard (AI Day Book Scan AND Manual Day Book Entry!)
      // Matches by EITHER:
      //   (a) Bill Reference # written in description/reference_no matching a Cash Sale Bill on this date, OR
      //   (b) Same Date + Same Party + Same Amount matching a Cash Sale Bill (or its paid_cash/paid_online amount).
      // Protects Party Ledger from EVER being double-credited when a Cash Bill is already settled via Sales!
      // Note: Non-party Cash Bill reference rows (partyId === null) do NOT touch any Party Ledger, so manual Bill # reference entries without party_id are allowed cleanly.
      if (partyId) {
        let cashBill = null;
        if (extractedBillNo) {
          cashBill = db.prepare(`
            SELECT id, bill_number, total_amount, party_id
            FROM wholesale_bills
            WHERE bill_date = ?
              AND bill_category = 'sale'
              AND payment_terms = 'cash'
              AND COALESCE(is_void, 0) = 0
              AND COALESCE(is_hold, 0) = 0
              AND TRIM(bill_number) = ?
              AND (party_id IS NULL OR party_id = ?)
            ORDER BY id ASC
            LIMIT 1
          `).get(entryDate, extractedBillNo, partyId);
        }
        if (!cashBill) {
          cashBill = db.prepare(`
            SELECT id, bill_number, total_amount, party_id
            FROM wholesale_bills
            WHERE bill_date = ?
              AND party_id = ?
              AND bill_category = 'sale'
              AND payment_terms = 'cash'
              AND COALESCE(is_void, 0) = 0
              AND COALESCE(is_hold, 0) = 0
              AND (
                ABS(total_amount - ?) < 0.01
                OR (COALESCE(paid_cash, 0) > 0 AND ABS(paid_cash - ?) < 0.01)
                OR (COALESCE(paid_online, 0) > 0 AND ABS(paid_online - ?) < 0.01)
                OR (COALESCE(return_amount, 0) > 0 AND ABS((total_amount - return_amount) - ?) < 0.01)
              )
            ORDER BY id ASC
            LIMIT 1
          `).get(entryDate, partyId, roundedAmt, roundedAmt, roundedAmt, roundedAmt);
        }

        if (cashBill) {
          if (fromAiScan) {
            return {
              id: null,
              entry_date: entryDate,
              direction,
              payment_mode: paymentMode,
              amount: roundedAmt,
              party_id: partyId,
              merged_duplicate: 1,
              skipped_cash_bill: 1,
              matched_bill_number: cashBill.bill_number,
              merged_reason: 'cash_bill_already_settled'
            };
          }
          // Manual Day Book entry with party_id selected against an already-settled Cash Bill:
          throw new Error(`🛡️ Cash Bill #${cashBill.bill_number} is party ke Ledger me pehle se settled hai! Dobara Party select kar ke Day Book me enter karne se Ledger double hit ho jaye ga. (Sirf Bill # reference likhna hai to Party khali chhor dein)`);
        }
      }
    }
  }

  if (paymentMode === 'cross') {
    const fromParty = db.prepare('SELECT name FROM wholesale_parties WHERE id = ?').get(partyId);
    const toParty = db.prepare('SELECT name FROM wholesale_parties WHERE id = ?').get(toPartyId);
    const insertStmt = db.prepare(`
      INSERT INTO wholesale_daybook (
        entry_date, direction, payment_mode, amount, party_id,
        entry_type, reference_no, description, photo_url, seq_no, created_by
      )
      VALUES (?, ?, 'cross', ?, ?, 'party_payment', ?, ?, ?, ?, ?)
    `);
    const resIn = insertStmt.run(
      entryDate, 'in', roundedAmt, partyId, refNo,
      `${description} → To: ${toParty?.name || toPartyId}`, photoUrl, seqNo, actor
    );
    insertStmt.run(
      entryDate, 'out', roundedAmt, toPartyId, refNo,
      `${description} ← From: ${fromParty?.name || partyId}`, photoUrl, seqNo + 1, actor
    );
    return db.prepare(`
      SELECT w.*, COALESCE(p.name, '') AS party_name
      FROM wholesale_daybook w
      LEFT JOIN wholesale_parties p ON p.id = w.party_id
      WHERE w.id = ?
    `).get(Number(resIn.lastInsertRowid));
  }

  const res = db.prepare(`
    INSERT INTO wholesale_daybook (
      entry_date, direction, payment_mode, amount, party_id,
      entry_type, reference_no, description, photo_url, seq_no, created_by
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    entryDate,
    direction,
    paymentMode,
    roundedAmt,
    partyId,
    entryType,
    refNo,
    description,
    photoUrl,
    seqNo,
    actor
  );

  return db.prepare(`
    SELECT w.*, COALESCE(p.name, '') AS party_name
    FROM wholesale_daybook w
    LEFT JOIN wholesale_parties p ON p.id = w.party_id
    WHERE w.id = ?
  `).get(Number(res.lastInsertRowid));
}

function updateDayBookEntry(id, payload, actor = '') {
  const entryId = Number(id);
  const existing = db.prepare('SELECT * FROM wholesale_daybook WHERE id = ?').get(entryId);
  if (!existing) throw new Error('Day Book entry nahi mili');

  assertDateOpen(existing.entry_date);
  const entryDate = payload.entry_date ? sanitizeDate(payload.entry_date) : existing.entry_date;
  assertDateOpen(entryDate);

  const direction = payload.direction ? (payload.direction === 'out' ? 'out' : 'in') : existing.direction;
  const paymentMode = payload.payment_mode
    ? (['cash', 'online', 'discount', 'cross'].includes(payload.payment_mode) ? payload.payment_mode : 'cash')
    : existing.payment_mode;
  const amount = payload.amount !== undefined ? Number(payload.amount) : Number(existing.amount);
  if (!Number.isFinite(amount) || amount <= 0) throw new Error('Valid amount enter karein');

  const partyId = payload.party_id !== undefined
    ? (payload.party_id ? Number(payload.party_id) : null)
    : existing.party_id;

  if (paymentMode === 'discount' && !partyId) {
    throw new Error('Discount / Kassar entry ke liye Party select karna zaroori hai');
  }

  const entryType = paymentMode === 'discount'
    ? 'discount'
    : partyId
      ? 'party_payment'
      : (payload.entry_type || (direction === 'out' ? 'expense' : 'other'));
  const description = String(payload.description ?? existing.description).trim();

  if (!partyId && !description) {
    throw new Error('General/Expense entry ke liye tafseel (description) likhna zaroori hai');
  }

  const seqNo = payload.seq_no !== undefined
    ? Math.max(0, Math.floor(Number(payload.seq_no) || 0))
    : (Number(existing.seq_no) || 0);

  // Resolve multi-slip photo list (supports photo_url, extra_photos, or all_photos)
  const existingPhotos = parsePhotoList(existing.photo_url, existing.extra_photos);
  let nextPhotos = existingPhotos;
  let photosProvided = false;
  if (Array.isArray(payload.all_photos)) {
    nextPhotos = normalizePhotoArrayInput(payload.all_photos);
    photosProvided = true;
  } else if (payload.extra_photos !== undefined || payload.photo_url !== undefined) {
    const nextPrimary = payload.photo_url !== undefined ? String(payload.photo_url || '').trim() : existing.photo_url;
    const nextExtra = payload.extra_photos !== undefined ? payload.extra_photos : existing.extra_photos;
    nextPhotos = parsePhotoList(nextPrimary, nextExtra);
    photosProvided = true;
  }
  const nextPhotoUrl = nextPhotos[0] || '';
  const nextExtraJson = JSON.stringify(nextPhotos.slice(1));
  const photosChanged = photosProvided && JSON.stringify(nextPhotos) !== JSON.stringify(existingPhotos);

  const pairBroken = Boolean(existing.cross_pair_id) && (
    entryDate !== existing.entry_date || direction !== existing.direction
  );

  let syncedCrossPairMeta = null;

  const txn = db.transaction(() => {
    db.prepare(`
      UPDATE wholesale_daybook
      SET entry_date = ?, direction = ?, payment_mode = ?, amount = ?, party_id = ?,
          entry_type = ?, reference_no = ?, description = ?, photo_url = ?, extra_photos = ?, seq_no = ?,
          updated_at = datetime('now', '+5 hours')
      WHERE id = ?
    `).run(
      entryDate,
      direction,
      paymentMode,
      Math.round(amount * 100) / 100,
      partyId,
      entryType,
      String(payload.reference_no ?? existing.reference_no).trim(),
      description,
      nextPhotoUrl,
      nextExtraJson,
      seqNo,
      entryId
    );

    if (pairBroken && existing.cross_pair_id) {
      unlinkCrossSlipPairByIdInternal(Number(existing.cross_pair_id), { clearPhotos: false });
      recomputeCrossSlipCheck(existing.entry_date);
    } else if (existing.cross_pair_id && photosChanged) {
      // Auto Dual-Ledger Sync: editing slips on EITHER Customer or Vendor row updates the Cross Pair + counterpart row!
      const pair = db.prepare('SELECT * FROM wholesale_cross_slip_pairs WHERE id = ?').get(Number(existing.cross_pair_id));
      if (pair) {
        db.prepare(`
          UPDATE wholesale_cross_slip_pairs
          SET slip_photos = ?, updated_at = datetime('now', '+5 hours')
          WHERE id = ?
        `).run(JSON.stringify(nextPhotos), pair.id);

        const counterpartId = Number(pair.in_entry_id) === entryId ? Number(pair.out_entry_id) : Number(pair.in_entry_id);
        if (counterpartId > 0) {
          db.prepare(`
            UPDATE wholesale_daybook
            SET photo_url = ?, extra_photos = ?, updated_at = datetime('now', '+5 hours')
            WHERE id = ?
          `).run(nextPhotoUrl, nextExtraJson, counterpartId);
        }
        recomputeCrossSlipCheck(pair.entry_date);
        syncedCrossPairMeta = { pair_id: pair.id, entry_date: pair.entry_date, in_entry_id: pair.in_entry_id, out_entry_id: pair.out_entry_id };
      }
    }
  });
  txn();

  if (syncedCrossPairMeta && nextPhotos.length > 0) {
    scheduleCrossPairDriveOrganize(syncedCrossPairMeta.entry_date, syncedCrossPairMeta.in_entry_id, syncedCrossPairMeta.out_entry_id, nextPhotos);
  }

  const updatedRaw = db.prepare(`
    SELECT w.*, COALESCE(p.name, '') AS party_name
    FROM wholesale_daybook w
    LEFT JOIN wholesale_parties p ON p.id = w.party_id
    WHERE w.id = ?
  `).get(entryId);
  const updated = updatedRaw ? { ...updatedRaw, all_photos: parsePhotoList(updatedRaw.photo_url, updatedRaw.extra_photos) } : null;

  writeAuditLog({
    entity_type: 'daybook',
    entity_id: entryId,
    action: 'UPDATE',
    summary: `DayBook #${entryId} (${existing.entry_date}) edited: Rs. ${fmtNum(existing.amount)} ${existing.direction.toUpperCase()}/${existing.payment_mode} → Rs. ${fmtNum(updated.amount)} ${updated.direction.toUpperCase()}/${updated.payment_mode}${syncedCrossPairMeta ? ' (+ Cross Pair Dual-Ledger Slip Sync)' : ''}`,
    old_snapshot: existing,
    new_snapshot: updated,
    actor
  });

  return updated;
}

function toggleDayBookVerify(id, actor = '') {
  const entryId = Number(id);
  const existing = db.prepare('SELECT id, is_verified FROM wholesale_daybook WHERE id = ?').get(entryId);
  if (!existing) throw new Error('Entry nahi mili');
  const nextVal = existing.is_verified ? 0 : 1;
  db.prepare(`
    UPDATE wholesale_daybook
    SET is_verified = ?, verified_by = ?, updated_at = datetime('now', '+5 hours')
    WHERE id = ?
  `).run(nextVal, nextVal ? actor : '', entryId);
  return { id: entryId, is_verified: nextVal };
}

function deleteDayBookEntry(id, actor = '') {
  const entryId = Number(id);
  const existing = db.prepare('SELECT * FROM wholesale_daybook WHERE id = ?').get(entryId);
  if (!existing) throw new Error('Entry nahi mili');
  assertDateOpen(existing.entry_date);

  // Unlink any PDC cheque referencing this cleared_daybook_id
  db.prepare("UPDATE wholesale_cheques SET status = 'pending', cleared_daybook_id = NULL WHERE cleared_daybook_id = ?").run(entryId);
  if (existing.cross_pair_id) {
    unlinkCrossSlipPairByIdInternal(Number(existing.cross_pair_id), { clearPhotos: false });
  }
  db.prepare('DELETE FROM wholesale_daybook WHERE id = ?').run(entryId);
  if (existing.cross_pair_id) {
    recomputeCrossSlipCheck(existing.entry_date);
  }

  writeAuditLog({
    entity_type: 'daybook',
    entity_id: entryId,
    action: 'DELETE',
    summary: `DayBook entry (${existing.entry_date}, Rs. ${fmtNum(existing.amount)} ${existing.direction.toUpperCase()} ${existing.payment_mode}) deleted`,
    old_snapshot: existing,
    actor
  });

  return { deleted: true, id: entryId };
}

function bulkMoveDayBookEntries(payload = {}, actor = '') {
  const rawIds = Array.isArray(payload.entry_ids) ? payload.entry_ids : [];
  const ids = Array.from(new Set(rawIds.map((x) => Number(x)).filter((n) => Number.isFinite(n) && n > 0)));
  if (ids.length === 0) throw new Error('Kam az kam 1 Day Book entry select karein');

  const targetDate = sanitizeDate(payload.target_date);
  if (!payload.target_date || !/^\d{4}-\d{2}-\d{2}$/.test(String(payload.target_date).trim().slice(0, 10))) {
    throw new Error('Valid target date select karein');
  }

  // Strict Open-Day Guard on target date
  assertDateOpen(targetDate);

  const ph = ids.map(() => '?').join(',');
  const existingRows = db.prepare(`
    SELECT id, entry_date, seq_no, created_at
    FROM wholesale_daybook
    WHERE id IN (${ph})
    ORDER BY COALESCE(seq_no, id) ASC, id ASC
  `).all(...ids);

  if (existingRows.length === 0) throw new Error('Selected entries database mein nahi milin');

  // Strict Open-Day Guard on EVERY source date
  const sourceDates = Array.from(new Set(existingRows.map((r) => r.entry_date).filter(Boolean)));
  for (const sd of sourceDates) {
    assertDateOpen(sd);
  }

  const moveRows = existingRows.filter((r) => r.entry_date !== targetDate);
  if (moveRows.length === 0) {
    return { moved_count: 0, moved_sheets_count: 0, target_date: targetDate };
  }

  const moveSheets = Boolean(payload.move_sheets);
  let movedSheetsCount = 0;

  const txn = db.transaction(() => {
    let nextSeq = Number(
      db.prepare('SELECT COALESCE(MAX(CASE WHEN COALESCE(seq_no, 0) > 0 THEN seq_no ELSE id END), 0) AS mx FROM wholesale_daybook WHERE entry_date = ?').get(targetDate)?.mx || 0
    );
    const updStmt = db.prepare(`
      UPDATE wholesale_daybook
      SET entry_date = ?, seq_no = ?, updated_at = datetime('now', '+5 hours')
      WHERE id = ?
    `);

    for (const r of moveRows) {
      nextSeq += 1;
      const crossRow = db.prepare('SELECT cross_pair_id FROM wholesale_daybook WHERE id = ?').get(r.id);
      if (crossRow?.cross_pair_id) {
        unlinkCrossSlipPairByIdInternal(Number(crossRow.cross_pair_id), { clearPhotos: false });
      }
      updStmt.run(targetDate, nextSeq, r.id);
    }
    for (const sd of sourceDates) {
      recomputeCrossSlipCheck(sd);
    }

    if (moveSheets) {
      const movedCreatedDays = new Set(moveRows.map((r) => String(r.created_at || '').slice(0, 10)).filter(Boolean));
      const updSheetStmt = db.prepare('UPDATE wholesale_daybook_sheets SET sheet_date = ? WHERE id = ?');
      for (const sd of sourceDates) {
        if (sd === targetDate) continue;
        const remainingOnSource = Number(
          db.prepare('SELECT COUNT(*) AS cnt FROM wholesale_daybook WHERE entry_date = ?').get(sd)?.cnt || 0
        );
        const sheets = db.prepare('SELECT id, created_at FROM wholesale_daybook_sheets WHERE sheet_date = ?').all(sd);
        for (const sh of sheets) {
          const shCreatedDay = String(sh.created_at || '').slice(0, 10);
          // Move sheet safely if source date now has 0 entries OR sheet was uploaded on the exact same day as moved entries
          if (remainingOnSource === 0 || (shCreatedDay && movedCreatedDays.has(shCreatedDay))) {
            updSheetStmt.run(targetDate, sh.id);
            movedSheetsCount += 1;
          }
        }
      }
    }

    writeAuditLog({
      entity_type: 'daybook',
      entity_id: moveRows[0].id,
      action: 'BULK_MOVE',
      summary: `Moved ${moveRows.length} Day Book entries (${sourceDates.join(', ')} → ${targetDate})${movedSheetsCount > 0 ? ` + ${movedSheetsCount} register sheet(s)` : ''}`,
      old_snapshot: { source_dates: sourceDates, count: moveRows.length },
      new_snapshot: { target_date: targetDate, moved_count: moveRows.length, moved_sheets_count: movedSheetsCount },
      actor
    });
  });
  txn();

  return {
    moved_count: moveRows.length,
    moved_sheets_count: movedSheetsCount,
    target_date: targetDate
  };
}

function bulkDeleteDayBookEntries(payload = {}, actor = '') {
  const rawIds = Array.isArray(payload.entry_ids) ? payload.entry_ids : [];
  const ids = Array.from(new Set(rawIds.map((x) => Number(x)).filter((n) => Number.isFinite(n) && n > 0)));
  if (ids.length === 0) throw new Error('Kam az kam 1 Day Book entry select karein');

  const ph = ids.map(() => '?').join(',');
  const existingRows = db.prepare(`SELECT id, entry_date, amount, direction, payment_mode FROM wholesale_daybook WHERE id IN (${ph})`).all(...ids);
  if (existingRows.length === 0) throw new Error('Selected entries database mein nahi milin');

  const sourceDates = Array.from(new Set(existingRows.map((r) => r.entry_date).filter(Boolean)));
  for (const sd of sourceDates) {
    assertDateOpen(sd);
  }

  const txn = db.transaction(() => {
    const unlinkChq = db.prepare("UPDATE wholesale_cheques SET status = 'pending', cleared_daybook_id = NULL WHERE cleared_daybook_id = ?");
    const getCross = db.prepare('SELECT cross_pair_id FROM wholesale_daybook WHERE id = ?');
    const delStmt = db.prepare('DELETE FROM wholesale_daybook WHERE id = ?');
    for (const r of existingRows) {
      unlinkChq.run(r.id);
      const cr = getCross.get(r.id);
      if (cr?.cross_pair_id) unlinkCrossSlipPairByIdInternal(Number(cr.cross_pair_id), { clearPhotos: false });
      delStmt.run(r.id);
    }
    for (const sd of sourceDates) {
      recomputeCrossSlipCheck(sd);
    }
    writeAuditLog({
      entity_type: 'daybook',
      entity_id: existingRows[0].id,
      action: 'BULK_DELETE',
      summary: `Deleted ${existingRows.length} Day Book entries from ${sourceDates.join(', ')}`,
      old_snapshot: { source_dates: sourceDates, deleted_count: existingRows.length },
      actor
    });
  });
  txn();

  return { deleted_count: existingRows.length };
}

function reorderDayBookEntries(payload = {}, actor = '') {
  const entryDate = sanitizeDate(payload.entry_date);
  assertDateOpen(entryDate);

  const rawOrdered = Array.isArray(payload.ordered_ids)
    ? payload.ordered_ids.map((x) => Number(x)).filter((n) => Number.isFinite(n) && n > 0)
    : [];
  if (rawOrdered.length === 0) {
    throw new Error('Reorder karne ke liye valid entries list dein');
  }

  const existingRows = db.prepare(`
    SELECT id FROM wholesale_daybook
    WHERE entry_date = ?
    ORDER BY CASE WHEN COALESCE(seq_no, 0) > 0 THEN seq_no ELSE id END ASC, id ASC
  `).all(entryDate);
  if (existingRows.length === 0) {
    return { entry_date: entryDate, updated: 0 };
  }

  const validSet = new Set(existingRows.map((r) => Number(r.id)));
  const finalIds = [];
  const seen = new Set();
  for (const id of rawOrdered) {
    if (validSet.has(id) && !seen.has(id)) {
      seen.add(id);
      finalIds.push(id);
    }
  }
  for (const r of existingRows) {
    const id = Number(r.id);
    if (!seen.has(id)) {
      seen.add(id);
      finalIds.push(id);
    }
  }

  const updStmt = db.prepare(`
    UPDATE wholesale_daybook
    SET seq_no = ?, updated_at = datetime('now', '+5 hours')
    WHERE id = ? AND entry_date = ?
  `);
  db.exec('BEGIN');
  try {
    for (let i = 0; i < finalIds.length; i++) {
      updStmt.run(i + 1, finalIds[i], entryDate);
    }
    db.exec('COMMIT');
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch (_) {}
    throw err;
  }

  writeAuditLog({
    entity_type: 'daybook',
    entity_id: finalIds[0] || 0,
    action: 'REORDER',
    summary: `DayBook sequence reordered for ${entryDate} (${finalIds.length} entries)`,
    new_snapshot: { entry_date: entryDate, ordered_ids: finalIds },
    actor
  });

  return { entry_date: entryDate, updated: finalIds.length };
}

function addDayBookSheet({ sheet_date, photo_url, caption = '' }, actor = '') {
  const d = sanitizeDate(sheet_date);
  assertDateOpen(d);
  const url = String(photo_url || '').trim();
  if (!url) throw new Error('Register photo URL zaroori hai');

  const res = db.prepare(`
    INSERT INTO wholesale_daybook_sheets (sheet_date, photo_url, caption, uploaded_by)
    VALUES (?, ?, ?, ?)
  `).run(d, url, String(caption || '').trim(), actor);

  return db.prepare('SELECT * FROM wholesale_daybook_sheets WHERE id = ?').get(Number(res.lastInsertRowid));
}

function deleteDayBookSheet(id, actor = '') {
  const sheetId = Number(id);
  const existing = db.prepare('SELECT * FROM wholesale_daybook_sheets WHERE id = ?').get(sheetId);
  if (!existing) throw new Error('Sheet photo nahi mili');
  assertDateOpen(existing.sheet_date);
  db.prepare('DELETE FROM wholesale_daybook_sheets WHERE id = ?').run(sheetId);
  writeAuditLog({
    entity_type: 'daybook_sheet',
    entity_id: sheetId,
    action: 'DELETE',
    summary: `Register page photo deleted for ${existing.sheet_date}`,
    old_snapshot: existing,
    actor
  });
  return { deleted: true, id: sheetId };
}

// ── Cross Slips Reconciliation & Dual-Ledger Sync Engine (100% Manual Match) ──
function unlinkCrossSlipPairByIdInternal(pairId, { clearPhotos = true, restoreModes = false } = {}) {
  const pid = Number(pairId);
  if (!Number.isFinite(pid) || pid <= 0) return null;
  const pair = db.prepare('SELECT * FROM wholesale_cross_slip_pairs WHERE id = ?').get(pid);
  if (!pair) return null;

  const validMode = (m) => ['cash', 'online', 'cross'].includes(String(m || '').toLowerCase());
  const restoreRow = (rowId, prevMode) => {
    if (clearPhotos && restoreModes && validMode(prevMode)) {
      db.prepare(`
        UPDATE wholesale_daybook
        SET cross_pair_id = NULL, payment_mode = ?, photo_url = '', extra_photos = '[]', updated_at = datetime('now', '+5 hours')
        WHERE id = ?
      `).run(prevMode, rowId);
    } else if (clearPhotos) {
      db.prepare(`
        UPDATE wholesale_daybook
        SET cross_pair_id = NULL, photo_url = '', extra_photos = '[]', updated_at = datetime('now', '+5 hours')
        WHERE id = ?
      `).run(rowId);
    } else if (restoreModes && validMode(prevMode)) {
      db.prepare(`
        UPDATE wholesale_daybook
        SET cross_pair_id = NULL, payment_mode = ?, updated_at = datetime('now', '+5 hours')
        WHERE id = ?
      `).run(prevMode, rowId);
    } else {
      db.prepare(`
        UPDATE wholesale_daybook
        SET cross_pair_id = NULL, updated_at = datetime('now', '+5 hours')
        WHERE id = ?
      `).run(rowId);
    }
  };

  restoreRow(pair.in_entry_id, pair.prev_in_mode);
  restoreRow(pair.out_entry_id, pair.prev_out_mode);
  db.prepare(`
    UPDATE wholesale_daybook
    SET cross_pair_id = NULL, updated_at = datetime('now', '+5 hours')
    WHERE cross_pair_id = ?
  `).run(pid);
  db.prepare('DELETE FROM wholesale_cross_slip_pairs WHERE id = ?').run(pid);
  return pair;
}

function scheduleCrossPairDriveOrganize(entryDate, inEntryId, outEntryId, slipPhotos) {
  if (!Array.isArray(slipPhotos) || slipPhotos.length === 0) return;
  if (typeof driveSvc.organizeCrossSlipDriveFile !== 'function') return;
  try {
    const inRow = db.prepare(`
      SELECT w.amount, w.description, w.reference_no, COALESCE(p.name, '') AS party_name
      FROM wholesale_daybook w
      LEFT JOIN wholesale_parties p ON p.id = w.party_id
      WHERE w.id = ?
    `).get(Number(inEntryId));
    const outRow = db.prepare(`
      SELECT w.amount, w.description, w.reference_no, COALESCE(p.name, '') AS party_name
      FROM wholesale_daybook w
      LEFT JOIN wholesale_parties p ON p.id = w.party_id
      WHERE w.id = ?
    `).get(Number(outEntryId));
    const fromName = inRow?.party_name || inRow?.description || inRow?.reference_no || 'Customer';
    const toName = outRow?.party_name || outRow?.description || outRow?.reference_no || 'Vendor';
    const amount = Number(inRow?.amount || outRow?.amount || 0);
    slipPhotos.forEach((url, idx) => {
      if (String(url || '').includes('/drive-photo/')) {
        driveSvc.organizeCrossSlipDriveFile(url, {
          entryDate,
          fromName,
          toName,
          amount,
          slipIndex: idx + 1
        }).catch((e) => console.warn('[CrossSlip Drive Organize]', e.message));
      }
    });
  } catch (e) {
    console.warn('[CrossSlip Drive Schedule]', e.message);
  }
}

function isCrossCountAccounted(expectedCount, attachedCount, missingCount) {
  if (expectedCount === null || expectedCount === undefined) return false;
  const exp = Number(expectedCount);
  const att = Number(attachedCount) || 0;
  const mis = Number(missingCount) || 0;
  return exp === att || (mis > 0 && exp === att + mis);
}

function recomputeCrossSlipCheck(dateStr) {
  const d = sanitizeDate(dateStr);
  const pairs = db.prepare('SELECT id, slip_photos, COALESCE(slip_missing, 0) AS slip_missing FROM wholesale_cross_slip_pairs WHERE entry_date = ?').all(d);
  let attachedCount = 0;
  let missingCount = 0;
  for (const pr of pairs) {
    const cnt = parsePhotoList('', pr.slip_photos).length;
    attachedCount += cnt;
    if (cnt === 0 && Number(pr.slip_missing) === 1) missingCount += 1;
  }

  const existing = db.prepare('SELECT * FROM wholesale_daybook_slip_checks WHERE entry_date = ?').get(d);
  if (!existing) {
    return { entry_date: d, attached_slip_count: attachedCount, missing_slip_count: missingCount, expected_wa_slip_count: null, status: 'pending' };
  }

  let nextStatus = existing.status || 'pending';
  const hasExpected = existing.expected_wa_slip_count !== null && existing.expected_wa_slip_count !== undefined;
  const expectedVal = hasExpected ? Number(existing.expected_wa_slip_count) : null;
  const accounted = isCrossCountAccounted(expectedVal, attachedCount, missingCount);

  if (nextStatus === 'override') {
    if (hasExpected && accounted) {
      nextStatus = 'verified';
    }
  } else if (hasExpected) {
    if (accounted && existing.verified_by) {
      nextStatus = 'verified';
    } else if (!accounted) {
      nextStatus = 'pending';
    }
  } else {
    nextStatus = 'pending';
  }

  db.prepare(`
    UPDATE wholesale_daybook_slip_checks
    SET attached_slip_count = ?, status = ?, updated_at = datetime('now', '+5 hours')
    WHERE entry_date = ?
  `).run(attachedCount, nextStatus, d);

  return { entry_date: d, attached_slip_count: attachedCount, missing_slip_count: missingCount, expected_wa_slip_count: expectedVal, status: nextStatus };
}

function getCrossSlipCheckSummary(dateStr) {
  const d = sanitizeDate(dateStr);
  const checkRow = db.prepare('SELECT * FROM wholesale_daybook_slip_checks WHERE entry_date = ?').get(d);
  const pairRows = db.prepare(`
    SELECT
      cp.id, cp.slip_photos,
      COALESCE(cp.slip_missing, 0) AS slip_missing,
      COALESCE(cp.slip_missing_reason, '') AS slip_missing_reason,
      COALESCE(pi.name, wi.description, wi.reference_no, 'Cash Bill') AS in_label,
      COALESCE(po.name, wo.description, wo.reference_no, 'Vendor') AS out_label,
      COALESCE(wi.amount, wo.amount, 0) AS amount
    FROM wholesale_cross_slip_pairs cp
    LEFT JOIN wholesale_daybook wi ON wi.id = cp.in_entry_id
    LEFT JOIN wholesale_parties pi ON pi.id = wi.party_id
    LEFT JOIN wholesale_daybook wo ON wo.id = cp.out_entry_id
    LEFT JOIN wholesale_parties po ON po.id = wo.party_id
    WHERE cp.entry_date = ?
  `).all(d);
  const onlineStats = db.prepare(`
    SELECT
      COUNT(CASE WHEN direction = 'in' THEN 1 END) AS in_cnt,
      COUNT(CASE WHEN direction = 'out' THEN 1 END) AS out_cnt
    FROM wholesale_daybook
    WHERE entry_date = ? AND payment_mode IN ('online', 'cross')
  `).get(d);

  let attachedCount = 0;
  let missingCount = 0;
  let pendingPairsCount = 0;
  const missingPairs = [];
  for (const pr of pairRows) {
    const cnt = parsePhotoList('', pr.slip_photos).length;
    attachedCount += cnt;
    if (cnt === 0 && Number(pr.slip_missing) === 1) {
      missingCount += 1;
      missingPairs.push({
        id: pr.id,
        in_label: pr.in_label,
        out_label: pr.out_label,
        amount: Number(pr.amount) || 0,
        reason: pr.slip_missing_reason || 'Slip missing in WA group'
      });
    } else if (cnt === 0) {
      pendingPairsCount += 1;
    }
  }

  const hasExpected = checkRow && checkRow.expected_wa_slip_count !== null && checkRow.expected_wa_slip_count !== undefined;
  const expectedCount = hasExpected ? Number(checkRow.expected_wa_slip_count) : null;
  const accounted = isCrossCountAccounted(expectedCount, attachedCount, missingCount);
  let status = 'pending';
  if (checkRow?.status === 'override' && String(checkRow.override_reason || '').trim()) {
    status = 'override';
  } else if (checkRow?.status === 'verified' && hasExpected && accounted) {
    status = 'verified';
  } else if (hasExpected && !accounted) {
    status = 'mismatch';
  }
  const allPairsAccounted = pairRows.length > 0 && pendingPairsCount === 0;
  const readyToClose = status === 'verified' || status === 'override' || (allPairsAccounted && status !== 'mismatch');

  return {
    entry_date: d,
    expected_wa_slip_count: expectedCount,
    attached_slip_count: attachedCount,
    missing_slip_count: missingCount,
    pending_pairs_count: pendingPairsCount,
    all_pairs_accounted: allPairsAccounted,
    ready_to_close: readyToClose,
    missing_pairs: missingPairs,
    paired_count: pairRows.length,
    online_in_count: Number(onlineStats?.in_cnt) || 0,
    online_out_count: Number(onlineStats?.out_cnt) || 0,
    status,
    is_verified: status === 'verified' || status === 'override',
    is_override: status === 'override',
    override_reason: checkRow?.override_reason || '',
    verified_by: checkRow?.verified_by || '',
    verified_at: checkRow?.verified_at || ''
  };
}

function getDayBookCrossSlips(dateStr) {
  const d = sanitizeDate(dateStr);
  const closing = getDayClosing(d);
  // Show ALL Day Book entries (Cash + Online + Cross — excluding only Discount/Kassar) so AI-scanned Cash entries are NEVER missed!
  const rawRows = db.prepare(`
    SELECT
      w.*,
      COALESCE(p.name, '') AS party_name,
      COALESCE(p.city, '') AS party_city,
      COALESCE(p.party_type, '') AS party_type
    FROM wholesale_daybook w
    LEFT JOIN wholesale_parties p ON p.id = w.party_id
    WHERE w.entry_date = ? AND w.payment_mode IN ('cash', 'online', 'cross')
    ORDER BY CASE WHEN COALESCE(w.seq_no, 0) > 0 THEN w.seq_no ELSE w.id END ASC, w.id ASC
  `).all(d);

  const rowMap = new Map();
  const enrichedRows = rawRows.map((r) => {
    const allPhotos = parsePhotoList(r.photo_url, r.extra_photos);
    const displayLabel = r.party_name || r.description || r.reference_no || `Entry #${r.id}`;
    const item = {
      ...r,
      display_label: displayLabel,
      is_cash_bill_ref: !r.party_id && r.direction === 'in',
      photo_url: allPhotos[0] || '',
      all_photos: allPhotos
    };
    rowMap.set(Number(r.id), item);
    return item;
  });

  const pairRows = db.prepare(`
    SELECT * FROM wholesale_cross_slip_pairs
    WHERE entry_date = ?
    ORDER BY id ASC
  `).all(d);

  const pairedEntryIds = new Set();
  const pairs = [];
  for (const pr of pairRows) {
    const inEntry = rowMap.get(Number(pr.in_entry_id)) || null;
    const outEntry = rowMap.get(Number(pr.out_entry_id)) || null;
    if (!inEntry || !outEntry) continue;
    pairedEntryIds.add(inEntry.id);
    pairedEntryIds.add(outEntry.id);
    const slipPhotos = parsePhotoList('', pr.slip_photos);
    pairs.push({
      id: pr.id,
      entry_date: pr.entry_date,
      in_entry_id: pr.in_entry_id,
      out_entry_id: pr.out_entry_id,
      in_entry: inEntry,
      out_entry: outEntry,
      prev_in_mode: pr.prev_in_mode || '',
      prev_out_mode: pr.prev_out_mode || '',
      slip_photos: slipPhotos,
      slip_count: slipPhotos.length,
      slip_missing: Number(pr.slip_missing) === 1 && slipPhotos.length === 0,
      slip_missing_reason: pr.slip_missing_reason || '',
      notes: pr.notes || '',
      created_by: pr.created_by || '',
      created_at: pr.created_at,
      updated_at: pr.updated_at
    });
  }

  const allIn = enrichedRows.filter((r) => r.direction === 'in');
  const allOut = enrichedRows.filter((r) => r.direction === 'out');
  const unpairedIn = allIn.filter((r) => !pairedEntryIds.has(r.id));
  const unpairedOut = allOut.filter((r) => !pairedEntryIds.has(r.id));

  return {
    date: d,
    closing,
    is_closed: Boolean(closing && closing.status === 'closed'),
    check: getCrossSlipCheckSummary(d),
    pairs,
    suggested_pairs: [], // 100% Manual Matching — zero auto-pairing/auto-guessing
    unpaired_in: unpairedIn,
    unpaired_out: unpairedOut,
    all_in_count: allIn.length,
    all_out_count: allOut.length
  };
}

function saveCrossSlipPair(payload = {}, actor = '') {
  const pairIdInput = payload.pair_id ? Number(payload.pair_id) : 0;
  let existingPair = null;
  if (pairIdInput > 0) {
    existingPair = db.prepare('SELECT * FROM wholesale_cross_slip_pairs WHERE id = ?').get(pairIdInput);
    if (!existingPair) throw new Error('Cross slip pair nahi mila');
  }

  const entryDate = existingPair ? existingPair.entry_date : sanitizeDate(payload.entry_date);
  assertDateOpen(entryDate);

  const inEntryId = existingPair ? Number(existingPair.in_entry_id) : Number(payload.in_entry_id);
  const outEntryId = existingPair ? Number(existingPair.out_entry_id) : Number(payload.out_entry_id);

  if (!Number.isFinite(inEntryId) || inEntryId <= 0 || !Number.isFinite(outEntryId) || outEntryId <= 0) {
    throw new Error('Cross pair ke liye Online IN (Customer/Bill) aur Online OUT (Vendor) dono select karein');
  }
  if (inEntryId === outEntryId) {
    throw new Error('Same entry ko khud ke sath pair nahi kiya ja sakta');
  }

  const inRow = db.prepare('SELECT * FROM wholesale_daybook WHERE id = ?').get(inEntryId);
  const outRow = db.prepare('SELECT * FROM wholesale_daybook WHERE id = ?').get(outEntryId);
  if (!inRow || inRow.direction !== 'in' || inRow.entry_date !== entryDate) {
    throw new Error('Selected IN entry is date par maujood nahi hai');
  }
  if (!outRow || outRow.direction !== 'out' || outRow.entry_date !== entryDate) {
    throw new Error('Selected OUT entry is date par maujood nahi hai');
  }
  if (inRow.payment_mode === 'discount' || outRow.payment_mode === 'discount') {
    throw new Error('Discount / Kassar entry ko Cross Pair mein link nahi kiya ja sakta');
  }

  if (!existingPair) {
    const conflict = db.prepare(
      'SELECT id FROM wholesale_cross_slip_pairs WHERE in_entry_id = ? OR out_entry_id = ?'
    ).get(inEntryId, outEntryId);
    if (conflict) {
      throw new Error('In mein se ek entry pehle hi kisi Cross Pair se linked hai. Pehle usay unpair karein.');
    }
  }

  const slipPhotos = payload.slip_photos !== undefined
    ? normalizePhotoArrayInput(payload.slip_photos)
    : parsePhotoList('', existingPair?.slip_photos);
  const primaryPhoto = slipPhotos[0] || '';
  const extraPhotosJson = JSON.stringify(slipPhotos.slice(1));
  const slipPhotosJson = JSON.stringify(slipPhotos);
  const notes = String(payload.notes ?? existingPair?.notes ?? '').trim();

  // If real slip photo(s) are attached, automatically clear slip_missing flag!
  const nextSlipMissing = slipPhotos.length > 0
    ? 0
    : (payload.slip_missing !== undefined
        ? (payload.slip_missing ? 1 : 0)
        : (Number(existingPair?.slip_missing) === 1 ? 1 : 0));
  const nextSlipMissingReason = nextSlipMissing === 1
    ? (String(payload.slip_missing_reason ?? existingPair?.slip_missing_reason ?? '').trim() || 'Slip missing in WhatsApp group')
    : '';

  let savedPairId = existingPair ? existingPair.id : 0;

  const txn = db.transaction(() => {
    if (existingPair) {
      db.prepare(`
        UPDATE wholesale_cross_slip_pairs
        SET slip_photos = ?, slip_missing = ?, slip_missing_reason = ?, notes = ?, updated_at = datetime('now', '+5 hours')
        WHERE id = ?
      `).run(slipPhotosJson, nextSlipMissing, nextSlipMissingReason, notes, existingPair.id);
      savedPairId = existingPair.id;
    } else {
      const res = db.prepare(`
        INSERT INTO wholesale_cross_slip_pairs (
          entry_date, in_entry_id, out_entry_id, prev_in_mode, prev_out_mode,
          slip_photos, slip_missing, slip_missing_reason, notes, created_by
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        entryDate,
        inEntryId,
        outEntryId,
        String(inRow.payment_mode || 'cash'),
        String(outRow.payment_mode || 'cash'),
        slipPhotosJson,
        nextSlipMissing,
        nextSlipMissingReason,
        notes,
        actor
      );
      savedPairId = Number(res.lastInsertRowid);
    }

    // Automatically set BOTH rows to payment_mode = 'online' (so Physical Cash/Galla stays 100% clean) + sync cross_pair_id & multi-slip photos!
    const syncRowStmt = db.prepare(`
      UPDATE wholesale_daybook
      SET payment_mode = 'online', cross_pair_id = ?, photo_url = ?, extra_photos = ?, updated_at = datetime('now', '+5 hours')
      WHERE id = ?
    `);
    syncRowStmt.run(savedPairId, primaryPhoto, extraPhotosJson, inEntryId);
    syncRowStmt.run(savedPairId, primaryPhoto, extraPhotosJson, outEntryId);

    recomputeCrossSlipCheck(entryDate);

    const modeConvertNote = (!existingPair && (inRow.payment_mode === 'cash' || outRow.payment_mode === 'cash'))
      ? ' (Cash → Online auto-converted)'
      : '';
    writeAuditLog({
      entity_type: 'cross_slip_pair',
      entity_id: savedPairId,
      action: existingPair ? 'UPDATE' : 'CREATE',
      summary: `Cross Slip Pair #${savedPairId} (${entryDate}): IN #${inEntryId} ↔ OUT #${outEntryId} (${slipPhotos.length} slip photo${slipPhotos.length === 1 ? '' : 's'} synced to both ledgers)${modeConvertNote}`,
      new_snapshot: { pair_id: savedPairId, entry_date: entryDate, in_entry_id: inEntryId, out_entry_id: outEntryId, slip_count: slipPhotos.length },
      actor
    });
  });
  txn();

  scheduleCrossPairDriveOrganize(entryDate, inEntryId, outEntryId, slipPhotos);

  return {
    pair_id: savedPairId,
    ...getDayBookCrossSlips(entryDate)
  };
}

function deleteCrossSlipPair(pairId, { clearPhotos = true } = {}, actor = '') {
  const pid = Number(pairId);
  const pair = db.prepare('SELECT * FROM wholesale_cross_slip_pairs WHERE id = ?').get(pid);
  if (!pair) throw new Error('Cross slip pair nahi mila');
  assertDateOpen(pair.entry_date);

  const txn = db.transaction(() => {
    unlinkCrossSlipPairByIdInternal(pid, { clearPhotos, restoreModes: true });
    recomputeCrossSlipCheck(pair.entry_date);
    writeAuditLog({
      entity_type: 'cross_slip_pair',
      entity_id: pid,
      action: 'DELETE',
      summary: `Cross Slip Pair #${pid} (${pair.entry_date}) unpaired (IN #${pair.in_entry_id} ↔ OUT #${pair.out_entry_id})`,
      old_snapshot: pair,
      actor
    });
  });
  txn();

  return getDayBookCrossSlips(pair.entry_date);
}

function verifyDayBookCrossSlips(payload = {}, actor = '', { isSuperAdmin = false } = {}) {
  const d = sanitizeDate(payload.entry_date || payload.date);
  assertDateOpen(d);

  const pairs = db.prepare('SELECT slip_photos, COALESCE(slip_missing, 0) AS slip_missing FROM wholesale_cross_slip_pairs WHERE entry_date = ?').all(d);
  let attachedCount = 0;
  let missingCount = 0;
  let pendingPairsCount = 0;
  for (const pr of pairs) {
    const cnt = parsePhotoList('', pr.slip_photos).length;
    attachedCount += cnt;
    if (cnt === 0 && Number(pr.slip_missing) === 1) missingCount += 1;
    else if (cnt === 0) pendingPairsCount += 1;
  }

  const rawExpected = payload.expected_wa_slip_count;
  const allPairsAccounted = pairs.length > 0 && pendingPairsCount === 0;
  const expectedCount = (rawExpected === '' || rawExpected === null || rawExpected === undefined)
    ? (allPairsAccounted ? attachedCount : NaN)
    : Number(rawExpected);
  if (!Number.isInteger(expectedCount) || expectedCount < 0) {
    throw new Error('WhatsApp group ki total cross slips count (0 ya zyada) enter karein');
  }

  const overrideReason = String(payload.override_reason || '').trim();
  const upsertCheck = (status, reason, verifiedBy) => {
    db.prepare(`
      INSERT INTO wholesale_daybook_slip_checks (
        entry_date, expected_wa_slip_count, attached_slip_count, status,
        override_reason, verified_by, verified_at, updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, CASE WHEN ? IN ('verified', 'override') THEN datetime('now', '+5 hours') ELSE '' END, datetime('now', '+5 hours'))
      ON CONFLICT(entry_date) DO UPDATE SET
        expected_wa_slip_count = excluded.expected_wa_slip_count,
        attached_slip_count = excluded.attached_slip_count,
        status = excluded.status,
        override_reason = excluded.override_reason,
        verified_by = excluded.verified_by,
        verified_at = CASE WHEN excluded.status IN ('verified', 'override') THEN datetime('now', '+5 hours') ELSE '' END,
        updated_at = datetime('now', '+5 hours')
    `).run(d, expectedCount, attachedCount, status, reason, verifiedBy, status);
  };

  if (isCrossCountAccounted(expectedCount, attachedCount, missingCount)) {
    upsertCheck('verified', '', actor);
    writeAuditLog({
      entity_type: 'cross_slip_check',
      entity_id: 0,
      action: 'VERIFY',
      summary: `Cross Slips verified for ${d}: ${attachedCount} attached${missingCount > 0 ? ` + ${missingCount} marked missing in WA` : ''} (WA count: ${expectedCount})`,
      new_snapshot: { entry_date: d, expected_wa_slip_count: expectedCount, attached_slip_count: attachedCount, missing_slip_count: missingCount, status: 'verified' },
      actor
    });
    return getDayBookCrossSlips(d);
  }

  if (isSuperAdmin && overrideReason.length >= 3) {
    upsertCheck('override', overrideReason, actor);
    writeAuditLog({
      entity_type: 'cross_slip_check',
      entity_id: 0,
      action: 'SUPER_ADMIN_OVERRIDE',
      summary: `Super Admin Cross Slips Override (${d}): WA=${expectedCount}, Attached=${attachedCount} — Reason: ${overrideReason}`,
      new_snapshot: { entry_date: d, expected_wa_slip_count: expectedCount, attached_slip_count: attachedCount, status: 'override', override_reason: overrideReason },
      actor
    });
    return getDayBookCrossSlips(d);
  }

  // Save entered count as pending so user sees mismatch clearly, then reject verification
  upsertCheck('pending', '', '');
  const diff = Math.abs(expectedCount - attachedCount);
  const err = new Error(
    `WhatsApp Group count (${expectedCount}) aur Attached slips (${attachedCount}) match nahi ho rahe (Farq: ${diff} slip${diff === 1 ? '' : 's'}). Pehle tamam slips attach karein${isSuperAdmin ? ' ya Super Admin Override Reason likhein' : ''}.`
  );
  err.code = 'CROSS_SLIPS_MISMATCH';
  throw err;
}

function assertCrossSlipsReadyForAction(dateStr, { isSuperAdmin = false, overrideReason = '', actor = '' } = {}) {
  const d = sanitizeDate(dateStr);
  const summary = getCrossSlipCheckSummary(d);
  if (summary.is_verified) {
    return summary;
  }

  // If ALL marked Cross Pairs are 100% resolved (every pair has slip(s) attached OR explicitly marked 'Slip Missing in WA', 0 pending, no mismatch),
  // auto-finalize verification cleanly so Close Day & End Session never stay stuck!
  if (summary.all_pairs_accounted && summary.status !== 'mismatch') {
    db.prepare(`
      INSERT INTO wholesale_daybook_slip_checks (
        entry_date, expected_wa_slip_count, attached_slip_count, status,
        override_reason, verified_by, verified_at, updated_at
      )
      VALUES (?, ?, ?, 'verified', '', ?, datetime('now', '+5 hours'), datetime('now', '+5 hours'))
      ON CONFLICT(entry_date) DO UPDATE SET
        expected_wa_slip_count = excluded.expected_wa_slip_count,
        attached_slip_count = excluded.attached_slip_count,
        status = 'verified',
        override_reason = '',
        verified_by = excluded.verified_by,
        verified_at = datetime('now', '+5 hours'),
        updated_at = datetime('now', '+5 hours')
    `).run(d, summary.attached_slip_count, summary.attached_slip_count, actor || 'Auto');

    writeAuditLog({
      entity_type: 'cross_slip_check',
      entity_id: 0,
      action: 'VERIFY',
      summary: `Cross Slips auto-verified on Close/End (${d}): ${summary.attached_slip_count} attached${summary.missing_slip_count > 0 ? ` + ${summary.missing_slip_count} marked missing in WA` : ''} (all ${summary.paired_count} pairs accounted)`,
      new_snapshot: {
        entry_date: d,
        expected_wa_slip_count: summary.attached_slip_count,
        attached_slip_count: summary.attached_slip_count,
        missing_slip_count: summary.missing_slip_count,
        status: 'verified'
      },
      actor
    });
    return getCrossSlipCheckSummary(d);
  }

  const cleanReason = String(overrideReason || '').trim();
  if (isSuperAdmin && cleanReason.length >= 3) {
    const expectedVal = summary.expected_wa_slip_count !== null ? summary.expected_wa_slip_count : summary.attached_slip_count;
    db.prepare(`
      INSERT INTO wholesale_daybook_slip_checks (
        entry_date, expected_wa_slip_count, attached_slip_count, status,
        override_reason, verified_by, verified_at, updated_at
      )
      VALUES (?, ?, ?, 'override', ?, ?, datetime('now', '+5 hours'), datetime('now', '+5 hours'))
      ON CONFLICT(entry_date) DO UPDATE SET
        attached_slip_count = excluded.attached_slip_count,
        status = 'override',
        override_reason = excluded.override_reason,
        verified_by = excluded.verified_by,
        verified_at = datetime('now', '+5 hours'),
        updated_at = datetime('now', '+5 hours')
    `).run(d, expectedVal, summary.attached_slip_count, cleanReason, actor);

    writeAuditLog({
      entity_type: 'cross_slip_check',
      entity_id: 0,
      action: 'SUPER_ADMIN_OVERRIDE',
      summary: `Super Admin Override on Close/End (${d}): Attached=${summary.attached_slip_count} — Reason: ${cleanReason}`,
      new_snapshot: { entry_date: d, attached_slip_count: summary.attached_slip_count, status: 'override', override_reason: cleanReason },
      actor
    });
    return getCrossSlipCheckSummary(d);
  }

  const msg = summary.pending_pairs_count > 0
    ? `📎 ${summary.pending_pairs_count} Cross Pair(s) ki slip abhi pending hai (${d})! Har pair par slip attach karein ya 'Slip Missing in Group' mark karein.`
    : summary.expected_wa_slip_count === null
      ? `📎 Cross Slips Verification baaqi hai (${d})! Pehle WhatsApp group ki Cross Slips attach aur count confirm karein (0 slips hon to 0 confirm karein).`
      : `📎 Cross Slips count match nahi ho raha (${d}): WhatsApp ${summary.expected_wa_slip_count} vs Attached ${summary.attached_slip_count}. Pehle slips poori attach karein${isSuperAdmin ? ' ya Override Reason likhein' : ''}.`;
  const err = new Error(msg);
  err.code = 'CROSS_SLIPS_REQUIRED';
  err.cross_slips = summary;
  throw err;
}

// ── Post-Dated Cheque (PDC) Tracker ──────────────────────────────────────────
function listCheques({ status = 'all' } = {}) {
  const clauses = ['1=1'];
  const params = [];
  if (status && status !== 'all') {
    clauses.push('c.status = ?');
    params.push(status);
  }
  const today = todayPkt();
  const rows = db.prepare(`
    SELECT
      c.*,
      p.name AS party_name,
      COALESCE(p.city, '') AS party_city,
      COALESCE(p.phone, '') AS party_phone
    FROM wholesale_cheques c
    JOIN wholesale_parties p ON p.id = c.party_id
    WHERE ${clauses.join(' AND ')}
    ORDER BY
      CASE WHEN c.status = 'pending' THEN 0 ELSE 1 END ASC,
      c.due_date ASC,
      c.id DESC
    LIMIT 500
  `).all(...params);

  return rows.map((r) => ({
    ...r,
    is_due_today: r.status === 'pending' && r.due_date === today,
    is_overdue: r.status === 'pending' && r.due_date < today,
    days_until_due: daysBetweenDates(today, r.due_date)
  }));
}

function createCheque(payload, actor = '') {
  const partyId = Number(payload.party_id);
  if (!partyId) throw new Error('Cheque ke liye Party select karna zaroori hai');
  const party = db.prepare('SELECT id, name FROM wholesale_parties WHERE id = ?').get(partyId);
  if (!party) throw new Error('Selected Party nahi mili');

  const chequeNumber = String(payload.cheque_number || '').trim();
  if (!chequeNumber) throw new Error('Cheque number zaroori hai');

  const amount = Number(payload.amount);
  if (!Number.isFinite(amount) || amount <= 0) throw new Error('Valid cheque amount enter karein');

  const direction = payload.direction === 'out' ? 'out' : 'in';
  const issueDate = sanitizeDate(payload.issue_date);
  const dueDate = sanitizeDate(payload.due_date);

  const res = db.prepare(`
    INSERT INTO wholesale_cheques (
      party_id, direction, bank_name, cheque_number, amount,
      issue_date, due_date, status, photo_url, notes, created_by
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)
  `).run(
    partyId,
    direction,
    String(payload.bank_name || '').trim(),
    chequeNumber,
    Math.round(amount * 100) / 100,
    issueDate,
    dueDate,
    String(payload.photo_url || '').trim(),
    String(payload.notes || '').trim(),
    actor
  );

  return listCheques().find((c) => c.id === Number(res.lastInsertRowid));
}

function updateChequeStatus(id, { status, clear_date }, actor = '') {
  const chequeId = Number(id);
  const existing = db.prepare('SELECT * FROM wholesale_cheques WHERE id = ?').get(chequeId);
  if (!existing) throw new Error('Cheque nahi mila');

  const nextStatus = ['pending', 'cleared', 'bounced', 'cancelled'].includes(status) ? status : existing.status;
  if (nextStatus === existing.status) {
    return listCheques().find((c) => c.id === chequeId);
  }

  const effectiveClearDate = sanitizeDate(clear_date || todayPkt());

  db.exec('BEGIN');
  try {
    let linkedDaybookId = existing.cleared_daybook_id;

    // If moving away from 'cleared', reverse its DayBook entry
    if (existing.status === 'cleared' && linkedDaybookId) {
      const dbEntry = db.prepare('SELECT entry_date FROM wholesale_daybook WHERE id = ?').get(linkedDaybookId);
      if (dbEntry) assertDateOpen(dbEntry.entry_date);
      db.prepare('DELETE FROM wholesale_daybook WHERE id = ?').run(linkedDaybookId);
      linkedDaybookId = null;
    }

    // If moving INTO 'cleared', post an Online DayBook payment automatically
    if (nextStatus === 'cleared') {
      assertDateOpen(effectiveClearDate);
      const dbRes = db.prepare(`
        INSERT INTO wholesale_daybook (
          entry_date, direction, payment_mode, amount, party_id,
          entry_type, reference_no, description, photo_url, created_by
        )
        VALUES (?, ?, 'online', ?, ?, 'party_payment', ?, ?, ?, ?)
      `).run(
        effectiveClearDate,
        existing.direction,
        existing.amount,
        existing.party_id,
        `CHQ-${existing.cheque_number}`,
        `PDC Cheque Cleared (${existing.bank_name || 'Bank'})`,
        existing.photo_url || '',
        actor
      );
      linkedDaybookId = Number(dbRes.lastInsertRowid);
    }

    db.prepare(`
      UPDATE wholesale_cheques
      SET status = ?, cleared_daybook_id = ?, updated_at = datetime('now', '+5 hours')
      WHERE id = ?
    `).run(nextStatus, linkedDaybookId, chequeId);

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  writeAuditLog({
    entity_type: 'cheque',
    entity_id: chequeId,
    action: 'CHEQUE_STATUS',
    summary: `Cheque #${existing.cheque_number} (Rs. ${fmtNum(existing.amount)}) status: ${existing.status.toUpperCase()} → ${nextStatus.toUpperCase()}`,
    old_snapshot: existing,
    new_snapshot: { status: nextStatus },
    actor
  });

  return listCheques().find((c) => c.id === chequeId);
}

function deleteCheque(id, actor = '') {
  const chequeId = Number(id);
  const existing = db.prepare('SELECT * FROM wholesale_cheques WHERE id = ?').get(chequeId);
  if (!existing) throw new Error('Cheque nahi mila');
  if (existing.status === 'cleared' && existing.cleared_daybook_id) {
    throw new Error('Cleared cheque delete karne se pehle status ko Pending ya Cancelled par wapas karein');
  }
  db.prepare('DELETE FROM wholesale_cheques WHERE id = ?').run(chequeId);
  writeAuditLog({
    entity_type: 'cheque',
    entity_id: chequeId,
    action: 'DELETE',
    summary: `PDC Cheque #${existing.cheque_number} (Rs. ${fmtNum(existing.amount)}) deleted`,
    old_snapshot: existing,
    actor
  });
  return { deleted: true, id: chequeId };
}

// ── Weekly Payment Reminder & Vasooli Schedule ───────────────────────────────
function getVasooliSchedule() {
  const today = todayPkt();
  const todayDay = todayWeekdayPkt();
  const receivables = listParties({ type: 'receivable' });

  const enriched = receivables.map((p) => {
    const vDay = p.vasooli_day || '';
    const daysUnpaid = Number(p.days_since_payment) || 0;
    const isScheduledToday = vDay === todayDay || (vDay === 'Weekly' && daysUnpaid >= 7) || (!vDay && daysUnpaid >= 7);
    const agingBucket = daysUnpaid > 30 ? '30+d' : daysUnpaid >= 15 ? '15-30d' : daysUnpaid >= 8 ? '8-14d' : '0-7d';
    return {
      ...p,
      is_due_today: isScheduledToday,
      aging_bucket: agingBucket
    };
  });

  // Sort: Overdue/Stuck + Due Today first, then highest balance
  enriched.sort((a, b) => {
    if (a.is_due_today !== b.is_due_today) return a.is_due_today ? -1 : 1;
    return b.net_balance - a.net_balance;
  });

  const dueCheques = listCheques({ status: 'pending' }).filter((c) => c.due_date <= shiftDateIso(today, 3));

  return {
    today_date: today,
    today_weekday: todayDay,
    parties: enriched,
    due_today_count: enriched.filter((p) => p.is_due_today && !p.reminded_today).length,
    stuck_15d_count: enriched.filter((p) => p.days_since_payment >= 15).length,
    due_cheques: dueCheques
  };
}

function shiftDateIso(ymd, days) {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + days)).toISOString().slice(0, 10);
}

function getMondayOfWeek(ymd) {
  const clean = sanitizeDate(ymd);
  const [y, m, d] = clean.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
  const dow = dt.getUTCDay(); // 0=Sun, 1=Mon..6=Sat
  const diff = dow === 0 ? -6 : 1 - dow;
  return shiftDateIso(clean, diff);
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAY_ORDER = {
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
  sunday: 7
};

function formatWeekRangeLabel(startYmd, endYmd) {
  const [, sm, sd] = startYmd.split('-').map(Number);
  const [, em, ed] = endYmd.split('-').map(Number);
  const sMon = SHORT_MONTHS[(sm || 1) - 1] || '';
  const eMon = SHORT_MONTHS[(em || 1) - 1] || '';
  const sDay = String(sd || 1).padStart(2, '0');
  const eDay = String(ed || 1).padStart(2, '0');
  if (sm === em) return `${sDay}–${eDay} ${sMon}`;
  return `${sDay} ${sMon} – ${eDay} ${eMon}`;
}

// ── Week-Wise Manager Recovery Scoreboard & 4-Week Trend ─────────────────────
function getManagerWeeklyRecovery({ week_start = '', weeks = 4 } = {}) {
  const today = todayPkt();
  const currentWeekStart = getMondayOfWeek(today);
  const weekStart = week_start ? getMondayOfWeek(week_start) : currentWeekStart;
  const weekEnd = shiftDateIso(weekStart, 6);
  const prevWeekStart = shiftDateIso(weekStart, -7);
  const nextWeekStart = shiftDateIso(weekStart, 7);
  const weeksCount = Math.min(8, Math.max(2, Number(weeks) || 4));

  const isCurrentWeek = weekStart === currentWeekStart;
  const isPastWeek = weekEnd < today;
  const isFutureWeek = weekStart > today;
  const todayWeekday = todayWeekdayPkt();
  const todayDowIdx = WEEKDAY_ORDER[String(todayWeekday || '').toLowerCase()] || 1;

  // Build ordered trailing weeks ending at selected weekStart (oldest -> newest)
  const trendWeeks = [];
  for (let i = weeksCount - 1; i >= 0; i -= 1) {
    const ws = shiftDateIso(weekStart, -7 * i);
    const we = shiftDateIso(ws, 6);
    trendWeeks.push({
      week_start: ws,
      week_end: we,
      label: formatWeekRangeLabel(ws, we),
      short_label: ws === currentWeekStart ? 'This Wk' : (ws === shiftDateIso(currentWeekStart, -7) ? 'Last Wk' : formatWeekRangeLabel(ws, we)),
      is_selected: ws === weekStart,
      is_current: ws === currentWeekStart
    });
  }
  const trendStart = trendWeeks[0].week_start;

  // 1. Live active parties + exact zero-drift opening balance entering Monday of selected week
  const currentParties = listParties({ includeInactive: false });
  const openingDate = shiftDateIso(weekStart, -1);
  const openingParties = listParties({ includeInactive: true, upToDate: openingDate });
  const openingMap = new Map();
  for (const op of openingParties) {
    openingMap.set(Number(op.id), Number(op.net_balance) || 0);
  }

  // Party lookup for manager attribution across all trailing weeks
  const partyById = new Map();
  for (const p of currentParties) {
    partyById.set(Number(p.id), p);
  }

  // 2. Single lightweight SQL scan of Daybook IN entries across [trendStart .. weekEnd]
  const inRows = db.prepare(`
    SELECT id, party_id, entry_date, payment_mode, amount, reference_no, description
    FROM wholesale_daybook
    WHERE party_id IS NOT NULL
      AND direction = 'in'
      AND entry_date >= ?
      AND entry_date <= ?
    ORDER BY entry_date DESC, id DESC
  `).all(trendStart, weekEnd);

  const selectedPartyPay = new Map();
  // trendByMgrWeek: managerKey -> weekStart -> { recovered, cash_in, online_in, cross_in, paidPartyIds: Set }
  const trendByMgrWeek = new Map();
  const overallTrendByWeek = new Map();
  for (const tw of trendWeeks) {
    overallTrendByWeek.set(tw.week_start, {
      week_start: tw.week_start,
      week_end: tw.week_end,
      label: tw.label,
      short_label: tw.short_label,
      is_selected: tw.is_selected,
      is_current: tw.is_current,
      recovered: 0,
      cash_in: 0,
      online_in: 0,
      cross_in: 0,
      paidPartyIds: new Set()
    });
  }

  const getMgrKeysForParty = (p) => {
    const keys = [];
    const primary = String(p?.assigned_manager_name || '').trim();
    const secondary = String(p?.secondary_manager_name || '').trim();
    const pKey = primary ? primary.toLowerCase() : '__unassigned__';
    keys.push(pKey);
    if (secondary && secondary.toLowerCase() !== pKey) {
      keys.push(secondary.toLowerCase());
    }
    return keys;
  };

  for (const r of inRows) {
    const pid = Number(r.party_id);
    const amt = Number(r.amount) || 0;
    if (amt <= 0) continue;
    const mode = String(r.payment_mode || 'cash').toLowerCase();
    const isDiscount = mode === 'discount';
    const isReal = !isDiscount;
    const rowMonday = getMondayOfWeek(r.entry_date);

    // Selected week per-party breakdown
    if (r.entry_date >= weekStart && r.entry_date <= weekEnd) {
      if (!selectedPartyPay.has(pid)) {
        selectedPartyPay.set(pid, {
          cash_in: 0,
          online_in: 0,
          cross_in: 0,
          discount_in: 0,
          recovered: 0,
          payment_count: 0,
          last_week_payment_date: '',
          payments: []
        });
      }
      const acc = selectedPartyPay.get(pid);
      if (mode === 'online') acc.online_in += amt;
      else if (mode === 'cross') acc.cross_in += amt;
      else if (mode === 'discount') acc.discount_in += amt;
      else acc.cash_in += amt;

      if (isReal) {
        acc.recovered += amt;
        acc.payment_count += 1;
        if (!acc.last_week_payment_date || r.entry_date > acc.last_week_payment_date) {
          acc.last_week_payment_date = r.entry_date;
        }
      }
      if (acc.payments.length < 15) {
        acc.payments.push({
          id: r.id,
          date: r.entry_date,
          mode,
          amount: Math.round(amt * 100) / 100,
          ref: r.reference_no || '',
          note: r.description || ''
        });
      }
    }

    // 4-Week trend accumulation (Real Cash+Online+Cross recovery only)
    // Credit BOTH Primary & 2nd Support Manager, while overallTrend counts each payment ONCE!
    if (isReal && overallTrendByWeek.has(rowMonday)) {
      const partyObj = partyById.get(pid);
      if (!partyObj) continue;
      const mgrKeys = getMgrKeysForParty(partyObj);
      for (const mKey of mgrKeys) {
        if (!trendByMgrWeek.has(mKey)) trendByMgrWeek.set(mKey, new Map());
        const mMap = trendByMgrWeek.get(mKey);
        if (!mMap.has(rowMonday)) {
          mMap.set(rowMonday, { recovered: 0, cash_in: 0, online_in: 0, cross_in: 0, paidPartyIds: new Set() });
        }
        const cell = mMap.get(rowMonday);
        cell.recovered += amt;
        if (mode === 'online') cell.online_in += amt;
        else if (mode === 'cross') cell.cross_in += amt;
        else cell.cash_in += amt;
        cell.paidPartyIds.add(pid);
      }

      const ov = overallTrendByWeek.get(rowMonday);
      ov.recovered += amt;
      if (mode === 'online') ov.online_in += amt;
      else if (mode === 'cross') ov.cross_in += amt;
      else ov.cash_in += amt;
      ov.paidPartyIds.add(pid);
    }
  }

  // 3. Selected week bills (Credit Sales & Maal Wapsi/Returns) per party
  const weekBillRows = db.prepare(`
    SELECT
      party_id,
      COALESCE(SUM(CASE WHEN bill_category = 'sale' AND payment_terms = 'credit' THEN total_amount ELSE 0 END), 0) AS week_credit_sales,
      COALESCE(SUM(CASE WHEN bill_category = 'sale_return' THEN total_amount ELSE 0 END), 0) AS week_sale_returns
    FROM wholesale_bills
    WHERE party_id IS NOT NULL
      AND COALESCE(is_void, 0) = 0
      AND COALESCE(is_hold, 0) = 0
      AND bill_date >= ?
      AND bill_date <= ?
    GROUP BY party_id
  `).all(weekStart, weekEnd);

  const weekBillsByParty = new Map();
  for (const br of weekBillRows) {
    weekBillsByParty.set(Number(br.party_id), {
      week_credit_sales: Number(br.week_credit_sales) || 0,
      week_sale_returns: Number(br.week_sale_returns) || 0
    });
  }

  // 4. Build Manager Groups + Party Status Classification
  const managerMap = new Map();
  const ensureManager = (key, displayName, phone, isUnassigned) => {
    if (!managerMap.has(key)) {
      managerMap.set(key, {
        manager_key: key,
        manager_name: displayName,
        manager_phone: phone || '',
        is_unassigned: Boolean(isUnassigned),
        total_parties: 0,
        primary_parties_count: 0,
        support_parties_count: 0,
        shared_primary_count: 0,
        paid_parties_count: 0,
        unpaid_parties_count: 0,
        missed_count: 0,
        due_today_count: 0,
        upcoming_count: 0,
        new_bill_count: 0,
        opening_receivable: 0,
        current_receivable: 0,
        week_recovered: 0,
        week_cash_in: 0,
        week_online_in: 0,
        week_cross_in: 0,
        week_discount_in: 0,
        week_sale_returns: 0,
        week_credit_sales: 0,
        unpaid_balance_total: 0,
        missed_balance_total: 0,
        parties: []
      });
    }
    const g = managerMap.get(key);
    if (!g.manager_phone && phone) g.manager_phone = phone;
    return g;
  };

  const STATUS_SORT_RANK = {
    missed: 1,
    due_today: 2,
    pending: 3,
    upcoming: 4,
    new_bill: 5,
    recovered: 6,
    cleared: 7
  };

  // Unique-party Shop Totals (NEVER double-counted when a party has 2 managers!)
  const totals = {
    total_parties: 0,
    shared_parties_count: 0,
    paid_parties_count: 0,
    unpaid_parties_count: 0,
    missed_count: 0,
    due_today_count: 0,
    upcoming_count: 0,
    opening_receivable: 0,
    current_receivable: 0,
    week_recovered: 0,
    week_cash_in: 0,
    week_online_in: 0,
    week_cross_in: 0,
    week_discount_in: 0,
    week_sale_returns: 0,
    week_credit_sales: 0,
    unpaid_balance_total: 0,
    missed_balance_total: 0
  };

  const attachPartyToManager = (mgr, entry, role, openingBal, currentBal, weekRec, pay, wb) => {
    mgr.parties.push(entry);
    mgr.total_parties += 1;
    if (role === 'secondary') {
      mgr.support_parties_count += 1;
    } else {
      mgr.primary_parties_count += 1;
      if (entry.secondary_manager_name) mgr.shared_primary_count += 1;
    }
    if (entry.paid_this_week) {
      mgr.paid_parties_count += 1;
    } else {
      mgr.unpaid_parties_count += 1;
      mgr.unpaid_balance_total += Math.max(0, currentBal);
      if (entry.week_status === 'missed') {
        mgr.missed_count += 1;
        mgr.missed_balance_total += Math.max(0, currentBal);
      } else if (entry.week_status === 'due_today') {
        mgr.due_today_count += 1;
      } else if (entry.week_status === 'upcoming') {
        mgr.upcoming_count += 1;
      } else if (entry.week_status === 'new_bill') {
        mgr.new_bill_count += 1;
      }
    }
    mgr.opening_receivable += Math.max(0, openingBal);
    mgr.current_receivable += Math.max(0, currentBal);
    mgr.week_recovered += weekRec;
    mgr.week_cash_in += pay.cash_in;
    mgr.week_online_in += pay.online_in;
    mgr.week_cross_in += pay.cross_in;
    mgr.week_discount_in += pay.discount_in;
    mgr.week_sale_returns += wb.week_sale_returns;
    mgr.week_credit_sales += wb.week_credit_sales;
  };

  for (const p of currentParties) {
    const pid = Number(p.id);
    const pay = selectedPartyPay.get(pid) || {
      cash_in: 0, online_in: 0, cross_in: 0, discount_in: 0, recovered: 0, payment_count: 0, last_week_payment_date: '', payments: []
    };
    const wb = weekBillsByParty.get(pid) || { week_credit_sales: 0, week_sale_returns: 0 };
    const openingBal = Number(openingMap.get(pid)) || 0;
    const currentBal = Number(p.net_balance) || 0;
    const weekRec = Number(pay.recovered) || 0;

    // Exclude pure vendors unless they owe money or sent recovery
    if (p.party_type === 'vendor' && currentBal <= 0.01 && openingBal <= 0.01 && weekRec <= 0) continue;
    // Exclude settled cash customers with zero activity/balance in this week
    if (p.party_type === 'cash_customer' && currentBal <= 0.01 && openingBal <= 0.01 && weekRec <= 0) continue;

    // Must have opening receivable, current receivable, or recovery/return activity in selected week
    const hasDueOrActivity = openingBal > 0.01 || currentBal > 0.01 || weekRec > 0 || pay.discount_in > 0 || wb.week_sale_returns > 0;
    if (!hasDueOrActivity) continue;

    const rawMgr = String(p.assigned_manager_name || '').trim();
    const rawSecMgr = String(p.secondary_manager_name || '').trim();
    const mKey = rawMgr ? rawMgr.toLowerCase() : '__unassigned__';
    const secKey = rawSecMgr ? rawSecMgr.toLowerCase() : '';
    const hasDistinctSecondary = Boolean(rawSecMgr && secKey !== mKey);

    const primaryMgr = ensureManager(mKey, rawMgr || 'Unassigned Parties', p.assigned_manager_phone || '', !rawMgr);

    const vDay = String(p.vasooli_day || '').trim();
    const partyDowIdx = WEEKDAY_ORDER[vDay.toLowerCase()] || 0;
    const paidThisWeek = weekRec > 0;

    let weekStatus = 'pending';
    if (paidThisWeek) {
      weekStatus = currentBal <= 0.01 ? 'cleared' : 'recovered';
    } else if (openingBal <= 0.01 && wb.week_credit_sales > 0) {
      weekStatus = 'new_bill';
    } else if (isPastWeek) {
      weekStatus = (openingBal > 0.01 || currentBal > 0.01) ? 'missed' : 'cleared';
    } else if (isFutureWeek) {
      weekStatus = 'upcoming';
    } else {
      // Current active week
      if (partyDowIdx > 0) {
        if (partyDowIdx < todayDowIdx) weekStatus = 'missed';
        else if (partyDowIdx === todayDowIdx) weekStatus = 'due_today';
        else weekStatus = 'upcoming';
      } else {
        weekStatus = (Number(p.days_since_payment) || 0) >= 15 ? 'missed' : 'pending';
      }
    }

    const baseEntry = {
      id: pid,
      name: p.name,
      city: p.city || '',
      phone: p.phone || '',
      vasooli_day: vDay,
      assigned_manager_name: rawMgr,
      assigned_manager_phone: p.assigned_manager_phone || '',
      secondary_manager_name: hasDistinctSecondary ? rawSecMgr : '',
      secondary_manager_phone: hasDistinctSecondary ? (p.secondary_manager_phone || '') : '',
      opening_week_balance: Math.round(openingBal * 100) / 100,
      net_balance: Math.round(currentBal * 100) / 100,
      days_since_payment: Number(p.days_since_payment) || 0,
      last_payment_date: p.last_payment_date || '',
      paid_this_week: paidThisWeek,
      week_status: weekStatus,
      week_recovered: Math.round(weekRec * 100) / 100,
      week_cash_in: Math.round(pay.cash_in * 100) / 100,
      week_online_in: Math.round(pay.online_in * 100) / 100,
      week_cross_in: Math.round(pay.cross_in * 100) / 100,
      week_discount_in: Math.round(pay.discount_in * 100) / 100,
      week_credit_sales: Math.round(wb.week_credit_sales * 100) / 100,
      week_sale_returns: Math.round(wb.week_sale_returns * 100) / 100,
      payment_count: pay.payment_count,
      last_week_payment_date: pay.last_week_payment_date,
      payments: pay.payments
    };

    // 1) Credit Primary Manager
    attachPartyToManager(
      primaryMgr,
      {
        ...baseEntry,
        manager_role: 'primary',
        co_manager_name: hasDistinctSecondary ? rawSecMgr : ''
      },
      'primary',
      openingBal, currentBal, weekRec, pay, wb
    );

    // 2) Credit 2nd / Support Manager (if attached) so BOTH managers' weekly recovery updates together!
    if (hasDistinctSecondary) {
      const secondaryMgr = ensureManager(secKey, rawSecMgr, p.secondary_manager_phone || '', false);
      attachPartyToManager(
        secondaryMgr,
        {
          ...baseEntry,
          manager_role: 'secondary',
          co_manager_name: rawMgr || 'Unassigned'
        },
        'secondary',
        openingBal, currentBal, weekRec, pay, wb
      );
    }

    // 3) Accumulate Unique Shop Totals ONCE per party (zero double-counting!)
    totals.total_parties += 1;
    if (hasDistinctSecondary) totals.shared_parties_count += 1;
    if (paidThisWeek) {
      totals.paid_parties_count += 1;
    } else {
      totals.unpaid_parties_count += 1;
      totals.unpaid_balance_total += Math.max(0, currentBal);
      if (weekStatus === 'missed') {
        totals.missed_count += 1;
        totals.missed_balance_total += Math.max(0, currentBal);
      } else if (weekStatus === 'due_today') {
        totals.due_today_count += 1;
      } else if (weekStatus === 'upcoming') {
        totals.upcoming_count += 1;
      }
    }
    totals.opening_receivable += Math.max(0, openingBal);
    totals.current_receivable += Math.max(0, currentBal);
    totals.week_recovered += weekRec;
    totals.week_cash_in += pay.cash_in;
    totals.week_online_in += pay.online_in;
    totals.week_cross_in += pay.cross_in;
    totals.week_discount_in += pay.discount_in;
    totals.week_sale_returns += wb.week_sale_returns;
    totals.week_credit_sales += wb.week_credit_sales;
  }

  // Finalize manager arrays, percentages, sorting, and 4-week trends
  const managers = Array.from(managerMap.values()).map((m) => {
    m.parties.sort((a, b) => {
      const ra = STATUS_SORT_RANK[a.week_status] || 99;
      const rb = STATUS_SORT_RANK[b.week_status] || 99;
      if (ra !== rb) return ra - rb;
      if (a.paid_this_week && b.paid_this_week) return b.week_recovered - a.week_recovered;
      return b.net_balance - a.net_balance;
    });

    const mTrendMap = trendByMgrWeek.get(m.manager_key) || new Map();
    const weekly_trend = trendWeeks.map((tw) => {
      const cell = mTrendMap.get(tw.week_start);
      return {
        week_start: tw.week_start,
        week_end: tw.week_end,
        label: tw.label,
        short_label: tw.short_label,
        is_selected: tw.is_selected,
        is_current: tw.is_current,
        recovered: Math.round((cell?.recovered || 0) * 100) / 100,
        cash_in: Math.round((cell?.cash_in || 0) * 100) / 100,
        online_in: Math.round((cell?.online_in || 0) * 100) / 100,
        paid_parties_count: cell ? cell.paidPartyIds.size : 0
      };
    });

    const openingRec = Math.round(m.opening_receivable * 100) / 100;
    const weekRec = Math.round(m.week_recovered * 100) / 100;
    const dueBaseCount = Math.max(0, m.total_parties - m.new_bill_count);
    const partyRecoveryPct = dueBaseCount > 0 ? Math.min(100, Math.round((m.paid_parties_count / dueBaseCount) * 100)) : (m.paid_parties_count > 0 ? 100 : 0);
    const amountRecoveryPct = openingRec > 0 ? Math.round((weekRec / openingRec) * 100) : (weekRec > 0 ? 100 : 0);

    return {
      ...m,
      opening_receivable: openingRec,
      current_receivable: Math.round(m.current_receivable * 100) / 100,
      week_recovered: weekRec,
      week_cash_in: Math.round(m.week_cash_in * 100) / 100,
      week_online_in: Math.round(m.week_online_in * 100) / 100,
      week_cross_in: Math.round(m.week_cross_in * 100) / 100,
      week_discount_in: Math.round(m.week_discount_in * 100) / 100,
      week_sale_returns: Math.round(m.week_sale_returns * 100) / 100,
      week_credit_sales: Math.round(m.week_credit_sales * 100) / 100,
      unpaid_balance_total: Math.round(m.unpaid_balance_total * 100) / 100,
      missed_balance_total: Math.round(m.missed_balance_total * 100) / 100,
      party_recovery_pct: partyRecoveryPct,
      amount_recovery_pct: amountRecoveryPct,
      weekly_trend
    };
  });

  managers.sort((a, b) => {
    if (a.is_unassigned !== b.is_unassigned) return a.is_unassigned ? 1 : -1;
    if (b.week_recovered !== a.week_recovered) return b.week_recovered - a.week_recovered;
    return b.current_receivable - a.current_receivable;
  });

  // Round unique shop totals (already deduplicated by party_id above!)
  totals.opening_receivable = Math.round(totals.opening_receivable * 100) / 100;
  totals.current_receivable = Math.round(totals.current_receivable * 100) / 100;
  totals.week_recovered = Math.round(totals.week_recovered * 100) / 100;
  totals.week_cash_in = Math.round(totals.week_cash_in * 100) / 100;
  totals.week_online_in = Math.round(totals.week_online_in * 100) / 100;
  totals.week_cross_in = Math.round(totals.week_cross_in * 100) / 100;
  totals.week_discount_in = Math.round(totals.week_discount_in * 100) / 100;
  totals.week_sale_returns = Math.round(totals.week_sale_returns * 100) / 100;
  totals.week_credit_sales = Math.round(totals.week_credit_sales * 100) / 100;
  totals.unpaid_balance_total = Math.round(totals.unpaid_balance_total * 100) / 100;
  totals.missed_balance_total = Math.round(totals.missed_balance_total * 100) / 100;
  totals.party_recovery_pct = totals.total_parties > 0 ? Math.round((totals.paid_parties_count / totals.total_parties) * 100) : 0;
  totals.amount_recovery_pct = totals.opening_receivable > 0 ? Math.round((totals.week_recovered / totals.opening_receivable) * 100) : (totals.week_recovered > 0 ? 100 : 0);

  const overall_trend = trendWeeks.map((tw) => {
    const ov = overallTrendByWeek.get(tw.week_start);
    return {
      week_start: tw.week_start,
      week_end: tw.week_end,
      label: tw.label,
      short_label: tw.short_label,
      is_selected: tw.is_selected,
      is_current: tw.is_current,
      recovered: Math.round((ov?.recovered || 0) * 100) / 100,
      cash_in: Math.round((ov?.cash_in || 0) * 100) / 100,
      online_in: Math.round((ov?.online_in || 0) * 100) / 100,
      paid_parties_count: ov ? ov.paidPartyIds.size : 0
    };
  });

  return {
    today_date: today,
    today_weekday: todayWeekday,
    week_start: weekStart,
    week_end: weekEnd,
    week_label: formatWeekRangeLabel(weekStart, weekEnd),
    prev_week_start: prevWeekStart,
    next_week_start: nextWeekStart,
    current_week_start: currentWeekStart,
    is_current_week: isCurrentWeek,
    is_past_week: isPastWeek,
    is_future_week: isFutureWeek,
    trend_weeks: trendWeeks,
    overall_trend,
    totals,
    managers
  };
}

// ── Monthly / Date-Range Analytics & Stuck Aging Summary ─────────────────────
function getAnalytics({ from = '', to = '' } = {}) {
  const today = todayPkt();
  const startDate = from ? sanitizeDate(from) : `${today.slice(0, 8)}01`;
  const endDate = to ? sanitizeDate(to) : today;

  const billAgg = db.prepare(`
    SELECT
      COALESCE(SUM(CASE WHEN COALESCE(is_void, 0) = 0 AND COALESCE(is_hold, 0) = 0 AND bill_category = 'sale' AND payment_terms = 'cash' THEN total_amount ELSE 0 END), 0) AS cash_sales,
      COUNT(CASE WHEN COALESCE(is_void, 0) = 0 AND COALESCE(is_hold, 0) = 0 AND bill_category = 'sale' AND payment_terms = 'cash' THEN 1 END) AS cash_sales_count,
      COALESCE(SUM(CASE WHEN COALESCE(is_void, 0) = 0 AND COALESCE(is_hold, 0) = 0 AND bill_category = 'sale' AND payment_terms = 'credit' THEN total_amount ELSE 0 END), 0) AS credit_sales,
      COUNT(CASE WHEN COALESCE(is_void, 0) = 0 AND COALESCE(is_hold, 0) = 0 AND bill_category = 'sale' AND payment_terms = 'credit' THEN 1 END) AS credit_sales_count,
      COALESCE(SUM(CASE WHEN COALESCE(is_void, 0) = 0 AND COALESCE(is_hold, 0) = 0 AND bill_category = 'sale_return' THEN total_amount ELSE 0 END), 0) AS sale_returns,
      COALESCE(SUM(CASE WHEN COALESCE(is_void, 0) = 0 AND COALESCE(is_hold, 0) = 0 AND bill_category = 'purchase' AND payment_terms = 'credit' THEN total_amount ELSE 0 END), 0) AS credit_purchases,
      COALESCE(SUM(CASE WHEN COALESCE(is_void, 0) = 0 AND COALESCE(is_hold, 0) = 0 AND bill_category = 'purchase' AND payment_terms = 'cash' THEN total_amount ELSE 0 END), 0) AS cash_purchases,
      COALESCE(SUM(CASE WHEN COALESCE(is_void, 0) = 0 AND COALESCE(is_hold, 0) = 0 AND bill_category = 'purchase_return' THEN total_amount ELSE 0 END), 0) AS purchase_returns,
      COUNT(CASE WHEN COALESCE(is_void, 0) = 1 THEN 1 END) AS void_bills_count
    FROM wholesale_bills
    WHERE bill_date >= ? AND bill_date <= ?
  `).get(startDate, endDate);

  const daybookAgg = db.prepare(`
    SELECT
      COALESCE(SUM(CASE WHEN direction = 'in' AND payment_mode = 'cash' THEN amount ELSE 0 END), 0) AS cash_in,
      COALESCE(SUM(CASE WHEN direction = 'in' AND payment_mode = 'online' THEN amount ELSE 0 END), 0) AS online_in,
      COALESCE(SUM(CASE WHEN direction = 'in' AND payment_mode = 'discount' THEN amount ELSE 0 END), 0) AS discount_in,
      COALESCE(SUM(CASE WHEN direction = 'out' AND payment_mode = 'cash' THEN amount ELSE 0 END), 0) AS cash_out,
      COALESCE(SUM(CASE WHEN direction = 'out' AND payment_mode = 'online' THEN amount ELSE 0 END), 0) AS online_out,
      COALESCE(SUM(CASE WHEN direction = 'out' AND payment_mode = 'discount' THEN amount ELSE 0 END), 0) AS discount_out,
      COALESCE(SUM(CASE WHEN direction = 'out' AND party_id IS NULL AND payment_mode != 'discount' THEN amount ELSE 0 END), 0) AS shop_expenses
    FROM wholesale_daybook
    WHERE entry_date >= ? AND entry_date <= ?
  `).get(startDate, endDate);

  // Daily breakdown rows across [startDate..endDate]
  const dailyBills = db.prepare(`
    SELECT
      bill_date AS dt,
      SUM(CASE WHEN COALESCE(is_void, 0) = 0 AND COALESCE(is_hold, 0) = 0 AND bill_category = 'sale' AND payment_terms = 'cash' THEN total_amount ELSE 0 END) AS cash_sales,
      SUM(CASE WHEN COALESCE(is_void, 0) = 0 AND COALESCE(is_hold, 0) = 0 AND bill_category = 'sale' AND payment_terms = 'credit' THEN total_amount ELSE 0 END) AS credit_sales,
      SUM(CASE WHEN COALESCE(is_void, 0) = 0 AND COALESCE(is_hold, 0) = 0 AND bill_category = 'purchase' THEN total_amount ELSE 0 END) AS purchases
    FROM wholesale_bills
    WHERE bill_date >= ? AND bill_date <= ?
    GROUP BY bill_date
  `).all(startDate, endDate);

  const dailyDaybook = db.prepare(`
    SELECT
      entry_date AS dt,
      SUM(CASE WHEN direction = 'in' AND payment_mode != 'discount' THEN amount ELSE 0 END) AS total_in,
      SUM(CASE WHEN direction = 'out' AND payment_mode != 'discount' THEN amount ELSE 0 END) AS total_out,
      SUM(CASE WHEN direction = 'out' AND party_id IS NULL AND payment_mode != 'discount' THEN amount ELSE 0 END) AS expenses
    FROM wholesale_daybook
    WHERE entry_date >= ? AND entry_date <= ?
    GROUP BY entry_date
  `).all(startDate, endDate);

  const dayMap = new Map();
  for (const r of dailyBills) {
    dayMap.set(r.dt, {
      date: r.dt,
      cash_sales: r.cash_sales || 0,
      credit_sales: r.credit_sales || 0,
      purchases: r.purchases || 0,
      total_in: 0,
      total_out: 0,
      expenses: 0
    });
  }
  for (const r of dailyDaybook) {
    const cur = dayMap.get(r.dt) || { date: r.dt, cash_sales: 0, credit_sales: 0, purchases: 0, total_in: 0, total_out: 0, expenses: 0 };
    cur.total_in = r.total_in || 0;
    cur.total_out = r.total_out || 0;
    cur.expenses = r.expenses || 0;
    dayMap.set(r.dt, cur);
  }
  const dailyRows = Array.from(dayMap.values()).sort((a, b) => b.date.localeCompare(a.date));

  // Receivable Aging Buckets
  const receivables = listParties({ type: 'receivable' });
  const aging = {
    fresh_0_7: { count: 0, amount: 0 },
    due_8_14: { count: 0, amount: 0 },
    warning_15_30: { count: 0, amount: 0 },
    stuck_30_plus: { count: 0, amount: 0 }
  };
  for (const p of receivables) {
    const d = p.days_since_payment;
    if (d > 30) { aging.stuck_30_plus.count += 1; aging.stuck_30_plus.amount += p.net_balance; }
    else if (d >= 15) { aging.warning_15_30.count += 1; aging.warning_15_30.amount += p.net_balance; }
    else if (d >= 8) { aging.due_8_14.count += 1; aging.due_8_14.amount += p.net_balance; }
    else { aging.fresh_0_7.count += 1; aging.fresh_0_7.amount += p.net_balance; }
  }

  return {
    from: startDate,
    to: endDate,
    bills: billAgg,
    daybook: daybookAgg,
    net_total_sales: (billAgg.cash_sales || 0) + (billAgg.credit_sales || 0) - (billAgg.sale_returns || 0),
    net_total_purchases: (billAgg.credit_purchases || 0) + (billAgg.cash_purchases || 0) - (billAgg.purchase_returns || 0),
    daily_rows: dailyRows,
    aging,
    stuck_parties: receivables.filter((p) => p.days_since_payment >= 15).sort((a, b) => b.days_since_payment - a.days_since_payment)
  };
}

// ── Daily Cross-Check Summary & Bulk Verify ──────────────────────────────────
function getDailySummary(dateStr) {
  const d = sanitizeDate(dateStr);

  const billStats = db.prepare(`
    SELECT
      COUNT(CASE WHEN COALESCE(is_void, 0) = 0 AND COALESCE(is_hold, 0) = 0 AND bill_category = 'sale' AND payment_terms = 'cash' THEN 1 END) AS cash_sales_count,
      COALESCE(SUM(CASE WHEN COALESCE(is_void, 0) = 0 AND COALESCE(is_hold, 0) = 0 AND bill_category = 'sale' AND payment_terms = 'cash' THEN total_amount ELSE 0 END), 0) AS cash_sales_total,
      COALESCE(SUM(CASE
        WHEN COALESCE(is_void, 0) = 0 AND COALESCE(is_hold, 0) = 0 AND bill_category = 'sale' AND payment_terms = 'cash' THEN
          CASE
            WHEN (COALESCE(paid_cash, 0) + COALESCE(paid_online, 0)) > 0 THEN COALESCE(paid_cash, 0)
            ELSE MAX(0, total_amount - COALESCE(return_amount, 0))
          END
        ELSE 0
      END), 0) AS cash_sales_physical_cash,
      COALESCE(SUM(CASE
        WHEN COALESCE(is_void, 0) = 0 AND COALESCE(is_hold, 0) = 0 AND bill_category = 'sale' AND payment_terms = 'cash' THEN COALESCE(paid_online, 0)
        ELSE 0
      END), 0) AS cash_sales_online_total,
      COUNT(CASE WHEN COALESCE(is_void, 0) = 0 AND COALESCE(is_hold, 0) = 0 AND bill_category = 'sale' AND payment_terms = 'credit' THEN 1 END) AS credit_sales_count,
      COALESCE(SUM(CASE WHEN COALESCE(is_void, 0) = 0 AND COALESCE(is_hold, 0) = 0 AND bill_category = 'sale' AND payment_terms = 'credit' THEN total_amount ELSE 0 END), 0) AS credit_sales_total,
      COUNT(CASE WHEN COALESCE(is_void, 0) = 0 AND COALESCE(is_hold, 0) = 0 AND bill_category = 'purchase' THEN 1 END) AS purchases_count,
      COALESCE(SUM(CASE WHEN COALESCE(is_void, 0) = 0 AND COALESCE(is_hold, 0) = 0 AND bill_category = 'purchase' THEN total_amount ELSE 0 END), 0) AS purchases_total,
      COALESCE(SUM(CASE WHEN COALESCE(is_void, 0) = 0 AND COALESCE(is_hold, 0) = 0 AND bill_category = 'purchase' AND payment_terms = 'cash' THEN total_amount ELSE 0 END), 0) AS cash_purchases_total,
      COUNT(CASE WHEN COALESCE(is_void, 0) = 1 THEN 1 END) AS void_bills_count,
      COUNT(CASE WHEN COALESCE(is_hold, 0) = 1 THEN 1 END) AS hold_bills_count,
      COUNT(CASE WHEN COALESCE(is_void, 0) = 0 AND COALESCE(is_hold, 0) = 0 AND bill_category IN ('sale', 'sale_return') THEN 1 END) AS total_sale_bills_verifiable,
      COUNT(CASE WHEN COALESCE(is_void, 0) = 0 AND COALESCE(is_hold, 0) = 0 AND bill_category IN ('sale', 'sale_return') AND COALESCE(is_verified, 0) = 1 THEN 1 END) AS verified_sale_bills_count,
      COUNT(*) AS total_bills_count,
      COUNT(CASE WHEN is_verified = 1 THEN 1 END) AS verified_bills_count
    FROM wholesale_bills
    WHERE bill_date = ?
  `).get(d);

  const daybookStats = db.prepare(`
    SELECT
      COALESCE(SUM(CASE WHEN direction = 'in' AND payment_mode = 'cash' THEN amount ELSE 0 END), 0) AS cash_in,
      COALESCE(SUM(CASE WHEN direction = 'in' AND payment_mode = 'online' THEN amount ELSE 0 END), 0) AS online_in,
      COALESCE(SUM(CASE WHEN direction = 'in' AND payment_mode = 'discount' THEN amount ELSE 0 END), 0) AS discount_in,
      COALESCE(SUM(CASE WHEN direction = 'out' AND payment_mode = 'cash' THEN amount ELSE 0 END), 0) AS cash_out,
      COALESCE(SUM(CASE WHEN direction = 'out' AND payment_mode = 'online' THEN amount ELSE 0 END), 0) AS online_out,
      COALESCE(SUM(CASE WHEN direction = 'out' AND payment_mode = 'discount' THEN amount ELSE 0 END), 0) AS discount_out,
      COUNT(*) AS total_entries_count,
      COUNT(CASE WHEN is_verified = 1 THEN 1 END) AS verified_entries_count
    FROM wholesale_daybook
    WHERE entry_date = ?
  `).get(d);

  const sheetCount = db.prepare('SELECT COUNT(*) AS cnt FROM wholesale_daybook_sheets WHERE sheet_date = ?').get(d)?.cnt || 0;
  const sequenceCheck = analyzeBillSequence(d);

  const dueChequesCount = db.prepare(
    "SELECT COUNT(*) AS cnt FROM wholesale_cheques WHERE status = 'pending' AND due_date <= ?"
  ).get(todayPkt())?.cnt || 0;

  const parties = listParties();
  let totalReceivable = 0;
  let receivablePartiesCount = 0;
  let totalPayable = 0;
  let payablePartiesCount = 0;
  const todayDay = todayWeekdayPkt();
  let vasooliDueTodayCount = 0;

  for (const p of parties) {
    if (p.net_balance > 0.01) {
      totalReceivable += p.net_balance;
      receivablePartiesCount += 1;
      const isDue = p.vasooli_day === todayDay || (p.vasooli_day === 'Weekly' && p.days_since_payment >= 7) || (!p.vasooli_day && p.days_since_payment >= 7);
      if (isDue && !p.reminded_today) vasooliDueTodayCount += 1;
    } else if (p.net_balance < -0.01) {
      totalPayable += Math.abs(p.net_balance);
      payablePartiesCount += 1;
    }
  }

  // Physical Cash Drawer Flow: counts ONLY actual physical cash from Cash Bills (excludes Online MR/MA cash bills & returns)
  const expectedShopCash =
    (Number(billStats.cash_sales_physical_cash) || 0) -
    (Number(billStats.cash_purchases_total) || 0) +
    (Number(daybookStats.cash_in) || 0) -
    (Number(daybookStats.cash_out) || 0);

  // Verification is strictly Sale Book Only (Super Admin) — excludes Day Book, Vendor Bills, Void & Hold bills
  const totalItems = Number(billStats.total_sale_bills_verifiable) || 0;
  const verifiedItems = Number(billStats.verified_sale_bills_count) || 0;

  return {
    date: d,
    closing: getDayClosing(d),
    bills: billStats,
    daybook: daybookStats,
    sequence_check: sequenceCheck,
    cross_slips: getCrossSlipCheckSummary(d),
    due_cheques_count: Number(dueChequesCount),
    vasooli_due_today_count: vasooliDueTodayCount,
    register_sheets_count: Number(sheetCount),
    expected_shop_cash: Math.round(expectedShopCash * 100) / 100,
    verification: {
      total: totalItems,
      verified: verifiedItems,
      unverified: Math.max(0, totalItems - verifiedItems)
    },
    khata_totals: {
      total_receivable: Math.round(totalReceivable * 100) / 100,
      receivable_parties_count: receivablePartiesCount,
      total_payable: Math.round(totalPayable * 100) / 100,
      payable_parties_count: payablePartiesCount,
      active_parties_count: parties.length
    }
  };
}

function verifyAllForDate(dateStr, actor = '') {
  const d = sanitizeDate(dateStr);
  // Strictly Sale Book verification only (Super Admin) — Day Book has no verification workflow
  const r1 = db.prepare(`
    UPDATE wholesale_bills
    SET is_verified = 1, verified_by = ?, updated_at = datetime('now', '+5 hours')
    WHERE bill_date = ?
      AND bill_category IN ('sale', 'sale_return')
      AND COALESCE(is_verified, 0) = 0
      AND COALESCE(is_hold, 0) = 0
      AND COALESCE(is_void, 0) = 0
  `).run(actor, d);
  return {
    date: d,
    scope: 'sale_bills',
    bills_verified: r1.changes,
    daybook_verified: 0
  };
}

function listUnverifiedDates({ days = 0 } = {}) {
  const cutoffDate = Number(days) > 0 ? shiftDateIso(todayPkt(), -(Math.floor(Number(days)) - 1)) : '';
  const billWhere = cutoffDate
    ? "WHERE bill_category IN ('sale', 'sale_return') AND COALESCE(is_void, 0) = 0 AND COALESCE(is_hold, 0) = 0 AND bill_date >= ?"
    : "WHERE bill_category IN ('sale', 'sale_return') AND COALESCE(is_void, 0) = 0 AND COALESCE(is_hold, 0) = 0";

  const billRows = db.prepare(`
    SELECT
      bill_date AS dt,
      COUNT(*) AS total_bills,
      COUNT(CASE WHEN COALESCE(is_verified, 0) = 1 THEN 1 END) AS verified_bills,
      COUNT(CASE WHEN COALESCE(is_verified, 0) = 0 THEN 1 END) AS unverified_bills,
      COALESCE(SUM(CASE WHEN bill_category = 'sale' THEN total_amount ELSE 0 END), 0) AS sales_total
    FROM wholesale_bills
    ${billWhere}
    GROUP BY bill_date
    HAVING unverified_bills > 0
    ORDER BY bill_date DESC
  `).all(...(cutoffDate ? [cutoffDate] : []));

  const closedMap = new Map();
  const closedRows = db.prepare("SELECT close_date, closed_by FROM wholesale_day_closings WHERE status = 'closed'").all();
  for (const c of closedRows) {
    if (c.close_date) closedMap.set(c.close_date, c.closed_by || '');
  }

  // Batch fetch Cross Slips status for all dates returned (zero N+1 queries)
  const slipCheckMap = new Map();
  const slipCheckRows = db.prepare('SELECT * FROM wholesale_daybook_slip_checks').all();
  for (const sc of slipCheckRows) {
    if (sc.entry_date) slipCheckMap.set(sc.entry_date, sc);
  }
  const slipPairCountMap = new Map();
  const slipPairRows = db.prepare('SELECT entry_date, slip_photos FROM wholesale_cross_slip_pairs').all();
  for (const sp of slipPairRows) {
    if (!sp.entry_date) continue;
    const prev = slipPairCountMap.get(sp.entry_date) || { pairs: 0, slips: 0 };
    prev.pairs += 1;
    prev.slips += parsePhotoList('', sp.slip_photos).length;
    slipPairCountMap.set(sp.entry_date, prev);
  }

  // Single lightweight query to fetch exact pending unverified Sale Book bills per date (for inline working inside Unverified Dates modal)
  const pendingBillsByDate = new Map();
  if (billRows.length > 0) {
    const pendingRows = db.prepare(`
      SELECT
        b.id, b.bill_number, b.bill_date, b.bill_category, b.payment_terms, b.total_amount,
        b.party_id, COALESCE(p.name, b.party_snapshot_name, 'Walk-in Cash') AS party_name,
        COALESCE(p.city, '') AS party_city, COALESCE(p.phone, b.customer_phone, '') AS party_phone,
        b.photo_url, b.extra_photos, b.notes, b.created_by, b.is_verified
      FROM wholesale_bills b
      LEFT JOIN wholesale_parties p ON p.id = b.party_id
      ${billWhere.replace(/bill_/g, 'b.bill_').replace(/is_void/g, 'b.is_void').replace(/is_hold/g, 'b.is_hold')}
        AND COALESCE(b.is_verified, 0) = 0
      ORDER BY b.bill_date DESC, CAST(b.bill_number AS INTEGER) ASC, b.id ASC
    `).all(...(cutoffDate ? [cutoffDate] : []));

    for (const pb of pendingRows) {
      let extra = [];
      try {
        const parsed = JSON.parse(pb.extra_photos || '[]');
        if (Array.isArray(parsed)) extra = parsed.filter(Boolean);
      } catch (_) {}
      const allPhotos = [pb.photo_url, ...extra].filter(Boolean);
      const item = {
        id: pb.id,
        bill_number: pb.bill_number,
        bill_date: pb.bill_date,
        bill_category: pb.bill_category,
        payment_terms: pb.payment_terms,
        total_amount: Math.round((Number(pb.total_amount) || 0) * 100) / 100,
        party_id: pb.party_id,
        party_name: pb.party_name,
        party_city: pb.party_city,
        party_phone: pb.party_phone,
        photo_url: pb.photo_url || '',
        all_photos: allPhotos,
        notes: pb.notes || '',
        created_by: pb.created_by || ''
      };
      if (!pendingBillsByDate.has(pb.bill_date)) pendingBillsByDate.set(pb.bill_date, []);
      pendingBillsByDate.get(pb.bill_date).push(item);
    }
  }

  let totalUnverifiedBills = 0;
  const dates = billRows
    .filter((r) => Boolean(r.dt))
    .map((r) => {
      const unv = Number(r.unverified_bills) || 0;
      totalUnverifiedBills += unv;
      return {
        date: r.dt,
        total_bills: Number(r.total_bills) || 0,
        verified_bills: Number(r.verified_bills) || 0,
        unverified_bills: unv,
        sales_total: Math.round((Number(r.sales_total) || 0) * 100) / 100,
        total_daybook: 0,
        verified_daybook: 0,
        unverified_daybook: 0,
        total_unverified: unv,
        is_day_closed: closedMap.has(r.dt),
        closed_by: closedMap.get(r.dt) || '',
        cross_slips: (() => {
          const sc = slipCheckMap.get(r.dt);
          const pc = slipPairCountMap.get(r.dt) || { pairs: 0, slips: 0 };
          const hasExp = sc && sc.expected_wa_slip_count !== null && sc.expected_wa_slip_count !== undefined;
          const expVal = hasExp ? Number(sc.expected_wa_slip_count) : null;
          let st = 'pending';
          if (sc?.status === 'override' && String(sc.override_reason || '').trim()) st = 'override';
          else if (sc?.status === 'verified' && hasExp && expVal === pc.slips) st = 'verified';
          else if (hasExp && expVal !== pc.slips) st = 'mismatch';
          return {
            status: st,
            is_verified: st === 'verified' || st === 'override',
            attached_slip_count: pc.slips,
            expected_wa_slip_count: expVal,
            paired_count: pc.pairs,
            override_reason: sc?.override_reason || ''
          };
        })(),
        pending_bills: pendingBillsByDate.get(r.dt) || []
      };
    });

  return {
    total_dates: dates.length,
    total_unverified_bills: totalUnverifiedBills,
    total_unverified_daybook: 0,
    total_unverified_entries: totalUnverifiedBills,
    dates
  };
}

// ── Day Close & Searchable WhatsApp All-Ledgers Report ───────────────────────
function buildDayCloseReport(dateStr, { actor = '', includeZero = false, maskGrandTotals = false } = {}) {
  const d = sanitizeDate(dateStr);
  const summary = getDailySummary(d);
  const partiesAsOfDate = listParties({ upToDate: d });

  const todayBillsByParty = db.prepare(`
    SELECT
      party_id,
      SUM(CASE WHEN COALESCE(is_void, 0) = 0 AND COALESCE(is_hold, 0) = 0 AND bill_category = 'sale' AND payment_terms = 'cash' THEN total_amount ELSE 0 END) AS cash_sale,
      SUM(CASE WHEN COALESCE(is_void, 0) = 0 AND COALESCE(is_hold, 0) = 0 AND bill_category = 'sale' AND payment_terms = 'credit' THEN total_amount ELSE 0 END) AS credit_sale,
      SUM(CASE WHEN COALESCE(is_void, 0) = 0 AND COALESCE(is_hold, 0) = 0 AND bill_category = 'purchase' AND payment_terms = 'credit' THEN total_amount ELSE 0 END) AS credit_purchase,
      SUM(CASE WHEN COALESCE(is_void, 0) = 0 AND COALESCE(is_hold, 0) = 0 AND bill_category IN ('sale_return', 'purchase_return') THEN total_amount ELSE 0 END) AS returns_amt
    FROM wholesale_bills
    WHERE bill_date = ? AND party_id IS NOT NULL
    GROUP BY party_id
  `).all(d);

  const todayPaymentsByParty = db.prepare(`
    SELECT
      party_id,
      SUM(CASE WHEN direction = 'in' AND payment_mode = 'cash' THEN amount ELSE 0 END) AS cash_in,
      SUM(CASE WHEN direction = 'in' AND payment_mode = 'online' THEN amount ELSE 0 END) AS online_in,
      SUM(CASE WHEN direction = 'in' AND payment_mode = 'discount' THEN amount ELSE 0 END) AS discount_in,
      SUM(CASE WHEN direction = 'out' AND payment_mode = 'cash' THEN amount ELSE 0 END) AS cash_out,
      SUM(CASE WHEN direction = 'out' AND payment_mode = 'online' THEN amount ELSE 0 END) AS online_out,
      SUM(CASE WHEN direction = 'out' AND payment_mode = 'discount' THEN amount ELSE 0 END) AS discount_out
    FROM wholesale_daybook
    WHERE entry_date = ? AND party_id IS NOT NULL
    GROUP BY party_id
  `).all(d);

  const moveMap = new Map();
  for (const b of todayBillsByParty) {
    const tags = [];
    if (b.cash_sale > 0) tags.push(`Cash Bill ${fmtNum(b.cash_sale)}`);
    if (b.credit_sale > 0) tags.push(`+${fmtNum(b.credit_sale)} Bill`);
    if (b.credit_purchase > 0) tags.push(`+${fmtNum(b.credit_purchase)} Stock`);
    if (b.returns_amt > 0) tags.push(`Return ${fmtNum(b.returns_amt)}`);
    if (tags.length) moveMap.set(b.party_id, tags);
  }
  for (const p of todayPaymentsByParty) {
    const tags = moveMap.get(p.party_id) || [];
    if (p.cash_in > 0) tags.push(`-${fmtNum(p.cash_in)} Cash IN`);
    if (p.online_in > 0) tags.push(`-${fmtNum(p.online_in)} Online IN`);
    if (p.discount_in > 0) tags.push(`-${fmtNum(p.discount_in)} Kassar`);
    if (p.cash_out > 0) tags.push(`-${fmtNum(p.cash_out)} Cash OUT`);
    if (p.online_out > 0) tags.push(`-${fmtNum(p.online_out)} Online OUT`);
    if (p.discount_out > 0) tags.push(`-${fmtNum(p.discount_out)} Discount`);
    if (tags.length) moveMap.set(p.party_id, tags);
  }

  const receivables = [];
  const payables = [];
  const settled = [];
  let totalLene = 0;
  let totalDene = 0;

  for (const p of partiesAsOfDate) {
    const citySuffix = p.city ? ` (${p.city})` : '';
    const todayTags = moveMap.get(p.id);
    const todaySuffix = todayTags && todayTags.length ? ` [Aaj: ${todayTags.join(', ')}]` : '';

    if (p.net_balance > 0.01) {
      totalLene += p.net_balance;
      receivables.push(`• ${p.name}${citySuffix} — *Rs. ${fmtNum(p.net_balance)} LENE*${todaySuffix}`);
    } else if (p.net_balance < -0.01) {
      totalDene += Math.abs(p.net_balance);
      payables.push(`• ${p.name}${citySuffix} — *Rs. ${fmtNum(Math.abs(p.net_balance))} DENE*${todaySuffix}`);
    } else if (includeZero || (todayTags && todayTags.length > 0)) {
      settled.push(`• ${p.name}${citySuffix} — *Rs. 0 NIL*${todaySuffix}`);
    }
  }

  const seq = summary.sequence_check;
  const seqLine = seq?.missing_numbers?.length > 0
    ? `⚠️ Missing Bill #: ${seq.missing_numbers.slice(0, 15).join(', ')}`
    : seq?.series_ranges?.length > 0
      ? `✅ Bill Series: ${seq.series_ranges.map((r) => `${r.min}..${r.max}`).join(' | ')}${seq.void_count > 0 ? ` (${seq.void_count} Void)` : ''}`
      : '';

  const cs = summary.cross_slips;
  const missingSuffix = (cs?.missing_slip_count || 0) > 0
    ? ` (⚠️ ${cs.missing_slip_count} Slip Missing in WA${Array.isArray(cs.missing_pairs) && cs.missing_pairs.length > 0 ? `: ${cs.missing_pairs.map((mp) => `${mp.in_label}→${mp.out_label} Rs.${fmtNum(mp.amount)}`).slice(0, 3).join(', ')}` : ''})`
    : '';
  const crossSlipsLine = cs?.status === 'override'
    ? `📎 Cross Slips: ${cs.attached_slip_count}/${cs.expected_wa_slip_count ?? '?'} ⚠️ Override (${cs.override_reason})${missingSuffix}`
    : cs?.status === 'verified'
      ? `📎 Cross Slips: ${cs.attached_slip_count}/${cs.expected_wa_slip_count} Verified ✅${missingSuffix}`
      : `📎 Cross Slips: ${cs?.attached_slip_count || 0} Attached${missingSuffix} (Pending)`;

  const lines = [
    `🏪 *TRACE WHOLESALE — DAY CLOSE REPORT*`,
    `📅 Date: ${formatReadableDate(d)}${actor ? ` | By: ${actor}` : ''}`,
    `━━━━━━━━━━━━━━━━━━━━`,
    `📊 *AAJ KA KHULASA (TODAY SUMMARY)*`,
    ...(maskGrandTotals
      ? [
          `• Cash Bills: ${summary.bills.cash_sales_count || 0} | Credit Bills: ${summary.bills.credit_sales_count || 0}`,
          ...(seqLine ? [`• ${seqLine}`] : []),
          `• ${crossSlipsLine}`,
          `• Vendor Stock Bills: ${summary.bills.purchases_count || 0} | DayBook Entries: ${summary.daybook.total_entries_count || 0}`
        ]
      : [
          `• Cash Bills (${summary.bills.cash_sales_count || 0}): Rs. ${fmtNum(summary.bills.cash_sales_total)}`,
          `• Credit Bills (${summary.bills.credit_sales_count || 0}): Rs. ${fmtNum(summary.bills.credit_sales_total)}`,
          ...(seqLine ? [`• ${seqLine}`] : []),
          `• ${crossSlipsLine}`,
          `• Vendor Stock Bills (${summary.bills.purchases_count || 0}): Rs. ${fmtNum(summary.bills.purchases_total)}`,
          `• DayBook IN: Cash Rs. ${fmtNum(summary.daybook.cash_in)} | Online Rs. ${fmtNum(summary.daybook.online_in)}${summary.daybook.discount_in > 0 ? ` | Kassar Rs. ${fmtNum(summary.daybook.discount_in)}` : ''}`,
          `• DayBook OUT: Cash Rs. ${fmtNum(summary.daybook.cash_out)} | Online Rs. ${fmtNum(summary.daybook.online_out)}`,
          `• Net Shop Cash Flow: Rs. ${fmtNum(summary.expected_shop_cash)}`
        ]),
    `━━━━━━━━━━━━━━━━━━━━`,
    maskGrandTotals
      ? `📗 *CUSTOMERS / LENE HAIN*`
      : `📗 *CUSTOMERS / LENE HAIN (Total: Rs. ${fmtNum(totalLene)})*`
  ];

  if (receivables.length > 0) {
    lines.push(...receivables);
  } else {
    lines.push(`• Koi pending receivable nahi`);
  }

  lines.push(`━━━━━━━━━━━━━━━━━━━━`);
  lines.push(
    maskGrandTotals
      ? `📕 *VENDORS / DENE HAIN*`
      : `📕 *VENDORS / DENE HAIN (Total: Rs. ${fmtNum(totalDene)})*`
  );
  if (payables.length > 0) {
    lines.push(...payables);
  } else {
    lines.push(`• Koi pending payable nahi`);
  }

  if (settled.length > 0) {
    lines.push(`━━━━━━━━━━━━━━━━━━━━`);
    lines.push(`⚪ *CLEARED / NIL LEDGERS*`);
    lines.push(...settled);
  }

  lines.push(`━━━━━━━━━━━━━━━━━━━━`);
  lines.push(`🔍 _Tip: WhatsApp search mein kisi bhi Party ka naam likh kar digital balance check karein._`);

  return {
    report_text: lines.join('\n'),
    summary,
    counts: {
      receivables: receivables.length,
      payables: payables.length,
      settled: settled.length
    },
    totals: {
      total_receivable: Math.round(totalLene * 100) / 100,
      total_payable: Math.round(totalDene * 100) / 100
    }
  };
}

function getLastSavedWhatsappPhone() {
  const row = db.prepare(`
    SELECT whatsapp_phone FROM wholesale_day_closings
    WHERE whatsapp_phone IS NOT NULL AND whatsapp_phone != ''
    ORDER BY closed_at DESC, id DESC LIMIT 1
  `).get();
  return row?.whatsapp_phone || '';
}

function getDayCloseInfo(dateStr, { actor = '', includeZero = false, isAdmin = true } = {}) {
  const d = sanitizeDate(dateStr);
  const existing = getDayClosing(d);
  const live = buildDayCloseReport(d, { actor, includeZero, maskGrandTotals: !isAdmin });
  const sanitizedClosing = existing
    ? (isAdmin
        ? existing
        : {
            id: existing.id,
            close_date: existing.close_date,
            status: existing.status,
            whatsapp_phone: existing.whatsapp_phone,
            report_text: live.report_text,
            closing_notes: existing.closing_notes,
            closed_by: existing.closed_by,
            closed_at: existing.closed_at
          })
    : null;

  return {
    date: d,
    is_closed: Boolean(existing && existing.status === 'closed'),
    closing: sanitizedClosing,
    remembered_phone: existing?.whatsapp_phone || getLastSavedWhatsappPhone(),
    live_report_text: live.report_text,
    sequence_check: live.summary.sequence_check,
    cross_slips: live.summary.cross_slips,
    counts: live.counts,
    ...(isAdmin ? { totals: live.totals } : {})
  };
}

function closeDay(payload, actor = '', { isAdmin = true } = {}) {
  const d = sanitizeDate(payload.date);
  const includeZero = Boolean(payload.include_zero);
  const phone = String(payload.whatsapp_phone || '').replace(/[^\d+]/g, '').trim();
  const notes = String(payload.closing_notes || '').trim();

  // Hard Gate: Cross Slips WhatsApp count must match attached slips (or Super Admin Override) before closing day
  assertCrossSlipsReadyForAction(d, {
    isSuperAdmin: Boolean(isAdmin),
    overrideReason: payload.slip_override_reason || '',
    actor
  });

  const built = buildDayCloseReport(d, { actor, includeZero });
  const s = built.summary;

  db.prepare(`
    INSERT INTO wholesale_day_closings (
      close_date, status, cash_sales_total, credit_sales_total, purchases_total,
      daybook_cash_in, daybook_online_in, daybook_cash_out, daybook_online_out,
      total_receivable, total_payable, whatsapp_phone, report_text, closing_notes,
      closed_by, closed_at
    )
    VALUES (?, 'closed', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now', '+5 hours'))
    ON CONFLICT(close_date) DO UPDATE SET
      status = 'closed',
      cash_sales_total = excluded.cash_sales_total,
      credit_sales_total = excluded.credit_sales_total,
      purchases_total = excluded.purchases_total,
      daybook_cash_in = excluded.daybook_cash_in,
      daybook_online_in = excluded.daybook_online_in,
      daybook_cash_out = excluded.daybook_cash_out,
      daybook_online_out = excluded.daybook_online_out,
      total_receivable = excluded.total_receivable,
      total_payable = excluded.total_payable,
      whatsapp_phone = CASE WHEN excluded.whatsapp_phone != '' THEN excluded.whatsapp_phone ELSE wholesale_day_closings.whatsapp_phone END,
      report_text = excluded.report_text,
      closing_notes = excluded.closing_notes,
      closed_by = excluded.closed_by,
      closed_at = datetime('now', '+5 hours')
  `).run(
    d,
    Number(s.bills.cash_sales_total) || 0,
    Number(s.bills.credit_sales_total) || 0,
    Number(s.bills.purchases_total) || 0,
    Number(s.daybook.cash_in) || 0,
    Number(s.daybook.online_in) || 0,
    Number(s.daybook.cash_out) || 0,
    Number(s.daybook.online_out) || 0,
    built.totals.total_receivable,
    built.totals.total_payable,
    phone,
    built.report_text,
    notes,
    actor
  );

  // Auto-finalize any active/paused team work sessions for this closed business date
  workSessionSvc.autoFinalizeDateSessions(d, 'auto_day_close');

  return getDayCloseInfo(d, { actor, includeZero, isAdmin });
}

function reopenDay(dateStr, actor = '', { isAdmin = true } = {}) {
  const d = sanitizeDate(dateStr);
  const existing = getDayClosing(d);
  if (!existing) {
    throw new Error('Yeh date pehle se open hai');
  }
  db.prepare(`
    UPDATE wholesale_day_closings
    SET status = 'reopened', reopened_by = ?, reopened_at = datetime('now', '+5 hours')
    WHERE close_date = ?
  `).run(actor, d);

  writeAuditLog({
    entity_type: 'day_close',
    entity_id: existing.id,
    action: 'REOPEN',
    summary: `Closed date ${d} reopened for edits`,
    old_snapshot: { status: existing.status, closed_by: existing.closed_by },
    new_snapshot: { status: 'reopened' },
    actor
  });

  return getDayCloseInfo(d, { actor, isAdmin });
}

// ── In-ERP Gemini AI Settings & Handwritten Bill Scanner ─────────────────────
const DEFAULT_AI_MODEL = 'gemini-2.5-flash';

function getSettingValue(key, fallback = '') {
  try {
    const row = db.prepare('SELECT setting_value FROM wholesale_settings WHERE setting_key = ?').get(key);
    return row && row.setting_value !== null ? String(row.setting_value) : fallback;
  } catch (_) {
    return fallback;
  }
}

function setSettingValue(key, val, actor = '') {
  db.prepare(`
    INSERT INTO wholesale_settings (setting_key, setting_value, updated_by, updated_at)
    VALUES (?, ?, ?, datetime('now', '+5 hours'))
    ON CONFLICT(setting_key) DO UPDATE SET
      setting_value = excluded.setting_value,
      updated_by = excluded.updated_by,
      updated_at = datetime('now', '+5 hours')
  `).run(key, String(val ?? ''), actor);
}

// ── Saved Managers Roster (Merged with Parties for 1-Tap Dropdown Selection) ─
function readSavedManagersRosterRaw() {
  const raw = getSettingValue('saved_managers_json', '[]');
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((m) => ({
        name: String(m?.name || '').trim(),
        phone: String(m?.phone || '').trim()
      }))
      .filter((m) => Boolean(m.name));
  } catch (_) {
    return [];
  }
}

function listSavedManagers() {
  const map = new Map();
  const upsertEntry = (nameRaw, phoneRaw, primaryAdd = 0, supportAdd = 0) => {
    const name = String(nameRaw || '').trim();
    if (!name) return;
    const k = name.toLowerCase();
    const phone = String(phoneRaw || '').trim();
    if (!map.has(k)) {
      map.set(k, { name, phone, party_count: primaryAdd + supportAdd, primary_count: primaryAdd, support_count: supportAdd });
    } else {
      const cur = map.get(k);
      cur.primary_count += primaryAdd;
      cur.support_count += supportAdd;
      cur.party_count = cur.primary_count + cur.support_count;
      if (!cur.phone && phone) cur.phone = phone;
    }
  };
  for (const m of readSavedManagersRosterRaw()) {
    upsertEntry(m.name, m.phone, 0, 0);
  }
  const primaryRows = db.prepare(`
    SELECT
      TRIM(assigned_manager_name) AS name,
      MAX(CASE WHEN TRIM(COALESCE(assigned_manager_phone, '')) != '' THEN TRIM(assigned_manager_phone) ELSE '' END) AS phone,
      COUNT(*) AS cnt
    FROM wholesale_parties
    WHERE is_active = 1 AND TRIM(COALESCE(assigned_manager_name, '')) != ''
    GROUP BY LOWER(TRIM(assigned_manager_name))
  `).all();
  for (const r of primaryRows) upsertEntry(r.name, r.phone, Number(r.cnt) || 0, 0);

  const secondaryRows = db.prepare(`
    SELECT
      TRIM(secondary_manager_name) AS name,
      MAX(CASE WHEN TRIM(COALESCE(secondary_manager_phone, '')) != '' THEN TRIM(secondary_manager_phone) ELSE '' END) AS phone,
      COUNT(*) AS cnt
    FROM wholesale_parties
    WHERE is_active = 1 AND TRIM(COALESCE(secondary_manager_name, '')) != ''
    GROUP BY LOWER(TRIM(secondary_manager_name))
  `).all();
  for (const r of secondaryRows) upsertEntry(r.name, r.phone, 0, Number(r.cnt) || 0);

  return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
}

// 1-Click Handover: Shift party ownership from Primary Manager -> 2nd / Support Manager
function handoverPartiesToSecondary(payload = {}, actor = '') {
  const rawIds = Array.isArray(payload.party_ids)
    ? payload.party_ids
    : (payload.party_id ? [payload.party_id] : []);
  const ids = Array.from(new Set(rawIds.map((x) => Number(x)).filter((n) => n > 0)));
  if (ids.length === 0) throw new Error('Kam az kam 1 party select karein');

  const shifted = [];
  let skipped = 0;

  const updateStmt = db.prepare(`
    UPDATE wholesale_parties
    SET assigned_manager_name = ?,
        assigned_manager_phone = ?,
        secondary_manager_name = '',
        secondary_manager_phone = '',
        updated_at = datetime('now', '+5 hours')
    WHERE id = ?
  `);

  const txn = db.transaction(() => {
    for (const pid of ids) {
      const row = db.prepare('SELECT id, name, assigned_manager_name, assigned_manager_phone, secondary_manager_name, secondary_manager_phone FROM wholesale_parties WHERE id = ?').get(pid);
      if (!row) { skipped += 1; continue; }
      const newPrimary = String(row.secondary_manager_name || '').trim();
      const newPhone = String(row.secondary_manager_phone || '').trim();
      if (!newPrimary) { skipped += 1; continue; }
      const oldPrimary = String(row.assigned_manager_name || '').trim();

      updateStmt.run(newPrimary, newPhone, pid);
      writeAuditLog({
        entity_type: 'party',
        entity_id: pid,
        action: 'HANDOVER',
        summary: `🔄 Manager Handover "${row.name}": ${oldPrimary || 'Unassigned'} → ${newPrimary}`,
        old_snapshot: { assigned_manager_name: oldPrimary, secondary_manager_name: newPrimary },
        new_snapshot: { assigned_manager_name: newPrimary, secondary_manager_name: '' },
        actor
      });
      shifted.push({ id: pid, name: row.name, from_manager: oldPrimary, to_manager: newPrimary });
    }
  });
  txn();

  return { shifted_count: shifted.length, skipped_count: skipped, shifted_parties: shifted };
}

function bulkUpdateParties(payload = {}, actor = '') {
  const rawIds = Array.isArray(payload.party_ids) ? payload.party_ids : [];
  const ids = Array.from(new Set(rawIds.map((x) => Number(x)).filter((n) => n > 0)));
  if (ids.length === 0) throw new Error('Kam az kam 1 party select karein');

  const action = String(payload.action || '').trim().toLowerCase();
  if (!['primary_manager', 'secondary_manager', 'vasooli_day'].includes(action)) {
    throw new Error('Invalid bulk action');
  }

  const onlyUnassigned = Boolean(payload.only_unassigned);
  const rawValue = String(payload.value ?? '').trim();
  const isClear = !rawValue || rawValue === '__unassign__' || rawValue === '__clear__' || rawValue === '__flexible__';
  const cleanValue = isClear ? '' : rawValue;

  let mgrPhone = String(payload.phone || '').trim();
  if ((action === 'primary_manager' || action === 'secondary_manager') && cleanValue && !mgrPhone) {
    try {
      const roster = listSavedManagers();
      const found = roster.find((m) => String(m.name || '').trim().toLowerCase() === cleanValue.toLowerCase());
      if (found?.phone) mgrPhone = String(found.phone).trim();
    } catch (_) {}
  }

  let updatedCount = 0;
  let skippedCount = 0;

  const readStmt = db.prepare('SELECT id, name, vasooli_day, assigned_manager_name, secondary_manager_name FROM wholesale_parties WHERE id = ?');
  const updDayStmt = db.prepare("UPDATE wholesale_parties SET vasooli_day = ?, updated_at = datetime('now', '+5 hours') WHERE id = ?");
  const updPrimaryStmt = db.prepare("UPDATE wholesale_parties SET assigned_manager_name = ?, assigned_manager_phone = ?, updated_at = datetime('now', '+5 hours') WHERE id = ?");
  const updSecondaryStmt = db.prepare("UPDATE wholesale_parties SET secondary_manager_name = ?, secondary_manager_phone = ?, updated_at = datetime('now', '+5 hours') WHERE id = ?");

  const txn = db.transaction(() => {
    for (const pid of ids) {
      const row = readStmt.get(pid);
      if (!row) { skippedCount += 1; continue; }

      if (action === 'vasooli_day') {
        const curDay = String(row.vasooli_day || '').trim();
        if (onlyUnassigned && curDay) { skippedCount += 1; continue; }
        updDayStmt.run(cleanValue, pid);
        updatedCount += 1;
      } else if (action === 'primary_manager') {
        const curMgr = String(row.assigned_manager_name || '').trim();
        if (onlyUnassigned && curMgr) { skippedCount += 1; continue; }
        updPrimaryStmt.run(cleanValue, cleanValue ? mgrPhone : '', pid);
        updatedCount += 1;
      } else if (action === 'secondary_manager') {
        const curSec = String(row.secondary_manager_name || '').trim();
        const curPri = String(row.assigned_manager_name || '').trim();
        if (onlyUnassigned && curSec) { skippedCount += 1; continue; }
        // Don't set 2nd manager identical to primary manager
        if (cleanValue && curPri && curPri.toLowerCase() === cleanValue.toLowerCase()) { skippedCount += 1; continue; }
        updSecondaryStmt.run(cleanValue, cleanValue ? mgrPhone : '', pid);
        updatedCount += 1;
      }
    }

    if (updatedCount > 0) {
      const label = action === 'vasooli_day'
        ? `Vasooli Day → ${cleanValue || 'Flexible'}`
        : action === 'primary_manager'
          ? `Primary Manager → ${cleanValue || 'Unassigned'}`
          : `2nd Support Manager → ${cleanValue || 'Cleared'}`;
      writeAuditLog({
        entity_type: 'party',
        entity_id: ids[0],
        action: 'BULK_UPDATE',
        summary: `Bulk ${label} (${updatedCount} updated${skippedCount > 0 ? `, ${skippedCount} skipped` : ''})`,
        old_snapshot: { total_requested: ids.length, only_unassigned: onlyUnassigned },
        new_snapshot: { action, value: cleanValue, updated_count: updatedCount, skipped_count: skippedCount },
        actor
      });
    }
  });
  txn();

  return {
    updated_count: updatedCount,
    skipped_count: skippedCount,
    total_requested: ids.length,
    action,
    value: cleanValue
  };
}

function upsertSavedManager(payload = {}, actor = '') {
  const name = String(payload.name || '').trim();
  const phone = String(payload.phone || '').trim();
  if (!name) throw new Error('Manager name zaroori hai');

  const existing = readSavedManagersRosterRaw();
  const k = name.toLowerCase();
  let found = false;
  const next = existing.map((m) => {
    if (m.name.toLowerCase() === k) {
      found = true;
      return { name, phone: phone || m.phone || '' };
    }
    return m;
  });
  if (!found) next.push({ name, phone });

  setSettingValue('saved_managers_json', JSON.stringify(next), actor);
  return listSavedManagers();
}

function maskApiKey(rawKey) {
  const k = String(rawKey || '').trim();
  if (!k) return '';
  if (k.length <= 10) return '••••••••';
  return `${k.slice(0, 6)}••••••${k.slice(-4)}`;
}

function sanitizeAiDraftScope(rawScope) {
  const s = String(rawScope || 'sale').trim().toLowerCase();
  if (s === 'purchase' || s === 'daybook' || s === 'sale') return s;
  // Support strict date-isolated AI scan drafts (e.g. daybook_2026-12-08) to prevent cross-date bleed
  if (/^(daybook|sale|purchase)_\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  return 'sale';
}

function stripBase64FromDraft(val) {
  if (typeof val === 'string') {
    return val.startsWith('data:') ? '' : val;
  }
  if (Array.isArray(val)) {
    return val.map(stripBase64FromDraft).filter((x) => x !== '');
  }
  if (val && typeof val === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      if (typeof v === 'string' && v.startsWith('data:')) {
        out[k] = '';
      } else if (Array.isArray(v)) {
        out[k] = v.map(stripBase64FromDraft);
      } else if (v && typeof v === 'object') {
        out[k] = stripBase64FromDraft(v);
      } else {
        out[k] = v;
      }
    }
    return out;
  }
  return val;
}

function getAiScanDraft(scope = 'sale') {
  const cleanScope = sanitizeAiDraftScope(scope);
  const raw = getSettingValue(`ai_scan_draft_${cleanScope}`, '');
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (_) {
    return null;
  }
}

function saveAiScanDraft(scope = 'sale', draftPayload = {}, actor = '') {
  const cleanScope = sanitizeAiDraftScope(scope);
  const sanitized = stripBase64FromDraft(draftPayload || {});
  const dateMatch = cleanScope.match(/_(\d{4}-\d{2}-\d{2})$/);
  const payload = {
    ...sanitized,
    scope: cleanScope,
    ...(dateMatch ? { draft_date: dateMatch[1] } : {}),
    updated_at_ms: Number(sanitized.updated_at_ms) || Date.now()
  };
  setSettingValue(`ai_scan_draft_${cleanScope}`, JSON.stringify(payload), actor);
  // Keep date-scoped Day Book drafts bounded (max 14 most recent dates) for Railway DB/RAM efficiency
  if (cleanScope.startsWith('daybook_')) {
    try {
      db.prepare(`
        DELETE FROM wholesale_settings
        WHERE setting_key LIKE 'ai_scan_draft_daybook_%'
          AND setting_key NOT IN (
            SELECT setting_key FROM wholesale_settings
            WHERE setting_key LIKE 'ai_scan_draft_daybook_%'
            ORDER BY updated_at DESC
            LIMIT 14
          )
      `).run();
    } catch (_) {}
  }
  return { saved: true, scope: cleanScope, updated_at_ms: payload.updated_at_ms };
}

function clearAiScanDraft(scope = 'sale') {
  const cleanScope = sanitizeAiDraftScope(scope);
  db.prepare('DELETE FROM wholesale_settings WHERE setting_key = ?').run(`ai_scan_draft_${cleanScope}`);
  return { cleared: true, scope: cleanScope };
}

function getWholesaleAiSettings(includeMasked = false) {
  const rawKey = getSettingValue('gemini_api_key', '');
  const aiModel = getSettingValue('ai_model', DEFAULT_AI_MODEL) || DEFAULT_AI_MODEL;
  const aiEnabled = getSettingValue('ai_enabled', '1') !== '0';
  const hasKey = Boolean(rawKey && rawKey.trim().length > 10);

  return {
    has_key: hasKey,
    ai_enabled: aiEnabled,
    ai_model: aiModel,
    ...(includeMasked ? { masked_key: maskApiKey(rawKey) } : {})
  };
}

function saveWholesaleAiSettings({ gemini_api_key, ai_model, ai_enabled }, actor = '') {
  if (gemini_api_key !== undefined) {
    const trimmed = String(gemini_api_key || '').trim();
    // Ignore if user left masked placeholder unchanged
    if (!trimmed.includes('••••')) {
      setSettingValue('gemini_api_key', trimmed, actor);
    }
  }
  if (ai_model !== undefined) {
    const m = String(ai_model || DEFAULT_AI_MODEL).trim() || DEFAULT_AI_MODEL;
    setSettingValue('ai_model', m, actor);
  }
  if (ai_enabled !== undefined) {
    setSettingValue('ai_enabled', ai_enabled ? '1' : '0', actor);
  }

  writeAuditLog({
    entity_type: 'settings',
    action: 'AI_CONFIG',
    summary: `Wholesale Gemini AI settings updated (Model: ${getSettingValue('ai_model', DEFAULT_AI_MODEL)}, Enabled: ${getSettingValue('ai_enabled', '1')})`,
    actor
  });

  return getWholesaleAiSettings(true);
}

async function callGeminiGenerateContent({ apiKey, model, contents, responseMimeType = 'text/plain', timeoutMs = 20000, thinkingBudget = 0 }) {
  const fetchFn = typeof globalThis.fetch === 'function' ? globalThis.fetch : require('node-fetch');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const generationConfig = {
      temperature: 0.1,
      responseMimeType
    };
    if (thinkingBudget > 0 && /gemini-2\.5/i.test(String(model || ''))) {
      generationConfig.thinkingConfig = { thinkingBudget };
    }
    const body = {
      contents,
      generationConfig
    };

    const res = await fetchFn(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = data?.error?.message || `Gemini API Error (HTTP ${res.status})`;
      throw new Error(msg);
    }

    const parts = data?.candidates?.[0]?.content?.parts || [];
    const nonThoughtText = parts.filter((p) => !p?.thought && typeof p?.text === 'string').map((p) => p.text).join('');
    const text = nonThoughtText || parts[0]?.text || '';
    if (!text) throw new Error('Gemini API ne khali response diya');
    return text;
  } finally {
    clearTimeout(timer);
  }
}

async function testGeminiApiKey({ gemini_api_key, ai_model } = {}) {
  const candidateKey = gemini_api_key && !String(gemini_api_key).includes('••••')
    ? String(gemini_api_key).trim()
    : getSettingValue('gemini_api_key', '').trim();
  if (!candidateKey) throw new Error('Pehle Gemini API Key paste karein');

  const model = String(ai_model || getSettingValue('ai_model', DEFAULT_AI_MODEL) || DEFAULT_AI_MODEL).trim();
  const reply = await callGeminiGenerateContent({
    apiKey: candidateKey,
    model,
    contents: [{ parts: [{ text: 'Reply with OK' }] }],
    timeoutMs: 12000
  });

  return { valid: true, model, reply: reply.trim().slice(0, 40) };
}

function verifyExtractedBillMath(parsed) {
  const items = Array.isArray(parsed?.items) ? parsed.items : [];
  const mismatches = [];
  const lineChecks = [];
  let sumLineTotals = 0;

  for (let i = 0; i < items.length; i++) {
    const it = items[i] || {};
    const label = String(it.label || `Line ${i + 1}`).trim();
    const qty = Number(it.qty);
    const rate = Number(it.rate);
    const writtenAmt = Number(it.written_amount);

    if (Number.isFinite(qty) && Number.isFinite(rate) && qty > 0 && rate > 0 && Number.isFinite(writtenAmt)) {
      const expected = Math.round(qty * rate * 100) / 100;
      const lineOk = Math.abs(expected - writtenAmt) <= 1;
      if (!lineOk) {
        mismatches.push(`${label}: ${qty} × ${fmtNum(rate)} = ${fmtNum(expected)} banta hai (bill par ${fmtNum(writtenAmt)} likha hai)`);
      }
      lineChecks.push({
        line_no: i + 1,
        label,
        qty,
        rate,
        expected_amount: expected,
        written_amount: writtenAmt,
        line_ok: lineOk
      });
      sumLineTotals += writtenAmt;
    } else if (Number.isFinite(writtenAmt) && writtenAmt > 0) {
      lineChecks.push({
        line_no: i + 1,
        label,
        qty: Number.isFinite(qty) && qty > 0 ? qty : null,
        rate: Number.isFinite(rate) && rate > 0 ? rate : null,
        expected_amount: writtenAmt,
        written_amount: writtenAmt,
        line_ok: true
      });
      sumLineTotals += writtenAmt;
    }
  }

  const writtenSubtotal = Number(parsed?.written_subtotal) || 0;
  const extraCharges = Number(parsed?.extra_charges) || 0;
  let discountLess = Math.max(0, Number(parsed?.discount_less) || 0);
  const returnLess = Math.max(0, Number(parsed?.return_less) || 0);
  const prevBalance = Number(parsed?.previous_balance) || 0;
  let writtenNewTotal = Number(parsed?.written_new_bill_total) || 0;
  const writtenGrandTotal = Number(parsed?.written_grand_total) || 0;

  let cashPaid = Math.max(0, Number(parsed?.cash_paid) || 0);
  let onlinePaid = Math.max(0, Number(parsed?.online_paid) || 0);
  const writtenBalanceAfter = Math.max(0, Number(parsed?.written_balance_after_payment) || 0);
  let onlineRef = String(parsed?.online_ref || '').trim();

  // 🛡️ Guard: If AI confused a Paid Amount + Baqaya (e.g. "77540 - 71000 M = 6540 بقایا") as Discount,
  // auto-heal it: 77540 is Bill Total, 71000 is Paid, 6540 is Baqaya, Discount = 0!
  const baseCheckSum = writtenSubtotal > 0 ? writtenSubtotal : sumLineTotals;
  if (
    discountLess > 0 &&
    writtenBalanceAfter > 0 &&
    Math.abs(discountLess - writtenBalanceAfter) <= 1 &&
    cashPaid === 0 &&
    onlinePaid === 0 &&
    writtenNewTotal > 0 &&
    baseCheckSum > writtenNewTotal &&
    Math.abs((baseCheckSum + extraCharges - returnLess) - writtenNewTotal - writtenBalanceAfter) <= 1
  ) {
    if (onlineRef) {
      onlinePaid = writtenNewTotal;
    } else {
      cashPaid = writtenNewTotal;
    }
    writtenNewTotal = Math.round((baseCheckSum + extraCharges - returnLess) * 100) / 100;
    discountLess = 0;
  }

  if (items.length > 0 && writtenSubtotal > 0 && Math.abs(sumLineTotals - writtenSubtotal) > 1) {
    mismatches.push(`Subtotal Check: Lines ka jama ${fmtNum(sumLineTotals)} banta hai (likha ${fmtNum(writtenSubtotal)} hai)`);
  }

  const baseForNewBill = writtenSubtotal > 0 ? writtenSubtotal : sumLineTotals;
  const expectedNewBillTotal = Math.max(0, Math.round((baseForNewBill + extraCharges - discountLess - returnLess) * 100) / 100);
  const actualNewBillTotal = writtenNewTotal > 0 ? writtenNewTotal : expectedNewBillTotal;

  if (writtenNewTotal > 0 && baseForNewBill > 0 && Math.abs(expectedNewBillTotal - writtenNewTotal) > 1) {
    const formulaParts = [`${fmtNum(baseForNewBill)}`];
    if (extraCharges > 0) formulaParts.push(`+ ${fmtNum(extraCharges)}`);
    if (discountLess > 0) formulaParts.push(`− ${fmtNum(discountLess)} Disc`);
    if (returnLess > 0) formulaParts.push(`− ${fmtNum(returnLess)} Wapsi`);
    mismatches.push(`New Bill Total: ${formulaParts.join(' ')} = ${fmtNum(expectedNewBillTotal)} banta hai (likha ${fmtNum(writtenNewTotal)} hai)`);
  }

  if (writtenGrandTotal > 0 && prevBalance > 0) {
    const expectedGrand = Math.round((actualNewBillTotal + prevBalance) * 100) / 100;
    if (Math.abs(expectedGrand - writtenGrandTotal) > 1) {
      mismatches.push(`Grand Total (Baqaya): ${fmtNum(actualNewBillTotal)} + ${fmtNum(prevBalance)} (P-B) = ${fmtNum(expectedGrand)} banta hai (likha ${fmtNum(writtenGrandTotal)} hai)`);
    }
  }

  // 💵 Split Payment Minus Check: Bill Total − Cash Paid − Online Paid = Written Baqaya
  const expectedBalanceAfter = Math.round((actualNewBillTotal - cashPaid - onlinePaid) * 100) / 100;
  if ((cashPaid > 0 || onlinePaid > 0) && writtenBalanceAfter > 0 && Math.abs(expectedBalanceAfter - writtenBalanceAfter) > 1) {
    mismatches.push(`Minus Check: ${fmtNum(actualNewBillTotal)} − ${fmtNum(cashPaid + onlinePaid)} = ${fmtNum(expectedBalanceAfter)} banta hai (likha ${fmtNum(writtenBalanceAfter)} hai)`);
  }

  const mathOk = mismatches.length === 0 && actualNewBillTotal > 0;
  let mathSummary = '';
  if (mismatches.length > 0) {
    mathSummary = mismatches.join(' | ');
  } else if (actualNewBillTotal > 0) {
    const parts = [];
    if (items.length > 0) parts.push(`${items.length} lines = Rs. ${fmtNum(baseForNewBill)}`);
    if (extraCharges > 0) parts.push(`+ Add Rs. ${fmtNum(extraCharges)}`);
    if (discountLess > 0) parts.push(`− Disc Rs. ${fmtNum(discountLess)}`);
    if (returnLess > 0) parts.push(`− Wapsi Rs. ${fmtNum(returnLess)}`);
    if (prevBalance > 0) parts.push(`(Purana Baqaya P-B Rs. ${fmtNum(prevBalance)} alag rakha gaya)`);
    mathSummary = `✅ Calculation 100% Verified${parts.length ? `: ${parts.join(' ')}` : ''}`;
  } else {
    mathSummary = '⚠️ Total amount clearly detect nahi hui — manual check karein';
  }

  return {
    math_ok: mathOk,
    mismatches,
    line_checks: lineChecks,
    sum_line_totals: Math.round(sumLineTotals * 100) / 100,
    written_subtotal: writtenSubtotal,
    calculated_new_bill_total: expectedNewBillTotal > 0 ? expectedNewBillTotal : actualNewBillTotal,
    written_new_bill_total: actualNewBillTotal,
    previous_balance_detected: prevBalance,
    extra_charges_detected: extraCharges,
    discount_less_detected: discountLess,
    return_less_detected: returnLess,
    written_grand_total: writtenGrandTotal,
    cash_paid_detected: cashPaid,
    online_paid_detected: onlinePaid,
    online_ref_detected: onlineRef,
    written_balance_after_payment: writtenBalanceAfter,
    math_summary: mathSummary
  };
}

async function scanHandwrittenBill({ image_base64, mode = 'sale', skipPhotoSave = false } = {}) {
  const settings = getWholesaleAiSettings(false);
  if (!settings.has_key) {
    throw new Error('Gemini API Key configured nahi hai. Super Admin "⚙️ AI Key" button se key add karein.');
  }
  if (!settings.ai_enabled) {
    throw new Error('AI Bill Scanner abhi disabled hai.');
  }

  if (!image_base64 || typeof image_base64 !== 'string') {
    throw new Error('Bill image data missing hai');
  }
  const match = image_base64.match(/^data:(image\/(?:jpeg|jpg|png|webp));base64,(.+)$/i);
  if (!match) {
    throw new Error('Valid JPEG, PNG, ya WebP image upload karein');
  }
  const mimeType = match[1].toLowerCase();
  const base64Body = match[2];

  // Save compressed photo for recording scans; skip completely for ephemeral "Hisab Check" quick checks (zero Drive/disk waste!)
  const photoUrl = skipPhotoSave
    ? ''
    : await savePhotoSmart(image_base64, mode === 'purchase' ? 'ai_vendor_bill' : 'ai_sale_bill');

  // Strict Mode Isolation (Layer 1 Anti-Mistake Shield):
  // - Sale scan ONLY sends Customer/Cash/Both parties & their aliases (NEVER pure Vendors!) so AI can NEVER auto-match a Vendor on a Sale bill.
  // - Purchase scan ONLY sends Vendor/Both parties & their aliases.
  const isPurchaseMode = mode === 'purchase';
  const activeParties = listParties()
    .filter((p) =>
      isPurchaseMode
        ? (p.party_type === 'vendor' || p.party_type === 'both')
        : (p.party_type === 'customer' || p.party_type === 'cash_customer' || p.party_type === 'both')
    )
    .map((p) => ({
      id: p.id,
      name: p.name,
      city: p.city || '',
      phone: p.phone || '',
      type: p.party_type
    }));
  const eligiblePartyIdSet = new Set(activeParties.map((p) => Number(p.id)));
  const rawLearnedAliases = getLearnedAiAliases(150);
  const filteredAliasList = rawLearnedAliases.list.filter((a) => eligiblePartyIdSet.has(Number(a.party_id)));
  const filteredAliasByKey = new Map();
  for (const [k, pid] of rawLearnedAliases.byKey.entries()) {
    if (eligiblePartyIdSet.has(Number(pid))) filteredAliasByKey.set(k, pid);
  }
  const learnedAliases = { list: filteredAliasList, byKey: filteredAliasByKey };
  const learnedPromptBlock = learnedAliases.list.length > 0
    ? `\nLearned Urdu / Handwritten Name Dictionary (HIGHEST PRIORITY — user previously corrected these handwritten Urdu/shorthand names to these exact party IDs; ALWAYS match them on the first go, including close Urdu spelling/nuqta variations):\n${JSON.stringify(learnedAliases.list)}\n`
    : '';

  const prompt = `You are a Pakistani wholesale shop accountant reading a handwritten ${mode === 'purchase' ? 'supplier purchase bill' : 'shop sales bill'}.
Extract the fields below into strict JSON. Do NOT invent numbers that are not visible.

Existing Parties in Database (match if the handwritten Urdu or English name clearly refers to one of these):
${JSON.stringify(activeParties.slice(0, 500))}
${learnedPromptBlock}
Important Pakistani wholesale bill conventions:
- URDU HANDWRITING MATCHING: Party names on Pakistani bills are often written in Urdu Nastaliq/Shikasta script while database names are in Roman Urdu / English (e.g. "الجنت ٹریڈ سینٹر" = "Al-Jannat Trade Centre", "اربن سٹون" = "Urban Stone", "سٹار کلب" = "Star Club Panorama", "توکل" = "Tawakal Trader", "نعمان" = "Numan Malik", "سہارا" = "Sahara Tex"). Phonetically transliterate Urdu script and check the Learned Dictionary + Existing Parties to set matched_party_id accurately on the first go!
- "CR" or "Credit" or "باقی" / "بقایا" means payment_terms = "credit". "Cash" / "نقد" means "cash".
- "P-B" / "PB" / "Previous Balance" / "سابقہ بقایا" is a PREVIOUS balance brought forward from an older bill. Do NOT include previous_balance inside written_new_bill_total; put it in previous_balance!
- "ADD" or extra charges (e.g. "ADD: 15x400 = 6000") added to today's bill subtotal belong to extra_charges and written_new_bill_total.
- BOTTOM-MOST FINAL AMOUNT RULE (DISCOUNT & MAAL WAPSI / RETURN): Only use "discount_less" when a bill is settled at 0 balance for slightly less than the subtotal (e.g. "OK 33600", then "33000 Cash -> 0" = 600 chhoot/discount). NEVER put a remaining "بقایا" (Baqaya) into discount_less! If stock return / Maal Wapsi ("واپسی" / "Return" / "R-B") is written (e.g. "18 x 2100 واپسی 37800 R-B"), put that in "return_less" (NOT discount_less).
- MINUS / PAYMENT RECEIVED vs BAQAYA (CRITICAL): If below the bill total (e.g. "ok 77540") there is a payment subtracted with a checkmark "✓", "Cash", "نقد", or an account/bank code like "M", "MR", "MA", "MH", "H", "JC", "EP", "Online" (e.g. "ok 77540", then "M ✓ 71000", then "بقایا 6540"):
  - "written_new_bill_total" = 77540 (the bill total BEFORE payment!)
  - "online_paid" = 71000 with "online_ref" = "M" (or "cash_paid" = 71000 if Cash/نقد/no bank code)
  - "written_balance_after_payment" = 6540 (the remaining بقایا!)
  - "discount_less" = 0 (NOT 6540!).
  - If the line after baqaya says "MR 33600" followed by 0, it means the remaining was ALSO paid online: online_paid = 33600, online_ref = "MR", written_balance_after_payment = 0.
- previous_balance is ONLY for an old balance being ADDED (+) on top of today's bill.
- CRITICAL FOR MATH CHECKING: For every line's "written_amount", transcribe the EXACT handwritten number written on the paper for that line — DO NOT calculate qty * rate yourself! If the shopkeeper wrote "18 x 1800 = 31600", output written_amount: 31600 (NOT 32400) so our math checker can highlight that mistake in RED.
- Extract any phone/mobile number written on the bill into "phone" (e.g. "03001234567"), or "" if none is visible.
- Convert dates like "19-11-26" or "19/11/2026" to "YYYY-MM-DD" (e.g. "2026-11-19"). If unreadable, return "".

Return ONLY valid JSON with this exact schema:
{
  "bill_number": "string (only digits/code visible, e.g. '393', else '')",
  "bill_date": "YYYY-MM-DD or ''",
  "party_name_raw": "handwritten party name as read (Urdu/English)",
  "matched_party_id": number or null,
  "phone": "string or ''",
  "city": "string or ''",
  "payment_terms": "credit" or "cash",
  "items": [{ "label": "short item label or ''", "qty": number, "rate": number, "written_amount": number }],
  "written_subtotal": number,
  "extra_charges": number,
  "discount_less": number,
  "return_less": number,
  "written_new_bill_total": number,
  "previous_balance": number,
  "written_grand_total": number,
  "cash_paid": number,
  "online_paid": number,
  "online_ref": "string or ''",
  "written_balance_after_payment": number,
  "notes": "short summary of extra notes/P-B ref if any"
}`;

  const apiKey = getSettingValue('gemini_api_key', '').trim();
  const rawJsonText = await callGeminiGenerateContent({
    apiKey,
    model: settings.ai_model,
    contents: [
      {
        parts: [
          { text: prompt },
          { inlineData: { mimeType, data: base64Body } }
        ]
      }
    ],
    responseMimeType: 'application/json',
    timeoutMs: 25000
  });

  let parsed = {};
  try {
    parsed = JSON.parse(rawJsonText);
  } catch (_) {
    const cleaned = rawJsonText.replace(/```json|```/g, '').trim();
    parsed = JSON.parse(cleaned);
  }

  const mathCheck = verifyExtractedBillMath(parsed);
  const billPartyMap = new Map(activeParties.map((p) => [Number(p.id), p]));
  const resolvedBillParty = resolveAiMatchedParty({
    matchedPartyId: parsed.matched_party_id,
    partyNameRaw: parsed.party_name_raw,
    partyMap: billPartyMap,
    aliasByKey: learnedAliases.byKey
  });
  const matchedParty = resolvedBillParty.party;

  const billDate = /^\d{4}-\d{2}-\d{2}$/.test(String(parsed.bill_date || '')) ? parsed.bill_date : '';

  return {
    photo_url: photoUrl,
    math_check: mathCheck,
    suggested_bill: {
      bill_number: String(parsed.bill_number || '').trim(),
      bill_date: billDate,
      party_id: matchedParty ? matchedParty.id : '',
      party_name_raw: String(parsed.party_name_raw || '').trim(),
      matched_party_name: matchedParty ? matchedParty.name : '',
      learned_match: resolvedBillParty.learned,
      phone: String(parsed.phone || matchedParty?.phone || '').trim(),
      city: String(parsed.city || matchedParty?.city || '').trim(),
      payment_terms: parsed.payment_terms === 'cash' ? 'cash' : 'credit',
      total_amount: mathCheck.written_new_bill_total || mathCheck.calculated_new_bill_total || 0,
      notes: String(parsed.notes || '').trim()
    }
  };
}

async function scanDayBookRegister({ image_base64, image_url, entry_date } = {}) {
  const settings = getWholesaleAiSettings(false);
  if (!settings.has_key) {
    throw new Error('Gemini API Key configured nahi hai. Super Admin "⚙️ AI Key" button se key add karein.');
  }
  if (!settings.ai_enabled) {
    throw new Error('AI Scanner abhi disabled hai.');
  }

  let mimeType = 'image/jpeg';
  let base64Body = '';
  let photoUrl = '';

  if (image_base64 && typeof image_base64 === 'string') {
    const match = image_base64.match(/^data:(image\/(?:jpeg|jpg|png|webp));base64,(.+)$/i);
    if (!match) throw new Error('Valid JPEG, PNG, ya WebP image upload karein');
    mimeType = match[1].toLowerCase();
    base64Body = match[2];
    photoUrl = await savePhotoSmart(image_base64, 'ai_daybook');
  } else if (image_url && typeof image_url === 'string') {
    const driveFileId = driveSvc.extractDriveFileId(image_url);
    if (driveFileId) {
      const fetched = await driveSvc.downloadDriveFileBuffer(driveFileId);
      mimeType = fetched.mimeType || 'image/jpeg';
      base64Body = fetched.buffer.toString('base64');
      photoUrl = String(image_url).trim();
    } else {
      const safeName = path.basename(String(image_url).trim());
      const fullPath = path.join(DB_DIR, 'uploads', 'wholesale', safeName);
      if (!safeName || !fs.existsSync(fullPath)) {
        throw new Error('Selected register photo disk par nahi mili');
      }
      const ext = path.extname(safeName).toLowerCase();
      mimeType = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
      base64Body = fs.readFileSync(fullPath).toString('base64');
      photoUrl = `/uploads/wholesale/${safeName}`;
    }
  } else {
    throw new Error('Day Book register image upload ya select karein');
  }

  const activeParties = listParties().map((p) => ({
    id: p.id,
    name: p.name,
    city: p.city || '',
    type: p.party_type
  }));
  const learnedAliases = getLearnedAiAliases(150);
  const learnedPromptBlock = learnedAliases.list.length > 0
    ? `\nLearned Urdu / Handwritten Name Dictionary (HIGHEST PRIORITY — user previously corrected these handwritten Urdu/shorthand names to these exact party IDs; ALWAYS match them on the first go, including close Urdu spelling/nuqta variations):\n${JSON.stringify(learnedAliases.list)}\n`
    : '';

  const prompt = `You are a Pakistani wholesale shop accountant reading a handwritten Day Book (Roznamcha / Cash Book / Vasooli & Kharch Register) page.
Extract EVERY financial IN (Vasooli/Jama) and OUT (Paid/Banam/Expense/Kharch) line visible on this register page into strict JSON.

Existing Parties in Database (match if handwritten name clearly matches a customer/vendor):
${JSON.stringify(activeParties.slice(0, 500))}
${learnedPromptBlock}
PHYSICAL REGISTER LAYOUT & STRICT HORIZONTAL ROW-ALIGNMENT RULES (CRITICAL — ZERO LINE SHIFTING):
1. PAGE GEOMETRY:
   - RIGHT PAGE ("تفصیل آمدن" = IN / Income): Columns from right-to-left are: تاریخ (Date) | تفصیل آمدن (Party/Detail) | صفحہ (Account/Ref code) | رقم (Amount in Rs).
   - LEFT PAGE ("تفصیل خرچ" = OUT / Expense): Columns from right-to-left are: تاریخ (Date) | تفصیل خرچ (Vendor/Expense Detail) | صفحہ (Account/Ref code) | رقم (Amount in Rs).
2. ANCHOR EVERY ENTRY BY ITS "رقم" (AMOUNT) RULED LINE FIRST:
   - Scan down the "رقم" (Amount) column one horizontal blue ruled line at a time (row_no: 1, 2, 3...).
   - For EACH amount, trace STRICTLY horizontally along THAT EXACT SAME single blue ruled line to read its middle "صفحہ" cell and its right-hand "تفصیل" cell.
   - NEVER MERGE TWO ADJACENT LINES' URDU NAMES into one entry (never output "Name1 — Name2")! If Line 1 has amount 200000 + ref MA + Urdu name on Line 1, and Line 2 below has amount 40000 + ref H + Urdu name on Line 2, keep Line 1's Urdu name ONLY on row_no 1 and Line 2's Urdu name ONLY on row_no 2. Merging two lines shifts every subsequent row by 1 line — verify before outputting that each party_name_raw sits on the exact same horizontal ruled line as its amount!
3. URDU HANDWRITING MATCHING:
   - Names in "تفصیل آمدن" and "تفصیل خرچ" are mostly handwritten in Urdu Nastaliq/Shikasta while database names are in Roman Urdu / English (e.g. "الجنت ٹریڈ سینٹر" = "Al-Jannat Trade Centre", "ضمیر صاحب" / "ناصر صاحب" = "Zameer Panorama" / "Nasir SHB", "اربن سٹون" = "Urban Stone", "سٹائلش" = "Stylish (wahcantt)", "حاکم ٹانڈہ" = "Al-Hakim", "سٹار کلب" = "Star Club Panorama", "توکل" = "Tawakal Trader", "نعمان" = "Numan Malik", "سہارا" = "Sahara Tex"). Phonetically transliterate Urdu script AND check the Learned Dictionary above so matched_party_id is accurate on the first go. Put ONLY that single line's handwritten name in "party_name_raw".
4. MODE & REFERENCE ("صفحہ" COLUMN) — CRITICAL IN vs OUT MIRROR LOGIC:
   - RIGHT PAGE ("in" / تفصیل آمدن):
     * "تفصیل آمدن" (Main Head) = CUSTOMER / Source Party or 4-digit Cash Bill # (match "matched_party_id" to customer/cash_customer/both).
     * "صفحہ" (Reference) = Bank/Personal Account ("MA", "H", "MR", "MH", "JH", "Mi") OR Vendor Account ("RDF", "S-W", "توکل", "نعمان", "سہارا", "K-Tex") where the customer deposited/transferred the money.
   - LEFT PAGE ("out" / تفصیل خرچ):
     * "تفصیل خرچ" (Main Head) = VENDOR / SUPPLIER Ledger Name (e.g. "RDF", "S-W", "RDR", "توکل", "نعمان", "سہارا") OR Shop/Cash Expense ("کیش دیا", "صدقہ", "فیکٹری", "دکان خرچہ", "چائے", "مزدوری", "کرایہ").
     * ALWAYS match "matched_party_id" on OUT entries to the VENDOR/SUPPLIER ("vendor" or "both") written in "تفصیل خرچ" — NEVER match it to the customer written in "صفحہ"! For shop expenses ("صدقہ", "فیکٹری", "دکان خرچہ", "کیش دیا"), set "matched_party_id": null and put the expense label in "description".
     * "صفحہ" (Reference on OUT side) = WHICH CUSTOMER / PARTY arranged or transferred that online payment to this Vendor (often the exact same party/bill # that was Main Head on the IN side, e.g. "برینڈ ہب", "لوگ ان", "سموک", "4567").
     * Put that exact Urdu/English/number string from "صفحہ" into "reference_no" AND into "cross_party_name_raw" (and if it matches a customer in Existing Parties, set "cross_party_id" to that customer's ID, else null).
   - PAYMENT MODE RULE:
     * If "صفحہ" column on that line is EMPTY/blank, set "payment_mode": "cash", "reference_no": "", "cross_party_name_raw": "", "cross_party_id": null.
     * If "صفحہ" column has ANY text/code/party/bill #, set "payment_mode": "online" and put that exact text in "reference_no".
   - Only use "discount" if Kassar/Rebate/Chhoot/Discount is explicitly written.
   - If "تفصیل" has a 4-digit Cash Bill # (like "4682", "4702", "4705"), set matched_party_id: null and put "Bill #4702" in "description".
   - For Shop Expenses (Chai, Mazdoori, Bilty, Kiraya, دکان خرچ, صدقہ, فیکٹری, کیش دیا), set matched_party_id: null and put clear label in "description".
5. STRICT PHYSICAL REGISTER SEQUENCE:
   - First output ALL RIGHT PAGE ("in" / تفصیل آمدن) entries strictly from TOP Line #1 down to BOTTOM Line #N (row_no: 1, 2, 3...).
   - Then output ALL LEFT PAGE ("out" / تفصیل خرچ) entries strictly from TOP Line #1 down to BOTTOM Line #M (row_no: 1, 2, 3...).
   - NEVER sort or reorder entries by amount or mode; preserve exact top-to-bottom physical line order!
6. Do NOT try to guess or extract the page date — the user has already locked the Day Book Entry Date. Extract bottom page totals into written_total_in and written_total_out (0 if not written).

Return ONLY valid JSON with this exact field order (anchor row_no -> amount -> reference_no -> party_name_raw on the same horizontal line):
{
  "entries": [
    {
      "row_no": 1,
      "direction": "in" or "out",
      "amount": number,
      "reference_no": "exact code in صفحہ column or ''",
      "payment_mode": "cash" or "online" or "discount",
      "party_name_raw": "single-line handwritten party/source name on THIS exact horizontal line or ''",
      "matched_party_id": number or null,
      "cross_party_name_raw": "for OUT online lines: handwritten customer/bill ref in صفحہ column who sent payment, else ''",
      "cross_party_id": number or null,
      "description": "short Urdu/English note, Bill #, or expense detail"
    }
  ],
  "written_total_in": number,
  "written_total_out": number
}`;

  const apiKey = getSettingValue('gemini_api_key', '').trim();
  const rawJsonText = await callGeminiGenerateContent({
    apiKey,
    model: settings.ai_model,
    contents: [
      {
        parts: [
          { text: prompt },
          { inlineData: { mimeType, data: base64Body } }
        ]
      }
    ],
    responseMimeType: 'application/json',
    timeoutMs: 42000,
    thinkingBudget: 2048
  });

  let parsed = {};
  try {
    parsed = JSON.parse(rawJsonText);
  } catch (_) {
    const cleaned = rawJsonText.replace(/```json|```/g, '').trim();
    parsed = JSON.parse(cleaned);
  }

  const partyMap = new Map(activeParties.map((p) => [Number(p.id), p]));
  const rawEntries = (Array.isArray(parsed.entries) ? parsed.entries : [])
    .map((e, origIdx) => ({ e, origIdx }))
    .sort((a, b) => {
      const dirA = a.e?.direction === 'out' ? 1 : 0;
      const dirB = b.e?.direction === 'out' ? 1 : 0;
      if (dirA !== dirB) return dirA - dirB;
      const rA = Number(a.e?.row_no) || 0;
      const rB = Number(b.e?.row_no) || 0;
      if (rA > 0 && rB > 0 && rA !== rB) return rA - rB;
      return a.origIdx - b.origIdx;
    })
    .map((x) => x.e);
  let calcIn = 0;
  let calcOut = 0;

  const entries = rawEntries
    .map((e, idx) => {
      const amount = Math.round((Number(e?.amount) || 0) * 100) / 100;
      if (amount <= 0) return null;
      const direction = e?.direction === 'out' ? 'out' : 'in';
      const paymentMode = ['cash', 'online', 'discount'].includes(e?.payment_mode) ? e.payment_mode : 'cash';
      const resolved = resolveAiMatchedParty({
        matchedPartyId: e?.matched_party_id,
        partyNameRaw: e?.party_name_raw,
        partyMap,
        aliasByKey: learnedAliases.byKey
      });
      const mp = resolved.party;
      const crossRaw = String(e?.cross_party_name_raw || (direction === 'out' ? e?.reference_no : '') || '').trim();
      const crossResolved = crossRaw || e?.cross_party_id
        ? resolveAiMatchedParty({
            matchedPartyId: e?.cross_party_id,
            partyNameRaw: crossRaw,
            partyMap,
            aliasByKey: learnedAliases.byKey
          })
        : { party: null, learned: false };
      const cp = crossResolved.party;
      if (direction === 'in') calcIn += amount;
      else calcOut += amount;
      return {
        uid: `dbk_${Date.now()}_${idx}`,
        direction,
        payment_mode: paymentMode,
        party_id: mp ? String(mp.id) : '',
        party_name_raw: String(e?.party_name_raw || '').trim(),
        matched_party_name: mp ? mp.name : '',
        learned_match: resolved.learned,
        cross_party_id: cp ? String(cp.id) : '',
        cross_party_name_raw: crossRaw,
        cross_party_name: cp ? cp.name : '',
        amount: String(amount),
        reference_no: String(e?.reference_no || '').trim(),
        description: String(e?.description || '').trim(),
        cross_check: null
      };
    })
    .filter(Boolean);

  // Automatic IN <-> OUT Cross-Checking for OUT entries with Customer/Bill Reference in صفحہ
  const inEntries = entries.filter((x) => x.direction === 'in');
  const outEntries = entries.filter((x) => x.direction === 'out');
  const usedInUids = new Set();
  let crossMatchedCount = 0;
  let crossIssueCount = 0;

  const normToken = (s) => normalizeAiAliasKey(s).replace(/[^a-z0-9\u0600-\u06FF]/g, '');
  const extractDigits = (s) => {
    const m = String(s || '').match(/\b(\d{3,6})\b/);
    return m ? m[1] : '';
  };

  for (const outRow of outEntries) {
    const refText = outRow.cross_party_name_raw || outRow.reference_no;
    if (!refText || outRow.payment_mode !== 'online') continue;

    const outVendorNorm = normToken(outRow.matched_party_name || outRow.party_name_raw);
    const outRefNorm = normToken(refText);
    const outRefDigits = extractDigits(refText);
    const outAmt = Number(outRow.amount) || 0;

    // Score candidate IN entries
    let bestIn = null;
    let bestScore = 0;
    for (const inRow of inEntries) {
      if (usedInUids.has(inRow.uid)) continue;
      let score = 0;
      const inPartyNorm = normToken(inRow.matched_party_name || inRow.party_name_raw);
      const inRawNorm = normToken(inRow.party_name_raw);
      const inDescDigits = extractDigits(`${inRow.description} ${inRow.party_name_raw}`);
      const inRefNorm = normToken(inRow.reference_no);

      if (outRow.cross_party_id && inRow.party_id && outRow.cross_party_id === inRow.party_id) {
        score += 50;
      } else if (outRefDigits && inDescDigits && outRefDigits === inDescDigits) {
        score += 45;
      } else if (outRefNorm && (inRawNorm === outRefNorm || inPartyNorm.includes(outRefNorm) || outRefNorm.includes(inRawNorm))) {
        score += 40;
      }

      if (score === 0) continue;

      if (inRefNorm && outVendorNorm && (outVendorNorm.includes(inRefNorm) || inRefNorm.includes(outVendorNorm))) {
        score += 25;
      }
      const inAmt = Number(inRow.amount) || 0;
      if (Math.abs(inAmt - outAmt) <= 1) {
        score += 25;
      }
      if (score > bestScore) {
        bestScore = score;
        bestIn = inRow;
      }
    }

    if (bestIn) {
      usedInUids.add(bestIn.uid);
      const inAmt = Number(bestIn.amount) || 0;
      const inLabel = bestIn.matched_party_name || bestIn.party_name_raw || bestIn.description || refText;
      if (Math.abs(inAmt - outAmt) <= 1) {
        outRow.cross_check = {
          status: 'matched',
          matched_uid: bestIn.uid,
          label: `✅ Cross-Checked: IN "${inLabel}" (Rs. ${fmtNum(inAmt)})`
        };
        bestIn.cross_check = {
          status: 'matched',
          matched_uid: outRow.uid,
          label: `✅ Cross-Checked: OUT "${outRow.matched_party_name || outRow.party_name_raw}"`
        };
        crossMatchedCount += 1;
      } else {
        outRow.cross_check = {
          status: 'amount_mismatch',
          matched_uid: bestIn.uid,
          label: `⚠️ Amount Farq: OUT Rs. ${fmtNum(outAmt)} vs IN "${inLabel}" Rs. ${fmtNum(inAmt)}`
        };
        bestIn.cross_check = {
          status: 'amount_mismatch',
          matched_uid: outRow.uid,
          label: `⚠️ Amount Farq: IN Rs. ${fmtNum(inAmt)} vs OUT "${outRow.matched_party_name || outRow.party_name_raw}" Rs. ${fmtNum(outAmt)}`
        };
        crossIssueCount += 1;
      }
    } else if (inEntries.length > 0) {
      const partyLabel = outRow.cross_party_name || refText;
      outRow.cross_check = {
        status: 'unmatched',
        matched_uid: null,
        label: `🔍 IN Side Par Missing: "${partyLabel}" ki matching IN entry is page par nahi mili`
      };
      crossIssueCount += 1;
    }
  }

  const crossCheckSummary = (crossMatchedCount > 0 || crossIssueCount > 0)
    ? `🔗 Cross-Check: ${crossMatchedCount} Matched${crossIssueCount > 0 ? ` | ⚠️ ${crossIssueCount} Issue/Missing` : ''}`
    : '';

  calcIn = Math.round(calcIn * 100) / 100;
  calcOut = Math.round(calcOut * 100) / 100;
  const writtenIn = Math.round((Number(parsed.written_total_in) || 0) * 100) / 100;
  const writtenOut = Math.round((Number(parsed.written_total_out) || 0) * 100) / 100;

  const mismatches = [];
  if (writtenIn > 0 && Math.abs(calcIn - writtenIn) > 1) {
    mismatches.push(`IN Total: Entries ${fmtNum(calcIn)} vs Page Likha ${fmtNum(writtenIn)}`);
  }
  if (writtenOut > 0 && Math.abs(calcOut - writtenOut) > 1) {
    mismatches.push(`OUT Total: Entries ${fmtNum(calcOut)} vs Page Likha ${fmtNum(writtenOut)}`);
  }

  // AI Date Detection disabled — always use user's explicitly selected entry_date for duplicate cross-checking
  const targetEntryDate = /^\d{4}-\d{2}-\d{2}$/.test(String(entry_date || '').trim().slice(0, 10))
    ? String(entry_date).trim().slice(0, 10)
    : '';

  // Detect IN lines that match an already-posted Bill # payment in Day Book so AI Preview informs user clearly
  const existingDbkForDate = targetEntryDate
    ? db.prepare(`
        SELECT w.id, w.party_id, w.payment_mode, w.amount, w.reference_no, w.description, COALESCE(p.name, '') AS party_name
        FROM wholesale_daybook w
        LEFT JOIN wholesale_parties p ON p.id = w.party_id
        WHERE w.entry_date = ? AND w.direction = 'in'
      `).all(targetEntryDate)
    : [];
  for (const row of entries) {
    if (row.direction !== 'in') continue;
    const bNo = extractBillNoFromDayBookText(`${row.description} ${row.party_name_raw}`, row.reference_no, Boolean(row.party_id));
    if (!bNo || existingDbkForDate.length === 0) continue;
    const hit = existingDbkForDate.find((ex) => {
      if (ex.payment_mode !== row.payment_mode) return false;
      if (Math.abs((Number(ex.amount) || 0) - (Number(row.amount) || 0)) > 1) return false;
      return extractBillNoFromDayBookText(ex.description, ex.reference_no, Boolean(ex.party_id)) === bNo;
    });
    if (hit) {
      row.bill_sync_badge = `🔗 Bill #${bNo} pehle se Day Book mein mojood hai${hit.party_name ? ` (${hit.party_name})` : ''} — Save par duplicate nahi banega, Ref merge hoga`;
    }
  }

  return {
    photo_url: photoUrl,
    detected_date: '',
    written_total_in: writtenIn,
    written_total_out: writtenOut,
    calculated_total_in: calcIn,
    calculated_total_out: calcOut,
    math_ok: mismatches.length === 0 && entries.length > 0,
    math_summary: mismatches.length > 0
      ? mismatches.join(' | ')
      : `✅ ${entries.length} Entries Detected (IN: Rs. ${fmtNum(calcIn)} | OUT: Rs. ${fmtNum(calcOut)})${crossCheckSummary ? ` • ${crossCheckSummary}` : ''}`,
    cross_check_summary: crossCheckSummary,
    cross_matched_count: crossMatchedCount,
    cross_issue_count: crossIssueCount,
    entries
  };
}

const NON_PARTY_ALIAS_STOPWORDS = new Set([
  'walk-in', 'walk in', 'walkin', 'cash', 'general', 'shop kharch', 'kharch',
  'dukan kharch', 'expense', 'shop expense', 'chai', 'tea', 'mazdoori', 'kiraya',
  'دکان خرچ', 'دوکان خرچ', 'دکان خرچہ', 'دوکان خرچہ', 'خرچ', 'چائے', 'مزدوری', 'کرایہ', 'نقد', 'صدقہ', 'فیکٹری', 'کیش دیا'
]);

function normalizeAiAliasKey(raw) {
  return String(raw || '')
    .replace(/[\u0643]/g, '\u06A9') // Arabic kaf -> Urdu keheh
    .replace(/[\u064A\u0649]/g, '\u06CC') // Arabic yeh -> Urdu farsi yeh
    .replace(/[\u0629\u06C0]/g, '\u06C1') // teh marbuta / heh -> Urdu gol heh
    .replace(/[\u200c\u200d\u200e\u200f]/g, '')
    .replace(/["'“”‘’`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function learnAiPartyAlias(rawText, partyId) {
  try {
    const pid = Number(partyId);
    if (!Number.isFinite(pid) || pid <= 0) return false;
    const rawStr = String(rawText || '').trim();
    // Reject multi-line or merged multi-party strings (e.g. "Name A — Name B") so shifted OCR never poisons memory
    if (rawStr.includes('—') || rawStr.includes('\n') || /\s-\s/.test(rawStr)) return false;
    const norm = normalizeAiAliasKey(rawStr);
    if (!norm || norm.length < 2 || norm.length > 60) return false;
    if (/^\d+$/.test(norm)) return false; // skip pure bill serial numbers like 4702
    if (NON_PARTY_ALIAS_STOPWORDS.has(norm)) return false;

    const party = db.prepare('SELECT id, name FROM wholesale_parties WHERE id = ?').get(pid);
    if (!party) return false;
    if (norm === normalizeAiAliasKey(party.name)) return false;

    db.prepare(`
      INSERT INTO wholesale_ai_aliases (raw_text, party_id, hit_count, updated_at)
      VALUES (?, ?, 1, datetime('now', '+5 hours'))
      ON CONFLICT(raw_text) DO UPDATE SET
        party_id = excluded.party_id,
        hit_count = wholesale_ai_aliases.hit_count + 1,
        updated_at = datetime('now', '+5 hours')
    `).run(norm, pid);
    return true;
  } catch (err) {
    console.warn('[Wholesale AI Alias] learnAiPartyAlias skipped:', err.message);
    return false;
  }
}

function listAiPartyAliases() {
  try {
    return db.prepare(`
      SELECT a.id, a.raw_text, a.party_id, a.hit_count, a.updated_at,
             COALESCE(p.name, '') AS party_name, COALESCE(p.city, '') AS party_city
      FROM wholesale_ai_aliases a
      LEFT JOIN wholesale_parties p ON p.id = a.party_id
      ORDER BY a.id DESC
    `).all();
  } catch (_) {
    return [];
  }
}

function deleteAiPartyAlias({ id, raw_text } = {}) {
  if (id && Number(id) > 0) {
    const r = db.prepare('DELETE FROM wholesale_ai_aliases WHERE id = ?').run(Number(id));
    return { deleted: r.changes };
  }
  const norm = normalizeAiAliasKey(raw_text);
  if (norm) {
    const r = db.prepare('DELETE FROM wholesale_ai_aliases WHERE raw_text = ?').run(norm);
    return { deleted: r.changes };
  }
  return { deleted: 0 };
}

function clearAllAiPartyAliases() {
  const r = db.prepare('DELETE FROM wholesale_ai_aliases').run();
  return { deleted: r.changes };
}

function getLearnedAiAliases(limit = 150) {
  const byKey = new Map();
  const list = [];
  try {
    const rows = db.prepare(`
      SELECT a.raw_text, a.party_id, a.hit_count,
             p.name AS party_name, COALESCE(p.city, '') AS party_city, COALESCE(p.phone, '') AS party_phone
      FROM wholesale_ai_aliases a
      JOIN wholesale_parties p ON p.id = a.party_id
      WHERE COALESCE(p.is_active, 1) = 1
      ORDER BY a.hit_count DESC, a.id DESC
      LIMIT ?
    `).all(Math.max(1, Math.min(300, Number(limit) || 150)));
    for (const r of rows) {
      const key = normalizeAiAliasKey(r.raw_text);
      if (!key) continue;
      if (!byKey.has(key)) {
        byKey.set(key, {
          id: Number(r.party_id),
          name: r.party_name,
          city: r.party_city,
          phone: r.party_phone
        });
      }
      list.push({
        handwritten: r.raw_text,
        party_id: Number(r.party_id),
        party_name: r.party_name,
        city: r.party_city
      });
    }
  } catch (_) {}
  return { list, byKey };
}

function resolveAiMatchedParty({ matchedPartyId, partyNameRaw, partyMap, aliasByKey }) {
  const normRaw = normalizeAiAliasKey(partyNameRaw);
  if (normRaw && aliasByKey && aliasByKey.has(normRaw)) {
    const hit = aliasByKey.get(normRaw);
    const full = (partyMap && partyMap.get(Number(hit.id))) || hit;
    return { party: full, learned: true };
  }
  if (matchedPartyId && partyMap && partyMap.has(Number(matchedPartyId))) {
    return { party: partyMap.get(Number(matchedPartyId)), learned: false };
  }
  return { party: null, learned: false };
}

function finalizeBill(id, payload = {}, actor = '') {
  const billId = Number(id);
  const existing = db.prepare('SELECT * FROM wholesale_bills WHERE id = ?').get(billId);
  if (!existing) throw new Error('Bill nahi mila');
  if (Number(existing.is_void) === 1) throw new Error('Void bill ko finalize nahi kiya ja sakta');

  const billDate = payload.bill_date ? sanitizeDate(payload.bill_date) : existing.bill_date;
  assertDateOpen(billDate);

  let nextCategory = ['sale', 'purchase', 'sale_return', 'purchase_return'].includes(payload.bill_category)
    ? payload.bill_category
    : (existing.bill_category || 'sale');
  const nextFromSaleBook = nextCategory === 'purchase_return'
    ? (payload.from_sale_book !== undefined ? (payload.from_sale_book ? 1 : 0) : Number(existing.from_sale_book || 0))
    : 0;
  const paymentTerms = nextCategory === 'purchase_return'
    ? 'credit'
    : payload.payment_terms
      ? (payload.payment_terms === 'cash' ? 'cash' : 'credit')
      : existing.payment_terms;
  let amount = payload.total_amount !== undefined ? Number(payload.total_amount) : Number(existing.total_amount);
  let nextReturnAmount = payload.return_amount !== undefined ? Math.max(0, Number(payload.return_amount) || 0) : Math.max(0, Number(existing.return_amount) || 0);

  // Auto-promote Pure Maal Wapsi Hold Bill (Sale = 0, Return > 0) into standalone sale_return on finalize
  if (nextCategory === 'sale' && (!Number.isFinite(amount) || amount <= 0) && nextReturnAmount > 0) {
    nextCategory = 'sale_return';
    amount = nextReturnAmount;
    nextReturnAmount = 0;
  }
  if (nextCategory === 'sale_return' || nextCategory === 'purchase_return') {
    nextReturnAmount = 0;
  }

  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error('Finalize karne ke liye valid amount (0 se bari) enter karein');
  }

  const partyId = payload.party_id !== undefined
    ? (payload.party_id ? Number(payload.party_id) : null)
    : existing.party_id;
  if (nextCategory === 'purchase_return' && !partyId) {
    throw new Error('Vendor Return finalize karne ke liye Vendor select karna zaroori hai');
  }
  if (paymentTerms === 'credit' && !partyId) {
    throw new Error('Credit bill finalize karne ke liye Party select karna zaroori hai');
  }

  let partySnapshot = String(payload.party_snapshot_name ?? existing.party_snapshot_name).trim();
  if (partyId) {
    const party = db.prepare('SELECT id, name, phone, party_type, COALESCE(initial_balance_confirmed, 1) AS initial_balance_confirmed FROM wholesale_parties WHERE id = ?').get(partyId);
    if (!party) throw new Error('Selected Party nahi mili');
    assertPartyTypeMatchesBillCategory(party, nextCategory);
    if (paymentTerms === 'credit' && !Number(party.initial_balance_confirmed)) {
      throw new Error(`Credit bill finalize karne se pehle "${party.name}" ka Initial Balance confirm karna zaroori hai`);
    }
    partySnapshot = party.name;
  }

  const nextFinExtraPhotosJson = payload.extra_photos !== undefined
    ? JSON.stringify(parseExtraPhotos(payload.extra_photos))
    : (existing.extra_photos || '[]');
  const finPaidCash = paymentTerms === 'cash'
    ? (payload.paid_cash !== undefined ? Math.max(0, Number(payload.paid_cash) || 0) : Math.max(0, Number(existing.paid_cash) || 0))
    : 0;
  const finPaidOnline = paymentTerms === 'cash'
    ? (payload.paid_online !== undefined ? Math.max(0, Number(payload.paid_online) || 0) : Math.max(0, Number(existing.paid_online) || 0))
    : 0;
  const finOnlineRef = paymentTerms === 'cash'
    ? String(payload.paid_online_ref ?? existing.paid_online_ref ?? '').trim()
    : '';
  db.prepare(`
    UPDATE wholesale_bills
    SET bill_date = ?, bill_category = ?, payment_terms = ?, party_id = ?, party_snapshot_name = ?,
        total_amount = ?, return_amount = ?, paid_cash = ?, paid_online = ?, paid_online_ref = ?,
        is_hold = 0, from_sale_book = ?, finalized_at = datetime('now', '+5 hours'),
        photo_url = ?, extra_photos = ?, notes = ?, updated_at = datetime('now', '+5 hours')
    WHERE id = ?
  `).run(
    billDate,
    nextCategory,
    paymentTerms,
    partyId,
    partySnapshot,
    Math.round(amount * 100) / 100,
    Math.round(nextReturnAmount * 100) / 100,
    Math.round(finPaidCash * 100) / 100,
    Math.round(finPaidOnline * 100) / 100,
    finOnlineRef,
    nextFromSaleBook,
    String((payload.photo_url !== undefined && payload.photo_url !== '') ? payload.photo_url : (existing.photo_url || '')).trim(),
    nextFinExtraPhotosJson,
    String(payload.notes ?? existing.notes).trim(),
    billId
  );

  // Prevent double return credit if finalized as standalone sale_return
  if (nextCategory === 'sale_return' && existing.bill_number) {
    db.prepare(`DELETE FROM wholesale_bills WHERE bill_category = 'sale_return' AND UPPER(TRIM(bill_number)) = UPPER(?)`).run(`${String(existing.bill_number).trim()}-RET`);
  }

  const finalized = db.prepare(`
    SELECT b.*,
      COALESCE(p.name, b.party_snapshot_name, 'Walk-in Cash') AS party_name,
      COALESCE(p.city, '') AS party_city,
      COALESCE(NULLIF(b.customer_phone, ''), p.phone, '') AS party_phone
    FROM wholesale_bills b
    LEFT JOIN wholesale_parties p ON p.id = b.party_id
    WHERE b.id = ?
  `).get(billId);

  writeAuditLog({
    entity_type: 'bill',
    entity_id: billId,
    action: 'FINALIZE',
    summary: `Hold Bill #${existing.bill_number} (${billDate}) finalized for Rs. ${fmtNum(amount)} (${paymentTerms.toUpperCase()})`,
    old_snapshot: existing,
    new_snapshot: finalized,
    actor
  });

  organizeAllBillDrivePhotos(finalized, billDate, finalized.bill_number);

  return attachLineItemsToBills([finalized])[0];
}

function getBillBookSeriesDashboard({ fromNo = '', toNo = '', fromDate = '', toDate = '', allDates = false, includeSessionTimings = false } = {}) {
  const today = todayPkt();
  const rawRows = db.prepare(`
    SELECT b.*,
      COALESCE(p.name, b.party_snapshot_name, 'Walk-in Cash') AS party_name,
      COALESCE(p.city, '') AS party_city
    FROM wholesale_bills b
    LEFT JOIN wholesale_parties p ON p.id = b.party_id
    WHERE b.bill_category IN ('sale', 'sale_return')
       OR (b.bill_category = 'purchase_return' AND COALESCE(b.from_sale_book, 0) = 1)
    ORDER BY b.bill_date ASC, b.id ASC
  `).all();
  const rows = attachLineItemsToBills(rawRows);

  const holdBills = rows
    .filter((r) => Number(r.is_hold) === 1 && Number(r.is_void) === 0)
    .map((r) => ({
      ...r,
      days_pending: daysBetweenDates(r.bill_date, today)
    }));

  const hasExplicitSeries = Number(fromNo) > 0 || Number(toNo) > 0;
  const cleanFromDate = /^\d{4}-\d{2}-\d{2}$/.test(String(fromDate || '')) ? String(fromDate) : '';
  const cleanToDate = /^\d{4}-\d{2}-\d{2}$/.test(String(toDate || '')) ? String(toDate) : '';

  // Default to Last 30 Days when neither explicit series nor allDates is requested
  let activeFromDate = '';
  let activeToDate = '';
  if (!hasExplicitSeries && !allDates) {
    activeToDate = cleanToDate || today;
    activeFromDate = cleanFromDate || shiftDateIso(activeToDate, -29);
    // Zero-row fallback: if auto-defaulted 30-day window has no bills but older bills exist, anchor to latest bill date
    if (!cleanFromDate && !cleanToDate && rows.length > 0) {
      const hasInWindow = rows.some((r) => r.bill_date >= activeFromDate && r.bill_date <= activeToDate);
      if (!hasInWindow) {
        const latestBillDate = rows[rows.length - 1].bill_date || today;
        activeToDate = latestBillDate;
        activeFromDate = shiftDateIso(latestBillDate, -29);
      }
    }
  } else if (cleanFromDate || cleanToDate) {
    activeFromDate = cleanFromDate;
    activeToDate = cleanToDate;
  }

  const numericMap = new Map();
  const allNums = [];
  const windowNums = [];
  for (const r of rows) {
    const raw = String(r.bill_number || '').trim().replace(/^#\s*/, '');
    if (/^\d+$/.test(raw)) {
      const n = Number(raw);
      allNums.push(n);
      if (!numericMap.has(n)) numericMap.set(n, []);
      numericMap.get(n).push(r);
      const inDateWin = (!activeFromDate || r.bill_date >= activeFromDate) && (!activeToDate || r.bill_date <= activeToDate);
      if (inDateWin) windowNums.push(n);
    }
  }

  const defaultMax = allNums.length ? Math.max(...allNums) : 0;
  let rangeStart = 0;
  let rangeEndRaw = 0;
  if (hasExplicitSeries) {
    const fallbackMin = allNums.length ? Math.max(Math.min(...allNums), defaultMax - 299) : 0;
    rangeStart = Number(fromNo) > 0 ? Math.floor(Number(fromNo)) : fallbackMin;
    rangeEndRaw = Number(toNo) > 0 ? Math.floor(Number(toNo)) : defaultMax;
  } else if (activeFromDate || activeToDate) {
    if (windowNums.length > 0) {
      rangeStart = Math.min(...windowNums);
      rangeEndRaw = Math.max(...windowNums);
    }
  } else {
    rangeStart = allNums.length ? Math.max(Math.min(...allNums), defaultMax - 499) : 0;
    rangeEndRaw = defaultMax;
  }
  const rangeEnd = rangeStart > 0 ? Math.min(rangeStart + 1199, Math.max(rangeStart, rangeEndRaw)) : 0; // cap grid at 1200 serials (full 30-day month)

  const rawSlots = [];
  if (rangeStart > 0 && rangeEnd >= rangeStart) {
    for (let n = rangeStart; n <= rangeEnd; n++) {
      const hits = numericMap.get(n) || [];
      if (hits.length === 0) {
        rawSlots.push({ bill_no: n, status: 'missing', bills: [], group_date: '' });
      } else if (hits.length > 1) {
        rawSlots.push({ bill_no: n, status: 'duplicate', bills: hits, group_date: hits[0]?.bill_date || '' });
      } else {
        const b = hits[0];
        const st = Number(b.is_void) === 1
          ? 'void'
          : Number(b.is_hold) === 1
            ? 'hold'
            : b.bill_category === 'purchase_return'
              ? 'vendor_return'
              : b.bill_category === 'sale_return'
                ? 'return'
                : 'final';
        rawSlots.push({ bill_no: n, status: st, bills: [b], group_date: b.bill_date || '' });
      }
    }
  }

  // Assign missing serial gaps to the surrounding bill date so they appear inside the proper Date section
  let lastKnownDate = '';
  for (const s of rawSlots) {
    if (s.group_date) lastKnownDate = s.group_date;
    else if (lastKnownDate) s.group_date = lastKnownDate;
  }
  let nextKnownDate = '';
  for (let i = rawSlots.length - 1; i >= 0; i--) {
    if (rawSlots[i].group_date) nextKnownDate = rawSlots[i].group_date;
    else if (nextKnownDate) rawSlots[i].group_date = nextKnownDate;
  }

  // Filter slots to active date window when date filtering is active (keeps out-of-window serials from leaking in if numbers ever crossed dates)
  const filteredSlots = (activeFromDate || activeToDate)
    ? rawSlots.filter((s) => {
        if (!s.group_date) return true;
        if (activeFromDate && s.group_date < activeFromDate) return false;
        if (activeToDate && s.group_date > activeToDate) return false;
        return true;
      })
    : rawSlots;

  // In-Day Series Gap Placement Guarantee:
  // If a day has #4701..#4704 and #4706..#4712 (e.g. #4705 is missing OR saved under another date like 09/12),
  // ALWAYS inject an inline placement slot for #4705 right inside that date's grid so staff can act on it immediately.
  const slots = [...filteredSlots];
  const byDateSlots = new Map();
  for (const s of filteredSlots) {
    const dk = s.group_date || '';
    if (!dk || !/^\d{4}-\d{2}-\d{2}$/.test(dk)) continue;
    if (!byDateSlots.has(dk)) byDateSlots.set(dk, new Map());
    byDateSlots.get(dk).set(s.bill_no, s);
  }
  const MAX_INDAY_GAP_FILL = 25;
  for (const [dKey, noMap] of byDateSlots.entries()) {
    const sortedNos = Array.from(noMap.keys()).sort((a, b) => a - b);
    for (let i = 0; i < sortedNos.length - 1; i++) {
      const prevNo = sortedNos[i];
      const nextNo = sortedNos[i + 1];
      const gapLen = nextNo - prevNo - 1;
      if (gapLen >= 1 && gapLen <= MAX_INDAY_GAP_FILL) {
        for (let gapNo = prevNo + 1; gapNo < nextNo; gapNo++) {
          if (noMap.has(gapNo)) continue;
          const otherHits = numericMap.get(gapNo) || [];
          if (otherHits.length === 0) {
            const missSlot = { bill_no: gapNo, status: 'missing', bills: [], group_date: dKey, is_gap_placeholder: true };
            slots.push(missSlot);
            noMap.set(gapNo, missSlot);
          } else {
            const otherSlot = {
              bill_no: gapNo,
              status: 'other_date',
              bills: otherHits,
              group_date: dKey,
              actual_bill_date: otherHits[0]?.bill_date || '',
              is_gap_placeholder: true
            };
            slots.push(otherSlot);
            noMap.set(gapNo, otherSlot);
          }
        }
      }
    }
  }
  slots.sort((a, b) => a.bill_no - b.bill_no || (a.status === 'other_date' ? 1 : 0) - (b.status === 'other_date' ? 1 : 0));

  let finalCount = 0;
  let returnCount = 0;
  let vendorReturnCount = 0;
  let holdCount = 0;
  let voidCount = 0;
  let missingCount = 0;
  let otherDateCount = 0;
  let dupCount = 0;
  for (const s of slots) {
    if (s.status === 'final') finalCount += 1;
    else if (s.status === 'return') returnCount += 1;
    else if (s.status === 'vendor_return') vendorReturnCount += 1;
    else if (s.status === 'hold') holdCount += 1;
    else if (s.status === 'void') voidCount += 1;
    else if (s.status === 'missing') missingCount += 1;
    else if (s.status === 'other_date') otherDateCount += 1;
    else if (s.status === 'duplicate') dupCount += 1;
  }

  const closedRows = db.prepare(`SELECT close_date FROM wholesale_day_closings WHERE status = 'closed'`).all();
  const closedDates = closedRows.map((r) => r.close_date).filter(Boolean);

  let sessionTimingsByDate = {};
  if (includeSessionTimings) {
    const slotDates = Array.from(new Set(slots.map((s) => s.group_date).filter((d) => d && /^\d{4}-\d{2}-\d{2}$/.test(d))));
    sessionTimingsByDate = workSessionSvc.getDateTimingMap({
      dates: slotDates,
      fromDate: activeFromDate,
      toDate: activeToDate
    });
  }

  return {
    closed_dates: closedDates,
    session_timings_by_date: sessionTimingsByDate,
    date_range: {
      from_date: activeFromDate,
      to_date: activeToDate,
      all_dates: Boolean(allDates && !activeFromDate && !activeToDate)
    },
    range: {
      from: slots.length ? slots[0].bill_no : rangeStart,
      to: slots.length ? slots[slots.length - 1].bill_no : rangeEnd,
      min_in_db: allNums.length ? Math.min(...allNums) : 0,
      max_in_db: defaultMax
    },
    stats: {
      total_in_range: slots.filter((s) => s.status !== 'other_date').length,
      final_count: finalCount,
      return_count: returnCount,
      vendor_return_count: vendorReturnCount,
      hold_count: holdCount,
      void_count: voidCount,
      missing_count: missingCount,
      other_date_count: otherDateCount,
      duplicate_count: dupCount,
      total_hold_all_dates: holdBills.length,
      total_hold_estimated_value: holdBills.reduce((s, b) => s + (Number(b.total_amount) || 0), 0)
    },
    hold_bills: holdBills,
    slots
  };
}

module.exports = {
  finalizeBill,
  getBillBookSeriesDashboard,
  normalizeAiAliasKey,
  learnAiPartyAlias,
  getLearnedAiAliases,
  listAiPartyAliases,
  deleteAiPartyAlias,
  clearAllAiPartyAliases,
  todayPkt,
  todayWeekdayPkt,
  saveBase64Photo,
  savePhotoSmart,
  listParties,
  createParty,
  updateParty,
  markPartyReminded,
  deleteParty,
  getPartyLedger,
  analyzeBillSequence,
  listBills,
  createBill,
  updateBill,
  toggleBillVoid,
  toggleBillVerify,
  deleteBill,
  getDayBook,
  createDayBookEntry,
  updateDayBookEntry,
  toggleDayBookVerify,
  deleteDayBookEntry,
  bulkMoveDayBookEntries,
  bulkDeleteDayBookEntries,
  reorderDayBookEntries,
  addDayBookSheet,
  deleteDayBookSheet,
  getCrossSlipCheckSummary,
  getDayBookCrossSlips,
  saveCrossSlipPair,
  deleteCrossSlipPair,
  verifyDayBookCrossSlips,
  assertCrossSlipsReadyForAction,
  listCheques,
  createCheque,
  updateChequeStatus,
  deleteCheque,
  getVasooliSchedule,
  getManagerWeeklyRecovery,
  listSavedManagers,
  upsertSavedManager,
  handoverPartiesToSecondary,
  bulkUpdateParties,
  getAnalytics,
  listAuditLogs,
  getDailySummary,
  verifyAllForDate,
  listUnverifiedDates,
  getDayCloseInfo,
  closeDay,
  reopenDay,
  getWholesaleAiSettings,
  saveWholesaleAiSettings,
  testGeminiApiKey,
  verifyExtractedBillMath,
  scanHandwrittenBill,
  scanDayBookRegister,
  getAiScanDraft,
  saveAiScanDraft,
  clearAiScanDraft
};
