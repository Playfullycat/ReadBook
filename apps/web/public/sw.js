const CACHE_NAME = 'readbook-shell-v4';
const MAX_ASSET_CACHE_ENTRIES = 80;
const PRECACHE_URLS = [
  '/manifest.webmanifest',
  '/favicon.svg',
  '/apple-touch-icon.png',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png'
];

function isCacheableStaticResponse(response, pathname) {
  if (!response || !response.ok) return false;
  const ct = (response.headers.get('content-type') || '').toLowerCase();
  if (pathname !== '/' && ct.includes('text/html')) {
    return false;
  }
  return true;
}

async function pruneAssetCache(cache) {
  const keys = await cache.keys();
  const assetKeys = keys.filter((req) => new URL(req.url).pathname.startsWith('/assets/'));
  const excess = assetKeys.length - MAX_ASSET_CACHE_ENTRIES;
  for (let i = 0; i < excess; i += 1) {
    await cache.delete(assetKeys[i]);
  }
}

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
            '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>ReadBook 离线提示</title></head><body style="font-family:system-ui,sans-serif;background:#faf7f0;color:#1f1b16;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:24px;text-align:center"><div><h2 style="margin:0 0 8px">当前无法连接 ReadBook 服务</h2><p style="margin:0 0 16px;color:#5c5347;font-size:14px">请检查网络连接或确认服务端容器正在运行后刷新重试。</p><button onclick="location.reload()" style="background:#0f766e;color:#fff;border:0;border-radius:10px;padding:10px 20px;font-size:14px;cursor:pointer">重新连接</button></div></body></html>',
            { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
          );
        })
    );
    return;
  }

  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached) return cached;
        return fetch(request).then((response) => {
          if (isCacheableStaticResponse(response, url.pathname)) {
            const copy = response.clone();
            caches
              .open(CACHE_NAME)
              .then(async (cache) => {
                await cache.put(request, copy);
                await pruneAssetCache(cache);
              })
              .catch(() => undefined);
          }
          return response;
        });
      })
    );
    return;
  }

  if (url.pathname.startsWith('/icons/') || PRECACHE_URLS.includes(url.pathname)) {
    event.respondWith(
      caches.match(request).then((cached) => {
        const networkFetch = fetch(request)
          .then((response) => {
            if (isCacheableStaticResponse(response, url.pathname)) {
              const copy = response.clone();
              caches
                .open(CACHE_NAME)
                .then((cache) => cache.put(request, copy))
                .catch(() => undefined);
            }
            return response;
          })
          .catch(() => cached);
        return cached || networkFetch;
      })
    );
  }
});
