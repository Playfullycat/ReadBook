// ReadBook PWA Service Worker
// Designed for desktop/mobile app installability and safe asset caching:
// - Never intercepts /api/* (preserves SSE streaming, auth cookies, TTS audio, and live SQLite data)
// - Never intercepts Vite dev HMR modules (/@vite, /src, /node_modules)
// - Network-first for HTML navigations so Docker upgrades take effect immediately on reload
// - Cache-first for content-hashed static bundles (/assets/*) and app icons

const CACHE_NAME = 'readbook-shell-v1';
const PRECACHE_URLS = [
  '/manifest.webmanifest',
  '/favicon.svg',
  '/apple-touch-icon.png',
  '/icons/icon-192.png',
  '/icons/icon-512.png'
];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .catch(() => undefined)
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Never touch backend APIs, SSE streams, range media requests, or Vite dev internals
  if (
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/@') ||
    url.pathname.startsWith('/src/') ||
    url.pathname.startsWith('/node_modules/') ||
    request.headers.get('accept')?.includes('text/event-stream') ||
    request.headers.has('range')
  ) {
    return;
  }

  // HTML page navigations: always try live network first, fall back to cached shell when offline
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches
              .open(CACHE_NAME)
              .then((cache) => cache.put('/', copy))
              .catch(() => undefined);
          }
          return response;
        })
        .catch(async () => {
          const cached = (await caches.match(request)) || (await caches.match('/'));
          if (cached) return cached;
          return new Response(
            '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>ReadBook 离线提示</title></head><body style="font-family:system-ui,sans-serif;background:#f6f1e7;color:#1f2933;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:24px;text-align:center"><div><h2 style="margin:0 0 8px">当前无法连接 ReadBook 服务</h2><p style="margin:0 0 16px;color:#5f6c72;font-size:14px">请检查网络连接或确认服务端容器正在运行后刷新重试。</p><button onclick="location.reload()" style="background:#0f766e;color:#fff;border:0;border-radius:10px;padding:10px 20px;font-size:14px;cursor:pointer">重新连接</button></div></body></html>',
            { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
          );
        })
    );
    return;
  }

  // Immutable hashed bundles & static icons: cache-first with background fill
  if (
    url.pathname.startsWith('/assets/') ||
    url.pathname.startsWith('/icons/') ||
    PRECACHE_URLS.includes(url.pathname)
  ) {
    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached) return cached;
        return fetch(request).then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches
              .open(CACHE_NAME)
              .then((cache) => cache.put(request, copy))
              .catch(() => undefined);
          }
          return response;
        });
      })
    );
  }
});
