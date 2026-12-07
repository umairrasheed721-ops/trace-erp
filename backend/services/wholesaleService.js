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

function todayPkt() {
  return new Date(Date.now() + 5 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function sanitizeDate(d) {
  const s = String(d || '').trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : todayPkt();
}

function fmtNum(n) {
  return Math.round(Number(n) || 0).toLocaleString('en-US');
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

  // Hard cap 1.5 MB per compressed upload to protect Railway disk & RAM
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
      COALESCE(b.last_bill_date, '') AS last_bill_date,
      COALESCE(d.daybook_impact, 0) AS daybook_impact,
      COALESCE(d.total_received, 0) AS total_received,
      COALESCE(d.total_paid, 0) AS total_paid,
      COALESCE(d.last_payment_date, '') AS last_payment_date
    FROM wholesale_parties p
    LEFT JOIN (
      SELECT
        party_id,
        SUM(
          CASE
            WHEN payment_terms != 'credit' THEN 0
            WHEN bill_category = 'sale' THEN total_amount
            WHEN bill_category = 'purchase' THEN -total_amount
            WHEN bill_category = 'sale_return' THEN -total_amount
            WHEN bill_category = 'purchase_return' THEN total_amount
            ELSE 0
          END
        ) AS bill_impact,
        SUM(CASE WHEN payment_terms = 'credit' AND bill_category = 'sale' THEN total_amount ELSE 0 END) AS total_credit_sales,
        SUM(CASE WHEN payment_terms = 'credit' AND bill_category = 'purchase' THEN total_amount ELSE 0 END) AS total_credit_purchases,
        SUM(CASE WHEN payment_terms = 'cash' THEN total_amount ELSE 0 END) AS total_cash_bills,
        COUNT(CASE WHEN payment_terms = 'cash' THEN 1 END) AS cash_bills_count,
        MAX(bill_date) AS last_bill_date
      FROM wholesale_bills
      WHERE party_id IS NOT NULL ${dateClauseBills}
      GROUP BY party_id
    ) b ON b.party_id = p.id
    LEFT JOIN (
      SELECT
        party_id,
        SUM(CASE WHEN direction = 'in' THEN -amount WHEN direction = 'out' THEN amount ELSE 0 END) AS daybook_impact,
        SUM(CASE WHEN direction = 'in' THEN amount ELSE 0 END) AS total_received,
        SUM(CASE WHEN direction = 'out' THEN amount ELSE 0 END) AS total_paid,
        MAX(entry_date) AS last_payment_date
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

  let rows = db.prepare(sql).all(...params).map((r) => {
    const netBalance = Math.round(((Number(r.signed_opening) || 0) + (Number(r.bill_impact) || 0) + (Number(r.daybook_impact) || 0)) * 100) / 100;
    const lastActivity = [r.last_bill_date, r.last_payment_date].filter(Boolean).sort().pop() || '';
    return {
      ...r,
      net_balance: netBalance,
      balance_status: netBalance > 0.01 ? 'receivable' : netBalance < -0.01 ? 'payable' : 'settled',
      abs_balance: Math.abs(netBalance),
      last_activity_date: lastActivity
    };
  });

  if (type && type !== 'all') {
    if (type === 'customer') {
      rows = rows.filter((r) => r.party_type === 'customer' || r.party_type === 'both');
    } else if (type === 'vendor') {
      rows = rows.filter((r) => r.party_type === 'vendor' || r.party_type === 'both');
    } else if (type === 'receivable') {
      rows = rows.filter((r) => r.net_balance > 0.01);
    } else if (type === 'payable') {
      rows = rows.filter((r) => r.net_balance < -0.01);
    }
  }

  if (search && String(search).trim()) {
    const q = String(search).trim().toLowerCase();
    rows = rows.filter(
      (r) =>
        (r.name || '').toLowerCase().includes(q) ||
        (r.phone || '').toLowerCase().includes(q) ||
        (r.city || '').toLowerCase().includes(q)
    );
  }

  return rows;
}

function validatePartyInitialBalance(payload) {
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

  const partyType = ['customer', 'vendor', 'both'].includes(payload.party_type) ? payload.party_type : 'customer';
  const { openingBalance, openingType } = validatePartyInitialBalance(payload);

  const res = db.prepare(`
    INSERT INTO wholesale_parties (
      name, phone, city, party_type, opening_balance, opening_balance_type,
      initial_balance_confirmed, notes, created_by
    )
    VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
  `).run(
    name,
    String(payload.phone || '').trim(),
    String(payload.city || '').trim(),
    partyType,
    openingBalance,
    openingType,
    String(payload.notes || '').trim(),
    actor
  );

  const createdId = Number(res.lastInsertRowid);
  return listParties({ includeInactive: true }).find((p) => p.id === createdId);
}

function updateParty(id, payload) {
  const partyId = Number(id);
  const existing = db.prepare('SELECT * FROM wholesale_parties WHERE id = ?').get(partyId);
  if (!existing) throw new Error('Party nahi mili');

  const name = String(payload.name ?? existing.name).trim();
  if (!name) throw new Error('Party name zaroori hai');

  const partyType = ['customer', 'vendor', 'both'].includes(payload.party_type)
    ? payload.party_type
    : existing.party_type;

  let openingBalance = existing.opening_balance;
  let openingType = existing.opening_balance_type;
  if (payload.opening_balance !== undefined || payload.opening_balance_type !== undefined) {
    const validated = validatePartyInitialBalance({
      opening_balance: payload.opening_balance !== undefined ? payload.opening_balance : existing.opening_balance,
      opening_balance_type: payload.opening_balance_type || existing.opening_balance_type,
      confirm_zero_balance: payload.confirm_zero_balance ?? true
    });
    openingBalance = validated.openingBalance;
    openingType = validated.openingType;
  }
  const isActive = payload.is_active !== undefined ? (payload.is_active ? 1 : 0) : existing.is_active;

  db.prepare(`
    UPDATE wholesale_parties
    SET name = ?, phone = ?, city = ?, party_type = ?, opening_balance = ?, opening_balance_type = ?,
        initial_balance_confirmed = 1, notes = ?, is_active = ?, updated_at = datetime('now', '+5 hours')
    WHERE id = ?
  `).run(
    name,
    String(payload.phone ?? existing.phone).trim(),
    String(payload.city ?? existing.city).trim(),
    partyType,
    openingBalance,
    openingType,
    String(payload.notes ?? existing.notes).trim(),
    isActive,
    partyId
  );

  return listParties({ includeInactive: true }).find((p) => p.id === partyId);
}

function deleteParty(id) {
  const partyId = Number(id);
  const billCount = db.prepare('SELECT COUNT(*) AS cnt FROM wholesale_bills WHERE party_id = ?').get(partyId)?.cnt || 0;
  const daybookCount = db.prepare('SELECT COUNT(*) AS cnt FROM wholesale_daybook WHERE party_id = ?').get(partyId)?.cnt || 0;

  if (Number(billCount) > 0 || Number(daybookCount) > 0) {
    // Soft archive to protect historical ledger integrity
    db.prepare("UPDATE wholesale_parties SET is_active = 0, updated_at = datetime('now', '+5 hours') WHERE id = ?").run(partyId);
    return { archived: true, deleted: false };
  }

  db.prepare('DELETE FROM wholesale_parties WHERE id = ?').run(partyId);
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
      notes AS description, photo_url, is_verified, created_by
    FROM wholesale_bills
    WHERE party_id = ?
    ORDER BY bill_date ASC, id ASC
  `).all(id);

  const allPayments = db.prepare(`
    SELECT
      id, entry_date AS tx_date, created_at,
      'daybook' AS source, direction, payment_mode, entry_type,
      reference_no AS ref_no, amount,
      description, photo_url, is_verified, created_by
    FROM wholesale_daybook
    WHERE party_id = ?
    ORDER BY entry_date ASC, id ASC
  `).all(id);

  // Merge chronologically and compute Dr / Cr / Impact
  const combined = [];

  for (const b of allBills) {
    let debit = 0;   // + Receivable / Reduces Payable
    let credit = 0;  // + Payable / Reduces Receivable
    let impact = 0;
    let label = 'Sales Bill';

    if (b.bill_category === 'sale') {
      label = b.payment_terms === 'cash' ? 'Sales Bill (Cash)' : 'Sales Bill (Credit)';
      debit = Number(b.amount) || 0;
      credit = b.payment_terms === 'cash' ? debit : 0;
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

    combined.push({
      uid: `bill-${b.id}`,
      id: b.id,
      source: 'bill',
      tx_date: b.tx_date,
      created_at: b.created_at,
      type_label: label,
      payment_badge: b.payment_terms,
      ref_no: b.ref_no,
      description: b.description || '',
      debit,
      credit,
      impact,
      photo_url: b.photo_url || '',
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
    const modeLabel = p.payment_mode === 'online' ? 'Online' : 'Cash';

    combined.push({
      uid: `daybook-${p.id}`,
      id: p.id,
      source: 'daybook',
      tx_date: p.tx_date,
      created_at: p.created_at,
      type_label: isIn ? `Payment IN (${modeLabel})` : `Payment OUT (${modeLabel})`,
      payment_badge: p.payment_mode,
      ref_no: p.ref_no || '',
      description: p.description || '',
      debit,
      credit,
      impact,
      photo_url: p.photo_url || '',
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

// ── Sales & Vendor Purchase Bills ────────────────────────────────────────────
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
    clauses.push('b.payment_terms = ?');
    params.push(payment_terms);
  }

  if (party_id) {
    clauses.push('b.party_id = ?');
    params.push(Number(party_id));
  }

  if (search && String(search).trim()) {
    const q = `%${String(search).trim()}%`;
    clauses.push('(b.bill_number LIKE ? OR COALESCE(p.name, b.party_snapshot_name) LIKE ? OR b.notes LIKE ?)');
    params.push(q, q, q);
  }

  return db.prepare(`
    SELECT
      b.*,
      COALESCE(p.name, b.party_snapshot_name, 'Walk-in Cash') AS party_name,
      COALESCE(p.city, '') AS party_city,
      COALESCE(p.phone, '') AS party_phone
    FROM wholesale_bills b
    LEFT JOIN wholesale_parties p ON p.id = b.party_id
    WHERE ${clauses.join(' AND ')}
    ORDER BY b.bill_date DESC, b.id DESC
    LIMIT 1000
  `).all(...params);
}

function createBill(payload, actor = '') {
  const billDate = sanitizeDate(payload.bill_date);
  assertDateOpen(billDate);

  const billNumber = String(payload.bill_number || '').trim();
  if (!billNumber) throw new Error('Bill number zaroori hai');

  const category = ['sale', 'purchase', 'sale_return', 'purchase_return'].includes(payload.bill_category)
    ? payload.bill_category
    : 'sale';
  const paymentTerms = payload.payment_terms === 'cash' ? 'cash' : 'credit';
  const amount = Number(payload.total_amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error('Bill amount 0 se bari honi chahiye');
  }

  const partyId = payload.party_id ? Number(payload.party_id) : null;
  if (paymentTerms === 'credit' && !partyId) {
    throw new Error('Credit bill ke liye Party select karna zaroori hai');
  }

  let partySnapshot = String(payload.party_snapshot_name || '').trim();
  if (partyId) {
    const party = db.prepare('SELECT id, name, COALESCE(initial_balance_confirmed, 1) AS initial_balance_confirmed FROM wholesale_parties WHERE id = ?').get(partyId);
    if (!party) throw new Error('Selected Party nahi mili');
    if (paymentTerms === 'credit' && !Number(party.initial_balance_confirmed)) {
      throw new Error(`Credit bill save karne se pehle "${party.name}" ka Initial Balance confirm karna zaroori hai`);
    }
    partySnapshot = party.name;
  }

  const res = db.prepare(`
    INSERT INTO wholesale_bills (
      bill_date, bill_number, bill_category, payment_terms, party_id,
      party_snapshot_name, total_amount, photo_url, notes, created_by
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    billDate,
    billNumber,
    category,
    paymentTerms,
    partyId,
    partySnapshot,
    Math.round(amount * 100) / 100,
    String(payload.photo_url || '').trim(),
    String(payload.notes || '').trim(),
    actor
  );

  return db.prepare(`
    SELECT b.*, COALESCE(p.name, b.party_snapshot_name, 'Walk-in Cash') AS party_name
    FROM wholesale_bills b
    LEFT JOIN wholesale_parties p ON p.id = b.party_id
    WHERE b.id = ?
  `).get(Number(res.lastInsertRowid));
}

function updateBill(id, payload) {
  const billId = Number(id);
  const existing = db.prepare('SELECT * FROM wholesale_bills WHERE id = ?').get(billId);
  if (!existing) throw new Error('Bill nahi mila');

  assertDateOpen(existing.bill_date);
  const billDate = payload.bill_date ? sanitizeDate(payload.bill_date) : existing.bill_date;
  assertDateOpen(billDate);

  const billNumber = String(payload.bill_number ?? existing.bill_number).trim();
  if (!billNumber) throw new Error('Bill number zaroori hai');

  const category = ['sale', 'purchase', 'sale_return', 'purchase_return'].includes(payload.bill_category)
    ? payload.bill_category
    : existing.bill_category;
  const paymentTerms = payload.payment_terms
    ? (payload.payment_terms === 'cash' ? 'cash' : 'credit')
    : existing.payment_terms;

  const amount = payload.total_amount !== undefined ? Number(payload.total_amount) : Number(existing.total_amount);
  if (!Number.isFinite(amount) || amount <= 0) throw new Error('Valid amount enter karein');

  const partyId = payload.party_id !== undefined
    ? (payload.party_id ? Number(payload.party_id) : null)
    : existing.party_id;

  if (paymentTerms === 'credit' && !partyId) {
    throw new Error('Credit bill ke liye Party select karna zaroori hai');
  }

  let partySnapshot = String(payload.party_snapshot_name ?? existing.party_snapshot_name).trim();
  if (partyId) {
    const party = db.prepare('SELECT id, name FROM wholesale_parties WHERE id = ?').get(partyId);
    if (!party) throw new Error('Selected Party nahi mili');
    partySnapshot = party.name;
  }

  db.prepare(`
    UPDATE wholesale_bills
    SET bill_date = ?, bill_number = ?, bill_category = ?, payment_terms = ?,
        party_id = ?, party_snapshot_name = ?, total_amount = ?, photo_url = ?,
        notes = ?, updated_at = datetime('now', '+5 hours')
    WHERE id = ?
  `).run(
    billDate,
    billNumber,
    category,
    paymentTerms,
    partyId,
    partySnapshot,
    Math.round(amount * 100) / 100,
    String(payload.photo_url ?? existing.photo_url).trim(),
    String(payload.notes ?? existing.notes).trim(),
    billId
  );

  return db.prepare(`
    SELECT b.*, COALESCE(p.name, b.party_snapshot_name, 'Walk-in Cash') AS party_name
    FROM wholesale_bills b
    LEFT JOIN wholesale_parties p ON p.id = b.party_id
    WHERE b.id = ?
  `).get(billId);
}

function toggleBillVerify(id, actor = '') {
  const billId = Number(id);
  const existing = db.prepare('SELECT id, is_verified FROM wholesale_bills WHERE id = ?').get(billId);
  if (!existing) throw new Error('Bill nahi mila');
  const nextVal = existing.is_verified ? 0 : 1;
  db.prepare(`
    UPDATE wholesale_bills
    SET is_verified = ?, verified_by = ?, updated_at = datetime('now', '+5 hours')
    WHERE id = ?
  `).run(nextVal, nextVal ? actor : '', billId);
  return { id: billId, is_verified: nextVal };
}

function deleteBill(id) {
  const billId = Number(id);
  const existing = db.prepare('SELECT id, bill_date FROM wholesale_bills WHERE id = ?').get(billId);
  if (!existing) throw new Error('Bill nahi mila');
  assertDateOpen(existing.bill_date);
  db.prepare('DELETE FROM wholesale_bills WHERE id = ?').run(billId);
  return { deleted: true, id: billId };
}

// ── Day Book (In / Out Cash & Online) & Register Sheets ──────────────────────
function getDayBook(dateStr) {
  const d = sanitizeDate(dateStr);
  const entries = db.prepare(`
    SELECT
      w.*,
      COALESCE(p.name, '') AS party_name,
      COALESCE(p.city, '') AS party_city
    FROM wholesale_daybook w
    LEFT JOIN wholesale_parties p ON p.id = w.party_id
    WHERE w.entry_date = ?
    ORDER BY w.id DESC
  `).all(d);

  const sheets = db.prepare(`
    SELECT * FROM wholesale_daybook_sheets
    WHERE sheet_date = ?
    ORDER BY id ASC
  `).all(d);

  let cashIn = 0;
  let onlineIn = 0;
  let cashOut = 0;
  let onlineOut = 0;

  for (const e of entries) {
    const amt = Number(e.amount) || 0;
    if (e.direction === 'in') {
      if (e.payment_mode === 'online') onlineIn += amt;
      else cashIn += amt;
    } else {
      if (e.payment_mode === 'online') onlineOut += amt;
      else cashOut += amt;
    }
  }

  return {
    date: d,
    closing: getDayClosing(d),
    sheets,
    entries,
    totals: {
      cash_in: cashIn,
      online_in: onlineIn,
      total_in: cashIn + onlineIn,
      cash_out: cashOut,
      online_out: onlineOut,
      total_out: cashOut + onlineOut,
      net_daybook_cash: cashIn - cashOut
    }
  };
}

function createDayBookEntry(payload, actor = '') {
  const entryDate = sanitizeDate(payload.entry_date);
  assertDateOpen(entryDate);

  const direction = payload.direction === 'out' ? 'out' : 'in';
  const paymentMode = payload.payment_mode === 'online' ? 'online' : 'cash';
  const amount = Number(payload.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error('Amount 0 se bari honi chahiye');
  }

  const partyId = payload.party_id ? Number(payload.party_id) : null;
  if (partyId) {
    const party = db.prepare('SELECT id FROM wholesale_parties WHERE id = ?').get(partyId);
    if (!party) throw new Error('Selected Party nahi mili');
  }

  const entryType = partyId
    ? 'party_payment'
    : (['expense', 'cash_adjustment', 'other'].includes(payload.entry_type) ? payload.entry_type : (direction === 'out' ? 'expense' : 'other'));

  const description = String(payload.description || '').trim();
  if (!partyId && !description) {
    throw new Error('General/Expense entry ke liye tafseel (description) likhna zaroori hai');
  }

  const res = db.prepare(`
    INSERT INTO wholesale_daybook (
      entry_date, direction, payment_mode, amount, party_id,
      entry_type, reference_no, description, photo_url, created_by
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    entryDate,
    direction,
    paymentMode,
    Math.round(amount * 100) / 100,
    partyId,
    entryType,
    String(payload.reference_no || '').trim(),
    description,
    String(payload.photo_url || '').trim(),
    actor
  );

  return db.prepare(`
    SELECT w.*, COALESCE(p.name, '') AS party_name
    FROM wholesale_daybook w
    LEFT JOIN wholesale_parties p ON p.id = w.party_id
    WHERE w.id = ?
  `).get(Number(res.lastInsertRowid));
}

function updateDayBookEntry(id, payload) {
  const entryId = Number(id);
  const existing = db.prepare('SELECT * FROM wholesale_daybook WHERE id = ?').get(entryId);
  if (!existing) throw new Error('Day Book entry nahi mili');

  assertDateOpen(existing.entry_date);
  const entryDate = payload.entry_date ? sanitizeDate(payload.entry_date) : existing.entry_date;
  assertDateOpen(entryDate);

  const direction = payload.direction ? (payload.direction === 'out' ? 'out' : 'in') : existing.direction;
  const paymentMode = payload.payment_mode ? (payload.payment_mode === 'online' ? 'online' : 'cash') : existing.payment_mode;
  const amount = payload.amount !== undefined ? Number(payload.amount) : Number(existing.amount);
  if (!Number.isFinite(amount) || amount <= 0) throw new Error('Valid amount enter karein');

  const partyId = payload.party_id !== undefined
    ? (payload.party_id ? Number(payload.party_id) : null)
    : existing.party_id;

  const entryType = partyId
    ? 'party_payment'
    : (payload.entry_type || (direction === 'out' ? 'expense' : 'other'));
  const description = String(payload.description ?? existing.description).trim();

  if (!partyId && !description) {
    throw new Error('General/Expense entry ke liye tafseel (description) likhna zaroori hai');
  }

  db.prepare(`
    UPDATE wholesale_daybook
    SET entry_date = ?, direction = ?, payment_mode = ?, amount = ?, party_id = ?,
        entry_type = ?, reference_no = ?, description = ?, photo_url = ?,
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
    String(payload.photo_url ?? existing.photo_url).trim(),
    entryId
  );

  return db.prepare(`
    SELECT w.*, COALESCE(p.name, '') AS party_name
    FROM wholesale_daybook w
    LEFT JOIN wholesale_parties p ON p.id = w.party_id
    WHERE w.id = ?
  `).get(entryId);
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

function deleteDayBookEntry(id) {
  const entryId = Number(id);
  const existing = db.prepare('SELECT id, entry_date FROM wholesale_daybook WHERE id = ?').get(entryId);
  if (!existing) throw new Error('Entry nahi mili');
  assertDateOpen(existing.entry_date);
  db.prepare('DELETE FROM wholesale_daybook WHERE id = ?').run(entryId);
  return { deleted: true, id: entryId };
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

function deleteDayBookSheet(id) {
  const sheetId = Number(id);
  const existing = db.prepare('SELECT * FROM wholesale_daybook_sheets WHERE id = ?').get(sheetId);
  if (!existing) throw new Error('Sheet photo nahi mili');
  assertDateOpen(existing.sheet_date);
  db.prepare('DELETE FROM wholesale_daybook_sheets WHERE id = ?').run(sheetId);
  return { deleted: true, id: sheetId };
}

// ── Daily Cross-Check Summary & Bulk Verify ──────────────────────────────────
function getDailySummary(dateStr) {
  const d = sanitizeDate(dateStr);

  const billStats = db.prepare(`
    SELECT
      COUNT(CASE WHEN bill_category = 'sale' AND payment_terms = 'cash' THEN 1 END) AS cash_sales_count,
      COALESCE(SUM(CASE WHEN bill_category = 'sale' AND payment_terms = 'cash' THEN total_amount ELSE 0 END), 0) AS cash_sales_total,
      COUNT(CASE WHEN bill_category = 'sale' AND payment_terms = 'credit' THEN 1 END) AS credit_sales_count,
      COALESCE(SUM(CASE WHEN bill_category = 'sale' AND payment_terms = 'credit' THEN total_amount ELSE 0 END), 0) AS credit_sales_total,
      COUNT(CASE WHEN bill_category = 'purchase' THEN 1 END) AS purchases_count,
      COALESCE(SUM(CASE WHEN bill_category = 'purchase' THEN total_amount ELSE 0 END), 0) AS purchases_total,
      COALESCE(SUM(CASE WHEN bill_category = 'purchase' AND payment_terms = 'cash' THEN total_amount ELSE 0 END), 0) AS cash_purchases_total,
      COUNT(*) AS total_bills_count,
      COUNT(CASE WHEN is_verified = 1 THEN 1 END) AS verified_bills_count
    FROM wholesale_bills
    WHERE bill_date = ?
  `).get(d);

  const daybookStats = db.prepare(`
    SELECT
      COALESCE(SUM(CASE WHEN direction = 'in' AND payment_mode = 'cash' THEN amount ELSE 0 END), 0) AS cash_in,
      COALESCE(SUM(CASE WHEN direction = 'in' AND payment_mode = 'online' THEN amount ELSE 0 END), 0) AS online_in,
      COALESCE(SUM(CASE WHEN direction = 'out' AND payment_mode = 'cash' THEN amount ELSE 0 END), 0) AS cash_out,
      COALESCE(SUM(CASE WHEN direction = 'out' AND payment_mode = 'online' THEN amount ELSE 0 END), 0) AS online_out,
      COUNT(*) AS total_entries_count,
      COUNT(CASE WHEN is_verified = 1 THEN 1 END) AS verified_entries_count
    FROM wholesale_daybook
    WHERE entry_date = ?
  `).get(d);

  const sheetCount = db.prepare('SELECT COUNT(*) AS cnt FROM wholesale_daybook_sheets WHERE sheet_date = ?').get(d)?.cnt || 0;

  const parties = listParties();
  let totalReceivable = 0;
  let receivablePartiesCount = 0;
  let totalPayable = 0;
  let payablePartiesCount = 0;

  for (const p of parties) {
    if (p.net_balance > 0.01) {
      totalReceivable += p.net_balance;
      receivablePartiesCount += 1;
    } else if (p.net_balance < -0.01) {
      totalPayable += Math.abs(p.net_balance);
      payablePartiesCount += 1;
    }
  }

  const expectedShopCash =
    (Number(billStats.cash_sales_total) || 0) -
    (Number(billStats.cash_purchases_total) || 0) +
    (Number(daybookStats.cash_in) || 0) -
    (Number(daybookStats.cash_out) || 0);

  const totalItems = (Number(billStats.total_bills_count) || 0) + (Number(daybookStats.total_entries_count) || 0);
  const verifiedItems = (Number(billStats.verified_bills_count) || 0) + (Number(daybookStats.verified_entries_count) || 0);

  return {
    date: d,
    closing: getDayClosing(d),
    bills: billStats,
    daybook: daybookStats,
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
  const r1 = db.prepare(`
    UPDATE wholesale_bills
    SET is_verified = 1, verified_by = ?, updated_at = datetime('now', '+5 hours')
    WHERE bill_date = ? AND is_verified = 0
  `).run(actor, d);
  const r2 = db.prepare(`
    UPDATE wholesale_daybook
    SET is_verified = 1, verified_by = ?, updated_at = datetime('now', '+5 hours')
    WHERE entry_date = ? AND is_verified = 0
  `).run(actor, d);
  return {
    date: d,
    bills_verified: r1.changes,
    daybook_verified: r2.changes
  };
}

// ── Day Close & Searchable WhatsApp All-Ledgers Report ───────────────────────
function buildDayCloseReport(dateStr, { actor = '', includeZero = false } = {}) {
  const d = sanitizeDate(dateStr);
  const summary = getDailySummary(d);
  const partiesAsOfDate = listParties({ upToDate: d });

  // Today's per-party movements so physical shopkeeper sees WHY balance changed today
  const todayBillsByParty = db.prepare(`
    SELECT
      party_id,
      SUM(CASE WHEN bill_category = 'sale' AND payment_terms = 'credit' THEN total_amount ELSE 0 END) AS credit_sale,
      SUM(CASE WHEN bill_category = 'purchase' AND payment_terms = 'credit' THEN total_amount ELSE 0 END) AS credit_purchase,
      SUM(CASE WHEN bill_category IN ('sale_return', 'purchase_return') THEN total_amount ELSE 0 END) AS returns_amt
    FROM wholesale_bills
    WHERE bill_date = ? AND party_id IS NOT NULL
    GROUP BY party_id
  `).all(d);

  const todayPaymentsByParty = db.prepare(`
    SELECT
      party_id,
      SUM(CASE WHEN direction = 'in' AND payment_mode = 'cash' THEN amount ELSE 0 END) AS cash_in,
      SUM(CASE WHEN direction = 'in' AND payment_mode = 'online' THEN amount ELSE 0 END) AS online_in,
      SUM(CASE WHEN direction = 'out' AND payment_mode = 'cash' THEN amount ELSE 0 END) AS cash_out,
      SUM(CASE WHEN direction = 'out' AND payment_mode = 'online' THEN amount ELSE 0 END) AS online_out
    FROM wholesale_daybook
    WHERE entry_date = ? AND party_id IS NOT NULL
    GROUP BY party_id
  `).all(d);

  const moveMap = new Map();
  for (const b of todayBillsByParty) {
    const tags = [];
    if (b.credit_sale > 0) tags.push(`+${fmtNum(b.credit_sale)} Bill`);
    if (b.credit_purchase > 0) tags.push(`+${fmtNum(b.credit_purchase)} Stock`);
    if (b.returns_amt > 0) tags.push(`Return ${fmtNum(b.returns_amt)}`);
    if (tags.length) moveMap.set(b.party_id, tags);
  }
  for (const p of todayPaymentsByParty) {
    const tags = moveMap.get(p.party_id) || [];
    if (p.cash_in > 0) tags.push(`-${fmtNum(p.cash_in)} Cash IN`);
    if (p.online_in > 0) tags.push(`-${fmtNum(p.online_in)} Online IN`);
    if (p.cash_out > 0) tags.push(`-${fmtNum(p.cash_out)} Cash OUT`);
    if (p.online_out > 0) tags.push(`-${fmtNum(p.online_out)} Online OUT`);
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

  const lines = [
    `🏪 *TRACE WHOLESALE — DAY CLOSE REPORT*`,
    `📅 Date: ${formatReadableDate(d)}${actor ? ` | By: ${actor}` : ''}`,
    `━━━━━━━━━━━━━━━━━━━━`,
    `📊 *AAJ KA KHULASA (TODAY SUMMARY)*`,
    `• Cash Bills (${summary.bills.cash_sales_count || 0}): Rs. ${fmtNum(summary.bills.cash_sales_total)}`,
    `• Credit Bills (${summary.bills.credit_sales_count || 0}): Rs. ${fmtNum(summary.bills.credit_sales_total)}`,
    `• Vendor Stock Bills (${summary.bills.purchases_count || 0}): Rs. ${fmtNum(summary.bills.purchases_total)}`,
    `• DayBook IN: Cash Rs. ${fmtNum(summary.daybook.cash_in)} | Online Rs. ${fmtNum(summary.daybook.online_in)}`,
    `• DayBook OUT: Cash Rs. ${fmtNum(summary.daybook.cash_out)} | Online Rs. ${fmtNum(summary.daybook.online_out)}`,
    `• Net Shop Cash Flow: Rs. ${fmtNum(summary.expected_shop_cash)}`,
    `━━━━━━━━━━━━━━━━━━━━`,
    `📗 *CUSTOMERS / LENE HAIN (Total: Rs. ${fmtNum(totalLene)})*`
  ];

  if (receivables.length > 0) {
    lines.push(...receivables);
  } else {
    lines.push(`• Koi pending receivable nahi`);
  }

  lines.push(`━━━━━━━━━━━━━━━━━━━━`);
  lines.push(`📕 *VENDORS / DENE HAIN (Total: Rs. ${fmtNum(totalDene)})*`);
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

function getDayCloseInfo(dateStr, { actor = '', includeZero = false } = {}) {
  const d = sanitizeDate(dateStr);
  const existing = getDayClosing(d);
  const live = buildDayCloseReport(d, { actor, includeZero });
  return {
    date: d,
    is_closed: Boolean(existing && existing.status === 'closed'),
    closing: existing,
    remembered_phone: existing?.whatsapp_phone || getLastSavedWhatsappPhone(),
    live_report_text: live.report_text,
    counts: live.counts,
    totals: live.totals
  };
}

function closeDay(payload, actor = '') {
  const d = sanitizeDate(payload.date);
  const includeZero = Boolean(payload.include_zero);
  const phone = String(payload.whatsapp_phone || '').replace(/[^\d+]/g, '').trim();
  const notes = String(payload.closing_notes || '').trim();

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

  return getDayCloseInfo(d, { actor, includeZero });
}

function reopenDay(dateStr, actor = '') {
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
  return getDayCloseInfo(d, { actor });
}

module.exports = {
  todayPkt,
  saveBase64Photo,
  listParties,
  createParty,
  updateParty,
  deleteParty,
  getPartyLedger,
  listBills,
  createBill,
  updateBill,
  toggleBillVerify,
  deleteBill,
  getDayBook,
  createDayBookEntry,
  updateDayBookEntry,
  toggleDayBookVerify,
  deleteDayBookEntry,
  addDayBookSheet,
  deleteDayBookSheet,
  getDailySummary,
  verifyAllForDate,
  getDayCloseInfo,
  closeDay,
  reopenDay
};
