// TRACE Wholesale PWA Service Worker — Fast App Shell + Offline Read-Only Support
// Version & Precache list are auto-stamped by build_script.js on every production build so deploys NEVER stay stale.
const SW_VERSION = 'trace-ws-pwa-build-1798224154070';
const PRECACHE_URLS = ["/index.html","/wholesale-manifest.webmanifest","/favicon.svg","/icons/ws-192.png","/icons/ws-512.png","/assets/UiIcon-DlP4Wnyq.js","/assets/WholesaleManager-DpUshSTC.js","/assets/WholesaleMobileApp-CFQOPxWd.js","/assets/WholesalePartySearchSelect-CdvfntIn.js","/assets/WholesaleSessionBar-YrhE5PCD.js","/assets/index-BJ7qMI93.css","/assets/index-DiptOUJ-.js"];
const NAV_NETWORK_TIMEOUT_MS = 2500;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SW_VERSION)
      .then((cache) => Promise.allSettled(
        PRECACHE_URLS.map((url) =>
          fetch(url, { cache: 'no-cache' })
            .then((res) => (res && res.ok ? cache.put(url, res) : null))
            .catch(() => null)
        )
      ))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== SW_VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function isStaticCacheablePath(pathname) {
  return (
    pathname.startsWith('/assets/') ||
    pathname.startsWith('/icons/') ||
    pathname === '/favicon.svg' ||
    pathname === '/wholesale-manifest.webmanifest'
  );
}

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  // NEVER cache live ERP APIs, SSE streams, downloads, or version.json inside Service Worker.
  if (
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/downloads/') ||
    url.pathname === '/version.json'
  ) {
    return;
  }

  // 1) SPA Navigation: Network-First with fast 2.5s timeout -> instant cached App Shell in basement / dead signal!
  if (event.request.mode === 'navigate') {
    event.respondWith((async () => {
      const cache = await caches.open(SW_VERSION);
      const cachedShell = (await cache.match('/index.html')) || (await cache.match('/wholesale')) || (await cache.match('/'));

      const networkPromise = fetch(event.request)
        .then((res) => {
          if (res && res.ok && res.type === 'basic') {
            cache.put('/index.html', res.clone()).catch(() => {});
          }
          return res;
        })
        .catch(() => null);

      if (cachedShell) {
        const raceWinner = await Promise.race([
          networkPromise,
          new Promise((resolve) => setTimeout(() => resolve('TIMEOUT'), NAV_NETWORK_TIMEOUT_MS))
        ]);
        if (raceWinner && raceWinner !== 'TIMEOUT') return raceWinner;
        return cachedShell;
      }

      const fresh = await networkPromise;
      if (fresh) return fresh;

      return new Response(
        '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>TRACE Wholesale — Offline</title><style>body{font-family:system-ui,sans-serif;background:#0f172a;color:#f8fafc;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:24px;text-align:center}.card{max-width:340px;background:#1e293b;border:1px solid #334155;border-radius:16px;padding:28px}button{margin-top:16px;padding:12px 20px;border-radius:10px;border:0;background:#4f46e5;color:#fff;font-weight:700;font-size:15px}</style></head><body><div class="card"><h2>📡 Internet Off Hai</h2><p style="color:#94a3b8;font-size:14px">App ko pehli dafa internet par open karein taake offline read-only cache save ho sake.</p><button onclick="location.reload()">🔄 Retry</button></div></body></html>',
        { headers: { 'Content-Type': 'text/html; charset=utf-8' } }
      );
    })());
    return;
  }

  // 2) Content-hashed Vite JS/CSS bundles & PWA Icons: Cache-First (instant <5ms load, immutable per build hash)
  if (isStaticCacheablePath(url.pathname)) {
    event.respondWith((async () => {
      const cache = await caches.open(SW_VERSION);
      const cached = await cache.match(event.request);
      if (cached) return cached;
      try {
        const res = await fetch(event.request);
        if (res && res.ok && res.type === 'basic') {
          cache.put(event.request, res.clone()).catch(() => {});
        }
        return res;
      } catch (err) {
        throw err;
      }
    })());
  }
});
