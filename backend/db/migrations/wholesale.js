/**
 * db/migrations/wholesale.js
 *
 * Isolated Trace Wholesale Module Schema:
 * 1. wholesale_parties         — Unified Customers & Vendors (Customer | Vendor | Both)
 * 2. wholesale_bills           — Shop Sales Bills (Cash/Credit), Vendor Bills (WhatsApp), Returns
 * 3. wholesale_daybook         — Daily Cash & Online In/Out entries (Party-linked or General/Expense)
 * 4. wholesale_daybook_sheets  — Physical Day Book register page photos per date
 * 5. wholesale_day_closings    — End-of-day closing lock & archived Searchable WhatsApp Ledger Report
 */

module.exports = [
  // 1. Unified Wholesale Parties (Customers & Suppliers)
  (db) => {
    try {
      db.exec(`
        CREATE TABLE IF NOT EXISTS wholesale_parties (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          phone TEXT DEFAULT '',
          city TEXT DEFAULT '',
          party_type TEXT NOT NULL DEFAULT 'customer',
          opening_balance REAL NOT NULL DEFAULT 0,
          opening_balance_type TEXT NOT NULL DEFAULT 'receivable',
          notes TEXT DEFAULT '',
          is_active INTEGER NOT NULL DEFAULT 1,
          created_by TEXT DEFAULT '',
          created_at TEXT DEFAULT (datetime('now', '+5 hours')),
          updated_at TEXT DEFAULT (datetime('now', '+5 hours'))
        );
        CREATE INDEX IF NOT EXISTS idx_ws_parties_type_active ON wholesale_parties(party_type, is_active);
        CREATE INDEX IF NOT EXISTS idx_ws_parties_name ON wholesale_parties(name);
      `);
    } catch (e) {
      console.error('Wholesale Migration #1 (wholesale_parties) failed:', e.message);
    }
  },

  // 2. Wholesale Sales & Vendor Purchase Bills
  (db) => {
    try {
      db.exec(`
        CREATE TABLE IF NOT EXISTS wholesale_bills (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          bill_date TEXT NOT NULL,
          bill_number TEXT NOT NULL,
          bill_category TEXT NOT NULL DEFAULT 'sale',
          payment_terms TEXT NOT NULL DEFAULT 'credit',
          party_id INTEGER REFERENCES wholesale_parties(id) ON DELETE RESTRICT,
          party_snapshot_name TEXT DEFAULT '',
          total_amount REAL NOT NULL DEFAULT 0,
          photo_url TEXT DEFAULT '',
          notes TEXT DEFAULT '',
          is_verified INTEGER NOT NULL DEFAULT 0,
          verified_by TEXT DEFAULT '',
          created_by TEXT DEFAULT '',
          created_at TEXT DEFAULT (datetime('now', '+5 hours')),
          updated_at TEXT DEFAULT (datetime('now', '+5 hours'))
        );
        CREATE INDEX IF NOT EXISTS idx_ws_bills_date_cat ON wholesale_bills(bill_date, bill_category);
        CREATE INDEX IF NOT EXISTS idx_ws_bills_party_date ON wholesale_bills(party_id, bill_date);
        CREATE INDEX IF NOT EXISTS idx_ws_bills_number ON wholesale_bills(bill_number);
      `);
    } catch (e) {
      console.error('Wholesale Migration #2 (wholesale_bills) failed:', e.message);
    }
  },

  // 3. Wholesale Day Book (Cash & Online In/Out)
  (db) => {
    try {
      db.exec(`
        CREATE TABLE IF NOT EXISTS wholesale_daybook (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          entry_date TEXT NOT NULL,
          direction TEXT NOT NULL,
          payment_mode TEXT NOT NULL DEFAULT 'cash',
          amount REAL NOT NULL DEFAULT 0,
          party_id INTEGER REFERENCES wholesale_parties(id) ON DELETE RESTRICT,
          entry_type TEXT NOT NULL DEFAULT 'party_payment',
          reference_no TEXT DEFAULT '',
          description TEXT DEFAULT '',
          photo_url TEXT DEFAULT '',
          is_verified INTEGER NOT NULL DEFAULT 0,
          verified_by TEXT DEFAULT '',
          created_by TEXT DEFAULT '',
          created_at TEXT DEFAULT (datetime('now', '+5 hours')),
          updated_at TEXT DEFAULT (datetime('now', '+5 hours'))
        );
        CREATE INDEX IF NOT EXISTS idx_ws_daybook_date ON wholesale_daybook(entry_date, direction);
        CREATE INDEX IF NOT EXISTS idx_ws_daybook_party_date ON wholesale_daybook(party_id, entry_date);
      `);
    } catch (e) {
      console.error('Wholesale Migration #3 (wholesale_daybook) failed:', e.message);
    }
  },

  // 4. Physical Day Book Register Page Photos
  (db) => {
    try {
      db.exec(`
        CREATE TABLE IF NOT EXISTS wholesale_daybook_sheets (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          sheet_date TEXT NOT NULL,
          photo_url TEXT NOT NULL,
          caption TEXT DEFAULT '',
          uploaded_by TEXT DEFAULT '',
          created_at TEXT DEFAULT (datetime('now', '+5 hours'))
        );
        CREATE INDEX IF NOT EXISTS idx_ws_sheets_date ON wholesale_daybook_sheets(sheet_date);
      `);
    } catch (e) {
      console.error('Wholesale Migration #4 (wholesale_daybook_sheets) failed:', e.message);
    }
  },

  // 5. Wholesale End-of-Day Closings & Searchable WhatsApp Report Snapshots
  (db) => {
    try {
      db.exec(`
        CREATE TABLE IF NOT EXISTS wholesale_day_closings (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          close_date TEXT NOT NULL UNIQUE,
          status TEXT NOT NULL DEFAULT 'closed',
          cash_sales_total REAL NOT NULL DEFAULT 0,
          credit_sales_total REAL NOT NULL DEFAULT 0,
          purchases_total REAL NOT NULL DEFAULT 0,
          daybook_cash_in REAL NOT NULL DEFAULT 0,
          daybook_online_in REAL NOT NULL DEFAULT 0,
          daybook_cash_out REAL NOT NULL DEFAULT 0,
          daybook_online_out REAL NOT NULL DEFAULT 0,
          total_receivable REAL NOT NULL DEFAULT 0,
          total_payable REAL NOT NULL DEFAULT 0,
          whatsapp_phone TEXT DEFAULT '',
          report_text TEXT DEFAULT '',
          closing_notes TEXT DEFAULT '',
          closed_by TEXT DEFAULT '',
          closed_at TEXT DEFAULT (datetime('now', '+5 hours')),
          reopened_by TEXT DEFAULT '',
          reopened_at TEXT DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_ws_closings_date ON wholesale_day_closings(close_date);
      `);
    } catch (e) {
      console.error('Wholesale Migration #5 (wholesale_day_closings) failed:', e.message);
    }
  },

  // 6. Seed Default Role Permissions for 'wholesale' Operator Role
  (db) => {
    try {
      const existing = db.prepare("SELECT COUNT(*) AS cnt FROM role_permissions WHERE role_name = 'wholesale'").get();
      if (!existing || Number(existing.cnt) === 0) {
        db.prepare("INSERT INTO role_permissions (role_name, page_id) VALUES ('wholesale', '/wholesale')").run();
        db.prepare("INSERT INTO role_permissions (role_name, page_id) VALUES ('wholesale', '/profile')").run();
        console.log('✅ [Wholesale Migration] Seeded isolated permissions (/wholesale, /profile) for wholesale role.');
      }
    } catch (e) {
      console.error('Wholesale Migration #6 (role_permissions seed) failed:', e.message);
    }
  },

  // 7. Add initial_balance_confirmed column to wholesale_parties (Mandatory Initial Balance Guard)
  (db) => {
    try {
      const cols = db.prepare("PRAGMA table_info(wholesale_parties)").all();
      if (!cols.some((c) => c.name === 'initial_balance_confirmed')) {
        db.exec("ALTER TABLE wholesale_parties ADD COLUMN initial_balance_confirmed INTEGER NOT NULL DEFAULT 1");
        console.log('✅ [Wholesale Migration #7] Added initial_balance_confirmed guard column to wholesale_parties.');
      }
    } catch (e) {
      console.error('Wholesale Migration #7 (initial_balance_confirmed) failed:', e.message);
    }
  },

  // 8. Add is_void column to wholesale_bills (Cancelled / Spoiled Bill Book Serial Support)
  (db) => {
    try {
      const cols = db.prepare("PRAGMA table_info(wholesale_bills)").all();
      if (!cols.some((c) => c.name === 'is_void')) {
        db.exec("ALTER TABLE wholesale_bills ADD COLUMN is_void INTEGER NOT NULL DEFAULT 0");
        console.log('✅ [Wholesale Migration #8] Added is_void column to wholesale_bills.');
      }
    } catch (e) {
      console.error('Wholesale Migration #8 (is_void) failed:', e.message);
    }
  },

  // 9. Add Weekly Vasooli Reminder & Credit Limit columns to wholesale_parties
  (db) => {
    try {
      const cols = db.prepare("PRAGMA table_info(wholesale_parties)").all();
      const hasCol = (n) => cols.some((c) => c.name === n);
      if (!hasCol('vasooli_day')) {
        db.exec("ALTER TABLE wholesale_parties ADD COLUMN vasooli_day TEXT DEFAULT ''");
      }
      if (!hasCol('credit_limit')) {
        db.exec("ALTER TABLE wholesale_parties ADD COLUMN credit_limit REAL DEFAULT 0");
      }
      if (!hasCol('last_reminded_at')) {
        db.exec("ALTER TABLE wholesale_parties ADD COLUMN last_reminded_at TEXT DEFAULT ''");
      }
      if (!hasCol('last_reminded_by')) {
        db.exec("ALTER TABLE wholesale_parties ADD COLUMN last_reminded_by TEXT DEFAULT ''");
      }
    } catch (e) {
      console.error('Wholesale Migration #9 (party vasooli columns) failed:', e.message);
    }
  },

  // 10. Post-Dated Cheque (PDC) Reminder & Clearing Table
  (db) => {
    try {
      db.exec(`
        CREATE TABLE IF NOT EXISTS wholesale_cheques (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          party_id INTEGER NOT NULL REFERENCES wholesale_parties(id) ON DELETE RESTRICT,
          direction TEXT NOT NULL DEFAULT 'in',
          bank_name TEXT DEFAULT '',
          cheque_number TEXT NOT NULL,
          amount REAL NOT NULL DEFAULT 0,
          issue_date TEXT NOT NULL,
          due_date TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending',
          cleared_daybook_id INTEGER DEFAULT NULL,
          photo_url TEXT DEFAULT '',
          notes TEXT DEFAULT '',
          created_by TEXT DEFAULT '',
          created_at TEXT DEFAULT (datetime('now', '+5 hours')),
          updated_at TEXT DEFAULT (datetime('now', '+5 hours'))
        );
        CREATE INDEX IF NOT EXISTS idx_ws_cheques_status_due ON wholesale_cheques(status, due_date);
        CREATE INDEX IF NOT EXISTS idx_ws_cheques_party ON wholesale_cheques(party_id);
      `);
    } catch (e) {
      console.error('Wholesale Migration #10 (wholesale_cheques) failed:', e.message);
    }
  },

  // 11. Wholesale Tamper-Proof Audit Logs (Admin Edit / Delete / Void / Reopen History)
  (db) => {
    try {
      db.exec(`
        CREATE TABLE IF NOT EXISTS wholesale_audit_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          entity_type TEXT NOT NULL,
          entity_id INTEGER,
          action TEXT NOT NULL,
          summary TEXT NOT NULL,
          old_snapshot TEXT DEFAULT '',
          new_snapshot TEXT DEFAULT '',
          actor TEXT DEFAULT '',
          created_at TEXT DEFAULT (datetime('now', '+5 hours'))
        );
        CREATE INDEX IF NOT EXISTS idx_ws_audit_created ON wholesale_audit_logs(created_at DESC);
      `);
    } catch (e) {
      console.error('Wholesale Migration #11 (wholesale_audit_logs) failed:', e.message);
    }
  },

  // 12. Wholesale In-ERP Settings (Gemini API Key & AI Scanner Config)
  (db) => {
    try {
      db.exec(`
        CREATE TABLE IF NOT EXISTS wholesale_settings (
          setting_key TEXT PRIMARY KEY,
          setting_value TEXT DEFAULT '',
          updated_by TEXT DEFAULT '',
          updated_at TEXT DEFAULT (datetime('now', '+5 hours'))
        );
      `);
    } catch (e) {
      console.error('Wholesale Migration #12 (wholesale_settings) failed:', e.message);
    }
  },

  // 13. Approved Bill Line-Items Table & Customer Phone Column
  (db) => {
    try {
      const cols = db.prepare('PRAGMA table_info(wholesale_bills)').all();
      if (!cols.some((c) => c.name === 'customer_phone')) {
        db.exec("ALTER TABLE wholesale_bills ADD COLUMN customer_phone TEXT DEFAULT ''");
      }
      db.exec(`
        CREATE TABLE IF NOT EXISTS wholesale_bill_items (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          bill_id INTEGER NOT NULL REFERENCES wholesale_bills(id) ON DELETE CASCADE,
          line_no INTEGER NOT NULL DEFAULT 1,
          label TEXT DEFAULT '',
          qty REAL DEFAULT NULL,
          rate REAL DEFAULT NULL,
          expected_amount REAL DEFAULT 0,
          written_amount REAL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_ws_bill_items_bill ON wholesale_bill_items(bill_id, line_no);
        CREATE INDEX IF NOT EXISTS idx_ws_bill_items_label ON wholesale_bill_items(label);
      `);
      console.log('✅ [Wholesale Migration #13] Verified customer_phone & wholesale_bill_items table.');
    } catch (e) {
      console.error('Wholesale Migration #13 (wholesale_bill_items) failed:', e.message);
    }
  },

  // 14. Assigned Manager Name & WhatsApp Phone on wholesale_parties
  (db) => {
    try {
      const cols = db.prepare('PRAGMA table_info(wholesale_parties)').all();
      const hasCol = (n) => cols.some((c) => c.name === n);
      if (!hasCol('assigned_manager_name')) {
        db.exec("ALTER TABLE wholesale_parties ADD COLUMN assigned_manager_name TEXT DEFAULT ''");
      }
      if (!hasCol('assigned_manager_phone')) {
        db.exec("ALTER TABLE wholesale_parties ADD COLUMN assigned_manager_phone TEXT DEFAULT ''");
      }
      console.log('✅ [Wholesale Migration #14] Verified assigned_manager columns on wholesale_parties.');
    } catch (e) {
      console.error('Wholesale Migration #14 (assigned_manager) failed:', e.message);
    }
  },

  // 15. AI Self-Learning Urdu/Handwritten Name Alias Dictionary
  (db) => {
    try {
      db.exec(`
        CREATE TABLE IF NOT EXISTS wholesale_ai_aliases (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          raw_text TEXT NOT NULL UNIQUE,
          party_id INTEGER NOT NULL REFERENCES wholesale_parties(id) ON DELETE CASCADE,
          hit_count INTEGER NOT NULL DEFAULT 1,
          updated_at TEXT DEFAULT (datetime('now', '+5 hours'))
        );
        CREATE INDEX IF NOT EXISTS idx_ws_ai_aliases_hits ON wholesale_ai_aliases(hit_count DESC);
      `);
      console.log('✅ [Wholesale Migration #15] Verified wholesale_ai_aliases table.');
    } catch (e) {
      console.error('Wholesale Migration #15 (wholesale_ai_aliases) failed:', e.message);
    }
  },

  // 16. Physical Register Line Sequence Order (seq_no) on wholesale_daybook
  (db) => {
    try {
      const cols = db.prepare('PRAGMA table_info(wholesale_daybook)').all();
      if (!cols.some((c) => c.name === 'seq_no')) {
        db.exec('ALTER TABLE wholesale_daybook ADD COLUMN seq_no INTEGER DEFAULT 0');
      }
      db.exec('UPDATE wholesale_daybook SET seq_no = id WHERE COALESCE(seq_no, 0) = 0');
      console.log('✅ [Wholesale Migration #16] Verified seq_no register order column on wholesale_daybook.');
    } catch (e) {
      console.error('Wholesale Migration #16 (seq_no) failed:', e.message);
    }
  },

  // 17. Hold / Unfinalized Bill Book Tracking Columns (is_hold, finalized_at)
  (db) => {
    try {
      const cols = db.prepare('PRAGMA table_info(wholesale_bills)').all();
      const hasCol = (n) => cols.some((c) => c.name === n);
      if (!hasCol('is_hold')) {
        db.exec('ALTER TABLE wholesale_bills ADD COLUMN is_hold INTEGER NOT NULL DEFAULT 0');
      }
      if (!hasCol('finalized_at')) {
        db.exec("ALTER TABLE wholesale_bills ADD COLUMN finalized_at TEXT DEFAULT ''");
      }
      db.exec('CREATE INDEX IF NOT EXISTS idx_ws_bills_hold ON wholesale_bills(is_hold, bill_date)');
      console.log('✅ [Wholesale Migration #17] Verified is_hold & finalized_at columns on wholesale_bills.');
    } catch (e) {
      console.error('Wholesale Migration #17 (is_hold) failed:', e.message);
    }
  },

  // 18. Multi-Page Bill Photos & Line-Item Page Numbers
  (db) => {
    try {
      const billCols = db.prepare('PRAGMA table_info(wholesale_bills)').all();
      if (!billCols.some((c) => c.name === 'extra_photos')) {
        db.exec("ALTER TABLE wholesale_bills ADD COLUMN extra_photos TEXT DEFAULT '[]'");
      }
      const itemCols = db.prepare('PRAGMA table_info(wholesale_bill_items)').all();
      if (!itemCols.some((c) => c.name === 'page_no')) {
        db.exec('ALTER TABLE wholesale_bill_items ADD COLUMN page_no INTEGER NOT NULL DEFAULT 1');
      }
      console.log('✅ [Wholesale Migration #18] Verified extra_photos & page_no columns.');
    } catch (e) {
      console.error('Wholesale Migration #18 (multi-page) failed:', e.message);
    }
  },

  // 19. Persist Bill Breakdown Payment/Return/Discount/Extra Charges for Lossless Re-Edit
  (db) => {
    try {
      const billCols = db.prepare('PRAGMA table_info(wholesale_bills)').all();
      const hasCol = (n) => billCols.some((c) => c.name === n);
      if (!hasCol('extra_charges')) db.exec('ALTER TABLE wholesale_bills ADD COLUMN extra_charges REAL NOT NULL DEFAULT 0');
      if (!hasCol('discount_amount')) db.exec('ALTER TABLE wholesale_bills ADD COLUMN discount_amount REAL NOT NULL DEFAULT 0');
      if (!hasCol('return_amount')) db.exec('ALTER TABLE wholesale_bills ADD COLUMN return_amount REAL NOT NULL DEFAULT 0');
      if (!hasCol('paid_cash')) db.exec('ALTER TABLE wholesale_bills ADD COLUMN paid_cash REAL NOT NULL DEFAULT 0');
      if (!hasCol('paid_online')) db.exec('ALTER TABLE wholesale_bills ADD COLUMN paid_online REAL NOT NULL DEFAULT 0');
      if (!hasCol('paid_online_ref')) db.exec("ALTER TABLE wholesale_bills ADD COLUMN paid_online_ref TEXT DEFAULT ''");
      console.log('✅ [Wholesale Migration #19] Verified extra_charges, discount_amount, return_amount, paid_cash, paid_online, paid_online_ref.');
    } catch (e) {
      console.error('Wholesale Migration #19 (bill financial breakdown) failed:', e.message);
    }
  },

  // 20. Auto-heal duplicate Day Book rows: register/AI-scanned "Bill #N" entry duplicating the bill's auto-posted "Bill #N — Cash/Online Paid" row
  (db) => {
    try {
      const autoRows = db.prepare(`
        SELECT id, entry_date, direction, amount, description, reference_no
        FROM wholesale_daybook
        WHERE description LIKE 'Bill #% — % Paid%'
      `).all();
      let healed = 0;
      const findDup = db.prepare(`
        SELECT id, reference_no FROM wholesale_daybook
        WHERE id != ? AND entry_date = ? AND direction = ? AND ABS(amount - ?) < 0.01
          AND description NOT LIKE 'Bill #% — % Paid%'
          AND (party_id IS NULL OR party_id = (SELECT party_id FROM wholesale_daybook WHERE id = ?))
          AND (description LIKE ? OR reference_no LIKE ?)
      `);
      const delStmt = db.prepare('DELETE FROM wholesale_daybook WHERE id = ?');
      const updRef = db.prepare('UPDATE wholesale_daybook SET reference_no = ? WHERE id = ?');
      for (const a of autoRows) {
        const m = String(a.description).match(/Bill #(\d+)/);
        if (!m) continue;
        const like = `%Bill #${m[1]}%`;
        const dups = findDup.all(a.id, a.entry_date, a.direction, a.amount, a.id, like, like);
        for (const d of dups) {
          const dupRef = String(d.reference_no || '').trim();
          if (dupRef && !/^Bill #/i.test(dupRef) && /^Bill #/i.test(String(a.reference_no || ''))) {
            updRef.run(dupRef, a.id);
          }
          delStmt.run(d.id);
          healed += 1;
        }
      }
      if (healed > 0) console.log(`✅ [Wholesale Migration #20] Auto-healed ${healed} duplicate Bill # Day Book entries.`);
    } catch (e) {
      console.error('Wholesale Migration #20 (daybook bill duplicates) failed:', e.message);
    }
  },

  // 21. Comprehensive dedup for Bill # Day Book rows (bare 4-digit bill numbers, delete+rescan duplicate auto-rows, and orphan deleted/voided bill auto-rows)
  (db) => {
    try {
      const extractNo = (desc, ref, hasParty) => {
        const comb = `${String(desc || '')} ${String(ref || '')}`;
        const exp = comb.match(/\bBill\s*#?\s*(\d{3,6})\b/i);
        if (exp) return exp[1];
        if (!hasParty) {
          const bare = String(desc || '').match(/(?:^|[\s—-])(\d{4,6})(?:$|[\s—-])/);
          if (bare) return bare[1];
        }
        return '';
      };

      let healed = 0;
      const allInRows = db.prepare(`
        SELECT id, entry_date, direction, payment_mode, amount, party_id, reference_no, description, seq_no
        FROM wholesale_daybook
        WHERE direction = 'in' AND payment_mode IN ('cash', 'online')
        ORDER BY id ASC
      `).all();

      // 1) Remove orphan auto-posted "Bill #N — ... Paid" rows where Bill #N no longer exists in wholesale_bills or is VOID
      for (const r of allInRows) {
        const m = String(r.description || '').match(/^Bill #(\d+)\s*—\s*.*Paid/i);
        if (!m) continue;
        const bill = db.prepare(`SELECT id, is_void FROM wholesale_bills WHERE bill_category = 'sale' AND TRIM(bill_number) = ? LIMIT 1`).get(m[1]);
        if (!bill || Number(bill.is_void) === 1) {
          db.prepare('DELETE FROM wholesale_daybook WHERE id = ?').run(r.id);
          r._deleted = true;
          healed += 1;
        }
      }

      // 2) Group remaining same-day + same-mode + same-amount + same-Bill-# rows and merge duplicates into 1 row
      const groups = new Map();
      for (const r of allInRows) {
        if (r._deleted) continue;
        const bNo = extractNo(r.description, r.reference_no, Boolean(r.party_id));
        if (!bNo) continue;
        const key = `${r.entry_date}|${r.payment_mode}|${Math.round((Number(r.amount) || 0) * 100)}|${bNo}`;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(r);
      }

      for (const [, list] of groups.entries()) {
        if (list.length < 2) continue;
        // Prefer row that has party_id (auto-posted party ledger credit), while preserving bank ref & register seq_no from the other row
        const partyIds = [...new Set(list.map((x) => x.party_id).filter(Boolean))];
        if (partyIds.length > 1) continue; // safety: never merge two distinct parties
        const targetPartyId = partyIds[0] || null;
        const autoRow = list.find((x) => /^Bill #\d+ — .*Paid/i.test(String(x.description || '')));
        const regRow = list.find((x) => !/^Bill #\d+ — .*Paid/i.test(String(x.description || '')));
        const keep = autoRow || list[0];
        const bankRef = list.map((x) => String(x.reference_no || '').trim()).find((x) => x && !/^Bill\s*#/i.test(x)) || keep.reference_no;
        const bestSeq = (regRow && Number(regRow.seq_no) > 0) ? regRow.seq_no : keep.seq_no;
        let bestDesc = keep.description;
        if (/^Bill #\d+ — Online Paid$/i.test(bestDesc) && bankRef && !/^Bill\s*#/i.test(bankRef)) {
          bestDesc = `${bestDesc} (${bankRef})`;
        }
        db.prepare(`
          UPDATE wholesale_daybook
          SET party_id = COALESCE(?, party_id), reference_no = ?, description = ?, seq_no = ?
          WHERE id = ?
        `).run(targetPartyId, bankRef, bestDesc, bestSeq, keep.id);

        for (const r of list) {
          if (r.id === keep.id) continue;
          db.prepare('DELETE FROM wholesale_daybook WHERE id = ?').run(r.id);
          healed += 1;
        }
      }

      if (healed > 0) console.log(`✅ [Wholesale Migration #21] Auto-healed ${healed} duplicate/orphan Bill # Day Book entries.`);
    } catch (e) {
      console.error('Wholesale Migration #21 (comprehensive bill-daybook dedup) failed:', e.message);
    }
  },
  // 22. Sync Admin verification status from parent sale bills onto linked -RET sale_return rows
  (db) => {
    try {
      const result = db.prepare(`
        UPDATE wholesale_bills
        SET is_verified = 1,
            verified_by = COALESCE(
              (SELECT p.verified_by FROM wholesale_bills p
               WHERE p.bill_category = 'sale'
                 AND p.is_verified = 1
                 AND UPPER(TRIM(p.bill_number)) || '-RET' = UPPER(TRIM(wholesale_bills.bill_number))
               LIMIT 1),
              'admin'
            ),
            updated_at = datetime('now', '+5 hours')
        WHERE bill_category = 'sale_return'
          AND COALESCE(is_verified, 0) = 0
          AND UPPER(TRIM(bill_number)) LIKE '%-RET'
          AND EXISTS (
            SELECT 1 FROM wholesale_bills p
            WHERE p.bill_category = 'sale'
              AND p.is_verified = 1
              AND UPPER(TRIM(p.bill_number)) || '-RET' = UPPER(TRIM(wholesale_bills.bill_number))
          )
      `).run();
      if (result.changes > 0) {
        console.log(`✅ [Wholesale Migration #22] Auto-synced verification onto ${result.changes} linked -RET return bill(s).`);
      }
    } catch (e) {
      console.error('Wholesale Migration #22 (sync -RET verification) failed:', e.message);
    }
  },

  // 23. Add Secondary / Support Manager columns on wholesale_parties for Dual-Manager & Load Handover
  (db) => {
    try {
      const cols = db.prepare('PRAGMA table_info(wholesale_parties)').all().map((c) => c.name);
      if (!cols.includes('secondary_manager_name')) {
        db.exec("ALTER TABLE wholesale_parties ADD COLUMN secondary_manager_name TEXT DEFAULT ''");
      }
      if (!cols.includes('secondary_manager_phone')) {
        db.exec("ALTER TABLE wholesale_parties ADD COLUMN secondary_manager_phone TEXT DEFAULT ''");
      }
      console.log('✅ [Wholesale Migration #23] Verified secondary_manager_name & secondary_manager_phone on wholesale_parties.');
    } catch (e) {
      console.error('Wholesale Migration #23 (secondary_manager) failed:', e.message);
    }
  },

  // 24. Auto-heal Bill Scan + Day Book Scan duplicate entries (same date + same party_id + same amount where one is auto-posted "Bill #N — Paid" and the other had no Bill # written)
  (db) => {
    try {
      const autoBillRows = db.prepare(`
        SELECT id, entry_date, party_id, payment_mode, amount, reference_no, description, photo_url, seq_no, is_verified, verified_by
        FROM wholesale_daybook
        WHERE direction = 'in'
          AND party_id IS NOT NULL
          AND payment_mode IN ('cash', 'online')
          AND description LIKE 'Bill #% — % Paid%'
        ORDER BY id ASC
      `).all();

      const findUnlinkedDups = db.prepare(`
        SELECT id, payment_mode, reference_no, description, photo_url, seq_no, is_verified, verified_by
        FROM wholesale_daybook
        WHERE id != ?
          AND entry_date = ?
          AND party_id = ?
          AND direction = 'in'
          AND payment_mode IN ('cash', 'online')
          AND ABS(amount - ?) < 0.01
          AND description NOT LIKE 'Bill #% — % Paid%'
        ORDER BY id ASC
      `);
      const updKeep = db.prepare(`
        UPDATE wholesale_daybook
        SET reference_no = ?, description = ?, photo_url = ?, seq_no = ?,
            is_verified = CASE WHEN ? = 1 THEN 1 ELSE is_verified END,
            verified_by = CASE WHEN COALESCE(verified_by, '') = '' THEN ? ELSE verified_by END
        WHERE id = ?
      `);
      const delRow = db.prepare('DELETE FROM wholesale_daybook WHERE id = ?');

      let healedBillDups = 0;
      const deletedIds = new Set();

      for (const a of autoBillRows) {
        if (deletedIds.has(a.id)) continue;
        const mAuto = String(a.description || '').match(/^Bill #(\d+)/i);
        const autoBillNo = mAuto ? mAuto[1] : '';
        const candidates = findUnlinkedDups.all(a.id, a.entry_date, a.party_id, a.amount);
        for (const dup of candidates) {
          if (deletedIds.has(dup.id)) continue;
          // Safety: if the other row explicitly references a DIFFERENT Bill #, never merge!
          const mDup = `${String(dup.description || '')} ${String(dup.reference_no || '')}`.match(/\bBill\s*#?\s*(\d{3,6})\b/i);
          if (mDup && autoBillNo && mDup[1] !== autoBillNo) continue;

          const dupRef = String(dup.reference_no || '').trim();
          const nextRef = (dupRef && !/^Bill\s*#/i.test(dupRef) && (!a.reference_no || /^Bill\s*#/i.test(a.reference_no)))
            ? dupRef
            : (a.reference_no || dupRef);
          let nextDesc = a.description;
          if (/^Bill #\d+ — Online Paid$/i.test(nextDesc) && nextRef && !/^Bill\s*#/i.test(nextRef)) {
            nextDesc = `${nextDesc} (${nextRef})`;
          }
          const nextPhoto = a.photo_url || dup.photo_url || '';
          const nextSeq = Number(dup.seq_no) > 0 ? dup.seq_no : a.seq_no;
          const nextVerified = (Number(a.is_verified) === 1 || Number(dup.is_verified) === 1) ? 1 : 0;
          const nextVerifier = a.verified_by || dup.verified_by || '';

          updKeep.run(nextRef, nextDesc, nextPhoto, nextSeq, nextVerified, nextVerifier, a.id);
          delRow.run(dup.id);
          deletedIds.add(dup.id);
          healedBillDups += 1;
          break; // only merge 1-to-1 per auto bill row so genuine second same-amount payments stay safe!
        }
      }

      // 2) Also safely heal Cash Sale Bill double-credit rows where a cash_customer or negative-balance party
      // got BOTH a Cash Sale Bill AND an identical same-day same-amount Day Book IN entry!
      const cashBillDupRows = db.prepare(`
        SELECT w.id AS db_id, w.party_id, w.entry_date, w.amount, b.bill_number, p.party_type
        FROM wholesale_daybook w
        INNER JOIN wholesale_bills b
          ON b.bill_date = w.entry_date
          AND b.party_id = w.party_id
          AND b.bill_category = 'sale'
          AND b.payment_terms = 'cash'
          AND COALESCE(b.is_void, 0) = 0
          AND COALESCE(b.is_hold, 0) = 0
          AND ABS(b.total_amount - w.amount) < 0.01
        INNER JOIN wholesale_parties p ON p.id = w.party_id
        WHERE w.direction = 'in'
          AND w.payment_mode IN ('cash', 'online')
          AND (
            p.party_type = 'cash_customer'
            OR w.description LIKE ('%' || b.bill_number || '%')
            OR w.reference_no LIKE ('%' || b.bill_number || '%')
          )
      `).all();

      let healedCashBillDups = 0;
      for (const cb of cashBillDupRows) {
        if (deletedIds.has(cb.db_id)) continue;
        delRow.run(cb.db_id);
        deletedIds.add(cb.db_id);
        healedCashBillDups += 1;
      }

      if (healedBillDups > 0 || healedCashBillDups > 0) {
        console.log(`✅ [Wholesale Migration #24] Auto-healed ${healedBillDups} Bill+DayBook duplicate(s) & ${healedCashBillDups} Cash-Bill double-credit(s).`);
      }
    } catch (e) {
      console.error('Wholesale Migration #24 (bill+daybook party-amount dedup) failed:', e.message);
    }
  },

  // 25. Wholesale Team Work Sessions (Sales & Day Book active/paused duration & start->end tracking)
  (db) => {
    try {
      db.exec(`
        CREATE TABLE IF NOT EXISTS wholesale_work_sessions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          work_date TEXT NOT NULL,
          session_type TEXT NOT NULL CHECK(session_type IN ('sales', 'daybook')),
          operator_username TEXT NOT NULL DEFAULT '',
          operator_role TEXT NOT NULL DEFAULT 'staff',
          status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'paused', 'completed')),
          started_at TEXT NOT NULL DEFAULT (datetime('now', '+5 hours')),
          ended_at TEXT DEFAULT '',
          last_activity_at TEXT NOT NULL DEFAULT (datetime('now', '+5 hours')),
          paused_at TEXT DEFAULT '',
          active_seconds INTEGER NOT NULL DEFAULT 0,
          paused_seconds INTEGER NOT NULL DEFAULT 0,
          pause_count INTEGER NOT NULL DEFAULT 0,
          items_recorded INTEGER NOT NULL DEFAULT 0,
          start_mode TEXT NOT NULL DEFAULT 'manual',
          end_mode TEXT NOT NULL DEFAULT '',
          created_at TEXT DEFAULT (datetime('now', '+5 hours')),
          updated_at TEXT DEFAULT (datetime('now', '+5 hours'))
        );
        CREATE INDEX IF NOT EXISTS idx_ws_work_sessions_date_type ON wholesale_work_sessions(work_date, session_type, status);
        CREATE INDEX IF NOT EXISTS idx_ws_work_sessions_operator ON wholesale_work_sessions(operator_username, status, work_date);
      `);
      console.log('✅ [Wholesale Migration #25] Verified wholesale_work_sessions table & indexes.');
    } catch (e) {
      console.error('Wholesale Migration #25 (wholesale_work_sessions) failed:', e.message);
    }
  },

  // 26. Cross Slips Reconciliation (Multi-slip extra_photos + cross_pair_id on wholesale_daybook, pair links & daily WA slip count verification)
  (db) => {
    try {
      const cols = db.prepare('PRAGMA table_info(wholesale_daybook)').all();
      const hasCol = (name) => cols.some((c) => c.name === name);
      if (!hasCol('extra_photos')) {
        db.exec("ALTER TABLE wholesale_daybook ADD COLUMN extra_photos TEXT NOT NULL DEFAULT '[]'");
      }
      if (!hasCol('cross_pair_id')) {
        db.exec('ALTER TABLE wholesale_daybook ADD COLUMN cross_pair_id INTEGER DEFAULT NULL');
      }
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_ws_daybook_cross_pair ON wholesale_daybook(cross_pair_id);

        CREATE TABLE IF NOT EXISTS wholesale_cross_slip_pairs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          entry_date TEXT NOT NULL,
          in_entry_id INTEGER NOT NULL UNIQUE,
          out_entry_id INTEGER NOT NULL UNIQUE,
          slip_photos TEXT NOT NULL DEFAULT '[]',
          notes TEXT DEFAULT '',
          created_by TEXT DEFAULT '',
          created_at TEXT DEFAULT (datetime('now', '+5 hours')),
          updated_at TEXT DEFAULT (datetime('now', '+5 hours'))
        );
        CREATE INDEX IF NOT EXISTS idx_ws_cross_pairs_date ON wholesale_cross_slip_pairs(entry_date);

        CREATE TABLE IF NOT EXISTS wholesale_daybook_slip_checks (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          entry_date TEXT NOT NULL UNIQUE,
          expected_wa_slip_count INTEGER DEFAULT NULL,
          attached_slip_count INTEGER NOT NULL DEFAULT 0,
          status TEXT NOT NULL DEFAULT 'pending',
          override_reason TEXT DEFAULT '',
          verified_by TEXT DEFAULT '',
          verified_at TEXT DEFAULT '',
          updated_at TEXT DEFAULT (datetime('now', '+5 hours'))
        );
        CREATE INDEX IF NOT EXISTS idx_ws_slip_checks_date ON wholesale_daybook_slip_checks(entry_date);
      `);
      console.log('✅ [Wholesale Migration #26] Verified Cross Slips tables & daybook columns.');
    } catch (e) {
      console.error('Wholesale Migration #26 (cross slips reconciliation) failed:', e.message);
    }
  },
  // 27. Preserve original payment_mode (prev_in_mode / prev_out_mode) on Cross Slip Pairs for safe revert on Unpair
  (db) => {
    try {
      const cols = db.prepare('PRAGMA table_info(wholesale_cross_slip_pairs)').all().map((c) => c.name);
      if (!cols.includes('prev_in_mode')) {
        db.exec("ALTER TABLE wholesale_cross_slip_pairs ADD COLUMN prev_in_mode TEXT NOT NULL DEFAULT ''");
      }
      if (!cols.includes('prev_out_mode')) {
        db.exec("ALTER TABLE wholesale_cross_slip_pairs ADD COLUMN prev_out_mode TEXT NOT NULL DEFAULT ''");
      }
      console.log('✅ [Wholesale Migration #27] Verified prev_in_mode & prev_out_mode on wholesale_cross_slip_pairs.');
    } catch (e) {
      console.error('Wholesale Migration #27 (cross pair mode revert) failed:', e.message);
    }
  },
  // 28. Support marking individual Cross Pairs as 'Slip Missing in WA Group' so days can still verify & close cleanly
  (db) => {
    try {
      const cols = db.prepare('PRAGMA table_info(wholesale_cross_slip_pairs)').all().map((c) => c.name);
      if (!cols.includes('slip_missing')) {
        db.exec('ALTER TABLE wholesale_cross_slip_pairs ADD COLUMN slip_missing INTEGER NOT NULL DEFAULT 0');
      }
      if (!cols.includes('slip_missing_reason')) {
        db.exec("ALTER TABLE wholesale_cross_slip_pairs ADD COLUMN slip_missing_reason TEXT NOT NULL DEFAULT ''");
      }
      console.log('✅ [Wholesale Migration #28] Verified slip_missing & slip_missing_reason on wholesale_cross_slip_pairs.');
    } catch (e) {
      console.error('Wholesale Migration #28 (cross pair slip_missing) failed:', e.message);
    }
  },
  // 29. Seed isolated default Role Permissions for 'wholesale_viewer' Read-Only Role (Parties & Vasooli only)
  (db) => {
    try {
      const existing = db.prepare("SELECT COUNT(*) AS cnt FROM role_permissions WHERE role_name = 'wholesale_viewer'").get();
      if (!existing || Number(existing.cnt) === 0) {
        db.prepare("INSERT INTO role_permissions (role_name, page_id) VALUES ('wholesale_viewer', '/wholesale')").run();
        db.prepare("INSERT INTO role_permissions (role_name, page_id) VALUES ('wholesale_viewer', '/profile')").run();
        console.log('✅ [Wholesale Migration #29] Seeded isolated permissions (/wholesale, /profile) for wholesale_viewer role.');
      }
    } catch (e) {
      console.error('Wholesale Migration #29 (wholesale_viewer role_permissions seed) failed:', e.message);
    }
  },
  // 30. Track Vendor Return bills physically written on the Shop Sale Bill Book (from_sale_book)
  (db) => {
    try {
      const cols = db.prepare('PRAGMA table_info(wholesale_bills)').all().map((c) => c.name);
      if (!cols.includes('from_sale_book')) {
        db.exec('ALTER TABLE wholesale_bills ADD COLUMN from_sale_book INTEGER NOT NULL DEFAULT 0');
        console.log('✅ [Wholesale Migration #30] Added from_sale_book column to wholesale_bills.');
      }
    } catch (e) {
      console.error('Wholesale Migration #30 (from_sale_book) failed:', e.message);
    }
  }
];
