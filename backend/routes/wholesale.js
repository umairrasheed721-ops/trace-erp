/**
 * routes/wholesale.js
 *
 * REST API for Trace Wholesale Module:
 * - Parties & Khata Ledgers + Weekly Vasooli Reminders
 * - Sales & Vendor Bills + Sequence Gap/Duplicate Detector + Void Bills
 * - Day Book (Cash, Online & Kassar/Discount) + Register Sheets
 * - Post-Dated Cheque (PDC) Reminder & Auto-Clearing
 * - Monthly / Date-Range Analytics & Receivable Aging
 * - Tamper-Proof Admin Audit Logs & Day Close WhatsApp Reports
 */

const express = require('express');
const router = express.Router();
const { db } = require('../db');
const svc = require('../services/wholesaleService');
const driveSvc = require('../services/wholesaleDriveService');
const workSessionSvc = require('../services/wholesaleWorkSessionService');

function resolveActor(req) {
  return req.user?.username || req.user?.name || req.user?.email || 'Operator';
}

function getRequestOrigin(req) {
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0].trim();
  const host = String(req.headers['x-forwarded-host'] || req.get('host') || 'trace-erp-production.up.railway.app').split(',')[0].trim();
  return `${proto}://${host}`;
}

// OAuth callback (authenticated via HMAC-signed state JWT rather than Bearer header)
router.get('/drive/oauth-callback', async (req, res) => {
  try {
    const result = await driveSvc.handleOAuthCallback({
      code: req.query.code,
      state: req.query.state,
      origin: getRequestOrigin(req)
    });
    res.send(`<!DOCTYPE html><html><body style="font-family:sans-serif;background:#0f172a;color:#fff;display:flex;align-items:center;justify-content:center;height:100vh;margin:0">
      <div style="text-align:center;padding:32px;background:#1e293b;border-radius:14px;border:1px solid #334155;max-width:420px">
        <div style="font-size:48px">✅</div>
        <h2 style="margin:8px 0">Google Drive Connected!</h2>
        <p style="color:#94a3b8;font-size:14px">Account: <strong>${result.account_email || 'Google Drive'}</strong><br/>Root Folder ID: <code>${result.root_folder_id}</code></p>
        <p style="color:#4ade80;font-size:13px">Ab is tab ko band karein ya automatic close hone dein.</p>
        <script>
          try { if (window.opener) window.opener.postMessage('ws_drive_connected', '*'); } catch(_) {}
          setTimeout(function() { window.close(); }, 1800);
        </script>
      </div>
    </body></html>`);
  } catch (err) {
    res.status(400).send(`<!DOCTYPE html><html><body style="font-family:sans-serif;background:#0f172a;color:#fff;display:flex;align-items:center;justify-content:center;height:100vh;margin:0">
      <div style="text-align:center;padding:32px;background:#1e293b;border-radius:14px;border:1px solid #ef4444;max-width:440px">
        <div style="font-size:42px">❌</div>
        <h3>Google Drive Connect Error</h3>
        <p style="color:#fca5a5">${String(err.message || 'OAuth failed')}</p>
      </div>
    </body></html>`);
  }
});

// Signed / JWT-protected Drive image streaming proxy
router.get('/drive-photo/:fileId', async (req, res) => {
  try {
    const fileId = req.params.fileId;
    const validSig = driveSvc.verifyDriveSignature(fileId, req.query.sig);
    if (!validSig && !req.user) {
      return res.status(401).json({ success: false, message: 'Unauthorized image request' });
    }
    await driveSvc.streamDriveFileToResponse(fileId, res);
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

function requireWholesaleAccess(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ success: false, message: 'Authentication required' });
  }
  if (req.user.role === 'admin' || req.user.role === 'wholesale' || req.user.role === 'wholesale_viewer') {
    return next();
  }
  try {
    const granted = db.prepare(
      "SELECT 1 FROM role_permissions WHERE role_name = ? AND page_id = '/wholesale' LIMIT 1"
    ).get(req.user.role);
    if (granted) return next();
  } catch (_) {}
  return res.status(403).json({ success: false, message: 'Trace Wholesale access permission required' });
}

// Strict Backend Read-Only & Scope Guard for 'wholesale_viewer' (Parties & Vasooli GET only)
const VIEWER_ALLOWED_GET_PATTERNS = [
  /^\/parties\/?$/,
  /^\/parties\/\d+\/ledger\/?$/,
  /^\/vasooli\/?$/,
  /^\/managers\/?$/,
  /^\/manager-weekly-recovery\/?$/,
  /^\/tally-template\/?$/,
  /^\/drive-photo\/.+$/
];

function enforceWholesaleViewerGuard(req, res, next) {
  if (req.user?.role !== 'wholesale_viewer') return next();
  const method = String(req.method || '').toUpperCase();
  const p = String(req.path || '');
  // Allow ephemeral, zero-recording "Hisab Check" bill calculator for ALL roles including Viewer
  if (method === 'POST' && /^\/bills\/quick-check\/?$/.test(p)) {
    return next();
  }
  if (method !== 'GET') {
    return res.status(403).json({
      success: false,
      message: '👁️ Read-Only Viewer: koi entry add, edit ya delete nahi ho sakti'
    });
  }
  const allowed = VIEWER_ALLOWED_GET_PATTERNS.some((re) => re.test(p));
  if (!allowed) {
    return res.status(403).json({
      success: false,
      message: '👁️ Wholesale Viewer sirf Parties aur Vasooli dekh sakta hai'
    });
  }
  return next();
}

router.use(requireWholesaleAccess);
router.use(enforceWholesaleViewerGuard);

// ── Compressed Photo Upload & AI Handwritten Bill Scanner ────────────────────
router.post('/upload-photo', async (req, res) => {
  try {
    const { image_base64, prefix, file_name, bill_date } = req.body || {};
    const photoUrl = await svc.savePhotoSmart(image_base64, prefix || 'ws', {
      fileName: file_name || '',
      monthYmd: bill_date || ''
    });
    res.json({ success: true, photo_url: photoUrl });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

// ── Google Drive Storage Settings & 1-Click OAuth Connect (Super Admin) ──────
router.get('/drive-settings', (req, res) => {
  try {
    const isSuperAdmin = req.user?.role === 'admin';
    res.json({ success: true, data: driveSvc.getDriveSettings(isSuperAdmin) });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/drive-settings', (req, res) => {
  try {
    if (req.user?.role !== 'admin') {
      return res.status(403).json({ success: false, message: 'Sirf Super Admin Google Drive connect kar sakta hai' });
    }
    const data = driveSvc.saveDriveSettings(req.body || {}, resolveActor(req));
    res.json({ success: true, data, message: 'Google Drive settings save ho gayin!' });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

router.get('/drive/auth-url', (req, res) => {
  try {
    if (req.user?.role !== 'admin') {
      return res.status(403).json({ success: false, message: 'Sirf Super Admin Google Drive authorize kar sakta hai' });
    }
    const url = driveSvc.buildOAuthAuthorizeUrl({ origin: getRequestOrigin(req), actor: resolveActor(req) });
    res.json({ success: true, url });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

router.post('/drive/test', async (req, res) => {
  try {
    if (req.user?.role !== 'admin') {
      return res.status(403).json({ success: false, message: 'Sirf Super Admin Drive test kar sakta hai' });
    }
    const data = await driveSvc.testDriveConnection();
    res.json({
      success: true,
      data,
      message: `✅ Google Drive Connected (${data.email || 'Active'}) • Folder: Trace Wholesale/${data.month_folder}`
    });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

router.post('/drive/migrate-old', async (req, res) => {
  try {
    if (req.user?.role !== 'admin') {
      return res.status(403).json({ success: false, message: 'Sirf Super Admin purani photos migrate kar sakta hai' });
    }
    const data = await driveSvc.migrateLocalPhotosToDrive(resolveActor(req));
    res.json({
      success: true,
      data,
      message: `✅ ${data.migrated} purani photos Google Drive mein shift ho gayin (${data.freed_kb} KB Railway disk free)!`
    });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

// ── Editable Balance Tally WhatsApp Template (Super Admin) ──────────────────
router.get('/tally-template', (req, res) => {
  try {
    const row = db.prepare("SELECT setting_value FROM wholesale_settings WHERE setting_key = 'tally_wa_template'").get();
    res.json({ success: true, data: { template: row ? String(row.setting_value || '') : '' } });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/tally-template', (req, res) => {
  try {
    if (req.user?.role !== 'admin') {
      return res.status(403).json({ success: false, message: 'Sirf Super Admin Tally message template edit kar sakta hai' });
    }
    const tpl = String(req.body?.template || '').trim();
    db.prepare(`
      INSERT INTO wholesale_settings (setting_key, setting_value, updated_by, updated_at)
      VALUES ('tally_wa_template', ?, ?, datetime('now', '+5 hours'))
      ON CONFLICT(setting_key) DO UPDATE SET
        setting_value = excluded.setting_value,
        updated_by = excluded.updated_by,
        updated_at = datetime('now', '+5 hours')
    `).run(tpl, resolveActor(req));
    res.json({ success: true, data: { template: tpl }, message: '✅ Balance Tally message template save ho gaya!' });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

router.get('/ai-settings', (req, res) => {
  try {
    const isAdmin = req.user?.role === 'admin';
    const data = svc.getWholesaleAiSettings(isAdmin);
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/ai-settings', (req, res) => {
  try {
    if (req.user?.role !== 'admin') {
      return res.status(403).json({ success: false, message: 'Sirf Super Admin Gemini AI Key manage kar sakta hai' });
    }
    const data = svc.saveWholesaleAiSettings(req.body || {}, resolveActor(req));
    res.json({ success: true, data, message: 'Gemini AI settings ERP mein save ho gayin!' });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

router.post('/ai-settings/test', async (req, res) => {
  try {
    if (req.user?.role !== 'admin') {
      return res.status(403).json({ success: false, message: 'Sirf Super Admin AI Key test kar sakta hai' });
    }
    const data = await svc.testGeminiApiKey(req.body || {});
    res.json({ success: true, data, message: `✅ Key verified! Connected to ${data.model}` });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

// Ephemeral On-The-Spot Bill Formula & Math Checker ("Hisab Check")
// ZERO DB writes, ZERO ledger hits, ZERO work-session activity, ZERO Drive/disk photo uploads — open to ALL roles!
router.post('/bills/quick-check', async (req, res) => {
  try {
    const body = req.body || {};
    const data = await svc.scanHandwrittenBill({
      image_base64: body.image_base64,
      mode: body.mode === 'purchase' ? 'purchase' : 'sale',
      skipPhotoSave: true
    });
    res.json({ success: true, data: { ...data, non_recording: true } });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

router.post('/bills/ai-scan', async (req, res) => {
  try {
    const body = req.body || {};
    if (!body.category || body.category === 'sale' || body.category === 'sale_return') {
      workSessionSvc.recordAutoActivity({
        work_date: body.bill_date || body.date || svc.todayPkt(),
        session_type: 'sales',
        operator_username: resolveActor(req),
        operator_role: req.user?.role || 'staff',
        itemsDelta: 0
      });
    }
    const data = await svc.scanHandwrittenBill(body);
    res.json({ success: true, data });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

router.post('/daybook/ai-scan', async (req, res) => {
  try {
    const body = req.body || {};
    workSessionSvc.recordAutoActivity({
      work_date: body.entry_date || body.date || svc.todayPkt(),
      session_type: 'daybook',
      operator_username: resolveActor(req),
      operator_role: req.user?.role || 'staff',
      itemsDelta: 0
    });
    const data = await svc.scanDayBookRegister(body);
    res.json({ success: true, data });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

router.get('/ai-scan-draft', (req, res) => {
  try {
    const data = svc.getAiScanDraft(req.query.scope || 'sale');
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/ai-scan-draft', (req, res) => {
  try {
    const scope = req.body?.scope || req.query.scope || 'sale';
    const data = svc.saveAiScanDraft(scope, req.body?.draft || {}, resolveActor(req));
    res.json({ success: true, data });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

router.delete('/ai-scan-draft', (req, res) => {
  try {
    const scope = req.query.scope || req.body?.scope || 'sale';
    const data = svc.clearAiScanDraft(scope);
    res.json({ success: true, data, message: 'AI Scan Queue working clear ho gayi' });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

router.get('/ai-aliases', (req, res) => {
  try {
    res.json({ success: true, data: svc.listAiPartyAliases() });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.delete('/ai-aliases', (req, res) => {
  try {
    if (String(req.query.all || '') === '1') {
      if (req.user?.role !== 'admin') {
        return res.status(403).json({ success: false, message: 'Tamam AI aliases sirf Super Admin clear kar sakta hai' });
      }
      const out = svc.clearAllAiPartyAliases();
      return res.json({ success: true, data: out, message: `🧹 ${out.deleted} learned aliases cleared` });
    }
    const out = svc.deleteAiPartyAlias({
      id: req.query.id || req.body?.id,
      raw_text: req.query.raw_text || req.body?.raw_text
    });
    res.json({ success: true, data: out, message: '🧹 Learned Urdu mapping removed' });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

function isAdminUser(req) {
  return req.user?.role === 'admin';
}

function isManagerOrAdmin(req) {
  return req.user?.role === 'admin' || req.user?.role === 'manager';
}

// ── Daily Cross-Check Summary, Analytics & Audit Logs ────────────────────────
router.get('/summary', (req, res) => {
  try {
    const data = svc.getDailySummary(req.query.date);
    if (!isAdminUser(req)) {
      // Zero-leak for CS / Operator: strip macro/grand financial totals, keep counts & sequence check
      return res.json({
        success: true,
        data: {
          date: data.date,
          closing: data.closing ? { close_date: data.closing.close_date, status: data.closing.status, closed_by: data.closing.closed_by } : null,
          bills: {
            cash_sales_count: data.bills?.cash_sales_count || 0,
            credit_sales_count: data.bills?.credit_sales_count || 0,
            purchases_count: data.bills?.purchases_count || 0,
            void_bills_count: data.bills?.void_bills_count || 0,
            total_bills_count: data.bills?.total_bills_count || 0
          },
          sequence_check: data.sequence_check,
          cross_slips: data.cross_slips,
          due_cheques_count: data.due_cheques_count,
          vasooli_due_today_count: data.vasooli_due_today_count,
          register_sheets_count: data.register_sheets_count
        }
      });
    }
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.get('/analytics', (req, res) => {
  try {
    if (!isAdminUser(req)) {
      return res.status(403).json({ success: false, message: 'Monthly & Aging KPIs sirf Super Admin dekh sakta hai' });
    }
    const data = svc.getAnalytics({
      from: req.query.from || '',
      to: req.query.to || ''
    });
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.get('/vasooli', (req, res) => {
  try {
    const data = svc.getVasooliSchedule();
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.get('/manager-weekly-recovery', (req, res) => {
  try {
    const data = svc.getManagerWeeklyRecovery({
      week_start: req.query.week_start || '',
      weeks: req.query.weeks || 4
    });
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.get('/managers', (req, res) => {
  try {
    const data = svc.listSavedManagers();
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/managers', (req, res) => {
  try {
    const data = svc.upsertSavedManager(req.body || {}, resolveActor(req));
    res.json({ success: true, data, message: 'Manager list update ho gayi!' });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

router.post('/parties/handover-manager', (req, res) => {
  try {
    const data = svc.handoverPartiesToSecondary(req.body || {}, resolveActor(req));
    if (data.shifted_count === 0) {
      return res.status(400).json({ success: false, message: 'Kisi bhi selected party par 2nd / Support Manager attached nahi hai' });
    }
    res.json({
      success: true,
      data,
      message: `🔄 ${data.shifted_count} party/parties ka ownership 2nd Manager par shift ho gaya!`
    });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

router.post('/parties/bulk-update', (req, res) => {
  try {
    const data = svc.bulkUpdateParties(req.body || {}, resolveActor(req));
    if (data.updated_count === 0) {
      return res.json({
        success: true,
        data,
        message: data.skipped_count > 0
          ? `Koi party update nahi hui (${data.skipped_count} par pehle se assigned tha — Overwrite tick kar ke dobara karein)`
          : 'Koi party update nahi hui'
      });
    }
    res.json({
      success: true,
      data,
      message: `✅ ${data.updated_count} party/parties update ho gayin${data.skipped_count > 0 ? ` (${data.skipped_count} existing skip)` : ''}!`
    });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

router.get('/audit-logs', (req, res) => {
  try {
    if (req.user.role !== 'admin' && req.user.role !== 'manager') {
      return res.status(403).json({ success: false, message: 'Audit Log sirf Super Admin dekh sakta hai' });
    }
    const data = svc.listAuditLogs(req.query.limit);
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.get('/unverified-dates', (req, res) => {
  try {
    if (!isAdminUser(req)) {
      return res.status(403).json({ success: false, message: 'Verification queue sirf Super Admin ke liye hai' });
    }
    const data = svc.listUnverifiedDates({ days: Number(req.query.days) || 0 });
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/verify-date', (req, res) => {
  try {
    if (!isAdminUser(req)) {
      return res.status(403).json({ success: false, message: 'Verification authority sirf Super Admin ke paas hai' });
    }
    const data = svc.verifyAllForDate(req.body?.date, resolveActor(req));
    res.json({ success: true, data, message: 'Sale Book bills verified mark ho gaye' });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

// ── Unified Parties & Khata Ledgers ──────────────────────────────────────────
router.get('/parties', (req, res) => {
  try {
    const data = svc.listParties({
      type: req.query.type || 'all',
      search: req.query.search || '',
      includeInactive: req.query.include_inactive === '1'
    });
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/parties', (req, res) => {
  try {
    const data = svc.createParty(req.body || {}, resolveActor(req));
    res.json({ success: true, data, message: 'Party add ho gayi' });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

router.put('/parties/:id', (req, res) => {
  try {
    const data = svc.updateParty(req.params.id, req.body || {}, resolveActor(req));
    res.json({ success: true, data, message: 'Party update ho gayi' });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

router.post('/parties/:id/mark-reminded', (req, res) => {
  try {
    const data = svc.markPartyReminded(req.params.id, resolveActor(req));
    res.json({ success: true, data, message: 'Payment reminder logged' });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

router.delete('/parties/:id', (req, res) => {
  try {
    if (req.user.role !== 'admin' && req.user.role !== 'manager') {
      return res.status(403).json({ success: false, message: 'Sirf Super Admin ya Manager party delete/archive kar sakta hai' });
    }
    const data = svc.deleteParty(req.params.id, resolveActor(req));
    res.json({
      success: true,
      data,
      message: data.archived ? 'Party ke bills maujood hain, is liye archive kar diya gaya' : 'Party delete ho gayi'
    });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

router.get('/parties/:id/ledger', (req, res) => {
  try {
    const data = svc.getPartyLedger(req.params.id, {
      from: req.query.from || '',
      to: req.query.to || ''
    });
    res.json({ success: true, data });
  } catch (err) {
    res.status(404).json({ success: false, message: err.message });
  }
});

// ── Sales & Vendor Purchase Bills ────────────────────────────────────────────
router.get('/bills', (req, res) => {
  try {
    const data = svc.listBills({
      date: req.query.date || '',
      from: req.query.from || '',
      to: req.query.to || '',
      category: req.query.category || 'all',
      payment_terms: req.query.payment_terms || 'all',
      party_id: req.query.party_id || '',
      search: req.query.search || ''
    });
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/bills', (req, res) => {
  try {
    const data = svc.createBill(req.body || {}, resolveActor(req));
    if (data && (data.bill_category === 'sale' || data.bill_category === 'sale_return')) {
      workSessionSvc.recordAutoActivity({
        work_date: data.bill_date || req.body?.bill_date || svc.todayPkt(),
        session_type: 'sales',
        operator_username: resolveActor(req),
        operator_role: req.user?.role || 'staff',
        itemsDelta: 1
      });
    }
    res.json({ success: true, data, message: 'Bill save ho gaya' });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

router.put('/bills/:id', (req, res) => {
  try {
    const data = svc.updateBill(req.params.id, req.body || {}, resolveActor(req));
    res.json({ success: true, data, message: 'Bill update ho gaya' });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

router.post('/bills/:id/finalize', (req, res) => {
  try {
    const data = svc.finalizeBill(req.params.id, req.body || {}, resolveActor(req));
    if (data && (data.bill_category === 'sale' || data.bill_category === 'sale_return')) {
      workSessionSvc.recordAutoActivity({
        work_date: data.bill_date || svc.todayPkt(),
        session_type: 'sales',
        operator_username: resolveActor(req),
        operator_role: req.user?.role || 'staff',
        itemsDelta: 1
      });
    }
    res.json({ success: true, data, message: `✅ Bill #${data.bill_number} finalize ho kar Khate mein post ho gaya!` });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

router.get('/bill-book-tracker', (req, res) => {
  try {
    const data = svc.getBillBookSeriesDashboard({
      fromNo: req.query.from || '',
      toNo: req.query.to || '',
      fromDate: req.query.from_date || '',
      toDate: req.query.to_date || '',
      allDates: req.query.all_dates === '1',
      includeSessionTimings: isManagerOrAdmin(req)
    });
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.put('/bills/:id/void', (req, res) => {
  try {
    const data = svc.toggleBillVoid(req.params.id, resolveActor(req));
    res.json({ success: true, data, message: data.is_void ? 'Bill VOID / Cancelled mark ho gaya' : 'Bill active ho gaya' });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

router.put('/bills/:id/verify', (req, res) => {
  try {
    if (!isAdminUser(req)) {
      return res.status(403).json({ success: false, message: 'Verification authority sirf Super Admin ke paas hai' });
    }
    const data = svc.toggleBillVerify(req.params.id, resolveActor(req));
    res.json({ success: true, data });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

router.delete('/bills/:id', (req, res) => {
  try {
    const data = svc.deleteBill(req.params.id, resolveActor(req));
    res.json({ success: true, data, message: 'Bill delete ho gaya' });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

// ── Day Book (Cash, Online & Kassar/Discount) & Register Sheets ──────────────
router.get('/daybook', (req, res) => {
  try {
    const data = svc.getDayBook(req.query.date);
    if (!isAdminUser(req)) {
      return res.json({
        success: true,
        data: {
          date: data.date,
          closing: data.closing ? { close_date: data.closing.close_date, status: data.closing.status, closed_by: data.closing.closed_by } : null,
          cross_slips_summary: data.cross_slips_summary,
          sheets: data.sheets,
          entries: data.entries
        }
      });
    }
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/daybook', (req, res) => {
  try {
    const data = svc.createDayBookEntry(req.body || {}, resolveActor(req));
    workSessionSvc.recordAutoActivity({
      work_date: data?.entry_date || req.body?.entry_date || svc.todayPkt(),
      session_type: 'daybook',
      operator_username: resolveActor(req),
      operator_role: req.user?.role || 'staff',
      itemsDelta: 1
    });
    res.json({ success: true, data, message: 'Day Book entry save ho gayi' });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

router.put('/daybook/reorder', (req, res) => {
  try {
    const data = svc.reorderDayBookEntries(req.body || {}, resolveActor(req));
    res.json({ success: true, data, message: 'Day Book entries ki tarteeb save ho gayi' });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

router.post('/daybook/bulk-move', (req, res) => {
  try {
    const data = svc.bulkMoveDayBookEntries(req.body || {}, resolveActor(req));
    res.json({
      success: true,
      data,
      message: data.moved_count > 0
        ? `📦 ${data.moved_count} Day Book entries ${data.target_date} par move ho gayin${data.moved_sheets_count > 0 ? ` (+ ${data.moved_sheets_count} sheet photo)` : ''}!`
        : 'Selected entries pehle se isi date par hain'
    });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

router.post('/daybook/bulk-delete', (req, res) => {
  try {
    const data = svc.bulkDeleteDayBookEntries(req.body || {}, resolveActor(req));
    res.json({
      success: true,
      data,
      message: `🗑️ ${data.deleted_count} Day Book entries delete ho gayin`
    });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

router.put('/daybook/:id', (req, res) => {
  try {
    const data = svc.updateDayBookEntry(req.params.id, req.body || {}, resolveActor(req));
    res.json({ success: true, data, message: 'Day Book entry update ho gayi' });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

router.put('/daybook/:id/verify', (req, res) => {
  return res.status(410).json({
    success: false,
    message: 'Day Book verification band kar di gayi hai — sirf Sale Book verification active hai.'
  });
});

router.delete('/daybook/:id', (req, res) => {
  try {
    const data = svc.deleteDayBookEntry(req.params.id, resolveActor(req));
    res.json({ success: true, data, message: 'Day Book entry delete ho gayi' });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

router.post('/daybook/sheets', (req, res) => {
  try {
    const data = svc.addDayBookSheet(req.body || {}, resolveActor(req));
    res.json({ success: true, data, message: 'Register page photo attach ho gayi' });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

router.delete('/daybook/sheets/:id', (req, res) => {
  try {
    const data = svc.deleteDayBookSheet(req.params.id, resolveActor(req));
    res.json({ success: true, data, message: 'Register page photo remove ho gayi' });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

// ── Day Book Cross Slips Reconciliation & Dual-Ledger Sync ──────────────────
router.get('/daybook/cross-slips', (req, res) => {
  try {
    const data = svc.getDayBookCrossSlips(req.query.date);
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/daybook/cross-slips/pair', (req, res) => {
  try {
    const data = svc.saveCrossSlipPair(req.body || {}, resolveActor(req));
    res.json({ success: true, data, message: 'Cross Slip Pair save aur dono ledgers par sync ho gaya' });
  } catch (err) {
    res.status(400).json({ success: false, code: err.code || '', message: err.message });
  }
});

router.put('/daybook/cross-slips/pair/:id', (req, res) => {
  try {
    const data = svc.saveCrossSlipPair({ ...(req.body || {}), pair_id: req.params.id }, resolveActor(req));
    res.json({ success: true, data, message: 'Cross Slips update aur dono ledgers par sync ho gayin' });
  } catch (err) {
    res.status(400).json({ success: false, code: err.code || '', message: err.message });
  }
});

router.delete('/daybook/cross-slips/pair/:id', (req, res) => {
  try {
    const clearPhotos = req.query.keep_photos === '1' ? false : true;
    const data = svc.deleteCrossSlipPair(req.params.id, { clearPhotos }, resolveActor(req));
    res.json({ success: true, data, message: 'Cross Slip Pair unpair ho gaya' });
  } catch (err) {
    res.status(400).json({ success: false, code: err.code || '', message: err.message });
  }
});

router.post('/daybook/cross-slips/verify-count', (req, res) => {
  try {
    const data = svc.verifyDayBookCrossSlips(req.body || {}, resolveActor(req), {
      isSuperAdmin: isAdminUser(req)
    });
    const isOv = data?.check?.status === 'override';
    res.json({
      success: true,
      data,
      message: isOv
        ? '⚠️ Super Admin Override ke sath Cross Slips verify ho gayin'
        : `✅ Cross Slips 100% Verified (${data?.check?.attached_slip_count || 0}/${data?.check?.expected_wa_slip_count ?? 0})`
    });
  } catch (err) {
    res.status(400).json({ success: false, code: err.code || '', message: err.message });
  }
});

// ── Post-Dated Cheque (PDC) Reminder & Auto-Clearing ─────────────────────────
router.get('/cheques', (req, res) => {
  try {
    const data = svc.listCheques({ status: req.query.status || 'all' });
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/cheques', (req, res) => {
  try {
    const data = svc.createCheque(req.body || {}, resolveActor(req));
    res.json({ success: true, data, message: 'PDC Cheque add ho gaya' });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

router.post('/cheques/:id/status', (req, res) => {
  try {
    const data = svc.updateChequeStatus(req.params.id, req.body || {}, resolveActor(req));
    res.json({ success: true, data, message: `Cheque status "${data.status.toUpperCase()}" update ho gaya` });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

router.delete('/cheques/:id', (req, res) => {
  try {
    const data = svc.deleteCheque(req.params.id, resolveActor(req));
    res.json({ success: true, data, message: 'PDC Cheque delete ho gaya' });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

// ── End-of-Day Close & Searchable WhatsApp Ledger Report ─────────────────────
router.get('/day-close', (req, res) => {
  try {
    const data = svc.getDayCloseInfo(req.query.date, {
      actor: resolveActor(req),
      includeZero: req.query.include_zero === '1',
      isAdmin: isAdminUser(req)
    });
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/day-close', (req, res) => {
  try {
    const data = svc.closeDay(req.body || {}, resolveActor(req), { isAdmin: isAdminUser(req) });
    res.json({ success: true, data, message: 'Day Close mukammal ho gaya aur WhatsApp report tayyar hai' });
  } catch (err) {
    res.status(400).json({
      success: false,
      code: err.code || '',
      cross_slips: err.cross_slips || null,
      message: err.message
    });
  }
});

router.post('/day-close/reopen', (req, res) => {
  try {
    const targetDate = String(req.body?.date || '').slice(0, 10) || svc.todayPkt();
    if (req.user.role !== 'admin' && targetDate < svc.todayPkt()) {
      return res.status(403).json({
        success: false,
        message: 'Purani closed date sirf Super Admin reopen kar sakta hai'
      });
    }
    const data = svc.reopenDay(targetDate, resolveActor(req), { isAdmin: isAdminUser(req) });
    res.json({ success: true, data, message: 'Day dubara open ho gaya hai' });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

// ── Team Work Sessions (Sales & Day Book Duration Tracking + Performance Dashboard) ──
router.get('/work-sessions/active', (req, res) => {
  try {
    const data = workSessionSvc.getActiveSessions({
      work_date: req.query.date || svc.todayPkt(),
      operator_username: resolveActor(req)
    });
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/work-sessions/start', (req, res) => {
  try {
    const body = req.body || {};
    const data = workSessionSvc.startOrResumeSession({
      work_date: body.work_date || body.date || svc.todayPkt(),
      session_type: body.session_type || 'sales',
      operator_username: resolveActor(req),
      operator_role: req.user?.role || 'staff',
      start_mode: body.start_mode === 'auto' ? 'auto' : 'manual'
    });
    res.json({ success: true, data });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

router.post('/work-sessions/heartbeat', (req, res) => {
  try {
    const body = req.body || {};
    const data = workSessionSvc.heartbeatSession({
      id: body.id,
      work_date: body.work_date || body.date || svc.todayPkt(),
      session_type: body.session_type || 'sales',
      operator_username: resolveActor(req),
      idle_seconds: body.idle_seconds || 0
    });
    res.json({ success: true, data });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

router.post('/work-sessions/pause', (req, res) => {
  try {
    const body = req.body || {};
    const data = workSessionSvc.pauseSession({
      id: body.id,
      work_date: body.work_date || body.date || svc.todayPkt(),
      session_type: body.session_type || 'sales',
      operator_username: resolveActor(req),
      reason: body.reason === 'auto_idle' ? 'auto_idle' : 'manual',
      idle_tail_seconds: body.idle_tail_seconds || 0
    });
    res.json({ success: true, data });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

router.post('/work-sessions/end', (req, res) => {
  try {
    const body = req.body || {};
    let resolvedType = String(body.session_type || 'sales');
    let resolvedDate = body.work_date || body.date || svc.todayPkt();
    if (body.id) {
      const sessRow = db.prepare('SELECT work_date, session_type FROM wholesale_work_sessions WHERE id = ?').get(Number(body.id));
      if (sessRow) {
        if (sessRow.session_type) resolvedType = sessRow.session_type;
        if (sessRow.work_date) resolvedDate = sessRow.work_date;
      }
    }
    const endMode = body.end_mode || 'manual';
    if (resolvedType === 'daybook' && endMode === 'manual') {
      svc.assertCrossSlipsReadyForAction(resolvedDate, {
        isSuperAdmin: isAdminUser(req),
        overrideReason: body.slip_override_reason || '',
        actor: resolveActor(req)
      });
    }
    const data = workSessionSvc.endSession({
      id: body.id,
      work_date: resolvedDate,
      session_type: resolvedType,
      operator_username: resolveActor(req),
      end_mode: endMode
    });
    res.json({ success: true, data, message: 'Session complete aur record ho gaya' });
  } catch (err) {
    res.status(400).json({
      success: false,
      code: err.code || '',
      cross_slips: err.cross_slips || null,
      message: err.message
    });
  }
});

// Super Admin + Manager: per-date session timing summary for Sale Bill Tracker headings
router.get('/work-sessions/by-date', (req, res) => {
  try {
    if (!isManagerOrAdmin(req)) {
      return res.status(403).json({ success: false, message: 'Timing summary sirf Manager aur Super Admin ke liye hai' });
    }
    const data = workSessionSvc.getDateTimingMap({
      fromDate: req.query.from_date || '',
      toDate: req.query.to_date || ''
    });
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// Super Admin ONLY: Day-Wise Team Performance Mini-Dashboard & Graph
router.get('/work-sessions/performance', (req, res) => {
  try {
    if (!isAdminUser(req)) {
      return res.status(403).json({ success: false, message: 'Team Performance Dashboard sirf Super Admin ke liye hai' });
    }
    const data = workSessionSvc.getTeamPerformanceDashboard({
      days: Number(req.query.days) || 14,
      operator: req.query.operator || ''
    });
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = router;
