/**
 * services/wholesaleDriveService.js
 *
 * Lightweight Google Drive OAuth2 storage & streaming proxy for Trace Wholesale.
 * Zero heavy dependencies: uses native Node fetch + crypto so Railway RAM stays minimal.
 * Folder layout inside user's 5 TB Drive:
 *   Trace Wholesale / YYYY-MM / Bill #3310 - Party Name.jpg
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const jwt = require('jsonwebtoken');
const { db, DB_DIR } = require('../db');

const JWT_SECRET = process.env.JWT_SECRET || 'trace-wholesale-drive-fallback-secret';
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const OAUTH_REDIRECT_PATH = '/api/wholesale/drive/oauth-callback';

// Bounded in-memory caches (no memory leaks)
let cachedToken = { accessToken: '', expiresAt: 0 };
const folderCache = new Map(); // key -> folderId (max 120)

function getSetting(key, fallback = '') {
  try {
    const row = db.prepare('SELECT setting_value FROM wholesale_settings WHERE setting_key = ?').get(key);
    return row ? String(row.setting_value ?? '') : fallback;
  } catch (_) {
    return fallback;
  }
}

function setSetting(key, val, actor = 'System') {
  db.prepare(`
    INSERT INTO wholesale_settings (setting_key, setting_value, updated_by, updated_at)
    VALUES (?, ?, ?, datetime('now', '+5 hours'))
    ON CONFLICT(setting_key) DO UPDATE SET
      setting_value = excluded.setting_value,
      updated_by = excluded.updated_by,
      updated_at = datetime('now', '+5 hours')
  `).run(key, String(val ?? ''), actor);
}

function clearCaches() {
  cachedToken = { accessToken: '', expiresAt: 0 };
  folderCache.clear();
}

function maskSecret(val) {
  const s = String(val || '').trim();
  if (!s) return '';
  if (s.length <= 10) return '••••••••';
  return `${s.slice(0, 6)}••••••${s.slice(-4)}`;
}

function getDriveSettings(includeSecrets = false) {
  const clientId = getSetting('drive_client_id', '').trim();
  const clientSecret = getSetting('drive_client_secret', '').trim();
  const refreshToken = getSetting('drive_refresh_token', '').trim();
  const rootFolderId = getSetting('drive_root_folder_id', '').trim();
  const accountEmail = getSetting('drive_account_email', '').trim();
  const enabled = getSetting('drive_enabled', '1') !== '0';

  const hasCredentials = Boolean(clientId && clientSecret);
  const connected = Boolean(hasCredentials && refreshToken);

  return {
    enabled,
    has_credentials: hasCredentials,
    connected,
    active: enabled && connected,
    root_folder_id: rootFolderId,
    account_email: accountEmail,
    ...(includeSecrets
      ? {
          client_id: clientId,
          masked_client_secret: maskSecret(clientSecret),
          masked_refresh_token: maskSecret(refreshToken)
        }
      : {})
  };
}

function saveDriveSettings({ client_id, client_secret, refresh_token, root_folder_id, enabled }, actor = '') {
  if (client_id !== undefined) {
    setSetting('drive_client_id', String(client_id || '').trim(), actor);
  }
  if (client_secret !== undefined) {
    const trimmed = String(client_secret || '').trim();
    if (!trimmed.includes('••••')) {
      setSetting('drive_client_secret', trimmed, actor);
    }
  }
  if (refresh_token !== undefined) {
    const trimmed = String(refresh_token || '').trim();
    if (!trimmed.includes('••••')) {
      setSetting('drive_refresh_token', trimmed, actor);
    }
  }
  if (root_folder_id !== undefined) {
    // Allow passing full Drive URL or raw ID
    const raw = String(root_folder_id || '').trim();
    const urlMatch = raw.match(/\/folders\/([A-Za-z0-9_-]+)/);
    setSetting('drive_root_folder_id', urlMatch ? urlMatch[1] : raw, actor);
  }
  if (enabled !== undefined) {
    setSetting('drive_enabled', enabled ? '1' : '0', actor);
  }

  clearCaches();
  return getDriveSettings(true);
}

function signDriveFileId(fileId) {
  return crypto
    .createHmac('sha256', JWT_SECRET)
    .update(String(fileId || ''))
    .digest('hex')
    .slice(0, 24);
}

function verifyDriveSignature(fileId, sig) {
  if (!fileId || !sig) return false;
  const expected = signDriveFileId(fileId);
  const a = Buffer.from(String(expected));
  const b = Buffer.from(String(sig));
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function buildDrivePhotoUrl(fileId) {
  const cleanId = String(fileId || '').trim();
  return `/api/wholesale/drive-photo/${encodeURIComponent(cleanId)}?sig=${signDriveFileId(cleanId)}`;
}

function extractDriveFileId(photoUrl) {
  const m = String(photoUrl || '').match(/\/api\/wholesale\/drive-photo\/([A-Za-z0-9_-]+)/);
  return m ? m[1] : null;
}

async function getAccessToken() {
  if (cachedToken.accessToken && Date.now() < cachedToken.expiresAt - 60000) {
    return cachedToken.accessToken;
  }
  const clientId = getSetting('drive_client_id', '').trim();
  const clientSecret = getSetting('drive_client_secret', '').trim();
  const refreshToken = getSetting('drive_refresh_token', '').trim();
  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error('Google Drive connected nahi hai. Super Admin Drive settings connect karein.');
  }

  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
    grant_type: 'refresh_token'
  });

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
    signal: AbortSignal.timeout(12000)
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || `Drive OAuth token refresh failed (${res.status})`);
  }

  const expiresInMs = Math.max(300, Number(data.expires_in) || 3500) * 1000;
  cachedToken = {
    accessToken: data.access_token,
    expiresAt: Date.now() + expiresInMs
  };
  return cachedToken.accessToken;
}

async function ensureFolder(folderName, parentId = '') {
  const safeName = String(folderName || '').trim();
  if (!safeName) throw new Error('Folder name missing');
  const cacheKey = `${parentId || 'root'}::${safeName}`;
  if (folderCache.has(cacheKey)) {
    return folderCache.get(cacheKey);
  }

  const token = await getAccessToken();
  const escaped = safeName.replace(/'/g, "\\'");
  const qParts = [
    `name = '${escaped}'`,
    `mimeType = 'application/vnd.google-apps.folder'`,
    'trashed = false'
  ];
  if (parentId) qParts.push(`'${parentId}' in parents`);

  const searchUrl = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(qParts.join(' and '))}&fields=files(id,name)&pageSize=5`;
  const searchRes = await fetch(searchUrl, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(10000)
  });
  const searchData = await searchRes.json().catch(() => ({}));
  if (searchRes.ok && Array.isArray(searchData.files) && searchData.files.length > 0) {
    const foundId = searchData.files[0].id;
    if (folderCache.size > 120) folderCache.clear();
    folderCache.set(cacheKey, foundId);
    return foundId;
  }

  const createRes = await fetch('https://www.googleapis.com/drive/v3/files?fields=id,name', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      name: safeName,
      mimeType: 'application/vnd.google-apps.folder',
      ...(parentId ? { parents: [parentId] } : {})
    }),
    signal: AbortSignal.timeout(10000)
  });
  const created = await createRes.json().catch(() => ({}));
  if (!createRes.ok || !created.id) {
    throw new Error(created?.error?.message || `Drive folder "${safeName}" create nahi ho saka`);
  }

  if (folderCache.size > 120) folderCache.clear();
  folderCache.set(cacheKey, created.id);
  return created.id;
}

async function resolveMonthFolderId(monthYmd = '') {
  let rootId = getSetting('drive_root_folder_id', '').trim();
  if (!rootId) {
    rootId = await ensureFolder('Trace Wholesale', '');
    setSetting('drive_root_folder_id', rootId, 'System');
  }

  const pktNowYmd = new Date(Date.now() + 5 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const ymMatch = String(monthYmd || pktNowYmd).match(/^(\d{4}-\d{2})/);
  const monthLabel = ymMatch ? ymMatch[1] : pktNowYmd.slice(0, 7);
  const monthFolderId = await ensureFolder(monthLabel, rootId);
  return { rootId, monthFolderId, monthLabel };
}

async function uploadBufferToDrive({ buffer, mimeType = 'image/jpeg', fileName = 'bill.jpg', monthYmd = '' }) {
  const token = await getAccessToken();
  const { monthFolderId, monthLabel } = await resolveMonthFolderId(monthYmd);

  const boundary = `----TraceDriveUpload${crypto.randomBytes(8).toString('hex')}`;
  const metadata = JSON.stringify({
    name: fileName,
    parents: [monthFolderId]
  });

  const head = Buffer.from(
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`,
    'utf8'
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
  const multipartBody = Buffer.concat([head, buffer, tail]);

  const res = await fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
        'Content-Length': String(multipartBody.length)
      },
      body: multipartBody,
      signal: AbortSignal.timeout(25000)
    }
  );

  const uploaded = await res.json().catch(() => ({}));
  if (!res.ok || !uploaded.id) {
    throw new Error(uploaded?.error?.message || `Google Drive upload failed (${res.status})`);
  }

  return {
    fileId: uploaded.id,
    fileName: uploaded.name || fileName,
    monthFolder: monthLabel,
    photoUrl: buildDrivePhotoUrl(uploaded.id)
  };
}

async function organizeBillDriveFile(photoUrl, { billNumber, billDate, partyName } = {}) {
  try {
    const fileId = extractDriveFileId(photoUrl);
    if (!fileId) return;
    const settings = getDriveSettings(false);
    if (!settings.active) return;

    const token = await getAccessToken();
    const { monthFolderId } = await resolveMonthFolderId(billDate);

    // Fetch current parents + filename extension
    const metaRes = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=id,name,parents`,
      { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8000) }
    );
    if (!metaRes.ok) return;
    const meta = await metaRes.json().catch(() => ({}));
    const ext = (String(meta.name || '').match(/\.(png|webp|jpg|jpeg)$/i)?.[0] || '.jpg').toLowerCase();

    const cleanBill = String(billNumber || 'Bill').replace(/[^\w\s#-]/g, '').trim() || 'Bill';
    const cleanParty = String(partyName || 'Walk-in').replace(/[^\w\s-]/g, '').trim().slice(0, 40) || 'Walk-in';
    const nextName = `Bill #${cleanBill.replace(/^#/, '')} - ${cleanParty}${ext}`;

    const prevParents = Array.isArray(meta.parents) ? meta.parents.join(',') : '';
    const moveQuery = prevParents && !meta.parents.includes(monthFolderId)
      ? `?addParents=${encodeURIComponent(monthFolderId)}&removeParents=${encodeURIComponent(prevParents)}`
      : '';

    await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}${moveQuery}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ name: nextName }),
      signal: AbortSignal.timeout(8000)
    });
  } catch (err) {
    console.warn('[WholesaleDrive] Organize rename/move skipped:', err.message);
  }
}

async function organizeCrossSlipDriveFile(photoUrl, { entryDate = '', fromName = '', toName = '', amount = 0, slipIndex = 1 } = {}) {
  try {
    const fileId = extractDriveFileId(photoUrl);
    if (!fileId) return;
    const settings = getDriveSettings(false);
    if (!settings.active) return;

    const token = await getAccessToken();
    let rootId = getSetting('drive_root_folder_id', '').trim();
    if (!rootId) {
      rootId = await ensureFolder('Trace Wholesale', '');
      setSetting('drive_root_folder_id', rootId, 'System');
    }
    const crossRootId = await ensureFolder('Cross_Slips', rootId);
    const cleanDate = /^\d{4}-\d{2}-\d{2}$/.test(String(entryDate || ''))
      ? String(entryDate)
      : new Date(Date.now() + 5 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const dateFolderId = await ensureFolder(cleanDate, crossRootId);

    const metaRes = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=id,name,parents`,
      { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8000) }
    );
    if (!metaRes.ok) return;
    const meta = await metaRes.json().catch(() => ({}));
    const ext = (String(meta.name || '').match(/\.(png|webp|jpg|jpeg)$/i)?.[0] || '.jpg').toLowerCase();

    const safeFrom = String(fromName || 'Customer').replace(/[^\w\s#-]/g, '').trim().slice(0, 28) || 'Customer';
    const safeTo = String(toName || 'Vendor').replace(/[^\w\s#-]/g, '').trim().slice(0, 28) || 'Vendor';
    const amtPart = Math.round(Number(amount) || 0);
    const nextName = `Cross_${safeFrom}_to_${safeTo}_Rs${amtPart}_${slipIndex}${ext}`;

    const prevParents = Array.isArray(meta.parents) ? meta.parents.join(',') : '';
    const moveQuery = prevParents && !meta.parents.includes(dateFolderId)
      ? `?addParents=${encodeURIComponent(dateFolderId)}&removeParents=${encodeURIComponent(prevParents)}`
      : '';

    await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}${moveQuery}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ name: nextName }),
      signal: AbortSignal.timeout(8000)
    });
  } catch (err) {
    console.warn('[WholesaleDrive] Cross Slip organize rename/move skipped:', err.message);
  }
}

async function downloadDriveFileBuffer(fileId) {
  const token = await getAccessToken();
  const res = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(20000)
  });
  if (!res.ok) {
    throw new Error(`Google Drive file fetch failed (${res.status})`);
  }
  const contentType = res.headers.get('content-type') || 'image/jpeg';
  const arrBuf = await res.arrayBuffer();
  return { buffer: Buffer.from(arrBuf), mimeType: contentType };
}

async function streamDriveFileToResponse(fileId, res) {
  const token = await getAccessToken();
  const driveRes = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(25000)
  });

  if (!driveRes.ok) {
    const errText = await driveRes.text().catch(() => '');
    return res.status(driveRes.status === 404 ? 404 : 502).json({
      success: false,
      message: `Google Drive image load nahi ho saki (${driveRes.status})`,
      detail: errText.slice(0, 180)
    });
  }

  const contentType = driveRes.headers.get('content-type') || 'image/jpeg';
  res.setHeader('Content-Type', contentType);
  res.setHeader('Cache-Control', 'private, max-age=86400');

  if (driveRes.body && typeof Readable.fromWeb === 'function') {
    Readable.fromWeb(driveRes.body).pipe(res);
  } else if (driveRes.body && typeof driveRes.body.pipe === 'function') {
    driveRes.body.pipe(res);
  } else {
    const buf = Buffer.from(await driveRes.arrayBuffer());
    res.send(buf);
  }
}

function buildOAuthAuthorizeUrl({ origin, actor }) {
  const clientId = getSetting('drive_client_id', '').trim();
  const clientSecret = getSetting('drive_client_secret', '').trim();
  if (!clientId || !clientSecret) {
    throw new Error('Pehle OAuth Client ID aur Client Secret save karein');
  }

  const state = jwt.sign(
    { purpose: 'ws_drive_oauth', actor: String(actor || 'Admin') },
    JWT_SECRET,
    { expiresIn: '20m' }
  );
  const redirectUri = `${String(origin).replace(/\/$/, '')}${OAUTH_REDIRECT_PATH}`;

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: `${DRIVE_SCOPE} https://www.googleapis.com/auth/userinfo.email`,
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    state
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

async function handleOAuthCallback({ code, state, origin }) {
  if (!code || !state) {
    throw new Error('Google OAuth code ya state missing hai');
  }
  const decoded = jwt.verify(String(state), JWT_SECRET);
  if (decoded?.purpose !== 'ws_drive_oauth') {
    throw new Error('Invalid OAuth state');
  }

  const clientId = getSetting('drive_client_id', '').trim();
  const clientSecret = getSetting('drive_client_secret', '').trim();
  if (!clientId || !clientSecret) {
    throw new Error('ERP mein Drive Client ID / Secret missing hai');
  }

  const redirectUri = `${String(origin).replace(/\/$/, '')}${OAUTH_REDIRECT_PATH}`;
  const body = new URLSearchParams({
    code: String(code),
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: redirectUri,
    grant_type: 'authorization_code'
  });

  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
    signal: AbortSignal.timeout(15000)
  });
  const tokenData = await tokenRes.json().catch(() => ({}));
  if (!tokenRes.ok || !tokenData.access_token) {
    throw new Error(tokenData.error_description || tokenData.error || 'OAuth code exchange fail ho gaya');
  }

  const actor = decoded.actor || 'Admin';
  if (tokenData.refresh_token) {
    setSetting('drive_refresh_token', tokenData.refresh_token, actor);
  }
  setSetting('drive_enabled', '1', actor);

  // Fetch connected user email
  let email = '';
  try {
    const uRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
      signal: AbortSignal.timeout(8000)
    });
    const uJson = await uRes.json().catch(() => ({}));
    email = uJson.email || '';
  } catch (_) {}

  if (email) setSetting('drive_account_email', email, actor);

  cachedToken = {
    accessToken: tokenData.access_token,
    expiresAt: Date.now() + Math.max(300, Number(tokenData.expires_in) || 3500) * 1000
  };
  folderCache.clear();

  // Auto-ensure root "Trace Wholesale" folder exists right away
  let rootId = getSetting('drive_root_folder_id', '').trim();
  if (!rootId) {
    rootId = await ensureFolder('Trace Wholesale', '');
    setSetting('drive_root_folder_id', rootId, actor);
  }

  return {
    connected: true,
    account_email: email || getSetting('drive_account_email', ''),
    root_folder_id: rootId
  };
}

async function testDriveConnection() {
  const { rootId, monthFolderId, monthLabel } = await resolveMonthFolderId('');
  const token = await getAccessToken();
  const aboutRes = await fetch('https://www.googleapis.com/drive/v3/about?fields=user(emailAddress),storageQuota(limit,usage)', {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(10000)
  });
  const about = await aboutRes.json().catch(() => ({}));
  const email = about?.user?.emailAddress || getSetting('drive_account_email', '');
  if (email) setSetting('drive_account_email', email, 'System');

  const limitBytes = Number(about?.storageQuota?.limit || 0);
  const usageBytes = Number(about?.storageQuota?.usage || 0);
  return {
    ok: true,
    email,
    root_folder_id: rootId,
    month_folder: monthLabel,
    month_folder_id: monthFolderId,
    storage_gb_used: Math.round((usageBytes / (1024 ** 3)) * 100) / 100,
    storage_gb_total: limitBytes > 0 ? Math.round((limitBytes / (1024 ** 3)) * 10) / 10 : null
  };
}

async function migrateLocalPhotosToDrive(actor = 'Admin') {
  const settings = getDriveSettings(false);
  if (!settings.active) {
    throw new Error('Pehle Google Drive connect aur enable karein');
  }

  const uploadDir = path.join(DB_DIR, 'uploads', 'wholesale');
  const targets = [
    { table: 'wholesale_bills', dateCol: 'bill_date', labelCol: 'bill_number', prefix: 'Bill' },
    { table: 'wholesale_daybook', dateCol: 'entry_date', labelCol: 'id', prefix: 'DayBook' },
    { table: 'wholesale_daybook_sheets', dateCol: 'sheet_date', labelCol: 'caption', prefix: 'Sheet' },
    { table: 'wholesale_cheques', dateCol: 'issue_date', labelCol: 'cheque_number', prefix: 'Cheque' }
  ];

  let migrated = 0;
  let skipped = 0;
  let failed = 0;
  let freedBytes = 0;

  for (const t of targets) {
    const rows = db.prepare(`
      SELECT id, photo_url, ${t.dateCol} AS dt, ${t.labelCol} AS lbl
      FROM ${t.table}
      WHERE photo_url LIKE '/uploads/wholesale/%'
      LIMIT 200
    `).all();

    for (const r of rows) {
      const safeName = path.basename(String(r.photo_url || '').trim());
      const fullPath = path.join(uploadDir, safeName);
      if (!safeName || !fs.existsSync(fullPath)) {
        skipped += 1;
        continue;
      }
      try {
        const buffer = fs.readFileSync(fullPath);
        const ext = path.extname(safeName).toLowerCase() || '.jpg';
        const mimeType = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
        const cleanLbl = String(r.lbl || r.id).replace(/[^\w\s#-]/g, '').trim().slice(0, 30);
        const fileName = `${t.prefix}_${cleanLbl}${ext}`;
        const uploaded = await uploadBufferToDrive({
          buffer,
          mimeType,
          fileName,
          monthYmd: r.dt || ''
        });
        db.prepare(`UPDATE ${t.table} SET photo_url = ? WHERE id = ?`).run(uploaded.photoUrl, r.id);
        try { fs.unlinkSync(fullPath); } catch (_) {}
        migrated += 1;
        freedBytes += buffer.length;
      } catch (err) {
        failed += 1;
        console.warn(`[WholesaleDrive] Migrate ${t.table}#${r.id} failed:`, err.message);
      }
    }
  }

  return {
    migrated,
    skipped,
    failed,
    freed_kb: Math.round(freedBytes / 1024),
    actor
  };
}

module.exports = {
  getDriveSettings,
  saveDriveSettings,
  signDriveFileId,
  verifyDriveSignature,
  buildDrivePhotoUrl,
  extractDriveFileId,
  uploadBufferToDrive,
  organizeBillDriveFile,
  organizeCrossSlipDriveFile,
  downloadDriveFileBuffer,
  streamDriveFileToResponse,
  buildOAuthAuthorizeUrl,
  handleOAuthCallback,
  testDriveConnection,
  migrateLocalPhotosToDrive
};
