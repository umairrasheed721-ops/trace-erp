const express = require('express');
const router = express.Router();
const path = require('path');
const fs = require('fs');
const { db, DB_DIR } = require('../db');
const startup = require('../startup');
const { sanitizeThemeJsonString, isInvalidFileRefError } = require('../utils/themeJsonSanitizer');

// --- 🛡️ SAFE ROUTE LOADER ---
const moduleRegistry = {};

function safeRequire(modulePath, label) {
  try {
    const mod = require(modulePath);
    moduleRegistry[label] = { status: 'OK', error: null, loadedAt: new Date().toISOString() };
    console.log(`✅ Loaded: ${label}`);
    return mod;
  } catch (err) {
    moduleRegistry[label] = { status: 'FAILED', error: err.message, loadedAt: new Date().toISOString() };
    console.error(`⚠️ Failed to load ${label}: ${err.message}`);
    const { Router } = require('express');
    const fallback = Router();
    fallback.all('*', (req, res) => res.status(503).json({
      error: `${label} module failed to load`,
      details: err.message,
      fix: 'Check /api/admin/system-status for details'
    }));
    return fallback;
  }
}

// Load routes relative to routes directory
const { router: authRoutes } = require('./auth');
const ordersRoutes      = safeRequire('./orders',       'Orders');
const trackingRoutes    = safeRequire('./tracking',     'Tracking');
const storesRoutes      = safeRequire('./stores',       'Stores');
const financeRoutes     = safeRequire('./finance',      'Finance');
const reportsRoutes     = safeRequire('./reports',      'Reports');
const usersRoutes       = safeRequire('./users',        'Users');
const webhooksRoutes    = safeRequire('./webhooks',     'Webhooks');
const publicRoutes      = safeRequire('./public',       'Public');
const templatesRoutes   = safeRequire('./templates',    'Templates');
const costManagerRoutes = safeRequire('./cost-manager', 'CostManager');
const syncRoutes        = safeRequire('./sync',         'Sync');
const customerSuccessRoutes = safeRequire('./customer-success', 'CustomerSuccess');
const settingsRoutes    = safeRequire('./settings',     'Settings');
const citiesRoutes      = require('./cities');
const bulkRoutes        = require('./bulk_booking');
const reviewsRoutes     = safeRequire('./reviews',      'Reviews');
const remarketingRoutes = safeRequire('./remarketing',  'Remarketing');
const poLedgerRoutes    = safeRequire('./po-ledger',    'PoLedger');
const abandonedRoutes   = safeRequire('./abandoned',    'Abandoned');
const shipperAdviceRoutes = safeRequire('./shipper-advice', 'ShipperAdvice');
const expensesRoutes    = safeRequire('./expenses',     'Expenses');
const whatsappRoutes    = safeRequire('./whatsapp',     'WhatsApp');
const wholesaleRoutes   = safeRequire('./wholesale',    'Wholesale');
const draftOrdersRoutes = safeRequire('./draft-orders', 'DraftOrders');

// Register routes
router.use('/api/auth', authRoutes);
router.use('/api/stores', storesRoutes);
router.use('/api/orders', ordersRoutes);
router.use('/api/tracking', trackingRoutes);
router.use('/api/shipper-advice', shipperAdviceRoutes);
router.use('/api/finance', financeRoutes);
router.use('/api/reports', reportsRoutes);
router.use('/api/users', usersRoutes);
router.use('/api/webhooks', webhooksRoutes);
router.use('/api/public', publicRoutes);
router.use('/api/templates', templatesRoutes);
router.use('/api/cost-manager', costManagerRoutes);
router.use('/api/sync', syncRoutes);
router.use('/api/customer-success', customerSuccessRoutes);
router.use('/api/settings', settingsRoutes);
router.use('/api/cities', citiesRoutes);
router.use('/api/bulk', bulkRoutes);
router.use('/api/reviews', reviewsRoutes);
router.use('/api/remarketing', remarketingRoutes);
router.use('/api/po-ledger', poLedgerRoutes);
router.use('/api/abandoned', abandonedRoutes);
router.use('/api/expenses', expensesRoutes);
router.use('/api/whatsapp', whatsappRoutes);
router.use('/api/wholesale', wholesaleRoutes);
router.use('/api/draft-orders', draftOrdersRoutes);

// --- 🔄 AUTO-RETRY FAILED MODULES (every 90s) ---
const ROUTE_MAP = {
  'Orders':      ['/api/orders',      './orders'],
  'Tracking':    ['/api/tracking',    './tracking'],
  'Stores':      ['/api/stores',      './stores'],
  'Finance':     ['/api/finance',     './finance'],
  'Reports':     ['/api/reports',     './reports'],
  'Users':       ['/api/users',       './users'],
  'WhatsApp':    ['/api/whatsapp',    './whatsapp'],
  'Templates':   ['/api/templates',   './templates'],
  'CostManager': ['/api/cost-manager', './cost-manager'],
  'Settings':    ['/api/settings',    './settings'],
  'Remarketing': ['/api/remarketing', './remarketing'],
  'PoLedger':    ['/api/po-ledger',   './po-ledger'],
  'Wholesale':   ['/api/wholesale',   './wholesale'],
  'DraftOrders': ['/api/draft-orders', './draft-orders'],
};

setInterval(() => {
  const failed = Object.entries(moduleRegistry).filter(([, v]) => v.status === 'FAILED');
  if (failed.length === 0) return;

  for (const [label] of failed) {
    const mapping = ROUTE_MAP[label];
    if (!mapping) continue;
    const [routePath, modulePath] = mapping;
    try {
      delete require.cache[require.resolve(modulePath)];
      const mod = require(modulePath);
      moduleRegistry[label] = { status: 'OK', error: null, loadedAt: new Date().toISOString(), autoHealed: true };
      router.use(routePath, mod);
      console.log(`🩹 Auto-healed module: ${label} → now serving ${routePath}`);
      try {
        db.logSystemError('INFO', `Auto-healed module: ${label}`, 'auto-retry');
      } catch (_) {}
    } catch (err) {
      console.warn(`⏳ Auto-retry failed for ${label}: ${err.message}`);
      moduleRegistry[label].error = err.message;
    }
  }
}, 90000);

// --- OTHER SPECIFIC ROUTES FROM index.js ---

router.get('/api/wake-up-test', (req, res) => res.json({ message: "🚀 RAILWAY IS ALIVE AND UPDATED!", version: "v2-multi-store", time: new Date().toISOString() }));

// ⚡ COURIERS LIST ALIAS FOR EDIT ORDER MODAL ⚡
router.get('/api/logistics/couriers', (req, res, next) => {
  req.url = '/logistics/couriers';
  ordersRoutes(req, res, next);
});

// Permanently frozen Shopify stores + user-frozen stores (is_frozen = 1) — excluded from all theme & metafield pushes
const FROZEN_THEME_STORE_DOMAINS = ['1i7tnb-bb.myshopify.com'];
const isActiveThemeStore = (s) => s && !Number(s.is_frozen) && !FROZEN_THEME_STORE_DOMAINS.includes(String(s.shop_domain || '').toLowerCase());

// ⚡ GET ALL CONNECTED STORES — For local theme push scripts ⚡
// Usage: GET /api/public/get-all-stores?key=trace-erp-deploy-2024
router.get('/api/public/get-all-stores', (req, res) => {
  const DEPLOY_KEY = 'trace-erp-deploy-2024';
  const providedKey = req.query.key || req.headers['x-erp-deploy-key'];
  if (providedKey !== DEPLOY_KEY) {
    return res.status(401).json({ error: 'Unauthorized: invalid key' });
  }
  try {
    const stores = db.prepare(
      "SELECT id, store_name, shop_domain, access_token, COALESCE(is_frozen, 0) AS is_frozen FROM stores WHERE access_token IS NOT NULL AND access_token != 'PENDING' ORDER BY id"
    ).all().filter(isActiveThemeStore);
    res.json({ stores, count: stores.length });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ⚡ AUTOMATIC MULTI-STORE METAFIELD REGISTRATION ENDPOINT ⚡
router.get('/api/public/sync-metafields-all', async (req, res) => {
  const { syncStoreMetafields } = require('../services/themeMetafieldsService');
  try {
    const stores = db.prepare("SELECT id, shop_domain, store_name, access_token, COALESCE(is_frozen, 0) AS is_frozen FROM stores WHERE access_token IS NOT NULL AND access_token != 'PENDING'").all().filter(isActiveThemeStore);
    const results = [];
    for (const store of stores) {
      const storeRes = await syncStoreMetafields(store, { pin: true });
      results.push(storeRes);
    }
    res.json({ success: true, totalStores: stores.length, results });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ⚡ AUTOMATIC MULTI-STORE THEME DEPLOYMENT ENDPOINT ⚡
router.get('/api/public/deploy-theme-all', async (req, res) => {
  const fetch = typeof globalThis.fetch === 'function' ? globalThis.fetch : require('node-fetch');
  const fs = require('fs');
  const path = require('path');

  const filesToUpload = [
    'snippets/trace-cro-funnel.liquid',
    'layout/theme.liquid',
    'snippets/product-thumbnail.liquid',
    'snippets/price.liquid',
    'snippets/card-product.liquid',
    'assets/base.css',
    'assets/trace-whatsapp-community.js',
    'snippets/trace-cod-checkout.liquid',
    'snippets/trace-floating-video.liquid',
    'sections/custom-hero-slider.liquid',
    'sections/header.liquid',
    'sections/footer.liquid',
    'config/settings_schema.json',
    'sections/trace-reviews.liquid',
    'snippets/trace-reviews.liquid',
    'snippets/cart-drawer.liquid',
    'snippets/cart-notification.liquid',
    'sections/main-cart-footer.liquid',
    'snippets/buy-buttons.liquid',
    'sections/main-product.liquid',
    'assets/section-main-product.css'
  ];

  const themeDir = path.join(__dirname, '../../shopify_theme');

  try {
    const stores = db.prepare("SELECT id, shop_domain, store_name, access_token, COALESCE(is_frozen, 0) AS is_frozen FROM stores WHERE access_token IS NOT NULL AND access_token != 'PENDING'").all().filter(isActiveThemeStore);
    const results = [];

    for (const store of stores) {
      const storeRes = { id: store.id, name: store.store_name, domain: store.shop_domain, themeId: null, uploaded: [], errors: [] };

      // 1. Fetch main published theme ID
      try {
        const themeRes = await fetch(`https://${store.shop_domain}/admin/api/2024-10/themes.json`, {
          headers: { 'X-Shopify-Access-Token': store.access_token }
        });
        const themeData = await themeRes.json();
        const themesList = themeData.themes || [];
        storeRes.allThemes = themesList.map(t => ({ id: t.id, name: t.name, role: t.role }));

        const mainTheme = themesList.find(t => t.role === 'main') || themesList.find(t => t.role === 'unpublished' || t.role === 'unpublished_main') || themesList[0];

        if (!mainTheme) {
          storeRes.errors.push(`No theme found in shop. Raw response: ${JSON.stringify(themeData)}`);
          results.push(storeRes);
          continue;
        }

        storeRes.themeId = mainTheme.id;

        // 2. Upload each file to main theme
        for (const key of filesToUpload) {
          const localPath = path.join(themeDir, key);
          if (!fs.existsSync(localPath)) continue;

          const isBinary = localPath.endsWith('.woff2') || localPath.endsWith('.png') || localPath.endsWith('.jpg') || localPath.endsWith('.gif');
          const payload = { asset: { key } };
          if (isBinary) {
            payload.asset.attachment = fs.readFileSync(localPath).toString('base64');
          } else {
            payload.asset.value = fs.readFileSync(localPath, 'utf8');
          }

          const putAsset = (body) => fetch(`https://${store.shop_domain}/admin/api/2024-10/themes/${mainTheme.id}/assets.json`, {
            method: 'PUT',
            headers: {
              'X-Shopify-Access-Token': store.access_token,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify(body)
          });

          let upRes = await putAsset(payload);
          let errTxt = upRes.ok ? '' : await upRes.text();

          // 🛡️ New-store safe: retry once with store-specific video/model refs blanked (see utils/themeJsonSanitizer.js)
          if (!upRes.ok && key.endsWith('.json') && payload.asset.value && isInvalidFileRefError(errTxt)) {
            const { value, count } = sanitizeThemeJsonString(payload.asset.value);
            if (count > 0) {
              upRes = await putAsset({ asset: { key, value } });
              errTxt = upRes.ok ? '' : await upRes.text();
              if (upRes.ok) storeRes.errors.push(`${key}: uploaded after blanking ${count} missing store file ref(s)`);
            }
          }

          if (upRes.ok) {
            storeRes.uploaded.push(key);
          } else {
            storeRes.errors.push(`${key}: HTTP ${upRes.status} - ${errTxt.slice(0, 80)}`);
          }
        }
      } catch (err) {
        storeRes.errors.push(`Store error: ${err.message}`);
      }

      results.push(storeRes);
    }

    res.json({ success: true, totalStores: stores.length, results });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ⚡ AUTOMATIC STORE THEME ASSET UPLOAD ENDPOINT ⚡
router.post('/api/public/upload-theme-asset', async (req, res) => {
  const fetch = typeof globalThis.fetch === 'function' ? globalThis.fetch : require('node-fetch');
  const { store_id, domain, key, value, attachment, theme_id } = req.body;

  if (!key || (!value && !attachment)) {
    return res.status(400).json({ error: 'key and value/attachment required' });
  }

  try {
    let store;
    if (store_id) {
      store = db.prepare('SELECT id, shop_domain, access_token, COALESCE(is_frozen, 0) AS is_frozen FROM stores WHERE id = ?').get(Number(store_id));
    } else if (domain) {
      store = db.prepare('SELECT id, shop_domain, access_token, COALESCE(is_frozen, 0) AS is_frozen FROM stores WHERE shop_domain = ? OR shop_domain LIKE ?').get(domain, `%${domain}%`);
    } else {
      store = db.prepare("SELECT id, shop_domain, access_token, COALESCE(is_frozen, 0) AS is_frozen FROM stores WHERE access_token IS NOT NULL AND access_token != 'PENDING' LIMIT 1").get();
    }

    if (!store || !store.access_token) {
      return res.status(404).json({ error: 'Store not found or token missing' });
    }
    if (!isActiveThemeStore(store)) {
      return res.status(410).json({ error: `Store ${store.shop_domain} is permanently frozen and excluded from theme updates` });
    }

    let targetThemeId = theme_id;
    if (!targetThemeId) {
      // 1. Fetch main published theme ID
      const themeRes = await fetch(`https://${store.shop_domain}/admin/api/2024-10/themes.json`, {
        headers: { 'X-Shopify-Access-Token': store.access_token }
      });
      const themeData = await themeRes.json();
      const themesList = themeData.themes || [];
      const mainTheme = themesList.find(t => t.role === 'main') || themesList[0];
      targetThemeId = mainTheme?.id;
    }

    if (!targetThemeId) {
      return res.status(404).json({ error: 'No target theme found on store' });
    }

    // 2. Upload asset payload
    const payload = { asset: { key } };
    if (attachment) payload.asset.attachment = attachment;
    else payload.asset.value = value;

    const putAsset = (body) => fetch(`https://${store.shop_domain}/admin/api/2024-10/themes/${targetThemeId}/assets.json`, {
      method: 'PUT',
      headers: {
        'X-Shopify-Access-Token': store.access_token,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body)
    });

    let upRes = await putAsset(payload);
    let upData = await upRes.json();

    // 🛡️ New-store safe: retry once with store-specific video/model refs blanked (see utils/themeJsonSanitizer.js)
    let sanitizedRefs = 0;
    if (!upRes.ok && key.endsWith('.json') && payload.asset.value && isInvalidFileRefError(upData)) {
      const { value: cleanValue, count } = sanitizeThemeJsonString(payload.asset.value);
      if (count > 0) {
        upRes = await putAsset({ asset: { key, value: cleanValue } });
        upData = await upRes.json();
        sanitizedRefs = count;
      }
    }

    if (upRes.ok) {
      res.json({ success: true, store: store.shop_domain, themeId: targetThemeId, key, sanitizedRefs });
    } else {
      res.status(upRes.status).json({ success: false, store: store.shop_domain, themeId: targetThemeId, error: upData });
    }
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/api/admin/system-status', (req, res) => {
  const mem = process.memoryUsage();
  const toMB = (b) => (b / 1024 / 1024).toFixed(1);

  let persistentErrors = [];
  try {
    persistentErrors = db.prepare(
      `SELECT level, message, module, created_at FROM system_logs WHERE level = 'ERROR' ORDER BY created_at DESC LIMIT 30`
    ).all();
  } catch (_) {}

  const stats = startup.getStats();

  res.json({
    server: {
      status: 'ALIVE',
      uptime: Math.floor(process.uptime()),
      uptimeHuman: formatUptime(process.uptime()),
      nodeVersion: process.version,
      startedAt: new Date(Date.now() - process.uptime() * 1000).toISOString(),
      errorCount: stats.errorCount,
      errorsPerMinute: stats.recentErrorTimes.length,
      highMemoryStrikes: stats.highMemoryStrikes,
    },
    memory: {
      rss: toMB(mem.rss),
      heapUsed: toMB(mem.heapUsed),
      heapTotal: toMB(mem.heapTotal),
      external: toMB(mem.external),
      limitMB: 512,
      percentUsed: ((mem.rss / 1024 / 1024) / 512 * 100).toFixed(1),
    },
    modules: moduleRegistry,
    recentLogs: stats.logBuffer.slice(-100),
    recentErrors: stats.logBuffer.filter(l => l.level === 'ERROR').slice(-20),
    persistentErrors,
  });
});

function formatUptime(seconds) {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  return `${h}h ${m}m ${s}s`;
}

router.get('/api/admin/logs', (req, res) => {
  const stats = startup.getStats();
  res.setHeader('Content-Type', 'text/plain');
  res.send(stats.logBuffer.map(l => `[${l.ts}] ${l.level}: ${l.msg}`).join('\n'));
});

// Indestructible Health Check
router.get('/api/health', (req, res) => {
  res.json({
    status: 'ALIVE',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    memory: process.memoryUsage(),
    wa_bot: 'DECOUPLED',
    failedModules: Object.entries(moduleRegistry)
      .filter(([, v]) => v.status === 'FAILED')
      .map(([k]) => k),
  });
});

const { addClient } = require('../sse');

// Live Real-Time Events endpoint
router.get('/api/live', (req, res) => {
  addClient(req, res);
});

// Health check
router.get('/health', (req, res) => res.json({ status: 'OK', time: new Date().toISOString() }));

module.exports = router;
