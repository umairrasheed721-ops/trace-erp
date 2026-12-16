'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { execFileSync } = require('node:child_process');
const express = require('express');
const { DatabaseSync } = require('node:sqlite');

// ---------------------------------------------------------------------------
// 1. Isolated Test Environment Setup (BEFORE requiring backend/db or routes)
// ---------------------------------------------------------------------------
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-erp-audit-test-'));
const TEST_DB_PATH = path.join(TMP_DIR, 'test_erp.db');
process.env.DB_PATH = TEST_DB_PATH;
process.env.JWT_SECRET = process.env.JWT_SECRET || 'trace-erp-test-jwt-secret';
process.env.NODE_ENV = 'test';

const ORIGINAL_FETCH = globalThis.fetch;
const ORIGINAL_ENV_PROXY = process.env.INSTAWORLD_PROXY_URL;

// Dynamic fetch interceptor installed BEFORE loading route/engine modules so
// modules capturing `const fetch = globalThis.fetch` at import time also route here.
let fetchCalls = [];
let fetchHandler = async () => {
  throw new Error('Unexpected unmocked external fetch call');
};

globalThis.fetch = async (url, options = {}) => {
  const urlStr = String(url);
  fetchCalls.push({ url: urlStr, options });
  return fetchHandler(urlStr, options);
};

function makeJsonResponse(status, bodyObj) {
  const textBody = JSON.stringify(bodyObj);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Map([['content-type', 'application/json']]),
    text: async () => textBody,
    json: async () => bodyObj,
  };
}

function makeTextResponse(status, textBody, contentType = 'text/html') {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Map([['content-type', contentType]]),
    text: async () => textBody,
    json: async () => JSON.parse(textBody),
  };
}

function resetFetchMock(handler) {
  fetchCalls = [];
  if (handler) {
    fetchHandler = handler;
  } else {
    fetchHandler = async () => {
      throw new Error('Unexpected unmocked external fetch call');
    };
  }
}

// Load backend modules AFTER DB_PATH & fetch hook are configured
const db = require('../db');
const { instaworldFetch } = require('../engines/instaworld_http');
const statusMapper = require('../engines/tracking/statusMapper');
const { getOrderFilters } = require('../services/orderFilterBuilder');
const costSyncService = require('../services/costSyncService');

const storesRouter = require('../routes/stores');
const publicRouter = require('../routes/public');
const trackingRouter = require('../routes/tracking');
const customerSuccessRouter = require('../routes/customer-success');

// ---------------------------------------------------------------------------
// 2. Lightweight In-Process Express Test Server (node:http -> no fetch conflict)
// ---------------------------------------------------------------------------
let server;
let serverPort;
let activeUser = { id: 1, role: 'admin', allowed_stores: [1, 2, 3] };

function startTestServer() {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    if (!req.path.startsWith('/api/public')) {
      req.user = activeUser;
    }
    next();
  });
  app.use('/api/stores', storesRouter);
  app.use('/api/public', publicRouter);
  app.use('/api/tracking', trackingRouter);
  app.use('/api/customer-success', customerSuccessRouter);

  return new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      serverPort = server.address().port;
      resolve();
    });
  });
}

function httpRequest(method, urlPath, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const payload = body !== null && body !== undefined ? JSON.stringify(body) : null;
    const reqHeaders = {
      ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
      ...headers,
    };

    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: serverPort,
        path: urlPath,
        method,
        headers: reqHeaders,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = text ? JSON.parse(text) : null;
          } catch (_) {
            json = null;
          }
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      }
    );

    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

// Seeded Store IDs
let activeStoreId;
let backupOnlyStoreId;
let frozenFlagStoreId;
let frozenAceStoreId;

test.before(async () => {
  await startTestServer();

  // Seed active store #1
  const s1 = db
    .prepare(
      `INSERT INTO stores (store_name, shop_domain, access_token, postex_token, instaworld_key, instaworld_key_backup, instaworld_key_3, gas_proxy_url, is_frozen)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`
    )
    .run('Trace Active Store', 'trace-test-active.myshopify.com', 'shpat_test_active_1', 'pex_tok_1', 'iw_key_primary_1', 'iw_key_backup_1', '', '');
  activeStoreId = Number(s1.lastInsertRowid);

  // Seed store with ONLY backup key set (primary instaworld_key NULL)
  const s2 = db
    .prepare(
      `INSERT INTO stores (store_name, shop_domain, access_token, instaworld_key, instaworld_key_backup, is_frozen)
       VALUES (?, ?, ?, NULL, ?, 0)`
    )
    .run('Backup Key Only Store', 'trace-test-backup.myshopify.com', 'shpat_test_active_2', 'iw_backup_only_key');
  backupOnlyStoreId = Number(s2.lastInsertRowid);

  // Seed frozen store via is_frozen = 1
  const s3 = db
    .prepare(
      `INSERT INTO stores (store_name, shop_domain, access_token, postex_token, instaworld_key, is_frozen)
       VALUES (?, ?, ?, ?, ?, 1)`
    )
    .run('Frozen Flag Store', 'trace-test-frozen.myshopify.com', 'shpat_test_frozen_3', 'pex_frozen_3', 'iw_frozen_3');
  frozenFlagStoreId = Number(s3.lastInsertRowid);

  // Seed permanently frozen ACE store domain (even if is_frozen = 0 in DB)
  const s4 = db
    .prepare(
      `INSERT INTO stores (store_name, shop_domain, access_token, postex_token, instaworld_key, is_frozen)
       VALUES (?, ?, ?, ?, ?, 0)`
    )
    .run('Frozen ACE Store', '1i7tnb-bb.myshopify.com', 'shpat_test_ace_4', 'pex_ace_4', 'iw_ace_4');
  frozenAceStoreId = Number(s4.lastInsertRowid);
});

test.after(async () => {
  globalThis.fetch = ORIGINAL_FETCH;
  if (ORIGINAL_ENV_PROXY === undefined) {
    delete process.env.INSTAWORLD_PROXY_URL;
  } else {
    process.env.INSTAWORLD_PROXY_URL = ORIGINAL_ENV_PROXY;
  }
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
});

test.beforeEach(() => {
  activeUser = { id: 1, role: 'admin', allowed_stores: [activeStoreId, backupOnlyStoreId, frozenFlagStoreId, frozenAceStoreId] };
  delete process.env.INSTAWORLD_PROXY_URL;
  resetFetchMock();
});

// ===========================================================================
// SUITE 1: R1 — instaworldFetch & POST /api/stores/:id/test-courier
// ===========================================================================
test('R1.1: instaworldFetch honors explicit proxyUrl: null and "" without leaking INSTAWORLD_PROXY_URL', async () => {
  process.env.INSTAWORLD_PROXY_URL = 'https://script.google.com/macros/s/env-proxy-must-not-leak/exec';
  resetFetchMock(async (url) => makeJsonResponse(400, { tracking_number: ['tracking_number not found.'] }));

  await instaworldFetch('https://one-be.instaworld.pk/logistics/v1/trackShipment', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tracking_number: 'TRACE-PING-000', api_key: 'k1' }),
    proxyUrl: null,
  });

  await instaworldFetch('https://one-be.instaworld.pk/logistics/v1/trackShipment', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tracking_number: 'TRACE-PING-000', api_key: 'k1' }),
    proxyUrl: '',
  });

  assert.equal(fetchCalls.length, 2);
  assert.equal(fetchCalls[0].url, 'https://one-be.instaworld.pk/logistics/v1/trackShipment');
  assert.equal(fetchCalls[1].url, 'https://one-be.instaworld.pk/logistics/v1/trackShipment');
});

test('R1.2: instaworldFetch with noDirectFallback: true does NOT fall back to direct Instaworld on broken GAS proxy', { timeout: 20000 }, async () => {
  const brokenProxy = 'https://script.google.com/macros/s/broken-proxy/exec';
  resetFetchMock(async (url) => {
    assert.equal(url, brokenProxy, 'Must NEVER hit direct Instaworld URL when noDirectFallback is true');
    return makeTextResponse(502, 'Bad Gateway');
  });

  const res = await instaworldFetch('https://one-be.instaworld.pk/logistics/v1/trackShipment', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tracking_number: 'TRACE-PING-000', api_key: 'k1' }),
    proxyUrl: brokenProxy,
    noDirectFallback: true,
    timeout: 5000,
  });

  assert.equal(res.status, 502);
  assert.ok(fetchCalls.every((c) => c.url === brokenProxy));
});

test('R1.3: POST /api/stores/:id/test-courier (1 valid key, direct mode) calls POST /trackShipment (never /getCities) and returns 200', async () => {
  process.env.INSTAWORLD_PROXY_URL = 'https://script.google.com/macros/s/env-proxy-must-not-leak/exec';
  resetFetchMock(async (url, opts) => {
    assert.equal(url, 'https://one-be.instaworld.pk/logistics/v1/trackShipment');
    assert.equal(opts.method, 'POST');
    const parsed = JSON.parse(opts.body);
    assert.equal(parsed.api_key, 'valid_key_1');
    assert.ok(parsed.tracking_number);
    return makeJsonResponse(400, { tracking_number: ['tracking_number not found.'] });
  });

  const res = await httpRequest('POST', `/api/stores/${activeStoreId}/test-courier`, {
    courier: 'instaworld',
    instaworld_key: 'valid_key_1',
    instaworld_key_backup: '',
    instaworld_key_3: '',
    proxy_url: '',
  });

  assert.equal(res.status, 200);
  assert.equal(res.json.success, true);
  assert.equal(res.json.valid_count, 1);
  assert.equal(res.json.total_keys, 1);
  assert.equal(res.json.proxy_used, false);
  assert.equal(fetchCalls.length, 1);
  assert.ok(!fetchCalls.some((c) => c.url.includes('getCities')));
});

test('R1.4: POST /api/stores/:id/test-courier (2 keys: 1 valid + 1 invalid, and 2 valid keys) reports accurate per-key breakdown', async () => {
  // Case A: 1 valid + 1 invalid
  resetFetchMock(async (_url, opts) => {
    const { api_key } = JSON.parse(opts.body);
    if (api_key === 'good_key_1') {
      return makeJsonResponse(400, { tracking_number: ['tracking_number not found.'] });
    }
    return makeJsonResponse(400, { api_key: ['key is incorrect.'] });
  });

  const mixed = await httpRequest('POST', `/api/stores/${activeStoreId}/test-courier`, {
    courier: 'instaworld',
    instaworld_key: 'good_key_1',
    instaworld_key_backup: 'bad_key_2',
    instaworld_key_3: '',
    proxy_url: '',
  });

  assert.equal(mixed.status, 200);
  assert.equal(mixed.json.success, false);
  assert.equal(mixed.json.valid_count, 1);
  assert.equal(mixed.json.total_keys, 2);
  assert.equal(mixed.json.results.length, 2);
  assert.equal(mixed.json.results[0].valid, true);
  assert.equal(mixed.json.results[1].valid, false);

  // Case B: 2 valid keys
  resetFetchMock(async () => makeJsonResponse(400, { tracking_number: ['tracking_number not found.'] }));

  const bothOk = await httpRequest('POST', `/api/stores/${activeStoreId}/test-courier`, {
    courier: 'instaworld',
    instaworld_key: 'good_key_1',
    instaworld_key_backup: 'good_key_2',
    instaworld_key_3: '',
    proxy_url: '',
  });

  assert.equal(bothOk.status, 200);
  assert.equal(bothOk.json.success, true);
  assert.equal(bothOk.json.valid_count, 2);
  assert.equal(bothOk.json.total_keys, 2);
  assert.ok(bothOk.json.results.every((r) => r.valid === true));
});

test('R1.5: POST /api/stores/:id/test-courier succeeds when instaworld_key is NULL/empty and only instaworld_key_backup is set', async () => {
  resetFetchMock(async (url, opts) => {
    assert.equal(url, 'https://one-be.instaworld.pk/logistics/v1/trackShipment');
    const parsed = JSON.parse(opts.body);
    assert.equal(parsed.api_key, 'iw_backup_only_key');
    return makeJsonResponse(400, { tracking_number: ['tracking_number not found.'] });
  });

  const res = await httpRequest('POST', `/api/stores/${backupOnlyStoreId}/test-courier`, {
    courier: 'instaworld',
  });

  assert.equal(res.status, 200);
  assert.equal(res.json.success, true);
  assert.equal(res.json.valid_count, 1);
  assert.equal(res.json.total_keys, 1);
});

test('R1.6: GAS Proxy valid JSON succeeds while HTTP 200 Google Sign-In HTML page is rejected (valid: false)', async () => {
  const gasUrl = 'https://script.google.com/macros/s/test-gas-deployment/exec';

  // Valid JSON via GAS proxy
  resetFetchMock(async (url, opts) => {
    assert.equal(url, gasUrl);
    const parsed = JSON.parse(opts.body);
    assert.equal(parsed.api_key, 'proxy_valid_key');
    return makeJsonResponse(200, { tracking_number: ['tracking_number not found.'] });
  });

  const okRes = await httpRequest('POST', `/api/stores/${activeStoreId}/test-courier`, {
    courier: 'instaworld',
    instaworld_key: 'proxy_valid_key',
    instaworld_key_backup: '',
    instaworld_key_3: '',
    proxy_url: gasUrl,
  });

  assert.equal(okRes.status, 200);
  assert.equal(okRes.json.success, true);
  assert.equal(okRes.json.proxy_used, true);
  assert.equal(okRes.json.valid_count, 1);

  // HTTP 200 HTML Google Sign-In page must NOT yield a false positive
  resetFetchMock(async (url) => {
    assert.equal(url, gasUrl);
    return makeTextResponse(200, '<!DOCTYPE html><html><head><title>Sign in - Google Accounts</title></head><body>Login</body></html>');
  });

  const htmlRes = await httpRequest('POST', `/api/stores/${activeStoreId}/test-courier`, {
    courier: 'instaworld',
    instaworld_key: 'proxy_valid_key',
    instaworld_key_backup: '',
    instaworld_key_3: '',
    proxy_url: gasUrl,
  });

  assert.equal(htmlRes.status, 200);
  assert.equal(htmlRes.json.success, false);
  assert.equal(htmlRes.json.valid_count, 0);
  assert.equal(htmlRes.json.results[0].valid, false);
});

test('R1.7: Broken GAS Proxy (HTTP 502) in test-courier fails honestly without falling back to direct Instaworld', { timeout: 20000 }, async () => {
  const brokenGasUrl = 'https://script.google.com/macros/s/broken-gas-502/exec';
  resetFetchMock(async (url) => {
    assert.equal(url, brokenGasUrl, 'Broken GAS proxy test must NOT silently fall back to direct Instaworld');
    return makeTextResponse(502, 'Bad Gateway');
  });

  const res = await httpRequest('POST', `/api/stores/${activeStoreId}/test-courier`, {
    courier: 'instaworld',
    instaworld_key: 'valid_key_1',
    instaworld_key_backup: '',
    instaworld_key_3: '',
    proxy_url: brokenGasUrl,
  });

  assert.equal(res.status, 200);
  assert.equal(res.json.success, false);
  assert.equal(res.json.valid_count, 0);
  assert.ok(fetchCalls.every((c) => c.url === brokenGasUrl));
});

test('R1.8: Frozen store (is_frozen = 1 and 1i7tnb-bb.myshopify.com) returns HTTP 423 for both instaworld and postex test-courier', async () => {
  for (const storeId of [frozenFlagStoreId, frozenAceStoreId]) {
    for (const courier of ['instaworld', 'postex']) {
      const res = await httpRequest('POST', `/api/stores/${storeId}/test-courier`, { courier });
      assert.equal(res.status, 423, `Expected 423 for store ${storeId} courier ${courier}`);
      assert.equal(res.json.frozen, true);
    }
  }
  assert.equal(fetchCalls.length, 0, 'Frozen stores must not trigger any outbound courier API calls');
});

// ===========================================================================
// SUITE 2: R2 — Security, RBAC & Frozen Store Guards
// ===========================================================================
test('R2.1: public.js removed /poll-diag and /reset-session (both return 404)', async () => {
  const diagRes = await httpRequest('GET', '/api/public/poll-diag');
  assert.equal(diagRes.status, 404);

  const resetRes = await httpRequest('POST', '/api/public/reset-session', { phone: '03001234567' });
  assert.equal(resetRes.status, 404);
});

test('R2.2: public.js /product-video has no hardcoded shpat_ token and rejects frozen shop', async () => {
  const publicSource = fs.readFileSync(path.join(__dirname, '..', 'routes', 'public.js'), 'utf8');
  assert.equal(/shpat_[a-zA-Z0-9]{10,}/.test(publicSource), false, 'public.js must not contain hardcoded shpat_ tokens');
  assert.equal(publicSource.includes('041839-3.myshopify.com'), false, 'public.js must not contain hardcoded shop domain');

  const frozenVideoRes = await httpRequest('GET', '/api/public/product-video?handle=test-item&shop=1i7tnb-bb.myshopify.com');
  assert.ok([403, 423].includes(frozenVideoRes.status), `Expected 403 or 423 for frozen shop, got ${frozenVideoRes.status}`);
  assert.equal(fetchCalls.length, 0);
});

test('R2.3: public.js /confirm-order/:token uses "Confirmed" (not "Confirmed on WhatsApp") and respects non-pending statuses', async () => {
  const pendingToken = 'tok_confirm_pending_1';
  const deliveredToken = 'tok_confirm_delivered_2';

  const ins1 = db
    .prepare(
      `INSERT INTO orders (store_id, shopify_order_id, ref_number, customer_name, phone, price, delivery_status, confirmation_token)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(activeStoreId, '900001', '#9001', 'Bilal Test', '03001112223', 2500, 'Pending', pendingToken);

  const ins2 = db
    .prepare(
      `INSERT INTO orders (store_id, shopify_order_id, ref_number, customer_name, phone, price, delivery_status, confirmation_token)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(activeStoreId, '900002', '#9002', 'Sana Test', '03001112224', 3200, 'Delivered', deliveredToken);

  const res1 = await httpRequest('GET', `/api/public/confirm-order/${pendingToken}`);
  assert.equal(res1.status, 200);
  const row1 = db.prepare('SELECT delivery_status FROM orders WHERE id = ?').get(Number(ins1.lastInsertRowid));
  assert.equal(row1.delivery_status, 'Confirmed');

  const res2 = await httpRequest('GET', `/api/public/confirm-order/${deliveredToken}`);
  assert.equal(res2.status, 200);
  const row2 = db.prepare('SELECT delivery_status FROM orders WHERE id = ?').get(Number(ins2.lastInsertRowid));
  assert.equal(row2.delivery_status, 'Delivered', 'Already delivered order must not be downgraded');
});

test('R2.4: public.js /extension-cancel-booking rejects orders belonging to frozen stores', async () => {
  db.prepare(
    `INSERT INTO orders (store_id, shopify_order_id, ref_number, customer_name, phone, price, delivery_status, tracking_number, courier)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(frozenAceStoreId, '99887766', '#ACE-998', 'Frozen Order', '03009998887', 1500, 'Booked', 'TRK-FROZEN-1', 'PostEx');

  const res = await httpRequest('POST', '/api/public/extension-cancel-booking', { shopify_order_id: '99887766' });
  assert.ok([403, 423].includes(res.status), `Expected 403 or 423 for frozen store order cancel, got ${res.status}`);
  assert.equal(fetchCalls.length, 0);
});

test('R2.5: stores.js enforces admin RBAC (403 for non-admin) while keeping PUT /:id/pickup-defaults accessible', async () => {
  activeUser = { id: 2, role: 'cs', allowed_stores: [activeStoreId] };

  const putStore = await httpRequest('PUT', `/api/stores/${activeStoreId}`, { store_name: 'Hacked' });
  assert.equal(putStore.status, 403);

  const delStore = await httpRequest('DELETE', `/api/stores/${activeStoreId}`);
  assert.equal(delStore.status, 403);

  const regWebhooks = await httpRequest('POST', `/api/stores/${activeStoreId}/register-webhooks`, { appUrl: 'https://example.com' });
  assert.equal(regWebhooks.status, 403);

  const directConnect = await httpRequest('POST', '/api/stores/direct-connect', { shop_domain: 'evil.myshopify.com', access_token: 'shpat_evil' });
  assert.equal(directConnect.status, 403);

  const freezeRoute = await httpRequest('PUT', `/api/stores/${activeStoreId}/freeze`, { is_frozen: 1 });
  assert.equal(freezeRoute.status, 403);

  const pickupDefaults = await httpRequest('PUT', `/api/stores/${activeStoreId}/pickup-defaults`, {
    postex_pickup_code: 'LHE-01',
    default_courier_remarks: 'Call before delivery',
  });
  assert.equal(pickupDefaults.status, 200);
  assert.equal(pickupDefaults.json.success, true);
  assert.equal(pickupDefaults.json.postex_pickup_code, 'LHE-01');
});

test('R2.6: tracking.js endpoints & costSyncService.syncFullCatalog block frozen stores with 423 / frozen: true', async () => {
  for (const storeId of [frozenFlagStoreId, frozenAceStoreId]) {
    for (const endpoint of ['/api/tracking/sync-postex', '/api/tracking/sync-instaworld', '/api/tracking/fetch-shopify', '/api/tracking/sync-all']) {
      const res = await httpRequest('POST', endpoint, { store_id: storeId });
      assert.equal(res.status, 423, `Expected 423 on ${endpoint} for frozen store ${storeId}, got ${res.status}`);
      assert.equal(res.json.frozen, true);
    }

    const syncRes = await costSyncService.syncFullCatalog(storeId);
    assert.equal(syncRes.success, false);
    assert.equal(syncRes.frozen, true);
  }
  assert.equal(fetchCalls.length, 0);
});

// ===========================================================================
// SUITE 3: R2 — Runtime Crash Fixes & 7-Status Integrity
// ===========================================================================
test('R3.1: customer-success.js imports crypto and generates tracking_slug cleanly without ReferenceError', async () => {
  const ins = db
    .prepare(
      `INSERT INTO orders (store_id, shopify_order_id, ref_number, customer_name, phone, price, delivery_status)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(activeStoreId, '777001', '#7771', 'CS Slug User', '03005556667', 1999, 'Pending');
  const orderId = Number(ins.lastInsertRowid);

  // Clear trigger-generated slug to force generateTrackingSlug() execution inside simulate-trigger
  db.prepare('UPDATE orders SET tracking_slug = NULL WHERE id = ?').run(orderId);

  const res = await httpRequest('POST', '/api/customer-success/simulate-trigger', {
    order_id: orderId,
    action: 'SIMULATE_CONFIRM',
  });

  assert.equal(res.status, 200);
  assert.equal(res.json.success, true);
  const updated = db.prepare('SELECT tracking_slug FROM orders WHERE id = ?').get(orderId);
  assert.match(String(updated.tracking_slug || ''), /^tr_[a-f0-9]{8}$/);
});

test('R3.2: statusMapper.isFinalStatus() executes cleanly against isolated DB without ReferenceError', () => {
  assert.equal(statusMapper.isFinalStatus('Delivered'), true);
  assert.equal(statusMapper.isFinalStatus('Cancelled'), true);
  assert.equal(statusMapper.isFinalStatus('Return Received'), true);
  assert.equal(statusMapper.isFinalStatus('In Transit'), false);
  assert.equal(statusMapper.isFinalStatus('Pending'), false);
});

test('R3.3: orderFilterBuilder.getOrderFilters() safely handles missing/undefined store_id without NaN', () => {
  const r1 = getOrderFilters({ query: {} });
  assert.equal(r1.queryParams[0], 1);
  assert.ok(!Number.isNaN(r1.queryParams[0]));
  assert.ok(r1.where.includes('o.store_id = ?'));

  const r2 = getOrderFilters({});
  assert.equal(r2.queryParams[0], 1);
  assert.ok(!Number.isNaN(r2.queryParams[0]));
});

test('R3.4: 7-Status seed integrity & Migration #67 auto-heal preserves final statuses', () => {
  const badMappings = db
    .prepare(
      `SELECT courier, courier_status, erp_status FROM status_mappings
       WHERE LOWER(erp_status) IN ('return in transit', 'return initiated', 'shipper advice', 'attempted', 'refused', 'out for delivery')`
    )
    .all();
  assert.deepEqual(badMappings, [], 'status_mappings must contain zero non-7-core intermediate statuses');

  // Test Migration #67 idempotent auto-heal in an isolated secondary SQLite DB
  const migDbPath = path.join(TMP_DIR, 'mig67_verify.db');
  const backendDir = path.resolve(__dirname, '..');

  // Boot #1: initialize full schema cleanly
  execFileSync(process.execPath, ['-e', "require('./db');"], {
    cwd: backendDir,
    env: { ...process.env, DB_PATH: migDbPath },
    stdio: 'pipe',
  });

  // Seed stuck legacy statuses + final statuses + non-7-status mapping
  const rawConn = new DatabaseSync(migDbPath);
  rawConn.exec(`
    INSERT INTO stores (id, store_name, shop_domain, access_token) VALUES (1, 'Mig Test Store', 'mig-test.myshopify.com', 'shpat_mig_test');
    INSERT INTO orders (store_id, shopify_order_id, ref_number, delivery_status) VALUES
      (1, 'M1', '#M1', 'Return In Transit'),
      (1, 'M2', '#M2', 'Return Initiated'),
      (1, 'M3', '#M3', 'Confirmed on WhatsApp'),
      (1, 'M4', '#M4', 'Delivered'),
      (1, 'M5', '#M5', 'Returned'),
      (1, 'M6', '#M6', 'Return Received'),
      (1, 'M7', '#M7', 'Cancelled');
    INSERT OR REPLACE INTO status_mappings (courier, courier_status, erp_status, is_final)
      VALUES ('TestCourier', 'legacy return transit', 'Return In Transit', 1);
  `);
  rawConn.close();

  // Boot #2: re-run migrations on seeded DB
  const boot2Out = execFileSync(process.execPath, ['-e', "require('./db');"], {
    cwd: backendDir,
    env: { ...process.env, DB_PATH: migDbPath },
    encoding: 'utf8',
  });

  assert.equal(
    /Migration #8.*'Return In Transit'/i.test(boot2Out),
    false,
    'Boot #2 must not ping-pong Migration #8 back to Return In Transit'
  );

  const checkConn = new DatabaseSync(migDbPath, { readOnly: true });
  const statuses = Object.fromEntries(
    checkConn.prepare('SELECT shopify_order_id, delivery_status FROM orders').all().map((r) => [r.shopify_order_id, r.delivery_status])
  );
  const badAfterBoot2 = checkConn
    .prepare(
      `SELECT COUNT(*) AS cnt FROM status_mappings
       WHERE LOWER(erp_status) IN ('return in transit', 'return initiated', 'shipper advice', 'attempted', 'refused', 'out for delivery')`
    )
    .get();
  checkConn.close();

  assert.equal(statuses.M1, 'In Transit');
  assert.equal(statuses.M2, 'In Transit');
  assert.equal(statuses.M3, 'Confirmed');
  assert.equal(statuses.M4, 'Delivered');
  assert.equal(statuses.M5, 'Returned');
  assert.equal(statuses.M6, 'Return Received');
  assert.equal(statuses.M7, 'Cancelled');
  assert.equal(badAfterBoot2.cnt, 0);
});

test('R3.5: DB-IDEM-1 — orders.js migrations preserve Delivered/In Transit across repeated boots with zero hardcoded keys or fetch()', () => {
  const ordersMigSource = fs.readFileSync(path.join(__dirname, '..', 'db', 'migrations', 'orders.js'), 'utf8');
  assert.equal(ordersMigSource.includes('juehwqkpycnowff4spoh'), false, 'orders.js must not contain hardcoded Instaworld key 1');
  assert.equal(ordersMigSource.includes('qxdpk08t2mhrf2ed1sym'), false, 'orders.js must not contain hardcoded Instaworld key 2');
  assert.equal(/\bfetch\s*\(/.test(ordersMigSource), false, 'orders.js migrations must not call external fetch() at boot');

  const idemDbPath = path.join(TMP_DIR, 'db_idem_verify.db');
  const backendDir = path.resolve(__dirname, '..');

  // Initialize full schema
  execFileSync(process.execPath, ['-e', "require('./db');"], {
    cwd: backendDir,
    env: { ...process.env, DB_PATH: idemDbPath },
    stdio: 'pipe',
  });

  const rawConn = new DatabaseSync(idemDbPath);
  rawConn.exec(`
    INSERT INTO stores (id, store_name, shop_domain, access_token) VALUES (1, 'Idem Store', 'idem-test.myshopify.com', 'shpat_idem_test');
    INSERT INTO orders (store_id, shopify_order_id, ref_number, delivery_status, courier_status, tracking_number) VALUES
      (1, 'IDEM-DEL', '#IDEM-DEL', 'Delivered', 'En Route', 'TRK-DEL-9008'),
      (1, 'IDEM-TRN', '#IDEM-TRN', 'In Transit', 'En Route', 'TRK-TRN-9009');
  `);
  rawConn.close();

  const churnRegex = /\[Migration #(19|21|22|24|25|26|28|29|67)\]/i;

  for (const bootLabel of ['Boot #1', 'Boot #2']) {
    const out = execFileSync(process.execPath, ['-e', "require('./db');"], {
      cwd: backendDir,
      env: { ...process.env, DB_PATH: idemDbPath },
      encoding: 'utf8',
    });

    if (bootLabel === 'Boot #2') {
      assert.equal(churnRegex.test(out), false, `Boot #2 must emit zero migration churn logs, got:\n${out}`);
    }

    const checkConn = new DatabaseSync(idemDbPath, { readOnly: true });
    const rows = Object.fromEntries(
      checkConn.prepare('SELECT tracking_number, delivery_status FROM orders').all().map((r) => [r.tracking_number, r.delivery_status])
    );
    checkConn.close();

    assert.equal(rows['TRK-DEL-9008'], 'Delivered', `${bootLabel}: Delivered + En Route must stay Delivered`);
    assert.equal(rows['TRK-TRN-9009'], 'In Transit', `${bootLabel}: In Transit + En Route must stay In Transit`);
  }
});

test('R4.1: Day-Wise Inbound & CS Confirmation Performance — attribution & 1-to-1 Command Center parity', async () => {
  const { reconcileOrderRow } = require('../services/readyTagSync');
  const cols = db.prepare('PRAGMA table_info(orders)').all().map((c) => c.name);
  assert.ok(cols.includes('confirm_source'), 'Migration #69 must add confirm_source column');
  assert.ok(cols.includes('confirmed_at'), 'Migration #69 must add confirmed_at column');

  const stRes = db.prepare('INSERT INTO stores (store_name, shop_domain, access_token) VALUES (?, ?, ?)').run('Confirm Parity Store', 'confirm-parity.local', 'tok_p');
  const sid = Number(stRes.lastInsertRowid);
  activeUser = { id: 1, role: 'admin', allowed_stores: [activeStoreId, sid] };

  const today = new Date(Date.now() + 5 * 3600000).toISOString().slice(0, 10);
  const yest = new Date(Date.now() + 5 * 3600000 - 86400000).toISOString().slice(0, 10);

  const ins = db.prepare(
    `INSERT INTO orders (store_id, shopify_order_id, ref_number, customer_name, phone, price, cost, delivery_status, order_date, confirmation_token, tags)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const o1 = Number(ins.run(sid, 'CP-1', '#CP1', 'A', '03001111111', 2000, 800, 'Pending', today, 'tok_cp_email_1', '').lastInsertRowid);
  const o2 = Number(ins.run(sid, 'CP-2', '#CP2', 'B', '03001111112', 2000, 800, 'Pending', today, 'tok_cp_wa_1', '').lastInsertRowid);
  const o3 = Number(ins.run(sid, 'CP-3', '#CP3', 'C', '03001111113', 2000, 800, 'Pending', today, 'tok_cp_tag_wa', 'Inbound Confirmed').lastInsertRowid);
  const o4 = Number(ins.run(sid, 'CP-4', '#CP4', 'D', '03001111114', 2000, 800, 'Confirmed', today, 'tok_cp_cs', 'Ready to Book').lastInsertRowid);
  const o5 = Number(ins.run(sid, 'CP-5', '#CP5', 'E', '03001111115', 2000, 800, 'Delivered', today, 'tok_cp_man', 'PostEx').lastInsertRowid);
  const o6 = Number(ins.run(sid, 'CP-6', '#CP6', 'F', '03001111116', 2000, 800, 'Pending', today, 'tok_cp_pend', '').lastInsertRowid);
  const o7 = Number(ins.run(sid, 'CP-7', '#CP7', 'G', '03001111117', 2000, 800, 'Cancelled', today, 'tok_cp_canc', '').lastInsertRowid);
  const o8 = Number(ins.run(sid, 'CP-8', '#CP8', 'H', '03001111118', 2000, 800, 'Delivered', yest, 'tok_cp_yest', 'Email Confirmed').lastInsertRowid);

  db.prepare(
    'INSERT INTO cs_call_logs (store_id, order_id, agent_name, channel, outcome, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run(sid, o4, 'Ali', 'sim', 'confirmed', 'ok', `${today} 12:00:00`);

  reconcileOrderRow(db.prepare('SELECT id, store_id, shopify_order_id, tags, tracking_number, delivery_status, confirm_source FROM orders WHERE id = ?').get(o3), { pushToShopify: false });
  reconcileOrderRow(db.prepare('SELECT id, store_id, shopify_order_id, tags, tracking_number, delivery_status, confirm_source FROM orders WHERE id = ?').get(o8), { pushToShopify: false });

  const rEmail = await httpRequest('GET', '/api/public/confirm-order/tok_cp_email_1');
  assert.equal(rEmail.status, 200);
  const rWa = await httpRequest('GET', '/api/public/confirm-order/tok_cp_wa_1?source=wa');
  assert.equal(rWa.status, 200);

  assert.equal(db.prepare('SELECT confirm_source FROM orders WHERE id = ?').get(o1).confirm_source, 'inbound_email');
  assert.equal(db.prepare('SELECT confirm_source FROM orders WHERE id = ?').get(o2).confirm_source, 'inbound_wa');
  assert.equal(db.prepare('SELECT confirm_source FROM orders WHERE id = ?').get(o3).confirm_source, 'inbound_wa');
  assert.equal(db.prepare('SELECT confirm_source FROM orders WHERE id = ?').get(o8).confirm_source, 'inbound_email');

  const dashRes = await httpRequest('GET', `/api/stores/${sid}/ops-dashboard?range=7d&refresh=1`);
  assert.equal(dashRes.status, 200);
  const days = dashRes.json?.confirmationDaily?.days || [];
  assert.equal(days.length, 2);

  const countByFilter = (status, startDate, endDate) => {
    const { where, queryParams } = getOrderFilters({ query: { store_id: sid, status, start_date: startDate, end_date: endDate } });
    return db.prepare(`SELECT COUNT(*) AS c FROM orders o WHERE ${where}`).get(...queryParams).c;
  };

  for (const row of days) {
    assert.equal(row.total_orders, countByFilter('All Statuses', row.date, row.date));
    assert.equal(row.inbound_total, countByFilter('[INBOUND CONFIRMED]', row.date, row.date));
    assert.equal(row.inbound_email, countByFilter('[EMAIL CONFIRMED]', row.date, row.date));
    assert.equal(row.inbound_wa, countByFilter('[WA INBOUND CONFIRMED]', row.date, row.date));
    assert.equal(row.cs_confirmed, countByFilter('[CS CONFIRMED]', row.date, row.date));
    assert.equal(row.manual_confirmed, countByFilter('[MANUAL CONFIRMED]', row.date, row.date));
    assert.equal(row.total_confirmed, countByFilter('[ALL CONFIRMED]', row.date, row.date));
    assert.equal(row.pending, countByFilter('Pending', row.date, row.date));
    assert.equal(row.cancelled, countByFilter('[CANCELLED ALL]', row.date, row.date));
    assert.equal(row.inbound_total + row.cs_confirmed + row.manual_confirmed + row.pending + row.cancelled, row.total_orders);
  }

  const todayRow = days.find((d) => d.date === today);
  assert.equal(todayRow.total_orders, 7);
  assert.equal(todayRow.inbound_email, 1);
  assert.equal(todayRow.inbound_wa, 2);
  assert.equal(todayRow.inbound_total, 3);
  assert.equal(todayRow.cs_confirmed, 1);
  assert.equal(todayRow.manual_confirmed, 1);
  assert.equal(todayRow.pending, 1);
  assert.equal(todayRow.cancelled, 1);

  const cpRes = await httpRequest('GET', `/api/stores/${sid}/confirmation-performance?start_date=${yest}&end_date=${today}`);
  assert.equal(cpRes.status, 200);
  assert.equal(cpRes.json?.days?.length, 2);
});

test('R4.2: Smart Inbound Bridge Redirect (/inbound-confirm-redirect) — instant email confirm, early Thank-You click queue, bot & frozen guards, no open redirect', async () => {
  const { reconcileByShopifyId } = require('../services/readyTagSync');
  const today = new Date(Date.now() + 5 * 3600000).toISOString().slice(0, 10);

  const brStore = db.prepare('INSERT INTO stores (store_name, shop_domain, access_token) VALUES (?, ?, ?)').run('Bridge Store', 'bridge-test.local', 'tok_b');
  const brSid = Number(brStore.lastInsertRowid);

  // 1. Existing Pending order -> Email click -> 302 to wa.me + Confirmed + inbound_email
  const insEmail = db.prepare(
    `INSERT INTO orders (store_id, shopify_order_id, ref_number, customer_name, phone, price, cost, delivery_status, order_date, tags)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(brSid, '888001', '#BR-1', 'Email Buyer', '03001234567', 2500, 900, 'Pending', today, '');
  const emailOid = Number(insEmail.lastInsertRowid);

  const res1 = await httpRequest(
    'GET',
    '/api/public/inbound-confirm-redirect?shop=bridge-test.local&oid=888001&order=%23BR-1&source=email&wa=923196926012&text=Salam%20confirm'
  );
  assert.equal(res1.status, 302);
  assert.ok(String(res1.headers.location || '').startsWith('https://wa.me/923196926012?text='), `Unexpected redirect: ${res1.headers.location}`);
  const after1 = db.prepare('SELECT delivery_status, confirm_source, tags FROM orders WHERE id = ?').get(emailOid);
  assert.equal(after1.delivery_status, 'Confirmed');
  assert.equal(after1.confirm_source, 'inbound_email');
  assert.ok(String(after1.tags).includes('Email Confirmed'));
  assert.ok(String(after1.tags).includes('Ready to Book'));

  // 2. Early Thank-You click BEFORE order arrives in SQLite -> queued -> auto-matched when webhook inserts order
  const resEarly = await httpRequest(
    'GET',
    '/api/public/inbound-confirm-redirect?shop=bridge-test.local&oid=888002&order=%23BR-2&source=thankyou&wa=03196926012&text=Confirm%20me'
  );
  assert.equal(resEarly.status, 302);
  assert.ok(String(resEarly.headers.location || '').startsWith('https://wa.me/923196926012?text='));
  const pendingClick = db.prepare('SELECT * FROM inbound_confirm_clicks WHERE shopify_order_id = ?').get('888002');
  assert.ok(pendingClick && pendingClick.matched_order_id === null, 'Early click must be queued unmatched');

  const insEarly = db.prepare(
    `INSERT INTO orders (store_id, shopify_order_id, ref_number, customer_name, phone, price, cost, delivery_status, order_date, tags)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(brSid, '888002', '#BR-2', 'Early Buyer', '03007654321', 3100, 1000, 'Pending', today, '');
  const earlyOid = Number(insEarly.lastInsertRowid);
  reconcileByShopifyId(brSid, '888002');

  const afterEarly = db.prepare('SELECT delivery_status, confirm_source, tags FROM orders WHERE id = ?').get(earlyOid);
  assert.equal(afterEarly.delivery_status, 'Confirmed');
  assert.equal(afterEarly.confirm_source, 'inbound_wa');
  assert.ok(String(afterEarly.tags).includes('Inbound Confirmed'));
  const matchedClick = db.prepare('SELECT matched_order_id FROM inbound_confirm_clicks WHERE shopify_order_id = ?').get('888002');
  assert.equal(matchedClick.matched_order_id, earlyOid);

  // 3. Preview bot & HEAD must NOT mutate DB
  const insBot = db.prepare(
    `INSERT INTO orders (store_id, shopify_order_id, ref_number, customer_name, phone, price, cost, delivery_status, order_date, tags)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(brSid, '888003', '#BR-3', 'Bot Buyer', '03005555555', 1800, 600, 'Pending', today, '');
  const botOid = Number(insBot.lastInsertRowid);

  const resHead = await httpRequest('HEAD', '/api/public/inbound-confirm-redirect?shop=bridge-test.local&oid=888003&source=email&wa=923196926012');
  assert.equal(resHead.status, 200);
  const resBot = await httpRequest('GET', '/api/public/inbound-confirm-redirect?shop=bridge-test.local&oid=888003&source=email&wa=923196926012', null, { 'User-Agent': 'WhatsApp/2.23.20 A' });
  assert.equal(resBot.status, 302);
  assert.equal(db.prepare('SELECT delivery_status, confirm_source FROM orders WHERE id = ?').get(botOid).delivery_status, 'Pending');

  // 4. Frozen store order must NOT be mutated
  const insFrozen = db.prepare(
    `INSERT INTO orders (store_id, shopify_order_id, ref_number, customer_name, phone, price, cost, delivery_status, order_date, tags)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(frozenAceStoreId, '888004', '#BR-4', 'Frozen Buyer', '03004444444', 1800, 600, 'Pending', today, '');
  const frozenOid = Number(insFrozen.lastInsertRowid);
  const resFrz = await httpRequest('GET', '/api/public/inbound-confirm-redirect?shop=1i7tnb-bb.myshopify.com&oid=888004&source=email&wa=923196926012');
  assert.equal(resFrz.status, 302);
  assert.equal(db.prepare('SELECT delivery_status FROM orders WHERE id = ?').get(frozenOid).delivery_status, 'Pending');

  // 5. Open-redirect protection: non-phone wa param must NEVER redirect to arbitrary URL
  const resEvil = await httpRequest('GET', '/api/public/inbound-confirm-redirect?wa=https://evil.example.com&order=%23BR-9');
  assert.equal(resEvil.status, 200);
  assert.equal(resEvil.headers.location, undefined);
});
