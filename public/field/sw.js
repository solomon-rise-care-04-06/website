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
// A MODULE worker (registered with type: 'module' in app.js), so it can
// import the page's own sync engine for Background Sync below.
import { syncNow } from './js/sync-engine.js';
import * as store from './js/db.js';

const CACHE_VERSION = 'srca-field-v33';

const SHELL = [
  '/field/',
  // Shared stylesheets (Ash's). Outside /field/ but needed offline, so they
  // are precached too. A change to either needs a CACHE_VERSION bump.
  '/css/tokens.css',
  '/css/components.css',
  '/field/field.css',
  // The ONE web font (31 KB woff2, weights 300-350) and the brand symbol,
  // both outside /field/. Precached so they download once, on install.
  // Never the 113 KB NunitoSans-250.ttf.
  '/fonts/NunitoSans-300-350.woff2',
  '/brand/03-symbol-only.svg',
  '/field/manifest.webmanifest',
  '/field/icons/icon-192.png',
  '/field/icons/icon-512.png',
  '/field/vendor/idb.js',
  '/field/js/app.js',
  '/field/js/api.js',
  '/field/js/canonical.js',
  '/field/js/card-format.js',
  '/field/js/coach.js',
  '/field/js/coach-match.js',
  '/field/js/payload.js',
  '/field/js/consent.js',
  '/field/js/db.js',
  '/field/js/diagnose.js',
  '/field/js/forms.js',
  '/field/js/gps.js',
  '/field/js/photo.js',
  '/field/js/place-filter.js',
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

// Background Sync (plan §3.3): Chrome fires this when the phone has a
// connection again, even if the app was closed. It runs the SAME syncNow as
// the page; the Web Lock inside it means the page and this worker never
// sync at the same time. Only the agent who last used the phone is synced
// (their token is in IndexedDB); other agents on a shared phone sync next
// time they unlock.
self.addEventListener('sync', (event) => {
  if (event.tag !== 'srca-sync') return;
  event.waitUntil((async () => {
    const uid = await store.currentUserId();
    const user = uid ? await store.getUser(uid) : null;
    if (!user?.token) return;
    const res = await syncNow(user, { reason: 'background' });
    // Tell any open page to redraw its banner and statuses.
    for (const client of await self.clients.matchAll({ type: 'window' })) client.postMessage({ type: 'SYNC_DONE' });
    // Throwing makes Chrome retry the sync event later with its own backoff.
    if (!res.ok && !res.skipped) throw res.error || new Error('sync failed');
  })());
});
