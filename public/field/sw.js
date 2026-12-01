// Service worker for the field app.
// Strategy: cache the small app shell on install; serve it cache-first so the app
// opens with no signal. API calls are never cached; the client queues them in
// IndexedDB instead. Bump CACHE when shell files change so phones get the update.
const CACHE = 'srca-field-v1';
const SHELL = ['/field/', '/field/app.js', '/css/site.css', '/field/manifest.webmanifest'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.pathname.startsWith('/field/api/')) return;
  event.respondWith(caches.match(event.request).then((hit) => hit || fetch(event.request)));
});
