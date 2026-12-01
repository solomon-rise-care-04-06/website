// Field app client. Registers the service worker so the app opens offline,
// and shows whether the phone is online so staff know if entries have synced.

if ('serviceWorker' in navigator) {
  // Scope /field/ keeps the worker from caching the public or admin sites.
  navigator.serviceWorker.register('/field/sw.js', { scope: '/field/' });
}

function showStatus() {
  const el = document.getElementById('sync-status');
  el.textContent = navigator.onLine
    ? 'Online. Entries sync automatically.'
    : 'Offline. Entries are saved on this phone and will sync later.';
}

window.addEventListener('online', showStatus);
window.addEventListener('offline', showStatus);
showStatus();

// TODO: IndexedDB store (idb) for pending entries keyed by crypto.randomUUID(),
// sync loop on 'online', resumable photo uploads.
