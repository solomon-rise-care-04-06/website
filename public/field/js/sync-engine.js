// Sync engine (plan §3.3).
//
// Phase 1 does step 1 of a sync run only: GET /field/api/bootstrap, which
// downloads projects, businesses, playbook cards, this agent's entry
// statuses and coach answers. Phase 2 adds step 2 (POST /field/api/sync),
// step 3 (photo uploads), the 60 s timer and Background Sync.
//
// A Web Lock ("srca-sync") makes sure only one sync runs at a time on this
// phone, even if the page and (Phase 2) the service worker both start one.
// (Python equivalent: a file lock around the job, like fcntl.flock.)
import { api, ApiError } from './api.js';
import * as store from './db.js';

const listeners = new Set();
export const onSyncStatus = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
const emit = (status) => listeners.forEach((fn) => fn(status));

let running = false;
export const isSyncing = () => running;

export async function syncNow(user, { reason = 'manual' } = {}) {
  if (!user?.token) return { ok: false, skipped: 'signed_out' };
  if (!navigator.onLine) {
    emit({ state: 'offline' });
    return { ok: false, skipped: 'offline' };
  }
  // ifAvailable: if another sync holds the lock, don't queue a second one
  // behind it; that one will pick up everything anyway.
  const run = async (lock) => {
    if (lock === null) return { ok: false, skipped: 'busy' };
    running = true;
    emit({ state: 'syncing', reason });
    try {
      await bootstrap(user);
      emit({ state: 'done' });
      return { ok: true };
    } catch (err) {
      emit({ state: 'error', error: err });
      return { ok: false, error: err };
    } finally {
      running = false;
    }
  };
  if (navigator.locks) return navigator.locks.request('srca-sync', { ifAvailable: true }, run);
  return running ? { ok: false, skipped: 'busy' } : run(true);
}

async function bootstrap(user) {
  const sinceKey = `last_bootstrap_at:${user.user_id}`;
  const since = await store.getMeta(sinceKey);
  // Reference data is shared by every agent on the phone, but `since` is per
  // agent because entry statuses are per agent. The worst case is that ref
  // data downloads twice on a shared phone: a few KB.
  const data = await api(`/bootstrap${since ? `?since=${encodeURIComponent(since)}` : ''}`, { token: user.token });

  await store.mergeRef('projects', 'project_id', data.projects, { full: data.full });
  await store.mergeRef('businesses', 'business_id', data.businesses, { full: data.full });
  await store.mergeRef('cards', 'card_id', data.cards, { full: data.full });

  await applyEntryStatuses(user, data.entries);
  await applyAnswers(user, data.questions);

  // The SERVER's clock, never the phone's (phone clocks are often wrong).
  await store.setMeta(sinceKey, data.server_time);
  await store.setMeta(`last_sync_at:${user.user_id}`, new Date().toISOString());
}

// Status changes for this agent's own entries: approved, rejected + note,
// a reviewer's edit (new version), or an open conflict.
async function applyEntryStatuses(user, rows) {
  const d = await store.db();
  for (const row of rows) {
    const e = await d.get('entries', row.entry_id);
    if (!e || e.user_id !== user.user_id) continue;
    e.server_status = { status: row.review_status, note: row.review_note || null };
    if (row.review_status === 'approved') {
      e.sync_state = 'locked';
      e.base_version = row.version;
    } else if (row.has_open_conflict) {
      e.sync_state = 'conflict';
    } else if (e.sync_state !== 'local') {
      // Nothing unsent on the phone, so take the server's version number.
      // If the agent HAS unsent edits, keep the old base_version: the server
      // will see the mismatch and record a conflict instead of overwriting.
      e.sync_state = 'sent';
      e.base_version = row.version;
    }
    await d.put('entries', e);
  }
}

async function applyAnswers(user, rows) {
  const d = await store.db();
  for (const row of rows) {
    const q = await d.get('questions', row.question_id);
    if (!q || q.user_id !== user.user_id) continue;
    if (!q.answer) q.seen = false; // a new answer shows the Coach badge (#14)
    q.answer = row.answer_text;
    q.card_ids = row.card_ids;
    await d.put('questions', q);
  }
}

export { ApiError };
