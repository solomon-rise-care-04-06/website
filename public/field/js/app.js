// Field app entry point: start-up, who's signed in, locking, routing and
// the sync triggers. (Python equivalent: the Flask app factory plus the
// before_request hooks.)
//
// Start-up order:
//   1. register the service worker (so next time the app opens offline)
//   2. ask Chrome to keep our storage (navigator.storage.persist)
//   3. find the current agent on this phone:
//        no token -> Sign in      token but no PIN -> Set PIN
//        otherwise -> Unlock with PIN
//   4. once unlocked: route by the hash and run a sync (bootstrap)
import { h, render, toast, announce, confirmDialog } from './ui.js';
import * as store from './db.js';
import { api, onAuthFailure } from './api.js';
import { parseHash, go, markTab, getLeaveGuard, setLeaveGuard, takeEntryPrefill } from './router.js';
import { startIdleTimer } from './pin.js';
import { syncNow, onSyncStatus, backoffDelay } from './sync-engine.js';
// The entry form and the Coach load when first opened, not at start-up:
// the sign-in screen doesn't need them, and on Slow 3G their ~29 KB (with
// what they import) delayed it (Lighthouse, Phase 6). The service worker
// precaches both, so they still open offline.
const entryForm = async (opts) => (await import('./forms.js')).entryForm(opts);
const coachModule = () => import('./coach.js');
const coachScreen = async (opts) => (await coachModule()).coachScreen(opts);
const coachCardScreen = async (opts) => (await coachModule()).coachCardScreen(opts);
const diagnoseScreen = async (opts) => (await coachModule()).diagnoseScreen(opts);
// The badge is a nice-to-have: if the module can't load, just skip it.
const updateCoachBadge = (user) => coachModule().then((m) => m.updateCoachBadge(user)).catch(() => {});
import * as screens from './screens.js';

const state = { user: null, unlocked: false, sync: { syncing: false, lastError: null } };
const tabs = document.getElementById('tabs');
const brand = document.getElementById('field-brand');
if (brand) {
  const name = brand.querySelector('span');
  const mobileName = name.textContent;
  const desktopHeader = matchMedia('(min-width: 56rem)');
  const updateBrand = () => {
    name.textContent = desktopHeader.matches ? 'SR&C' : mobileName;
    if (desktopHeader.matches) {
      brand.setAttribute('href', '#/home');
      brand.setAttribute('aria-label', 'SR&C Field App home');
    } else {
      brand.removeAttribute('href');
      brand.removeAttribute('aria-label');
    }
  };
  desktopHeader.addEventListener('change', updateBrand);
  updateBrand();
}

// ---------------------------------------------------------------------------
// Service worker + "Update ready" toast
// ---------------------------------------------------------------------------
async function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  // Scope /field/ keeps the worker away from the public and admin sites.
  // type: 'module' lets the worker import the same sync-engine.js the page
  // uses, so a Background Sync can run a full sync with the app closed
  // (Chrome on Android, our target, supports module service workers).
  const reg = await navigator.serviceWorker.register('/field/sw.js', { scope: '/field/', type: 'module' });
  // The worker finished a Background Sync: refresh what's on screen.
  navigator.serviceWorker.addEventListener('message', (event) => {
    if (event.data?.type === 'SYNC_DONE' && state.unlocked) {
      screens.refreshBanner(state.user, state.sync);
      const { name, params } = parseHash();
      if (name === 'home' || (name === 'entry' && params[1] !== 'edit')) route();
    }
  });
  const hadController = !!navigator.serviceWorker.controller;
  const offerUpdate = (worker) => toast('Update ready.', {
    label: 'Tap to reload',
    onClick: () => worker.postMessage({ type: 'SKIP_WAITING' }),
  });
  if (reg.waiting && hadController) offerUpdate(reg.waiting);
  reg.addEventListener('updatefound', () => {
    const worker = reg.installing;
    worker?.addEventListener('statechange', () => {
      if (worker.state === 'installed' && navigator.serviceWorker.controller) offerUpdate(worker);
    });
  });
  // Reload once the new worker takes over. Not on the very first install
  // (there was no old version to replace).
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloading) return;
    reloading = true;
    location.reload();
  });
}

// ---------------------------------------------------------------------------
// Signed-in state
// ---------------------------------------------------------------------------
function showTabs(show) {
  tabs.hidden = !show;
}

async function startAs(user, { message } = {}) {
  state.user = user;
  state.unlocked = false;
  showTabs(false);
  if (!user || !user.token) {
    const others = (await store.allUsers()).filter((u) => u.token && u.pin_hash && u.user_id !== user?.user_id);
    if (others.length && !message) return pickUser();
    return screens.signInScreen({ onSignedIn: (u) => startAs(u), message });
  }
  if (!user.pin_hash) {
    return screens.setPinScreen({ user, onDone: (u) => unlocked(u) });
  }
  lock();
}

function lock() {
  if (!state.user) return;
  scheduleNext(null);
  state.unlocked = false;
  showTabs(false);
  screens.showLock({
    user: state.user,
    onUnlock: (u) => unlocked(u),
    onSignedOut: (msg) => startAs(state.user, { message: msg }),
    onSwitch: () => pickUser(),
  });
}

async function unlocked(user) {
  state.user = user;
  state.unlocked = true;
  await store.setCurrentUserId(user.user_id);
  showTabs(true);
  if (!location.hash || location.hash === '#/') location.hash = '#/home';
  else route();
  updateCoachBadge(user);
  runSync('open');
}

async function pickUser() {
  state.unlocked = false;
  showTabs(false);
  await screens.switchUserScreen({
    onPick: async (u) => {
      state.user = u;
      await store.setCurrentUserId(u.user_id);
      lock();
    },
    onNewSignIn: () => screens.signInScreen({ onSignedIn: (u) => startAs(u) }),
  });
}

async function signOut() {
  const user = state.user;
  // Tell the server to revoke this token (best effort: offline, the token
  // simply stays unused on the phone until it expires).
  try { await api('/logout', { method: 'POST', token: user.token }); } catch { /* offline is fine */ }
  // Forget the token and PIN; KEEP the agent's entries so nothing is lost.
  Object.assign(user, { token: null, pin_hash: null, pin_salt: null, pin_fails: 0 });
  await store.putUser(user);
  announce('Signed out.');
  startAs(user, { message: 'You are signed out. Any unsent entries are still on this phone.' });
}

// The server said this token is no good (revoked by an admin, expired).
onAuthFailure(async (err) => {
  const user = state.user;
  if (!user) return;
  Object.assign(user, { token: null, pin_hash: null, pin_salt: null });
  await store.putUser(user);
  const message = err.code === 'revoked'
    ? 'This phone was signed out by an admin. Your unsent entries are still here and will send after you sign in.'
    : 'Your sign-in has expired. Please sign in again. Your unsent entries are still here.';
  startAs(user, { message });
});

// ---------------------------------------------------------------------------
// Routing
// ---------------------------------------------------------------------------
// The route on screen, and its place in the history. Every history entry
// the app shows gets a number (history.state.idx), so when the agent tries
// to leave a form with unsaved changes we can undo the move exactly: a new
// entry (tab or link tap) has no number yet and is undone with back(); a
// Back or Forward press lands on a numbered entry and is undone by going the
// other way. No duplicate entries are left behind.
let shownHash = location.hash;
let shownIdx = 0;
let leavingAnyway = false;

async function route() {
  if (!state.unlocked) return;
  const guard = getLeaveGuard();
  // Only this agent's own form, still on screen, counts. A different agent
  // signing in on a shared phone never sees someone else's half-typed entry.
  const keepable = guard && guard.userId === state.user?.user_id && guard.isOnScreen() && guard.isDirty();
  if (keepable && !leavingAnyway) {
    // Back on the form's own route (after unlocking the PIN screen, or the
    // undo below): keep the form exactly as it is.
    if (location.hash === shownHash) { markTab(parseHash().name); return; }
    const target = location.hash;
    const idx = history.state?.idx;
    if (idx == null) history.back();          // tab/link: drop the new entry
    else history.go(shownIdx - idx);          // Back/Forward: step the other way
    markTab(parseHash(shownHash).name);
    const leave = await confirmDialog('This entry isn’t saved yet. If you leave now, what you typed and any new photos are lost.', {
      title: 'Leave without saving?', yes: 'Leave without saving', no: 'Keep editing',
    });
    if (!leave) return;
    leavingAnyway = true;                     // the next route skips this check
    if (idx == null) location.hash = target;  // redo the tab/link tap
    else history.go(idx - shownIdx);         // redo the Back/Forward
    return;
  }
  leavingAnyway = false;
  if (guard) { guard.leave(); setLeaveGuard(null); }
  const idx = history.state?.idx ?? shownIdx + 1;
  history.replaceState({ ...history.state, idx }, '', location.hash);
  shownHash = location.hash;
  shownIdx = idx;
  const { name, params } = parseHash();
  markTab(name);
  const user = state.user;
  switch (name) {
    // keep: a Coach card's "Record the commitment" values, if it just set them.
    case 'new': return entryForm({ user, keep: takeEntryPrefill() });
    case 'entry':
      if (params[1] === 'edit') return entryForm({ user, entryId: params[0] });
      return screens.entryDetailScreen({ user, entryId: params[0] });
    case 'coach':
      if (params[0] === 'card') return coachCardScreen({ user, code: params[1] });
      if (params[0] === 'find') return diagnoseScreen({ user, step: params[1] });
      return coachScreen({ user });
    case 'me': return screens.meScreen({ user, onSwitch: pickUser, onSignOut: signOut });
    case 'home':
    default:
      return screens.homeScreen({ user, onSyncNow: () => runSync('manual'), syncState: state.sync });
  }
}
window.addEventListener('hashchange', route);

// ---------------------------------------------------------------------------
// Sync triggers (plan §3.3): app open, coming online, "Sync now", a save,
// every 60 s while the queue isn't empty, and Background Sync in the service
// worker. All of them go through syncNow, whose Web Lock means only one runs
// at a time, so overlapping triggers are harmless.
// ---------------------------------------------------------------------------
const TIMER_MS = 60_000;
let timer = null;
let failures = 0;

function scheduleNext(ms) {
  clearTimeout(timer);
  timer = ms == null ? null : setTimeout(() => runSync('timer'), ms);
}

// Ask Chrome to wake the service worker when there's a connection, even if
// the app is closed by then. Best effort: not every browser has it.
function requestBackgroundSync() {
  navigator.serviceWorker?.ready
    .then((reg) => reg.sync?.register('srca-sync'))
    .catch(() => {});
}

async function runSync(reason) {
  if (!state.unlocked || !state.user?.token) return;
  const user = state.user;
  const res = await syncNow(user, { reason });
  if (reason === 'manual' && res.skipped === 'offline') announce('No signal. Everything is saved on this phone.');
  if (state.user !== user) return; // switched agent meanwhile

  // A failed run backs off (10 s, 30 s, 2 min, 10 min, 30 min); otherwise
  // check again in 60 s while anything is still waiting.
  if (res.ok) failures = 0;
  else if (!res.skipped) failures += 1;
  const { entriesWaiting, photosWaiting } = await store.queueCounts(user.user_id);
  const waiting = entriesWaiting + photosWaiting > 0;
  if (!res.ok && !res.skipped) scheduleNext(backoffDelay(failures));
  else scheduleNext(waiting ? TIMER_MS : null);
  if (waiting) requestBackgroundSync();
}

// forms.js fires this after "Save on this phone".
window.addEventListener('field:saved', () => {
  requestBackgroundSync();
  if (navigator.onLine) runSync('saved');
});

onSyncStatus((s) => {
  state.sync = { syncing: s.state === 'syncing', lastError: s.state === 'error' ? s.error : null };
  if (state.user) screens.refreshBanner(state.user, state.sync);
  if (s.state === 'done') {
    announce('Sync finished.');
    updateCoachBadge(state.user);
    // Statuses may have changed; redraw Home or the open entry, but never
    // the form (it would lose what's being typed).
    const { name } = parseHash();
    if (state.unlocked && (name === 'home' || (name === 'entry' && parseHash().params[1] !== 'edit'))) route();
  }
});

function updateNet() {
  // Words, not just a coloured dot.
  document.getElementById('net').textContent = navigator.onLine ? 'Online' : 'No signal';
  if (state.user) screens.refreshBanner(state.user, state.sync);
}
window.addEventListener('online', () => { updateNet(); runSync('online'); });
window.addEventListener('offline', updateNet);

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
async function boot() {
  updateNet();
  registerServiceWorker().catch((err) => console.warn('Service worker not registered:', err));
  // Without this, Chrome may clear IndexedDB when the phone runs low on
  // space, which would delete unsynced entries (plan §3.1).
  navigator.storage?.persist?.().catch(() => {});
  await store.deviceId();

  startIdleTimer(() => { if (state.unlocked) lock(); });

  const uid = await store.currentUserId();
  const user = uid ? await store.getUser(uid) : null;
  await startAs(user);
}

boot().catch((err) => {
  console.error(err);
  render(h('h1', {}, 'The app could not start'), h('p', {}, err.message), h('button', { type: 'button', class: 'srca-button', onclick: () => location.reload() }, 'Try again'));
});

// Keep go() reachable for links built in other modules.
export { go };
