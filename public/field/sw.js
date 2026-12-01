// Service worker for the field app (plan §6).
//
// Strategy:
//   * The app shell (HTML, CSS, JS modules, icons, manifest) is downloaded
//     once at install and served CACHE-FIRST, so the app opens with no signal.
//   * /field/api/* is NETWORK-ONLY and never cached: the agent's data lives in
//     IndexedDB, and a cached API answer on a shared phone could show one
//     agent another agent's data.
//   * Anything else (e.g. signed photo URLs) goes to the network.
//
// Updating: bump CACHE_VERSION whenever a shell file changes. The new worker
// installs alongside the old one and WAITS; the page shows "Update ready, tap
// to reload". We don't skipWaiting() on our own, because swapping the code
// under a half-filled form could break it.
const CACHE_VERSION = 'srca-field-v5';

const SHELL = [
  '/field/',
  // Shared stylesheets (Ash's). Outside /field/ but needed offline, so they
  // are precached too. A change to either needs a CACHE_VERSION bump.
  '/css/tokens.css',
  '/css/components.css',
  '/field/field.css',
  '/field/manifest.webmanifest',
  '/field/icons/icon-192.png',
  '/field/icons/icon-512.png',
  '/field/vendor/idb.js',
  '/field/js/app.js',
  '/field/js/api.js',
  '/field/js/consent.js',
  '/field/js/db.js',
  '/field/js/forms.js',
  '/field/js/gps.js',
  '/field/js/photo.js',
  '/field/js/pin.js',
  '/field/js/router.js',
  '/field/js/screens.js',
  '/field/js/sync-engine.js',
  '/field/js/ui.js',
  '/field/js/validate.js',
];

// The privacy policy is written by the public-site team (plan §4). Cached
// best-effort: if the page doesn't exist yet, install must still succeed.
const OPTIONAL = ['/privacy'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_VERSION);
      // cache: 'reload' skips the browser's HTTP cache. express.static sends
      // max-age=1 day, so without this a new worker could cache yesterday's
      // copy of a file under today's version.
      await cache.addAll(SHELL.map((url) => new Request(url, { cache: 'reload' })));
      await Promise.all(
        OPTIONAL.map((url) =>
          fetch(url, { cache: 'reload' })
            .then((res) => (res.ok ? cache.put(url, res) : null))
            .catch(() => null)
        )
      );
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k.startsWith('srca-field-') && k !== CACHE_VERSION).map((k) => caches.delete(k)));
      await self.clients.claim();
    })()
  );
});

// The page asks the waiting worker to take over after the agent taps
// "Update ready, tap to reload".
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/field/api/')) return; // network-only

  // Every page navigation inside the app gets the one cached index.html;
  // the hash (#/new, #/me...) picks the screen on the phone.
  if (req.mode === 'navigate' && url.pathname.startsWith('/field')) {
    event.respondWith(caches.match('/field/').then((hit) => hit || fetch(req)));
    return;
  }

  event.respondWith(
    caches.match(req, { ignoreSearch: true }).then((hit) => hit || fetch(req))
  );
});

// Phase 2 adds: self.addEventListener('sync', ...) for Background Sync.
