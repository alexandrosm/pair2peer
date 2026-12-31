// Service worker: precaches the app so it starts with no network at all after the first visit.
// scripts/build.mjs fills in BUILD and ASSETS; a changed BUILD is what makes browsers update.

const BUILD = 'dev';
const ASSETS = ['./'];
const CACHE = `pair2peer-${BUILD}`;

self.addEventListener('install', event => {
  // cache: 'reload' skips the HTTP cache, so a fresh deploy is never mixed with stale files.
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(ASSETS.map(url => new Request(url, { cache: 'reload' })))));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith('pair2peer') && key !== CACHE) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

// The page asks for this when nothing is in progress (see src/pwa.js).
self.addEventListener('message', event => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const navigation = request.mode === 'navigate';
    const hit = await cache.match(request, { ignoreSearch: navigation });
    // There are other pages here as well, such as example/. They aren't kept, so without a network it's the app instead.
    return hit || fetch(request).catch(async err => (navigation && await cache.match('./')) || Promise.reject(err));
  })());
});
