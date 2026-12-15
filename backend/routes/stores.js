const express = require('express');
const router = express.Router();
const db = require('../db');
const fetch = require('../engines/fetch');
const { REQUIRED_SCOPES, TRACEPK_SCOPES } = require('./auth');

const SHOPIFY_API_VERSION = '2024-10';
const DIAGNOSTIC_TIMEOUT = 5000;
const EXPECTED_WEBHOOK_TOPICS = [
  'orders/create',
  'orders/updated',
  'orders/fulfilled',
  'orders/paid',
  'orders/cancelled',
  'fulfillments/create',
  'fulfillments/update',
  'products/create',
  'products/update',
  'products/delete',
];

const STORE_SELECT_COLS = `
  id, shop_domain, store_name, last_synced_at, last_cost_sync_at, created_at,
  shopify_client_id,
  CASE WHEN shopify_client_secret IS NOT NULL AND shopify_client_secret != '' THEN 1 ELSE 0 END as has_client_secret,
  postex_token, instaworld_key, instaworld_key_backup, instaworld_key_3,
  leopards_token, tcs_token, google_maps_key, sync_start_date,
  sync_status, sync_progress, sync_total, sync_processed,
  postex_track_url, instaworld_track_url, gas_proxy_url,
  postex_pickup_code, postex_pickup_label, postex_pickup_cache,
  default_courier_remarks, instaworld_pickup_address,
  meta_ad_account_id,
  CASE WHEN meta_access_token IS NOT NULL AND meta_access_token != '' THEN 1 ELSE 0 END as has_meta_token,
  wa_phone_number_id, wa_webhook_verify_token,
  CASE WHEN wa_access_token IS NOT NULL AND wa_access_token != '' THEN 1 ELSE 0 END as has_wa_token,
  COALESCE(is_frozen, 0) as is_frozen,
  COALESCE(frozen_at, '') as frozen_at,
  CASE WHEN access_token IS NOT NULL AND access_token != '' AND access_token != 'PENDING' THEN 1 ELSE 0 END as is_connected
`;

function cleanShopDomain(raw) {
  return String(raw || '').replace(/^https?:\/\//i, '').replace(/\/.*$/, '').trim().toLowerCase();
}

function isStoreFrozen(store) {
  return Boolean(
    !store ||
    Number(store.is_frozen) === 1 ||
    String(store.shop_domain || '').toLowerCase() === '1i7tnb-bb.myshopify.com'
  );
}

// GET /api/stores - List all stores (connected + pending) with lightweight order counts
router.get('/', (req, res) => {
  let query = `SELECT ${STORE_SELECT_COLS} FROM stores`;
  let params = [];

  if (req.user && req.user.role !== 'admin' && Array.isArray(req.user.allowed_stores)) {
    if (req.user.allowed_stores.length > 0) {
      const placeholders = req.user.allowed_stores.map(() => '?').join(',');
      query += ` WHERE id IN (${placeholders})`;
      params = req.user.allowed_stores;
    } else {
      query += ` WHERE 1 = 0`;
    }
  }

  query += ` ORDER BY created_at DESC`;

  const stores = db.prepare(query).all(...params);
  let countMap = {};
  try {
    const rows = db.prepare('SELECT store_id, COUNT(*) as cnt FROM orders GROUP BY store_id').all();
    for (const r of rows) countMap[r.store_id] = r.cnt;
  } catch (_) {}

  res.json(stores.map(s => ({ ...s, orders_count: countMap[s.id] || 0 })));
});

// POST /api/stores/direct-connect - Connect store directly using Shopify Custom App Admin Token (shpat_...)
router.post('/direct-connect', async (req, res) => {
  if (req.user?.role !== 'admin') return res.status(403).json({ success: false, error: 'Admin access required' });
  try {
    const {
      shop_domain, access_token, store_name, sync_start_date,
      postex_token, instaworld_key, instaworld_key_backup, instaworld_key_3,
      leopards_token, tcs_token, google_maps_key, gas_proxy_url
    } = req.body;

    const cleanDomain = cleanShopDomain(shop_domain);
    const token = String(access_token || '').trim();
    if (!cleanDomain || !token) {
      return res.status(400).json({ success: false, error: 'Shop Domain and Admin Access Token (shpat_...) are required.' });
    }

    // Verify token live against Shopify before persisting
    const verifyRes = await fetch(`https://${cleanDomain}/admin/api/${SHOPIFY_API_VERSION}/shop.json`, {
      headers: { 'X-Shopify-Access-Token': token },
      timeout: DIAGNOSTIC_TIMEOUT,
    });
    if (!verifyRes.ok) {
      const errText = await verifyRes.text().catch(() => '');
      return res.status(400).json({
        success: false,
        error: `Shopify rejected this token (HTTP ${verifyRes.status}). Check domain & shpat_ token. ${errText.slice(0, 120)}`
      });
    }
    const shopData = await verifyRes.json().catch(() => ({}));
    const resolvedName = (store_name || '').trim() || shopData?.shop?.name || cleanDomain;

    const existing = db.prepare('SELECT id FROM stores WHERE shop_domain = ?').get(cleanDomain);
    let storeId;
    if (!existing) {
      const result = db.prepare(`
        INSERT INTO stores (
          shop_domain, store_name, access_token,
          postex_token, instaworld_key, instaworld_key_backup, instaworld_key_3,
          leopards_token, tcs_token, google_maps_key, gas_proxy_url, sync_start_date
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        cleanDomain, resolvedName, token,
        postex_token || '', instaworld_key || '', instaworld_key_backup || '', instaworld_key_3 || '',
        leopards_token || '', tcs_token || '', google_maps_key || '', gas_proxy_url || '', sync_start_date || ''
      );
      storeId = result.lastInsertRowid;
    } else {
      storeId = existing.id;
      db.prepare(`
        UPDATE stores SET
          access_token = ?,
          store_name = COALESCE(NULLIF(?, ''), store_name),
          postex_token = COALESCE(NULLIF(?, ''), postex_token),
          instaworld_key = COALESCE(NULLIF(?, ''), instaworld_key),
          instaworld_key_backup = COALESCE(NULLIF(?, ''), instaworld_key_backup),
          instaworld_key_3 = COALESCE(NULLIF(?, ''), instaworld_key_3),
          leopards_token = COALESCE(NULLIF(?, ''), leopards_token),
          tcs_token = COALESCE(NULLIF(?, ''), tcs_token),
          google_maps_key = COALESCE(NULLIF(?, ''), google_maps_key),
          gas_proxy_url = COALESCE(NULLIF(?, ''), gas_proxy_url),
          sync_start_date = COALESCE(NULLIF(?, ''), sync_start_date)
        WHERE id = ?
      `).run(
        token, resolvedName,
        postex_token || '', instaworld_key || '', instaworld_key_backup || '', instaworld_key_3 || '',
        leopards_token || '', tcs_token || '', google_maps_key || '', gas_proxy_url || '', sync_start_date || '',
        storeId
      );
    }

    // Auto-register all 23 master theme metafield definitions in background for this newly attached store
    let autoMetafieldsQueued = false;
    try {
      const { triggerAutoMetafieldsOnConnect } = require('../services/themeMetafieldsService');
      autoMetafieldsQueued = triggerAutoMetafieldsOnConnect({
        id: storeId,
        store_name: resolvedName,
        shop_domain: cleanDomain,
        access_token: token,
      });
    } catch (_) {}

    res.json({
      success: true,
      store_id: storeId,
      shop_name: shopData?.shop?.name || resolvedName,
      primary_domain: shopData?.shop?.domain || cleanDomain,
      auto_metafields_queued: autoMetafieldsQueued,
      message: autoMetafieldsQueued
        ? `Connected ${resolvedName} via Direct Token! All 23 theme metafields are auto-registering in background.`
        : `Connected ${resolvedName} via Direct Admin API Token!`
    });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message || 'Direct connect failed' });
  }
});

// GET /api/stores/:id - Get single store info
router.get('/:id', (req, res) => {
  const store = db.prepare(`SELECT ${STORE_SELECT_COLS} FROM stores WHERE id = ?`).get(req.params.id);
  if (!store) return res.status(404).json({ error: 'Store not found' });
  res.json(store);
});

// PUT /api/stores/:id - Update courier credentials, tracking URLs, WA config & sync settings
router.put('/:id', (req, res) => {
  if (req.user?.role !== 'admin') return res.status(403).json({ success: false, error: 'Admin access required' });
  const current = db.prepare('SELECT * FROM stores WHERE id = ?').get(req.params.id);
  if (!current) return res.status(404).json({ error: 'Store not found' });

  const b = req.body || {};
  const pick = (key, fallback) => (b[key] !== undefined ? (b[key] === '' ? null : b[key]) : fallback);

  // For write-only secrets (wa_access_token), keep existing unless a non-empty value or explicit clear flag is passed
  const nextWaToken = b.clear_wa_token
    ? null
    : (b.wa_access_token && String(b.wa_access_token).trim() !== '' ? String(b.wa_access_token).trim() : current.wa_access_token);

  db.prepare(`
    UPDATE stores SET
      store_name = ?,
      sync_start_date = ?,
      postex_token = ?,
      instaworld_key = ?,
      instaworld_key_backup = ?,
      instaworld_key_3 = ?,
      leopards_token = ?,
      tcs_token = ?,
      google_maps_key = ?,
      postex_track_url = ?,
      instaworld_track_url = ?,
      gas_proxy_url = ?,
      postex_pickup_code = ?,
      postex_pickup_label = ?,
      default_courier_remarks = ?,
      instaworld_pickup_address = ?,
      wa_phone_number_id = ?,
      wa_webhook_verify_token = ?,
      wa_access_token = ?
    WHERE id = ?
  `).run(
    pick('store_name', current.store_name),
    b.sync_start_date !== undefined ? (b.sync_start_date || '') : (current.sync_start_date || ''),
    pick('postex_token', current.postex_token),
    pick('instaworld_key', current.instaworld_key),
    pick('instaworld_key_backup', current.instaworld_key_backup),
    pick('instaworld_key_3', current.instaworld_key_3),
    pick('leopards_token', current.leopards_token),
    pick('tcs_token', current.tcs_token),
    pick('google_maps_key', current.google_maps_key),
    pick('postex_track_url', current.postex_track_url),
    pick('instaworld_track_url', current.instaworld_track_url),
    pick('gas_proxy_url', current.gas_proxy_url),
    b.postex_pickup_code !== undefined ? String(b.postex_pickup_code || '').trim() : (current.postex_pickup_code || ''),
    b.postex_pickup_label !== undefined ? String(b.postex_pickup_label || '').trim() : (current.postex_pickup_label || ''),
    b.default_courier_remarks !== undefined ? String(b.default_courier_remarks || '').trim() : (current.default_courier_remarks || ''),
    b.instaworld_pickup_address !== undefined ? String(b.instaworld_pickup_address || '').trim() : (current.instaworld_pickup_address || ''),
    pick('wa_phone_number_id', current.wa_phone_number_id),
    pick('wa_webhook_verify_token', current.wa_webhook_verify_token),
    nextWaToken,
    req.params.id
  );
  res.json({ success: true });
});

// GET /api/stores/:id/pickup-locations - Fetch live PostEx pickup addresses (with DB cache fallback) + store defaults
router.get('/:id/pickup-locations', async (req, res) => {
  try {
    const store = db.prepare('SELECT * FROM stores WHERE id = ?').get(req.params.id);
    if (!store) return res.status(404).json({ success: false, error: 'Store not found' });

    const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
    let cachedLocations = [];
    if (store.postex_pickup_cache) {
      try {
        const parsed = JSON.parse(store.postex_pickup_cache);
        if (Array.isArray(parsed)) cachedLocations = parsed;
      } catch (_) {}
    }

    let locations = cachedLocations;
    let source = cachedLocations.length ? 'cache' : 'none';
    let liveError = null;

    if (store.postex_token && (forceRefresh || cachedLocations.length === 0)) {
      try {
        const { fetchPostExPickupAddresses } = require('../engines/postex');
        const liveList = await fetchPostExPickupAddresses(store);
        locations = liveList;
        source = 'live';
        db.prepare('UPDATE stores SET postex_pickup_cache = ? WHERE id = ?')
          .run(JSON.stringify(liveList), store.id);
      } catch (err) {
        liveError = err.message;
        console.warn(`⚠️ [PickupLocations] PostEx live fetch failed for store ${store.id}:`, err.message);
      }
    }

    res.json({
      success: true,
      source,
      error: liveError,
      locations,
      default_pickup_code: store.postex_pickup_code || '',
      default_pickup_label: store.postex_pickup_label || '',
      default_courier_remarks: store.default_courier_remarks || '',
      instaworld_pickup_address: store.instaworld_pickup_address || '',
    });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// PUT /api/stores/:id/pickup-defaults - Quick-save default pickup location & default courier remarks from Booking Modal / Settings
router.put('/:id/pickup-defaults', (req, res) => {
  try {
    const store = db.prepare('SELECT * FROM stores WHERE id = ?').get(req.params.id);
    if (!store) return res.status(404).json({ success: false, error: 'Store not found' });

    const b = req.body || {};
    const nextCode = b.postex_pickup_code !== undefined ? String(b.postex_pickup_code || '').trim() : (store.postex_pickup_code || '');
    const nextLabel = b.postex_pickup_label !== undefined ? String(b.postex_pickup_label || '').trim() : (store.postex_pickup_label || '');
    const nextRemarks = b.default_courier_remarks !== undefined ? String(b.default_courier_remarks || '').trim() : (store.default_courier_remarks || '');
    const nextInstaPickup = b.instaworld_pickup_address !== undefined ? String(b.instaworld_pickup_address || '').trim() : (store.instaworld_pickup_address || '');

    db.prepare(`
      UPDATE stores
      SET postex_pickup_code = ?,
          postex_pickup_label = ?,
          default_courier_remarks = ?,
          instaworld_pickup_address = ?
      WHERE id = ?
    `).run(nextCode, nextLabel, nextRemarks, nextInstaPickup, store.id);

    res.json({
      success: true,
      postex_pickup_code: nextCode,
      postex_pickup_label: nextLabel,
      default_courier_remarks: nextRemarks,
      instaworld_pickup_address: nextInstaPickup,
    });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// GET /api/stores/:id/health - Live Shopify token, scopes, webhooks & theme audit (5s timeouts)
router.get('/:id/health', async (req, res) => {
  const store = db.prepare('SELECT * FROM stores WHERE id = ?').get(req.params.id);
  if (!store) return res.status(404).json({ success: false, error: 'Store not found' });

  const isPending = !store.access_token || store.access_token === 'PENDING';
  const { auditStoreMetafields, THEME_METAFIELD_DEFINITIONS } = require('../services/themeMetafieldsService');
  if (isPending) {
    return res.json({
      success: true,
      shopify: { connected: false, error: 'OAuth authorization not completed (PENDING)' },
      scopes: { granted: [], missing: REQUIRED_SCOPES, total_required: REQUIRED_SCOPES.length },
      webhooks: { items: [], active_expected: 0, total_expected: EXPECTED_WEBHOOK_TOPICS.length, missing_topics: EXPECTED_WEBHOOK_TOPICS, has_inventory_conflict: false },
      theme: { main_theme_name: null, main_theme_id: null, scope_missing: false },
      metafields: { ok: false, total: THEME_METAFIELD_DEFINITIONS.length, installed_count: 0, missing_count: THEME_METAFIELD_DEFINITIONS.length, pinned_count: 0 },
      couriers: {
        postex: !!store.postex_token,
        instaworld: !!(store.instaworld_key || store.instaworld_key_backup || store.instaworld_key_3),
        leopards: !!store.leopards_token,
        tcs: !!store.tcs_token,
        google_maps: !!store.google_maps_key,
        meta_ads: !!(store.meta_ad_account_id && store.meta_access_token),
        whatsapp: !!(store.wa_phone_number_id && store.wa_access_token),
      }
    });
  }

  const headers = { 'X-Shopify-Access-Token': store.access_token };
  const base = `https://${store.shop_domain}`;

  const safeJsonFetch = async (url) => {
    const t0 = Date.now();
    try {
      const r = await fetch(url, { headers, timeout: DIAGNOSTIC_TIMEOUT });
      const latency_ms = Date.now() - t0;
      const data = await r.json().catch(() => ({}));
      return { ok: r.ok, status: r.status, latency_ms, data };
    } catch (e) {
      return { ok: false, status: 0, latency_ms: Date.now() - t0, error: e.message };
    }
  };

  const [shopRes, scopesRes, webhooksRes, themesRes, metafieldsAudit] = await Promise.all([
    safeJsonFetch(`${base}/admin/api/${SHOPIFY_API_VERSION}/shop.json`),
    safeJsonFetch(`${base}/admin/oauth/access_scopes.json`),
    safeJsonFetch(`${base}/admin/api/${SHOPIFY_API_VERSION}/webhooks.json?limit=250`),
    safeJsonFetch(`${base}/admin/api/${SHOPIFY_API_VERSION}/themes.json`),
    auditStoreMetafields(store, { timeout: DIAGNOSTIC_TIMEOUT }),
  ]);

  const shop = shopRes.ok ? (shopRes.data?.shop || {}) : null;
  const grantedScopes = scopesRes.ok
    ? (scopesRes.data?.access_scopes || []).map(s => s.handle)
    : [];
  const missingScopes = scopesRes.ok
    ? REQUIRED_SCOPES.filter(reqScope => !grantedScopes.includes(reqScope))
    : [];

  const webhookItems = webhooksRes.ok
    ? (webhooksRes.data?.webhooks || []).map(w => ({
        id: w.id,
        topic: w.topic,
        address: w.address,
        api_version: w.api_version,
        created_at: w.created_at,
      }))
    : [];
  const activeTopics = new Set(webhookItems.map(w => w.topic));
  const missingTopics = EXPECTED_WEBHOOK_TOPICS.filter(t => !activeTopics.has(t));
  const inventoryConflictWebhooks = webhookItems.filter(w => w.topic === 'inventory_levels/update');

  let themeInfo = { main_theme_name: null, main_theme_id: null, theme_count: 0, scope_missing: false };
  if (themesRes.ok && Array.isArray(themesRes.data?.themes)) {
    const main = themesRes.data.themes.find(t => t.role === 'main') || themesRes.data.themes[0];
    themeInfo = {
      main_theme_name: main?.name || null,
      main_theme_id: main?.id || null,
      theme_count: themesRes.data.themes.length,
      scope_missing: false,
    };
  } else if (themesRes.status === 403 || missingScopes.includes('read_themes')) {
    themeInfo.scope_missing = true;
  }

  res.json({
    success: true,
    checked_at: new Date().toISOString(),
    shopify: shop ? {
      connected: true,
      latency_ms: shopRes.latency_ms,
      shop_name: shop.name,
      primary_domain: shop.domain,
      myshopify_domain: shop.myshopify_domain,
      currency: shop.currency,
      plan: shop.plan_display_name || shop.plan_name,
      timezone: shop.iana_timezone,
    } : {
      connected: false,
      status: shopRes.status,
      latency_ms: shopRes.latency_ms,
      error: shopRes.error || `HTTP ${shopRes.status} — Token invalid or expired`,
    },
    scopes: {
      ok: scopesRes.ok,
      granted: grantedScopes,
      missing: missingScopes,
      total_required: REQUIRED_SCOPES.length,
    },
    webhooks: {
      ok: webhooksRes.ok,
      items: webhookItems,
      active_expected: EXPECTED_WEBHOOK_TOPICS.length - missingTopics.length,
      total_expected: EXPECTED_WEBHOOK_TOPICS.length,
      missing_topics: missingTopics,
      has_inventory_conflict: inventoryConflictWebhooks.length > 0,
      inventory_conflict_ids: inventoryConflictWebhooks.map(w => w.id),
    },
    theme: themeInfo,
    metafields: {
      ok: Boolean(metafieldsAudit?.ok),
      total: metafieldsAudit?.total || THEME_METAFIELD_DEFINITIONS.length,
      installed_count: metafieldsAudit?.installed_count || 0,
      missing_count: metafieldsAudit?.missing_count ?? THEME_METAFIELD_DEFINITIONS.length,
      pinned_count: metafieldsAudit?.pinned_count || 0,
      error: metafieldsAudit?.error || null,
    },
    couriers: {
      postex: !!store.postex_token,
      instaworld: !!(store.instaworld_key || store.instaworld_key_backup || store.instaworld_key_3),
      leopards: !!store.leopards_token,
      tcs: !!store.tcs_token,
      google_maps: !!store.google_maps_key,
      meta_ads: !!(store.meta_ad_account_id && store.meta_access_token),
      whatsapp: !!(store.wa_phone_number_id && store.wa_access_token),
    }
  });
});

// GET /api/stores/:id/metafields - Live audit of all 23 master theme product metafield definitions
router.get('/:id/metafields', async (req, res) => {
  try {
    const store = db.prepare('SELECT id, store_name, shop_domain, access_token FROM stores WHERE id = ?').get(req.params.id);
    if (!store) return res.status(404).json({ success: false, error: 'Store not found' });

    const { auditStoreMetafields } = require('../services/themeMetafieldsService');
    const audit = await auditStoreMetafields(store);
    res.json({ success: true, store_id: store.id, shop_domain: store.shop_domain, ...audit });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/stores/:id/sync-metafields - Register all missing master theme metafields for THIS store only
router.post('/:id/sync-metafields', async (req, res) => {
  try {
    const store = db.prepare('SELECT id, store_name, shop_domain, access_token FROM stores WHERE id = ?').get(req.params.id);
    if (!store) return res.status(404).json({ success: false, error: 'Store not found' });

    const { syncStoreMetafields, auditStoreMetafields, isFrozenThemeStore } = require('../services/themeMetafieldsService');
    if (isFrozenThemeStore(store.shop_domain)) {
      return res.status(403).json({
        success: false,
        frozen: true,
        error: `Store ${store.shop_domain} is permanently FROZEN — theme & metafield pushes are strictly disabled.`
      });
    }

    const pin = req.body?.pin !== false;
    const result = await syncStoreMetafields(store, { pin });
    const postAudit = await auditStoreMetafields(store);
    res.json({ ...result, audit: postAudit });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// DELETE /api/stores/:id/webhooks/:webhookId - Remove a specific Shopify webhook (e.g. rogue inventory_levels/update)
router.delete('/:id/webhooks/:webhookId', async (req, res) => {
  if (req.user?.role !== 'admin') return res.status(403).json({ success: false, error: 'Admin access required' });
  try {
    const store = db.prepare('SELECT shop_domain, access_token FROM stores WHERE id = ?').get(req.params.id);
    if (!store || !store.access_token || store.access_token === 'PENDING') {
      return res.status(404).json({ success: false, error: 'Store not connected' });
    }
    const delRes = await fetch(`https://${store.shop_domain}/admin/api/${SHOPIFY_API_VERSION}/webhooks/${req.params.webhookId}.json`, {
      method: 'DELETE',
      headers: { 'X-Shopify-Access-Token': store.access_token },
      timeout: DIAGNOSTIC_TIMEOUT,
    });
    if (!delRes.ok) {
      return res.status(delRes.status).json({ success: false, error: `Shopify returned HTTP ${delRes.status}` });
    }
    res.json({ success: true, message: 'Webhook removed from Shopify' });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// POST /api/stores/:id/reauth - Generate fresh OAuth URL for existing store (upgrade scopes / renew token)
router.post('/:id/reauth', (req, res) => {
  if (req.user?.role !== 'admin') return res.status(403).json({ success: false, error: 'Admin access required' });
  try {
    const store = db.prepare('SELECT * FROM stores WHERE id = ?').get(req.params.id);
    if (!store) return res.status(404).json({ success: false, error: 'Store not found' });

    const clientId = (req.body?.client_id || store.shopify_client_id || '').trim();
    const clientSecret = (req.body?.client_secret || store.shopify_client_secret || '').trim();

    if (!clientId || !clientSecret) {
      return res.status(400).json({
        success: false,
        needs_credentials: true,
        error: 'Client ID and Client Secret are required to re-authorize OAuth for this store.'
      });
    }

    if (req.body?.client_id || req.body?.client_secret) {
      db.prepare('UPDATE stores SET shopify_client_id = ?, shopify_client_secret = ? WHERE id = ?')
        .run(clientId, clientSecret, store.id);
    }

    global._tempSecrets = global._tempSecrets || {};
    global._tempSecrets[store.shop_domain] = clientSecret;

    const railwayDomain = process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : null;
    const appUrl = railwayDomain || process.env.APP_URL || 'http://localhost:3001';
    const redirectUri = `${appUrl}/api/auth/callback`;
    const authUrl = `https://${store.shop_domain}/admin/oauth/authorize?client_id=${encodeURIComponent(clientId)}&scope=${TRACEPK_SCOPES}&redirect_uri=${encodeURIComponent(redirectUri)}`;

    res.json({ success: true, auth_url: authUrl, redirect_uri: redirectUri });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// PUT /api/stores/:id/freeze - Freeze or unfreeze a store to stop all background syncs & save Railway CPU/billing
router.put('/:id/freeze', (req, res) => {
  try {
    if (req.user?.role !== 'admin') {
      return res.status(403).json({ success: false, error: 'Admin access required' });
    }
    const store = db.prepare('SELECT id, store_name, shop_domain, COALESCE(is_frozen, 0) as is_frozen FROM stores WHERE id = ?').get(req.params.id);
    if (!store) return res.status(404).json({ success: false, error: 'Store not found' });

    const targetFrozen = req.body?.is_frozen !== undefined
      ? (req.body.is_frozen ? 1 : 0)
      : (Number(store.is_frozen) ? 0 : 1);

    // Permanently frozen legacy store cannot be unfrozen
    if (targetFrozen === 0 && String(store.shop_domain || '').toLowerCase() === '1i7tnb-bb.myshopify.com') {
      return res.status(403).json({ success: false, error: 'Legacy store 1i7tnb-bb.myshopify.com is permanently frozen.' });
    }

    const pktNow = new Date(Date.now() + 5 * 60 * 60 * 1000).toISOString().replace('T', ' ').slice(0, 19);
    if (targetFrozen === 1) {
      db.prepare(`
        UPDATE stores
        SET is_frozen = 1, frozen_at = ?, sync_abort = 1, sync_status = 'idle', sync_progress = 'Frozen (All Syncs Paused)'
        WHERE id = ?
      `).run(pktNow, store.id);
      if (global.syncProgress && global.syncProgress[store.id]) {
        global.syncProgress[store.id].abort = true;
      }
    } else {
      db.prepare(`
        UPDATE stores
        SET is_frozen = 0, frozen_at = '', sync_abort = 0, sync_progress = 'Ready'
        WHERE id = ?
      `).run(store.id);
    }

    res.json({
      success: true,
      id: store.id,
      is_frozen: targetFrozen,
      frozen_at: targetFrozen ? pktNow : '',
      message: targetFrozen
        ? `❄️ ${store.store_name || store.shop_domain} frozen — all background syncs & webhooks paused.`
        : `🔥 ${store.store_name || store.shop_domain} unfrozen — live syncs resumed.`,
    });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// POST /api/stores/:id/abort-sync - Abort stuck or running historical sync
router.post('/:id/abort-sync', (req, res) => {
  try {
    const storeId = req.params.id;
    db.prepare("UPDATE stores SET sync_abort = 1, sync_status = 'idle', sync_progress = 'Aborted by user' WHERE id = ?").run(storeId);
    if (global.syncProgress && global.syncProgress[storeId]) {
      global.syncProgress[storeId].abort = true;
    }
    res.json({ success: true, message: 'Sync aborted & reset to idle' });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// POST /api/stores/:id/test-courier - Live test PostEx or Instaworld API key (5s timeout)
router.post('/:id/test-courier', async (req, res) => {
  try {
    const store = db.prepare('SELECT * FROM stores WHERE id = ?').get(req.params.id);
    if (!store) return res.status(404).json({ success: false, error: 'Store not found' });
    if (isStoreFrozen(store)) {
      return res.status(423).json({
        success: false,
        frozen: true,
        message: '❄️ Store is frozen — connection testing is paused.',
      });
    }

    const body = req.body || {};
    const { courier, token } = body;
    const t0 = Date.now();

    if (courier === 'postex') {
      const apiToken = (token !== undefined ? token : store.postex_token || '').trim();
      if (!apiToken) return res.status(400).json({ success: false, error: 'PostEx token is empty' });

      const r = await fetch('https://api.postex.pk/services/integration/api/order/v1/get-merchant-address', {
        method: 'GET',
        headers: { token: apiToken },
        timeout: DIAGNOSTIC_TIMEOUT,
      });
      const latency_ms = Date.now() - t0;
      const data = await r.json().catch(() => ({}));
      const ok = r.ok && (data.statusCode === '200' || Array.isArray(data.dist));
      return res.json({
        success: ok,
        latency_ms,
        message: ok
          ? `PostEx API OK (${Array.isArray(data.dist) ? data.dist.length : 0} pickup address(es) found)`
          : (data.statusMessage || `PostEx rejected token (HTTP ${r.status})`),
      });
    }

    if (courier === 'instaworld') {
      const SLOT_DEFS = [
        { slot: 'primary', label: 'Primary Key', field: 'instaworld_key' },
        { slot: 'backup', label: 'Backup Key', field: 'instaworld_key_backup' },
        { slot: 'key3', label: 'Key 3', field: 'instaworld_key_3' },
      ];

      let rawEntries = [];
      const hasMultiFields =
        body.instaworld_key !== undefined ||
        body.instaworld_key_backup !== undefined ||
        body.instaworld_key_3 !== undefined;

      if (Array.isArray(body.tokens) && body.tokens.length > 0) {
        rawEntries = body.tokens.slice(0, 3).map((item, idx) => {
          const def = SLOT_DEFS[idx] || { slot: `key${idx + 1}`, label: `Key ${idx + 1}` };
          if (item && typeof item === 'object') {
            return {
              slot: item.slot || def.slot,
              label: item.label || def.label,
              key: String(item.key || item.token || item.api_key || '').trim(),
            };
          }
          return {
            slot: def.slot,
            label: def.label,
            key: String(item || '').trim(),
          };
        });
      } else if (hasMultiFields) {
        rawEntries = SLOT_DEFS.map(def => ({
          slot: def.slot,
          label: def.label,
          key: String(body[def.field] !== undefined ? body[def.field] : (store[def.field] || '')).trim(),
        }));
      } else if (token !== undefined) {
        const single = String(token || '').trim();
        if (single) {
          rawEntries = [{ slot: 'primary', label: 'Primary Key', key: single }];
        }
      } else {
        rawEntries = SLOT_DEFS.map(def => ({
          slot: def.slot,
          label: def.label,
          key: String(store[def.field] || '').trim(),
        }));
      }

      const seenKeys = new Map();
      const candidates = [];
      const duplicateNotes = [];
      for (const entry of rawEntries) {
        if (!entry.key) continue;
        if (seenKeys.has(entry.key)) {
          duplicateNotes.push(`${entry.label} matches ${seenKeys.get(entry.key)}`);
          continue;
        }
        seenKeys.set(entry.key, entry.label);
        candidates.push(entry);
      }

      if (candidates.length === 0) {
        return res.status(400).json({ success: false, error: 'Instaworld API key is empty' });
      }

      let trackUrl = 'https://one-be.instaworld.pk/logistics/v1/trackShipment';
      if (
        store.instaworld_track_url &&
        !store.instaworld_track_url.includes('app.instaworld.pk') &&
        !store.instaworld_track_url.includes('one.instaworld.pk/track')
      ) {
        trackUrl = String(store.instaworld_track_url).trim();
      }

      const hasExplicitProxy = Object.prototype.hasOwnProperty.call(body, 'proxy_url') && body.proxy_url !== undefined;
      const resolvedProxyUrl = hasExplicitProxy
        ? (String(body.proxy_url || '').trim() || null)
        : (String(store.gas_proxy_url || '').trim() || null);
      const proxyUsed = Boolean(resolvedProxyUrl);

      const maskKey = (k) => {
        const s = String(k || '').trim();
        if (s.length <= 8) return s ? `${s.slice(0, 2)}...${s.slice(-2)}` : '****';
        return `${s.slice(0, 4)}...${s.slice(-4)}`;
      };

      const { instaworldFetch } = require('../engines/instaworld_http');

      const probeKey = async (candidate) => {
        const keyT0 = Date.now();
        try {
          const r = await instaworldFetch(trackUrl, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Accept': 'application/json',
            },
            body: JSON.stringify({
              tracking_number: 'TRACE-PING-000',
              api_key: candidate.key,
            }),
            proxyUrl: resolvedProxyUrl,
            noDirectFallback: proxyUsed,
            timeout: DIAGNOSTIC_TIMEOUT,
            retries: 1,
          });
          const keyLatency = Date.now() - keyT0;
          const rawText = await r.text();
          let data = null;
          let isJson = false;
          try {
            data = rawText ? JSON.parse(rawText) : null;
            isJson = Boolean(data && typeof data === 'object');
          } catch (_) {}

          if (!isJson) {
            const snippet = String(rawText || '').replace(/\s+/g, ' ').trim().slice(0, 80);
            const isHtml = /<!doctype|<html|accounts\.google\.com/i.test(rawText || '');
            return {
              slot: candidate.slot,
              label: candidate.label,
              masked: maskKey(candidate.key),
              valid: false,
              status: r.status || 0,
              latency_ms: keyLatency,
              message: isHtml
                ? (proxyUsed ? 'GAS Proxy returned HTML (check Web App permissions / URL)' : `Received HTML instead of JSON (HTTP ${r.status})`)
                : `Non-JSON response (HTTP ${r.status})${snippet ? `: ${snippet}` : ''}`,
            };
          }

          const serialized = JSON.stringify(data);
          const isAuthErr =
            r.status === 401 ||
            r.status === 403 ||
            Boolean(data?.api_key) ||
            /key is incorrect|invalid api.?key|unauthorized|forbidden|authentication/i.test(rawText) ||
            /key is incorrect|invalid api.?key|unauthorized|forbidden|authentication/i.test(serialized);

          const hasValidProbeResponse =
            (r.ok && data?.success !== false && !data?.error && !data?.detail) ||
            ((r.status === 400 || r.status === 404 || r.ok) &&
              (Boolean(data?.tracking_number) || /tracking_number not found|not found|no record/i.test(rawText)));

          const valid = Boolean(isJson && !isAuthErr && hasValidProbeResponse);

          let keyMsg = 'Verified';
          if (!valid) {
            if (Array.isArray(data?.api_key) && data.api_key[0]) {
              keyMsg = String(data.api_key[0]);
            } else if (typeof data?.api_key === 'string') {
              keyMsg = data.api_key;
            } else if (data?.message || data?.detail || data?.error) {
              keyMsg = String(data.message || data.detail || data.error);
            } else if (r.status === 401 || r.status === 403) {
              keyMsg = `Unauthorized (HTTP ${r.status})`;
            } else {
              keyMsg = `HTTP ${r.status} error`;
            }
          }

          return {
            slot: candidate.slot,
            label: candidate.label,
            masked: maskKey(candidate.key),
            valid,
            status: r.status,
            latency_ms: keyLatency,
            message: keyMsg,
          };
        } catch (err) {
          return {
            slot: candidate.slot,
            label: candidate.label,
            masked: maskKey(candidate.key),
            valid: false,
            status: 0,
            latency_ms: Date.now() - keyT0,
            message: proxyUsed ? `GAS Proxy error: ${err.message}` : `Network error: ${err.message}`,
          };
        }
      };

      const results = await Promise.all(candidates.map(probeKey));
      const latency_ms = Date.now() - t0;
      const total_keys = results.length;
      const valid_count = results.filter(x => x.valid).length;
      const success = valid_count > 0 && valid_count === total_keys;
      const viaSuffix = proxyUsed ? ' (via GAS Proxy)' : ' (Direct)';
      const dupSuffix = duplicateNotes.length > 0 ? ` [${duplicateNotes.join('; ')}]` : '';

      let message;
      if (success) {
        message = `Instaworld API OK: ${valid_count}/${total_keys} key(s) verified${viaSuffix}${dupSuffix}`;
      } else {
        const failedParts = results
          .filter(x => !x.valid)
          .map(x => `${x.label} failed: ${x.message}`);
        message = `${valid_count}/${total_keys} key(s) verified — ${failedParts.join('; ')}${viaSuffix}`;
      }

      return res.json({
        success,
        latency_ms,
        valid_count,
        total_keys,
        proxy_used: proxyUsed,
        message,
        results,
      });
    }

    res.status(400).json({ success: false, error: 'Unsupported courier test type (use postex or instaworld)' });
  } catch (e) {
    res.json({ success: false, message: `Connection failed: ${e.message}` });
  }
});

// POST /api/stores/:id/deep-sync - Trigger historical sync
router.post('/:id/deep-sync', async (req, res) => {
  const { fetchShopifyOrders } = require('../engines/shopify');
  const store = db.prepare('SELECT * FROM stores WHERE id = ?').get(req.params.id);
  if (!store) return res.status(404).json({ error: 'Store not found' });
  if (isStoreFrozen(store)) {
    return res.status(423).json({ error: '❄️ Store is frozen. Unfreeze it in Connect Store to run syncs.' });
  }

  const { startDate, syncStatus = true, syncCosts = true } = req.body;

  // If a startDate is provided, temporarily override the store's sync_start_date
  const storeForSync = startDate
    ? { ...store, sync_start_date: startDate }
    : store;

  try {
    // Run sync in background (fire and forget)
    // Deep sync now handles both new orders and updates
    (async () => {
      await fetchShopifyOrders(storeForSync, null, { forceDeepSync: true });
      const { refreshShopifyUpdates } = require('../engines/shopify');
      await refreshShopifyUpdates(storeForSync, null, { forceDeepSync: true, syncStatus, syncCosts });
    })();

    res.json({ success: true, message: 'Historical deep sync started in background' });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// POST /api/stores/:id/sync-order - Sync a single order by number (e.g. #16374)
router.post('/:id/sync-order', async (req, res) => {
  const { syncOrderByNumber } = require('../engines/shopify');
  const store = db.prepare('SELECT * FROM stores WHERE id = ?').get(req.params.id);
  if (!store) return res.status(404).json({ error: 'Store not found' });
  if (isStoreFrozen(store)) {
    return res.status(423).json({ error: '❄️ Store is frozen. Unfreeze it in Connect Store to sync orders.' });
  }

  const { orderName } = req.body;
  if (!orderName) return res.status(400).json({ error: 'orderName required (e.g. #16374)' });

  try {
    const success = await syncOrderByNumber(store, orderName);
    if (success) {
      res.json({ success: true, message: `Order ${orderName} synced successfully` });
    } else {
      res.status(404).json({ error: `Order ${orderName} not found or failed to sync` });
    }
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// POST /api/stores/:id/register-webhooks - Set up real-time sync
router.post('/:id/register-webhooks', async (req, res) => {
  if (req.user?.role !== 'admin') return res.status(403).json({ success: false, error: 'Admin access required' });
  const { registerShopifyWebhooks } = require('../engines/shopify');
  const store = db.prepare('SELECT * FROM stores WHERE id = ?').get(req.params.id);
  if (!store) return res.status(404).json({ error: 'Store not found' });
  if (isStoreFrozen(store)) {
    return res.status(423).json({ success: false, frozen: true, error: '❄️ Store is frozen — webhook registration is paused.' });
  }
  
  const { appUrl } = req.body;
  if (!appUrl) return res.status(400).json({ error: 'appUrl required' });

  try {
    const success = await registerShopifyWebhooks(store, appUrl);
    if (success) {
      res.json({ success: true, message: 'Webhooks registered successfully' });
    } else {
      res.status(500).json({ error: 'Failed to register one or more webhooks' });
    }
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// DELETE /api/stores/:id - Disconnect a store (deletes all its data)
router.delete('/:id', (req, res) => {
  if (req.user?.role !== 'admin') return res.status(403).json({ success: false, error: 'Admin access required' });
  db.prepare('DELETE FROM stores WHERE id = ?').run(req.params.id);
  res.json({ success: true });
});

// GET /api/stores/:id/stats - Dashboard KPIs
router.get('/:id/stats', (req, res) => {
  const storeId = req.params.id;

  const total = db.prepare('SELECT COUNT(*) as count FROM orders WHERE store_id=?').get(storeId);
  const delivered = db.prepare("SELECT COUNT(*) as count FROM orders WHERE store_id=? AND LOWER(delivery_status)='delivered'").get(storeId);
  const returned = db.prepare("SELECT COUNT(*) as count FROM orders WHERE store_id=? AND LOWER(delivery_status) IN ('return received','returned')").get(storeId);
  
  const pending = db.prepare(`
    SELECT COUNT(*) as count FROM orders WHERE store_id=? 
    AND tracking_number IS NOT NULL AND tracking_number != '' AND tracking_number != '—'
    AND LOWER(delivery_status) NOT IN ('delivered','return received','returned','cancelled','void','voided')
  `).get(storeId);
  
  const unbooked = db.prepare(`
    SELECT COUNT(*) as count FROM orders WHERE store_id=? 
    AND (tracking_number IS NULL OR tracking_number = '' OR tracking_number = '—')
    AND LOWER(delivery_status) NOT IN ('delivered','return received','returned','cancelled','void','voided')
  `).get(storeId);
  
  const revenue = db.prepare("SELECT SUM(price) as total FROM orders WHERE store_id=? AND payment_status='Paid'").get(storeId);
  const stuck = db.prepare(`
    SELECT COUNT(*) as count FROM orders WHERE store_id=?
    AND tracking_number IS NOT NULL AND tracking_number != '' AND tracking_number != '—'
    AND LOWER(delivery_status) NOT IN ('delivered','return received','paid','pending','cancelled','returned','void','voided')
    AND datetime(COALESCE(status_date, order_date)) < datetime('now', '-72 hours')
    AND tracking_number NOT IN (SELECT tracking_number FROM blacklist WHERE store_id = ?)
  `).get(storeId, storeId);

  const totalCount = total.count || 0;
  const deliveredCount = delivered.count || 0;
  const returnedCount = returned.count || 0;

  res.json({
    total_orders: totalCount,
    delivered: deliveredCount,
    returned: returnedCount,
    pending: pending.count || 0,
    unbooked: unbooked.count || 0,
    stuck: stuck.count || 0,
    delivery_rate: totalCount > 0 ? ((deliveredCount / totalCount) * 100).toFixed(1) : 0,
    rto_rate: totalCount > 0 ? ((returnedCount / totalCount) * 100).toFixed(1) : 0,
    revenue: (revenue.total || 0).toFixed(0)
  });
});

// Bounded 20s TTL cache for Operations Cockpit Dashboard (zero RAM growth, bypassed on ?refresh=1)
const OPS_DASHBOARD_CACHE = new Map();
const OPS_DASHBOARD_TTL_MS = 20 * 1000;
const OPS_DASHBOARD_MAX_ENTRIES = 20;

const { CONFIRM_SQL } = require('../services/orderFilterBuilder');

// Shared Day-Wise Inbound & CS Confirmation Performance aggregator (100% 1-to-1 SQL parity with orderFilterBuilder.js)
function getDayWiseConfirmationPerformance(storeId, startDate, endDate, maxDays = 65) {
  const safeLimit = Math.max(1, Math.min(95, Number(maxDays) || 65));
  const emptyTotals = {
    total_orders: 0,
    inbound_total: 0,
    inbound_email: 0,
    inbound_wa: 0,
    cs_confirmed: 0,
    manual_confirmed: 0,
    total_confirmed: 0,
    pending: 0,
    cancelled: 0,
    confirm_rate: 0,
    inbound_rate: 0,
  };
  try {
    const N = CONFIRM_SQL.NOT_PENDING_OR_CANCELLED;
    const rows = db.prepare(`
      WITH cs_conf AS (
        SELECT DISTINCT order_id FROM cs_call_logs WHERE store_id = ? AND outcome = 'confirmed'
      )
      SELECT
        date(COALESCE(NULLIF(o.order_date,''), o.created_timestamp)) AS day,
        COUNT(*) AS total_orders,
        SUM(CASE WHEN ${N}
                  AND LOWER(COALESCE(o.confirm_source, '')) = 'inbound_email'
            THEN 1 ELSE 0 END) AS inbound_email,
        SUM(CASE WHEN ${N}
                  AND LOWER(COALESCE(o.confirm_source, '')) IN ('inbound_wa', 'thankyou_inbound')
            THEN 1 ELSE 0 END) AS inbound_wa,
        SUM(CASE WHEN ${N}
                  AND LOWER(COALESCE(o.confirm_source, '')) NOT IN ('inbound_email', 'inbound_wa', 'thankyou_inbound')
                  AND (LOWER(COALESCE(o.confirm_source, '')) = 'cs_call' OR o.id IN (SELECT order_id FROM cs_conf))
            THEN 1 ELSE 0 END) AS cs_confirmed,
        SUM(CASE WHEN ${N}
                  AND LOWER(COALESCE(o.confirm_source, '')) NOT IN ('inbound_email', 'inbound_wa', 'thankyou_inbound', 'cs_call')
                  AND o.id NOT IN (SELECT order_id FROM cs_conf)
            THEN 1 ELSE 0 END) AS manual_confirmed,
        SUM(CASE WHEN LOWER(COALESCE(NULLIF(TRIM(o.delivery_status), ''), 'pending')) = 'pending'
            THEN 1 ELSE 0 END) AS pending,
        SUM(CASE WHEN LOWER(COALESCE(o.delivery_status, '')) IN ('cancelled', 'void', 'voided')
            THEN 1 ELSE 0 END) AS cancelled
      FROM orders o
      WHERE o.store_id = ?
        AND date(COALESCE(NULLIF(o.order_date,''), o.created_timestamp)) >= ?
        AND date(COALESCE(NULLIF(o.order_date,''), o.created_timestamp)) <= ?
      GROUP BY day
      ORDER BY day DESC
      LIMIT ?
    `).all(storeId, storeId, startDate, endDate, safeLimit);

    const totals = { ...emptyTotals };
    const days = rows
      .filter(r => r && r.day)
      .map(r => {
        const totalOrders = Number(r.total_orders) || 0;
        const inboundEmail = Number(r.inbound_email) || 0;
        const inboundWa = Number(r.inbound_wa) || 0;
        const inboundTotal = inboundEmail + inboundWa;
        const csConfirmed = Number(r.cs_confirmed) || 0;
        const manualConfirmed = Number(r.manual_confirmed) || 0;
        const totalConfirmed = inboundTotal + csConfirmed + manualConfirmed;
        const pending = Number(r.pending) || 0;
        const cancelled = Number(r.cancelled) || 0;

        totals.total_orders += totalOrders;
        totals.inbound_email += inboundEmail;
        totals.inbound_wa += inboundWa;
        totals.inbound_total += inboundTotal;
        totals.cs_confirmed += csConfirmed;
        totals.manual_confirmed += manualConfirmed;
        totals.total_confirmed += totalConfirmed;
        totals.pending += pending;
        totals.cancelled += cancelled;

        return {
          date: r.day,
          total_orders: totalOrders,
          inbound_total: inboundTotal,
          inbound_email: inboundEmail,
          inbound_wa: inboundWa,
          cs_confirmed: csConfirmed,
          manual_confirmed: manualConfirmed,
          total_confirmed: totalConfirmed,
          pending,
          cancelled,
          confirm_rate: totalOrders > 0 ? Number(((totalConfirmed / totalOrders) * 100).toFixed(1)) : 0,
          inbound_rate: totalOrders > 0 ? Number(((inboundTotal / totalOrders) * 100).toFixed(1)) : 0,
        };
      });

    totals.confirm_rate = totals.total_orders > 0
      ? Number(((totals.total_confirmed / totals.total_orders) * 100).toFixed(1))
      : 0;
    totals.inbound_rate = totals.total_orders > 0
      ? Number(((totals.inbound_total / totals.total_orders) * 100).toFixed(1))
      : 0;

    return { windowStart: startDate, windowEnd: endDate, days, totals };
  } catch (err) {
    console.warn('[ConfirmationDaily] Query warning:', err.message);
    return { windowStart: startDate, windowEnd: endDate, days: [], totals: emptyTotals };
  }
}

// GET /api/stores/:id/confirmation-performance?start_date=YYYY-MM-DD&end_date=YYYY-MM-DD — Day-Wise Inbound & CS Confirmation Performance
router.get('/:id/confirmation-performance', (req, res) => {
  const storeId = Number(req.params.id) || 1;
  const pktDateShift = (daysAgo = 0) =>
    new Date(Date.now() + 5 * 60 * 60 * 1000 - daysAgo * 86400000).toISOString().slice(0, 10);
  const d0 = pktDateShift(0);
  const isoRe = /^\d{4}-\d{2}-\d{2}$/;
  let startDate = isoRe.test(String(req.query.start_date || '')) ? String(req.query.start_date) : pktDateShift(30);
  let endDate = isoRe.test(String(req.query.end_date || '')) ? String(req.query.end_date) : d0;
  if (startDate > endDate) {
    const tmp = startDate;
    startDate = endDate;
    endDate = tmp;
  }
  const data = getDayWiseConfirmationPerformance(storeId, startDate, endDate, 90);
  res.json({ success: true, ...data });
});

// GET /api/stores/:id/ops-dashboard?range=30d|7d|today|all — Pure Operations & Performance Command Cockpit (zero PNL)
router.get('/:id/ops-dashboard', (req, res) => {
  const storeId = Number(req.params.id) || 1;
  const range = String(req.query.range || '30d').toLowerCase();
  const bypassCache = req.query.refresh === '1' || req.query.refresh === 'true';

  // Exact PKT (UTC+5) date helper so Dashboard & Command Center share 100% identical start/end boundaries
  const pktDateShift = (daysAgo = 0) =>
    new Date(Date.now() + 5 * 60 * 60 * 1000 - daysAgo * 86400000).toISOString().slice(0, 10);

  const d0 = pktDateShift(0);
  const cacheKey = `${storeId}:${range}:${d0}`;
  if (!bypassCache) {
    const cached = OPS_DASHBOARD_CACHE.get(cacheKey);
    if (cached && (Date.now() - cached.ts) < OPS_DASHBOARD_TTL_MS) {
      return res.json(cached.data);
    }
  }

  const d1 = pktDateShift(1);
  const d2 = pktDateShift(2);
  const d3 = pktDateShift(3);
  const d4 = pktDateShift(4);
  const d5 = pktDateShift(5);

  let rangeStart = '';
  let rangeEnd = '';
  if (range === 'today') {
    rangeStart = d0;
    rangeEnd = d0;
  } else if (range === '7d') {
    rangeStart = pktDateShift(7);
    rangeEnd = d0;
  } else if (range === '30d') {
    rangeStart = pktDateShift(30);
    rangeEnd = d0;
  }

  const isAllRange = (rangeStart && rangeEnd) ? 0 : 1;
  const perfDateSql = (rangeStart && rangeEnd)
    ? "AND date(COALESCE(NULLIF(o.order_date,''), o.created_timestamp)) >= ? AND date(COALESCE(NULLIF(o.order_date,''), o.created_timestamp)) <= ?"
    : '';
  const perfDateParams = (rangeStart && rangeEnd) ? [rangeStart, rangeEnd] : [];

  try {
    // 1. SINGLE-PASS Orders Aggregation: Alerts + Today Pulse + Performance Funnel + Watchdog Fraud
    // Zero correlated subqueries: every IN/NOT IN subquery is evaluated ONCE per request (O(1) lookup per order)
    const hasReturnsLog = Boolean(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='returns_log'").get());
    const retTodayCte = hasReturnsLog
      ? 'ret_today AS (SELECT order_id FROM returns_log WHERE store_id = ? AND created_at >= ? AND substr(created_at, 1, 10) = ?)'
      : 'ret_today AS (SELECT -1 AS order_id WHERE 1 = 0)';
    const retTodayParams = hasReturnsLog ? [storeId, d0, d0] : [];

    const core = db.prepare(`
      WITH
        bl AS (SELECT tracking_number FROM blacklist WHERE store_id = ?),
        wf AS (SELECT tracking_number FROM watchdog_results WHERE store_id = ? AND verdict LIKE '%FAKE%'),
        ${retTodayCte}
      SELECT
        -- Missing Parcels (100% parity with PNL Reports: Returned by courier, NOT physically Return Received / Restocked)
        SUM(CASE WHEN LOWER(COALESCE(o.delivery_status, '')) = 'returned'
            THEN 1 ELSE 0 END) AS missing_parcels,
        SUM(CASE WHEN LOWER(COALESCE(o.delivery_status, '')) = 'returned'
                  AND (julianday('now') - julianday(datetime(COALESCE(NULLIF(o.status_date,''), o.order_date)))) >= 7
            THEN 1 ELSE 0 END) AS missing_parcels_7d,
        ROUND(SUM(CASE WHEN LOWER(COALESCE(o.delivery_status, '')) = 'returned'
            THEN COALESCE(o.cost, 0) ELSE 0 END), 0) AS missing_parcels_cost,

        -- Dispatch / Tracking Gaps (100% parity with [UNBOOKED] & [UNFULFILLED TRACKED])
        SUM(CASE WHEN (o.tracking_number IS NULL OR TRIM(o.tracking_number) IN ('', '—'))
                  AND LOWER(COALESCE(o.delivery_status, 'pending')) NOT IN ('delivered','return received','returned','cancelled','void','voided')
            THEN 1 ELSE 0 END) AS unbooked_no_tracking,
        SUM(CASE WHEN o.tracking_number IS NOT NULL AND TRIM(o.tracking_number) NOT IN ('', '—')
                  AND LOWER(COALESCE(o.delivery_status, '')) != 'cancelled'
                  AND LOWER(COALESCE(o.fulfillment_status, 'unfulfilled')) IN ('', 'unfulfilled', 'partial')
            THEN 1 ELSE 0 END) AS unfulfilled_tracked,

        -- Stuck Parcel (>48h in transit — 100% parity with [STUCK PIPELINE])
        SUM(CASE WHEN o.tracking_number IS NOT NULL AND TRIM(o.tracking_number) NOT IN ('', '—')
                  AND LOWER(COALESCE(o.delivery_status, '')) NOT IN ('delivered','return received','paid','pending','cancelled','returned','void','voided')
                  AND datetime(COALESCE(o.status_date, o.order_date)) < datetime('now', '-48 hours')
                  AND o.tracking_number NOT IN (SELECT tracking_number FROM bl)
            THEN 1 ELSE 0 END) AS stuck_parcels,

        -- Watchdog Fake-Attempt Fraud (100% parity with [WATCHDOG FRAUD])
        SUM(CASE WHEN o.tracking_number IS NOT NULL
                  AND o.tracking_number IN (SELECT tracking_number FROM wf)
                  AND LOWER(COALESCE(o.delivery_status, '')) NOT IN ('delivered', 'returned', 'return received', 'cancelled')
            THEN 1 ELSE 0 END) AS watchdog_fraud,

        -- Replacement Orders (100% parity with [REPLACEMENT ONLY] & [OVERDUE REPLACEMENT])
        SUM(CASE WHEN LOWER(COALESCE(o.tags, '')) LIKE '%replacement%'
                  AND LOWER(COALESCE(o.tags, '')) NOT LIKE '%replacement-cleared%'
                  AND LOWER(COALESCE(o.tags, '')) NOT LIKE '%replacement_cleared%'
                  AND LOWER(COALESCE(o.delivery_status, '')) != 'cancelled'
            THEN 1 ELSE 0 END) AS open_replacements,
        SUM(CASE WHEN LOWER(COALESCE(o.tags, '')) LIKE '%replacement%'
                  AND LOWER(COALESCE(o.tags, '')) NOT LIKE '%replacement-cleared%'
                  AND LOWER(COALESCE(o.tags, '')) NOT LIKE '%replacement_cleared%'
                  AND LOWER(COALESCE(o.delivery_status, '')) != 'cancelled'
                  AND (julianday('now') - julianday(substr(COALESCE(NULLIF(o.order_date,''), o.created_timestamp), 1, 10))) >= 7
            THEN 1 ELSE 0 END) AS overdue_replacements,

        -- Payment Delays (0.9 PKR variance tolerance — 100% parity with [UNPAID DELIVERED], [OVERDUE PAYOUT], [ADVANCE VERIFY], [AUDIT: MISSING CHARGES])
        SUM(CASE WHEN LOWER(COALESCE(o.delivery_status, '')) LIKE '%delivered%'
                  AND ABS(COALESCE(o.price, 0) - COALESCE(o.paid_amount, 0)) > 0.9
                  AND (o.payment_status IS NULL OR o.payment_status NOT IN ('Payment Posted', 'Refunded', 'Returned'))
            THEN 1 ELSE 0 END) AS unpaid_delivered_count,
        ROUND(SUM(CASE WHEN LOWER(COALESCE(o.delivery_status, '')) LIKE '%delivered%'
                  AND (COALESCE(o.price, 0) - COALESCE(o.paid_amount, 0)) > 0.9
                  AND (o.payment_status IS NULL OR o.payment_status NOT IN ('Payment Posted', 'Refunded', 'Returned'))
            THEN (COALESCE(o.price, 0) - COALESCE(o.paid_amount, 0)) ELSE 0 END), 0) AS unpaid_delivered_amount,
        SUM(CASE WHEN LOWER(COALESCE(o.delivery_status, '')) LIKE '%delivered%'
                  AND ABS(COALESCE(o.price, 0) - COALESCE(o.paid_amount, 0)) > 0.9
                  AND (o.payment_status IS NULL OR o.payment_status NOT IN ('Payment Posted', 'Refunded', 'Returned'))
                  AND (julianday('now') - julianday(datetime(COALESCE(o.status_date, o.order_date)))) > 10
            THEN 1 ELSE 0 END) AS overdue_payout_10d,
        SUM(CASE WHEN o.booked_cod_amount IS NOT NULL
                  AND ABS(COALESCE(o.price, 0) - COALESCE(o.booked_cod_amount, 0)) > 0.9
                  AND ABS(COALESCE(o.price, 0) - COALESCE(o.paid_amount, 0)) > 0.9
                  AND LOWER(COALESCE(o.delivery_status, '')) NOT IN ('cancelled', 'returned', 'return received')
            THEN 1 ELSE 0 END) AS advance_verify_pending,
        SUM(CASE WHEN (o.courier_fee IS NULL OR o.courier_fee < 1)
                  AND LOWER(COALESCE(o.delivery_status, '')) NOT IN ('pending', 'cancelled')
                  AND o.tracking_number IS NOT NULL AND TRIM(o.tracking_number) NOT IN ('', '—')
            THEN 1 ELSE 0 END) AS missing_courier_charges,

        -- Order Cost & Dispatch Readiness (100% parity with [MISSING COST] & [READY TO BOOK])
        SUM(CASE WHEN LOWER(COALESCE(o.delivery_status, '')) NOT IN ('cancelled', 'returned', 'return received', 'rto')
                  AND (o.cost IS NULL OR o.cost <= 0) AND COALESCE(o.items_count, 0) > 0
            THEN 1 ELSE 0 END) AS zero_cost_orders,
        SUM(CASE WHEN (LOWER(COALESCE(o.delivery_status, '')) = 'confirmed'
                  OR (LOWER(COALESCE(o.tags, '')) LIKE '%ready to book%' AND LOWER(COALESCE(o.delivery_status, 'pending')) IN ('pending', '')))
                  AND (o.tracking_number IS NULL OR TRIM(o.tracking_number) IN ('', '—'))
            THEN 1 ELSE 0 END) AS ready_to_book,

        -- Pending Backlog Aging Buckets (EXACT PKT date partitions matching Command Center [UNBOOKED] + Custom Range)
        SUM(CASE WHEN (o.tracking_number IS NULL OR TRIM(o.tracking_number) IN ('', '—'))
                  AND LOWER(COALESCE(o.delivery_status, 'pending')) NOT IN ('delivered','return received','returned','cancelled','void','voided')
                  AND date(COALESCE(NULLIF(o.order_date,''), o.created_timestamp)) >= ?
            THEN 1 ELSE 0 END) AS age_d0,
        SUM(CASE WHEN (o.tracking_number IS NULL OR TRIM(o.tracking_number) IN ('', '—'))
                  AND LOWER(COALESCE(o.delivery_status, 'pending')) NOT IN ('delivered','return received','returned','cancelled','void','voided')
                  AND date(COALESCE(NULLIF(o.order_date,''), o.created_timestamp)) = ?
            THEN 1 ELSE 0 END) AS age_d1,
        SUM(CASE WHEN (o.tracking_number IS NULL OR TRIM(o.tracking_number) IN ('', '—'))
                  AND LOWER(COALESCE(o.delivery_status, 'pending')) NOT IN ('delivered','return received','returned','cancelled','void','voided')
                  AND date(COALESCE(NULLIF(o.order_date,''), o.created_timestamp)) = ?
            THEN 1 ELSE 0 END) AS age_d2,
        SUM(CASE WHEN (o.tracking_number IS NULL OR TRIM(o.tracking_number) IN ('', '—'))
                  AND LOWER(COALESCE(o.delivery_status, 'pending')) NOT IN ('delivered','return received','returned','cancelled','void','voided')
                  AND date(COALESCE(NULLIF(o.order_date,''), o.created_timestamp)) >= ?
                  AND date(COALESCE(NULLIF(o.order_date,''), o.created_timestamp)) <= ?
            THEN 1 ELSE 0 END) AS age_d3_4,
        SUM(CASE WHEN (o.tracking_number IS NULL OR TRIM(o.tracking_number) IN ('', '—'))
                  AND LOWER(COALESCE(o.delivery_status, 'pending')) NOT IN ('delivered','return received','returned','cancelled','void','voided')
                  AND date(COALESCE(NULLIF(o.order_date,''), o.created_timestamp)) <= ?
            THEN 1 ELSE 0 END) AS age_d5_plus,

        -- Today's Live Operational Pulse (PKT — 100% parity with [* TODAY] modes in orderFilterBuilder.js)
        SUM(CASE WHEN date(COALESCE(NULLIF(o.order_date,''), o.created_timestamp)) = ? THEN 1 ELSE 0 END) AS pulse_new_orders,
        SUM(CASE WHEN (LOWER(COALESCE(o.delivery_status,'')) = 'confirmed'
                  OR (LOWER(COALESCE(o.tags,'')) LIKE '%ready to book%' AND LOWER(COALESCE(o.delivery_status,'pending')) IN ('pending','')))
                  AND substr(COALESCE(NULLIF(o.status_date,''), NULLIF(o.order_date,''), o.created_timestamp), 1, 10) = ?
            THEN 1 ELSE 0 END) AS pulse_confirmed,
        SUM(CASE WHEN LOWER(COALESCE(o.delivery_status,'')) = 'booked'
                  AND substr(COALESCE(NULLIF(o.status_date,''), NULLIF(o.order_date,''), o.created_timestamp), 1, 10) = ?
            THEN 1 ELSE 0 END) AS pulse_booked,
        SUM(CASE WHEN LOWER(COALESCE(o.delivery_status,'')) = 'delivered'
                  AND substr(COALESCE(NULLIF(o.status_date,''), NULLIF(o.order_date,''), o.created_timestamp), 1, 10) = ?
            THEN 1 ELSE 0 END) AS pulse_delivered,
        SUM(CASE WHEN (LOWER(COALESCE(o.delivery_status,'')) = 'return received'
                  AND substr(COALESCE(NULLIF(o.status_date,''), NULLIF(o.order_date,''), o.created_timestamp), 1, 10) = ?)
                  OR o.id IN (SELECT order_id FROM ret_today)
            THEN 1 ELSE 0 END) AS pulse_restocked,
        SUM(CASE WHEN LOWER(COALESCE(o.delivery_status,'')) IN ('cancelled','void','voided')
                  AND substr(COALESCE(NULLIF(o.status_date,''), NULLIF(o.order_date,''), o.created_timestamp), 1, 10) = ?
            THEN 1 ELSE 0 END) AS pulse_cancelled,

        -- Range-Filtered Fulfillment Performance Funnel (computed in the exact same single scan!)
        SUM(CASE WHEN (? = 1 OR (date(COALESCE(NULLIF(o.order_date,''), o.created_timestamp)) >= ? AND date(COALESCE(NULLIF(o.order_date,''), o.created_timestamp)) <= ?))
            THEN 1 ELSE 0 END) AS perf_total_orders,
        SUM(CASE WHEN (? = 1 OR (date(COALESCE(NULLIF(o.order_date,''), o.created_timestamp)) >= ? AND date(COALESCE(NULLIF(o.order_date,''), o.created_timestamp)) <= ?))
                  AND LOWER(COALESCE(NULLIF(TRIM(o.delivery_status), ''), 'pending')) = 'pending'
            THEN 1 ELSE 0 END) AS perf_pending,
        SUM(CASE WHEN (? = 1 OR (date(COALESCE(NULLIF(o.order_date,''), o.created_timestamp)) >= ? AND date(COALESCE(NULLIF(o.order_date,''), o.created_timestamp)) <= ?))
                  AND LOWER(COALESCE(o.delivery_status, '')) = 'booked'
            THEN 1 ELSE 0 END) AS perf_booked,
        SUM(CASE WHEN (? = 1 OR (date(COALESCE(NULLIF(o.order_date,''), o.created_timestamp)) >= ? AND date(COALESCE(NULLIF(o.order_date,''), o.created_timestamp)) <= ?))
                  AND LOWER(COALESCE(o.delivery_status, '')) IN ('shipped', 'out for delivery', 'in transit', 'attempted', 'shipper advice', 'return initiated', 'return in transit', 'reattempt requested', 'undelivered', 'dispatched', 'refused', 'delivery under review', 'failed', 'rto')
            THEN 1 ELSE 0 END) AS perf_in_transit,
        SUM(CASE WHEN (? = 1 OR (date(COALESCE(NULLIF(o.order_date,''), o.created_timestamp)) >= ? AND date(COALESCE(NULLIF(o.order_date,''), o.created_timestamp)) <= ?))
                  AND LOWER(COALESCE(o.delivery_status, '')) = 'delivered'
            THEN 1 ELSE 0 END) AS perf_delivered,
        SUM(CASE WHEN (? = 1 OR (date(COALESCE(NULLIF(o.order_date,''), o.created_timestamp)) >= ? AND date(COALESCE(NULLIF(o.order_date,''), o.created_timestamp)) <= ?))
                  AND LOWER(COALESCE(o.delivery_status, '')) IN ('returned', 'return received')
            THEN 1 ELSE 0 END) AS perf_returned,
        SUM(CASE WHEN (? = 1 OR (date(COALESCE(NULLIF(o.order_date,''), o.created_timestamp)) >= ? AND date(COALESCE(NULLIF(o.order_date,''), o.created_timestamp)) <= ?))
                  AND LOWER(COALESCE(o.delivery_status, '')) IN ('cancelled', 'void', 'voided')
            THEN 1 ELSE 0 END) AS perf_cancelled
      FROM orders o
      WHERE o.store_id = ?
    `).get(
      storeId, storeId, ...retTodayParams,
      d0, d1, d2, d4, d3, d5,
      d0, d0, d0, d0, d0, d0,
      isAllRange, rangeStart, rangeEnd,
      isAllRange, rangeStart, rangeEnd,
      isAllRange, rangeStart, rangeEnd,
      isAllRange, rangeStart, rangeEnd,
      isAllRange, rangeStart, rangeEnd,
      isAllRange, rangeStart, rangeEnd,
      isAllRange, rangeStart, rangeEnd,
      storeId
    ) || {};

    // Exact Shipper Advice parity with /api/shipper-advice?month=all
    let shipperAdviceSummary = { advice_required: 0, refused_verification: 0 };
    try {
      const shipperAdviceRouter = require('./shipper-advice');
      if (typeof shipperAdviceRouter.getShipperAdviceSummaryCounts === 'function') {
        shipperAdviceSummary = shipperAdviceRouter.getShipperAdviceSummaryCounts(storeId);
      }
    } catch (_) {}

    const deliveredN = Number(core.perf_delivered) || 0;
    const returnedN = Number(core.perf_returned) || 0;
    const concludedN = deliveredN + returnedN;
    const totalN = Number(core.perf_total_orders) || 0;
    const dispatchedN = totalN - (Number(core.perf_pending) || 0) - (Number(core.perf_cancelled) || 0);

    // 2. Courier Performance Breakdown (Range-filtered — non-correlated blacklist CTE!)
    const couriers = db.prepare(`
      WITH bl AS (SELECT tracking_number FROM blacklist WHERE store_id = ?)
      SELECT
        COALESCE(NULLIF(TRIM(o.courier), ''), 'Unassigned') AS courier,
        COUNT(*) AS total,
        SUM(CASE WHEN LOWER(COALESCE(o.delivery_status, '')) = 'delivered' THEN 1 ELSE 0 END) AS delivered,
        SUM(CASE WHEN LOWER(COALESCE(o.delivery_status, '')) IN ('returned', 'return received') THEN 1 ELSE 0 END) AS returned,
        SUM(CASE WHEN LOWER(COALESCE(o.delivery_status, '')) = 'returned' THEN 1 ELSE 0 END) AS missing_parcels,
        SUM(CASE WHEN LOWER(COALESCE(o.delivery_status, '')) NOT IN ('delivered','returned','return received','cancelled','void','voided') THEN 1 ELSE 0 END) AS in_transit,
        SUM(CASE WHEN LOWER(COALESCE(o.delivery_status, '')) NOT IN ('delivered','return received','paid','pending','cancelled','returned','void','voided')
                  AND datetime(COALESCE(o.status_date, o.order_date)) < datetime('now', '-48 hours')
                  AND o.tracking_number NOT IN (SELECT tracking_number FROM bl)
            THEN 1 ELSE 0 END) AS stuck,
        SUM(CASE WHEN LOWER(COALESCE(o.delivery_status, '')) LIKE '%delivered%'
                  AND ABS(COALESCE(o.price, 0) - COALESCE(o.paid_amount, 0)) > 0.9
                  AND (o.payment_status IS NULL OR o.payment_status NOT IN ('Payment Posted', 'Refunded', 'Returned'))
            THEN 1 ELSE 0 END) AS unpaid_delivered
      FROM orders o
      WHERE o.store_id = ?
        AND o.tracking_number IS NOT NULL AND TRIM(o.tracking_number) NOT IN ('', '—')
        AND LOWER(COALESCE(o.delivery_status, '')) NOT IN ('cancelled', 'void', 'voided')
        ${perfDateSql}
      GROUP BY COALESCE(NULLIF(TRIM(o.courier), ''), 'Unassigned')
      ORDER BY total DESC
      LIMIT 10
    `).all(storeId, storeId, ...perfDateParams).map(c => {
      const done = (Number(c.delivered) || 0) + (Number(c.returned) || 0);
      return {
        courier: c.courier,
        total: Number(c.total) || 0,
        delivered: Number(c.delivered) || 0,
        returned: Number(c.returned) || 0,
        missing_parcels: Number(c.missing_parcels) || 0,
        in_transit: Number(c.in_transit) || 0,
        stuck: Number(c.stuck) || 0,
        unpaid_delivered: Number(c.unpaid_delivered) || 0,
        delivery_rate: done > 0 ? Number(((c.delivered / done) * 100).toFixed(1)) : 0,
        rto_rate: done > 0 ? Number(((c.returned / done) * 100).toFixed(1)) : 0,
      };
    });

    const todayPulse = {
      date: d0,
      new_orders: Number(core.pulse_new_orders) || 0,
      confirmed: Number(core.pulse_confirmed) || 0,
      booked: Number(core.pulse_booked) || 0,
      delivered: Number(core.pulse_delivered) || 0,
      restocked: Number(core.pulse_restocked) || 0,
      cancelled: Number(core.pulse_cancelled) || 0,
    };

    // 3. Single-Pass Catalog, Inventory, SKU Missing, Continue Selling & PO Missing Health (zero correlated PO subqueries!)
    let catalog = {
      sku_missing: 0,
      zero_cost_catalog: 0,
      continue_selling_zero: 0,
      continue_selling_total: 0,
      negative_stock: 0,
      price_drift: 0,
      po_missing_skus: 0,
      open_pos: 0,
      draft_pos: 0,
      samples: { sku_missing: [], continue_selling: [], po_missing: [] },
    };

    try {
      const activeProducts = db.prepare(`
        SELECT id, parent_title, variant_title, sku,
               COALESCE(unit_cost, 0) AS unit_cost,
               COALESCE(packaging_cost, 0) AS packaging_cost,
               COALESCE(shopify_cost, 0) AS shopify_cost,
               LOWER(COALESCE(inventory_policy, '')) AS inventory_policy,
               COALESCE(inventory_qty, 0) AS inventory_qty
        FROM product_master_costs
        WHERE store_id = ? AND (status IS NULL OR LOWER(status) = 'active')
      `).all(storeId);

      const poLinkedRows = db.prepare(`
        SELECT DISTINCT poi.product_cost_id, poi.sku
        FROM purchase_order_items poi
        JOIN purchase_orders po ON po.id = poi.po_id
        WHERE poi.store_id = ? AND po.status != 'cancelled'
      `).all(storeId);

      const poCostIds = new Set();
      const poSkus = new Set();
      for (const r of poLinkedRows) {
        if (r.product_cost_id) poCostIds.add(Number(r.product_cost_id));
        if (r.sku && String(r.sku) !== '') poSkus.add(String(r.sku));
      }

      let skuMissing = 0;
      let zeroCostCatalog = 0;
      let continueZero = 0;
      let continueTotal = 0;
      let negativeStock = 0;
      let priceDrift = 0;
      let poMissingSkus = 0;
      const listSkuMissing = [];
      const listContinue = [];
      const listPoMissing = [];

      for (const p of activeProducts) {
        const skuStr = p.sku != null ? String(p.sku) : '';
        const skuTrim = skuStr.trim();
        const qty = Number(p.inventory_qty) || 0;
        const unitCost = Number(p.unit_cost) || 0;
        const pkgCost = Number(p.packaging_cost) || 0;
        const shopCost = Number(p.shopify_cost) || 0;
        const isContinue = p.inventory_policy === 'continue';

        if (!skuTrim) {
          skuMissing++;
          listSkuMissing.push({ id: p.id, parent_title: p.parent_title, variant_title: p.variant_title, inventory_qty: qty });
        }
        if ((unitCost + pkgCost) <= 0) zeroCostCatalog++;
        if (isContinue) {
          continueTotal++;
          if (qty <= 0) {
            continueZero++;
            listContinue.push({ id: p.id, parent_title: p.parent_title, variant_title: p.variant_title, sku: p.sku, inventory_qty: qty });
          }
        }
        if (qty < 0) negativeStock++;
        if (unitCost > 0 && shopCost > 0 && Math.abs(shopCost - unitCost) >= 1) priceDrift++;
        if (qty > 0 && !poCostIds.has(Number(p.id)) && (!skuStr || !poSkus.has(skuStr))) {
          poMissingSkus++;
          listPoMissing.push({ id: p.id, parent_title: p.parent_title, variant_title: p.variant_title, sku: p.sku, inventory_qty: qty });
        }
      }

      listSkuMissing.sort((a, b) => b.inventory_qty - a.inventory_qty);
      listContinue.sort((a, b) => a.inventory_qty - b.inventory_qty);
      listPoMissing.sort((a, b) => b.inventory_qty - a.inventory_qty);

      const poRow = db.prepare(`
        SELECT
          SUM(CASE WHEN LOWER(COALESCE(status, '')) IN ('draft', 'ordered', 'partial') THEN 1 ELSE 0 END) AS open_pos,
          SUM(CASE WHEN LOWER(COALESCE(status, '')) = 'draft' THEN 1 ELSE 0 END) AS draft_pos
        FROM purchase_orders
        WHERE store_id = ?
      `).get(storeId) || {};

      catalog = {
        sku_missing: skuMissing,
        zero_cost_catalog: zeroCostCatalog,
        continue_selling_zero: continueZero,
        continue_selling_total: continueTotal,
        negative_stock: negativeStock,
        price_drift: priceDrift,
        po_missing_skus: poMissingSkus,
        open_pos: Number(poRow.open_pos) || 0,
        draft_pos: Number(poRow.draft_pos) || 0,
        samples: {
          sku_missing: listSkuMissing.slice(0, 5),
          continue_selling: listContinue.slice(0, 5),
          po_missing: listPoMissing.slice(0, 5),
        },
      };
    } catch (_) {}

    // 4. CS Calling Performance Today (PKT — COUNT(DISTINCT order_id) matching [CS * TODAY] in Command Center 1-to-1)
    let csToday = { total_calls: 0, confirmed: 0, no_answer: 0, callback: 0, cancelled: 0, confirm_rate: 0, agents: [] };
    try {
      const csRow = db.prepare(`
        SELECT
          COUNT(DISTINCT cl.order_id) AS total_calls,
          COUNT(DISTINCT CASE WHEN cl.outcome = 'confirmed' THEN cl.order_id END) AS confirmed,
          COUNT(DISTINCT CASE WHEN cl.outcome = 'no_answer' THEN cl.order_id END) AS no_answer,
          COUNT(DISTINCT CASE WHEN cl.outcome = 'callback' THEN cl.order_id END) AS callback,
          COUNT(DISTINCT CASE WHEN cl.outcome = 'cancelled' THEN cl.order_id END) AS cancelled
        FROM cs_call_logs cl
        JOIN orders o ON o.id = cl.order_id AND o.store_id = cl.store_id
        WHERE cl.store_id = ? AND cl.created_at >= ? AND substr(cl.created_at, 1, 10) = ?
      `).get(storeId, d0, d0) || {};

      const agents = db.prepare(`
        SELECT
          cl.agent_name,
          COUNT(DISTINCT cl.order_id) AS total,
          COUNT(DISTINCT CASE WHEN cl.outcome = 'confirmed' THEN cl.order_id END) AS confirmed,
          COUNT(DISTINCT CASE WHEN cl.outcome = 'cancelled' THEN cl.order_id END) AS cancelled
        FROM cs_call_logs cl
        JOIN orders o ON o.id = cl.order_id AND o.store_id = cl.store_id
        WHERE cl.store_id = ? AND cl.created_at >= ? AND substr(cl.created_at, 1, 10) = ?
        GROUP BY cl.agent_name
        ORDER BY total DESC
        LIMIT 6
      `).all(storeId, d0, d0);

      const tot = Number(csRow.total_calls) || 0;
      const conf = Number(csRow.confirmed) || 0;
      csToday = {
        total_calls: tot,
        confirmed: conf,
        no_answer: Number(csRow.no_answer) || 0,
        callback: Number(csRow.callback) || 0,
        cancelled: Number(csRow.cancelled) || 0,
        confirm_rate: tot > 0 ? Math.round((conf / tot) * 100) : 0,
        agents,
      };
    } catch (_) {}

    // 5. Day-Wise Inbound & CS Confirmation Performance (PKT order_date cohorts, capped at 60d for 'all' to keep RAM tiny)
    const confStart = (rangeStart && rangeEnd) ? rangeStart : pktDateShift(59);
    const confEnd = (rangeStart && rangeEnd) ? rangeEnd : d0;
    const confirmationDaily = getDayWiseConfirmationPerformance(storeId, confStart, confEnd, 65);

    // Store health meta (is_frozen + last_synced_at)
    const storeMeta = db.prepare('SELECT id, store_name, shop_domain, last_synced_at, last_cost_sync_at, COALESCE(is_frozen, 0) AS is_frozen FROM stores WHERE id = ?').get(storeId) || {};

    const payload = {
      success: true,
      range,
      rangeStart,
      rangeEnd,
      store: storeMeta,
      todayPulse,
      alerts: {
        missing_parcels: Number(core.missing_parcels) || 0,
        missing_parcels_7d: Number(core.missing_parcels_7d) || 0,
        missing_parcels_cost: Number(core.missing_parcels_cost) || 0,
        unbooked_no_tracking: Number(core.unbooked_no_tracking) || 0,
        unfulfilled_tracked: Number(core.unfulfilled_tracked) || 0,
        returns_pending_restock: Number(core.missing_parcels) || 0,
        stuck_parcels: Number(core.stuck_parcels) || 0,
        advice_stuck_parcels: Number(shipperAdviceSummary.stuck_parcels) || 0,
        shipper_advice_needed: Number(shipperAdviceSummary.advice_required) || 0,
        awaiting_customer_reply: Number(shipperAdviceSummary.awaiting_customer) || 0,
        refused_verification: Number(shipperAdviceSummary.refused_verification) || 0,
        watchdog_fraud: Number(core.watchdog_fraud) || 0,
        open_replacements: Number(core.open_replacements) || 0,
        overdue_replacements: Number(core.overdue_replacements) || 0,
        unpaid_delivered_count: Number(core.unpaid_delivered_count) || 0,
        unpaid_delivered_amount: Number(core.unpaid_delivered_amount) || 0,
        overdue_payout_10d: Number(core.overdue_payout_10d) || 0,
        advance_verify_pending: Number(core.advance_verify_pending) || 0,
        missing_courier_charges: Number(core.missing_courier_charges) || 0,
        zero_cost_orders: Number(core.zero_cost_orders) || 0,
        ready_to_book: Number(core.ready_to_book) || 0,
      },
      aging: [
        { label: 'Today (D0)', count: Number(core.age_d0) || 0, tone: 'ok', startDate: d0, endDate: '' },
        { label: 'Day 1', count: Number(core.age_d1) || 0, tone: 'ok', startDate: d1, endDate: d1 },
        { label: 'Day 2', count: Number(core.age_d2) || 0, tone: 'warn', startDate: d2, endDate: d2 },
        { label: 'Day 3–4', count: Number(core.age_d3_4) || 0, tone: 'warn', startDate: d4, endDate: d3 },
        { label: 'Day 5+ Overdue', count: Number(core.age_d5_plus) || 0, tone: 'danger', startDate: '', endDate: d5 },
      ],
      performance: {
        total_orders: totalN,
        pending: Number(core.perf_pending) || 0,
        booked: Number(core.perf_booked) || 0,
        in_transit: Number(core.perf_in_transit) || 0,
        delivered: deliveredN,
        returned: returnedN,
        cancelled: Number(core.perf_cancelled) || 0,
        dispatched: Math.max(0, dispatchedN),
        delivery_rate: concludedN > 0 ? Number(((deliveredN / concludedN) * 100).toFixed(1)) : 0,
        rto_rate: concludedN > 0 ? Number(((returnedN / concludedN) * 100).toFixed(1)) : 0,
        cancel_rate: totalN > 0 ? Number((((Number(core.perf_cancelled) || 0) / totalN) * 100).toFixed(1)) : 0,
      },
      couriers,
      catalog,
      csToday,
      confirmationDaily,
    };

    if (OPS_DASHBOARD_CACHE.size >= OPS_DASHBOARD_MAX_ENTRIES) {
      const oldestKey = OPS_DASHBOARD_CACHE.keys().next().value;
      OPS_DASHBOARD_CACHE.delete(oldestKey);
    }
    OPS_DASHBOARD_CACHE.set(cacheKey, { ts: Date.now(), data: payload });

    res.json(payload);
  } catch (err) {
    console.error('[OpsDashboard] Error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ─── SAVED VIEWS ───
const FROZEN_STORE_DOMAINS = ['1i7tnb-bb.myshopify.com'];

router.get('/:id/views', (req, res) => {
  const { type, all_stores } = req.query;
  let views;
  if (all_stores === '1') {
    if (type) {
      views = db.prepare(`
        SELECT v.*, u.username as creator, s.store_name, s.shop_domain
        FROM saved_views v
        LEFT JOIN users u ON v.user_id = u.id
        JOIN stores s ON s.id = v.store_id
        WHERE LOWER(COALESCE(s.shop_domain, '')) != '1i7tnb-bb.myshopify.com'
          AND (v.view_type = ? OR (v.view_type IS NULL AND ? = 'orders'))
        ORDER BY v.store_id ASC, v.created_at DESC
      `).all(type, type);
    } else {
      views = db.prepare(`
        SELECT v.*, u.username as creator, s.store_name, s.shop_domain
        FROM saved_views v
        LEFT JOIN users u ON v.user_id = u.id
        JOIN stores s ON s.id = v.store_id
        WHERE LOWER(COALESCE(s.shop_domain, '')) != '1i7tnb-bb.myshopify.com'
        ORDER BY v.store_id ASC, v.created_at DESC
      `).all();
    }
    return res.json(views);
  }

  if (type) {
    views = db.prepare('SELECT v.*, u.username as creator FROM saved_views v LEFT JOIN users u ON v.user_id = u.id WHERE v.store_id = ? AND (v.view_type = ? OR (v.view_type IS NULL AND ? = \'orders\')) ORDER BY v.created_at DESC').all(req.params.id, type, type);
  } else {
    views = db.prepare('SELECT v.*, u.username as creator FROM saved_views v LEFT JOIN users u ON v.user_id = u.id WHERE v.store_id = ? ORDER BY v.created_at DESC').all(req.params.id);
  }
  res.json(views);
});

router.post('/:id/views', (req, res) => {
  const { view_name, column_config, is_locked, view_type = 'orders' } = req.body;
  if (!view_name || !column_config) return res.status(400).json({ error: 'view_name and column_config required' });

  try {
    let savedId = null;
    const existing = db.prepare('SELECT id FROM saved_views WHERE store_id = ? AND view_name = ? AND (view_type = ? OR (view_type IS NULL AND ? = \'orders\'))').get(req.params.id, view_name, view_type, view_type);
    if (existing) {
      db.prepare(`
        UPDATE saved_views 
        SET column_config = ?, is_locked = ?, user_id = ?, view_type = ?
        WHERE id = ?
      `).run(JSON.stringify(column_config), is_locked ? 1 : 0, req.user ? req.user.id : 1, view_type, existing.id);
      savedId = existing.id;
    } else {
      const info = db.prepare(`
        INSERT INTO saved_views (store_id, user_id, view_name, view_type, column_config, is_locked)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(req.params.id, req.user ? req.user.id : 1, view_name, view_type, JSON.stringify(column_config), is_locked ? 1 : 0);
      savedId = Number(info.lastInsertRowid);
    }
    res.json({ success: true, id: savedId });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/:store_id/views/:view_id', (req, res) => {
  const view = db.prepare('SELECT * FROM saved_views WHERE id = ?').get(req.params.view_id);
  if (!view) return res.status(404).json({ error: 'View not found' });

  // Only creator or admin can delete locked views
  if (view.is_locked && req.user.role !== 'admin' && view.user_id !== req.user.id) {
    return res.status(403).json({ error: 'This view is locked and can only be deleted by an admin or its creator.' });
  }

  db.prepare('DELETE FROM saved_views WHERE id = ?').run(req.params.view_id);
  res.json({ success: true });
});

router.post('/:store_id/views/:view_id/copy', (req, res) => {
  const { target_store_ids, target_store_id } = req.body;
  const sourceView = db.prepare('SELECT * FROM saved_views WHERE id = ?').get(req.params.view_id);
  if (!sourceView) return res.status(404).json({ error: 'View not found' });

  // Resolve target store ids (strictly excluding permanently frozen store 1i7tnb-bb.myshopify.com)
  let targets = [];
  if (target_store_ids === 'all' || target_store_id === 'all') {
    const allStores = db.prepare('SELECT id, store_name, shop_domain FROM stores').all();
    targets = allStores.filter(s =>
      String(s.id) !== String(sourceView.store_id) &&
      !FROZEN_STORE_DOMAINS.includes(String(s.shop_domain || '').toLowerCase())
    );
  } else {
    const rawIds = target_store_ids || (target_store_id ? [target_store_id] : []);
    const idList = Array.isArray(rawIds) ? rawIds : [rawIds];
    if (idList.length > 0) {
      const placeholders = idList.map(() => '?').join(',');
      const allStores = db.prepare(`SELECT id, store_name, shop_domain FROM stores WHERE id IN (${placeholders})`).all(...idList);
      targets = allStores.filter(s =>
        String(s.id) !== String(sourceView.store_id) &&
        !FROZEN_STORE_DOMAINS.includes(String(s.shop_domain || '').toLowerCase())
      );
    }
  }

  if (targets.length === 0) {
    return res.status(400).json({ error: 'No valid target stores selected to copy this view' });
  }

  const userId = req.user ? req.user.id : (sourceView.user_id || 1);
  const copiedStoreNames = [];

  for (const target of targets) {
    const existing = db.prepare('SELECT id FROM saved_views WHERE store_id = ? AND view_name = ? AND (view_type = ? OR (view_type IS NULL AND ? = \'orders\'))')
      .get(target.id, sourceView.view_name, sourceView.view_type, sourceView.view_type);

    if (existing) {
      db.prepare(`
        UPDATE saved_views 
        SET column_config = ?, is_locked = ?, user_id = ?, view_type = ?
        WHERE id = ?
      `).run(sourceView.column_config, sourceView.is_locked, userId, sourceView.view_type, existing.id);
    } else {
      db.prepare(`
        INSERT INTO saved_views (store_id, user_id, view_name, view_type, column_config, is_locked)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(target.id, userId, sourceView.view_name, sourceView.view_type, sourceView.column_config, sourceView.is_locked);
    }
    copiedStoreNames.push(target.store_name || `Store #${target.id}`);
  }

  res.json({
    success: true,
    count: targets.length,
    stores: copiedStoreNames,
    message: `View "${sourceView.view_name}" copied to ${copiedStoreNames.join(', ')}`
  });
});

// POST /api/stores/:id/meta-config
router.post('/:id/meta-config', (req, res) => {
  if (req.user?.role !== 'admin') return res.status(403).json({ success: false, error: 'Admin access required' });
  const { ad_account_id, access_token, clear_token } = req.body || {};
  try {
    const current = db.prepare('SELECT meta_access_token FROM stores WHERE id = ?').get(req.params.id);
    if (!current) return res.status(404).json({ error: 'Store not found' });

    const nextToken = clear_token
      ? null
      : (access_token && String(access_token).trim() !== '' ? String(access_token).trim() : current.meta_access_token);

    db.prepare('UPDATE stores SET meta_ad_account_id = ?, meta_access_token = ? WHERE id = ?')
      .run((ad_account_id || '').trim() || null, nextToken, req.params.id);
    res.json({ success: true, has_meta_token: !!nextToken });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
