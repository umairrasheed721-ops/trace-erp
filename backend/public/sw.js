// TRACE Wholesale PWA Service Worker — Strict Network-First (Zero Stale Cache / Zero API Caching)
const SW_VERSION = 'trace-ws-pwa-v1';

self.addEventListener('install', (event) => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== SW_VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Pure network pass-through so ERP JS bundles, version.json, SSE streams, and live APIs are NEVER stale.
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname === '/version.json') return;

  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request).catch(() =>
        new Response(
          '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>TRACE Wholesale — Offline</title><style>body{font-family:system-ui,sans-serif;background:#0f172a;color:#f8fafc;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:24px;text-align:center}.card{max-width:340px;background:#1e293b;border:1px solid #334155;border-radius:16px;padding:28px}button{margin-top:16px;padding:12px 20px;border-radius:10px;border:0;background:#4f46e5;color:#fff;font-weight:700;font-size:15px}</style></head><body><div class="card"><h2>📡 Internet Off Hai</h2><p style="color:#94a3b8;font-size:14px">TRACE Wholesale live data ke liye internet on kar ke Retry dabayein.</p><button onclick="location.reload()">🔄 Retry</button></div></body></html>',
          { headers: { 'Content-Type': 'text/html; charset=utf-8' } }
        )
      )
    );
  }
});
