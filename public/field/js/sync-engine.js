// Sync engine (plan §3.3, §3.4). No DOM in here: the same module runs in the
// page AND in the service worker (Background Sync), so it only touches
// IndexedDB, fetch and navigator.
//
// One sync run, in order:
//   1. GET  /field/api/bootstrap  places, cards, my entries' statuses, answers
//   2. POST /field/api/sync       batches of <= 25 unsent entries (+ the
//                                 consents they use, + queued coach questions)
//   3. photo uploads              one at a time, for entries the server has
//
// A Web Lock ("srca-sync") makes sure only one run happens at a time on this
// phone, whether the page or the service worker started it. (Python
// equivalent: a file lock around the job, like fcntl.flock.)
import { api, ApiError, countBytes } from './api.js';
import * as store from './db.js';
import { toWireEntryWithHash, toWireConsent } from './payload.js';

export const BATCH_SIZE = 25;
// Retry delays after a failure (plan §3.4): 10 s, 30 s, 2 min, 10 min, then
// every 30 min. Used per photo, and by app.js for whole failed runs.
export const BACKOFF_MS = [10_000, 30_000, 120_000, 600_000, 1_800_000];
export const backoffDelay = (failures) => BACKOFF_MS[Math.min(Math.max(failures, 1), BACKOFF_MS.length) - 1];

const UPLOAD_TIMEOUT_MS = 120_000; // one ~400 KB photo on slow 3G
// Server knows the entry in these states, so its photos can upload.
const SERVER_HAS_ENTRY = new Set(['sent', 'locked', 'conflict']);

const listeners = new Set();
export const onSyncStatus = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
const emit = (status) => listeners.forEach((fn) => fn(status));

let running = false;
export const isSyncing = () => running;

// Wi-Fi-only (#11): navigator.connection.type is 'wifi', 'cellular', etc. on
// Chrome for Android. Unknown counts as mobile data, so photos wait (plan
// §3.4). Desktop Chrome has no .type at all: there the setting means "wait".
export function onWifi() {
  return globalThis.navigator?.connection?.type === 'wifi';
}

export async function syncNow(user, { reason = 'manual' } = {}) {
  if (!user?.token) return { ok: false, skipped: 'signed_out' };
  if (!navigator.onLine) {
    emit({ state: 'offline' });
    return { ok: false, skipped: 'offline' };
  }
  // ifAvailable: if another sync holds the lock, don't queue a second one
  // behind it; the running one picks up everything anyway.
  const run = async (lock) => {
    if (lock === null) return { ok: false, skipped: 'busy' };
    running = true;
    emit({ state: 'syncing', reason });
    try {
      await bootstrap(user);
      const sent = await pushEntries(user);
      const photos = await uploadPhotos(user);
      await store.setMeta(`last_sync_at:${user.user_id}`, new Date().toISOString());
      const result = { ok: true, sent, photos };
      emit({ state: 'done', result });
      return result;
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

// ---------------------------------------------------------------------------
// 1. bootstrap
// ---------------------------------------------------------------------------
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
}

// Status changes for this agent's own entries: approved, rejected + note,
// a reviewer's edit (new version), an open conflict, or a resolved one.
async function applyEntryStatuses(user, rows) {
  const d = await store.db();
  for (const row of rows) {
    const e = await d.get('entries', row.entry_id);
    if (!e || e.user_id !== user.user_id) continue;
    await d.put('entries', applyServerRow(e, row));
  }
}

// The content fields the server copy may replace. Photos are left alone:
// the phone's photo records (blobs, upload state) are the source for those,
// and no server change ever removes one.
const CONTENT_KEYS = ['entry_type', 'project_id', 'business_id', 'entry_date', 'people_served', 'latitude', 'longitude',
  'gps_accuracy_m', 'location_source', 'note', 'recorded_at', 'metrics', 'story'];

// Pure (no IndexedDB), so test/field-client.test.js can run it in Node.
// e: the phone's entry record. row: one bootstrap `entries` row.
export function applyServerRow(e, row) {
  e = { ...e, server_status: { status: row.review_status, note: row.review_note || null } };
  if (row.review_status === 'approved') {
    e.sync_state = 'locked';
    e.base_version = row.version;
  } else if (row.has_open_conflict) {
    // "Reviewer is checking a conflict" until it's resolved; editing is
    // blocked meanwhile (screens.js).
    e.sync_state = 'conflict';
  } else if (e.sync_state !== 'local') {
    // Nothing unsent on the phone: take the server's version number, and if
    // the server changed the content (reviewer edit, conflict resolution),
    // the server's content too, so a later edit starts from what the server
    // actually holds instead of quietly re-sending the losing copy.
    if (row.server_copy && row.version > (e.base_version ?? 0)) {
      for (const k of CONTENT_KEYS) if (k in row.server_copy) e[k] = row.server_copy[k];
    }
    e.sync_state = 'sent';
    e.base_version = row.version;
  }
  // else: the agent HAS unsent edits. Keep the old base_version, so the
  // server sees the mismatch and records a conflict instead of overwriting.
  return e;
}

async function applyAnswers(user, rows) {
  const d = await store.db();
  for (const row of rows) {
    const q = await d.get('questions', row.question_id);
    if (!q || q.user_id !== user.user_id || !row.answer_text) continue;
    if (q.answer === row.answer_text) continue; // already have it (bootstrap + sync both send it)
    if (!q.answer) q.seen = false; // a new answer shows the Coach badge (#14)
    q.answer = row.answer_text;
    q.answered_at = row.answered_at || null;
    q.card_ids = row.card_ids || [];
    await d.put('questions', q);
  }
}

// ---------------------------------------------------------------------------
// 2. entries
// ---------------------------------------------------------------------------
// An entry the server refused as invalid isn't re-sent until the agent edits
// it (its hash changes); otherwise it would be re-sent on every run.
const sendable = (e, hash) => e.sync_state === 'local' && !(e.last_error && e.last_error.hash === hash);

async function pushEntries(user) {
  const totals = { accepted: 0, updated: 0, duplicate: 0, locked: 0, conflict: 0, invalid: 0, forbidden: 0 };
  const tried = new Set();
  // Coach questions and answer feedback ride along with entry batches, but
  // must also go when there are NO entries to send (an agent who only asked
  // a question). This makes sure they get at least one call per run.
  let extrasSent = false;
  for (;;) {
    const candidates = (await store.entriesFor(user.user_id))
      .filter((e) => e.sync_state === 'local' && !tried.has(e.entry_id))
      .sort((a, b) => (a.recorded_at || '').localeCompare(b.recorded_at || '')); // oldest first
    const batch = [];
    for (const e of candidates) {
      tried.add(e.entry_id);
      const wire = await toWireEntryWithHash(e, await store.photosForEntry(e.entry_id));
      if (sendable(e, wire.payload_sha256)) batch.push({ wire, updatedAt: e.updated_local_at });
      if (batch.length === BATCH_SIZE) break;
    }
    const allQuestions = await (await store.db()).getAllFromIndex('questions', 'user_id', user.user_id);
    const questions = allQuestions.filter((q) => !q.synced);
    const updates = allQuestions.filter((q) => q.update_pending);
    if (!batch.length && (extrasSent || (!questions.length && !updates.length))) return totals;
    extrasSent = true;

    // The consents these entries use that the server hasn't confirmed yet.
    const consentIds = new Set(batch.flatMap(({ wire }) => [
      ...wire.photos.flatMap((p) => p.consent_ids),
      ...(wire.story?.consent_ids || []),
    ]));
    const consents = (await Promise.all([...consentIds].map((id) => store.getConsent(id))))
      .filter((c) => c && !c.synced);

    const res = await api('/sync', {
      method: 'POST',
      token: user.token,
      body: {
        device_id: await store.deviceId(),
        consents: consents.map(toWireConsent),
        entries: batch.map((b) => b.wire),
        questions: questions.map((q) => ({
          question_id: q.question_id, question_text: q.question_text, lang: q.lang || 'en',
          business_id: q.business_id ?? null, asked_at: q.asked_at,
        })),
        question_updates: updates.map((q) => ({ question_id: q.question_id, helpful: q.helpful ?? null, seen: !!q.seen })),
      },
    });

    const d = await store.db();
    for (const id of res.consents?.saved || []) {
      const c = await d.get('consents', id);
      if (c) await d.put('consents', { ...c, synced: true });
    }
    for (const id of res.questions?.saved || []) {
      const q = await d.get('questions', id);
      if (q) await d.put('questions', { ...q, synced: true });
    }
    for (const id of res.questions?.updated || []) {
      const q = await d.get('questions', id);
      if (q) await d.put('questions', { ...q, update_pending: false });
    }
    // Answers made during this sync (plan §7) arrive right away, so the
    // Coach badge doesn't have to wait for the next bootstrap.
    await applyAnswers(user, res.answers || []);
    const sentAt = new Map(batch.map((b) => [b.wire.entry_id, { updatedAt: b.updatedAt, hash: b.wire.payload_sha256 }]));
    for (const r of res.results || []) {
      totals[r.status] = (totals[r.status] || 0) + 1;
      const e = await d.get('entries', r.entry_id);
      if (!e) continue;
      // Edited on the phone while this batch was in flight? Keep it queued,
      // but on top of the version the server just gave us.
      const editedMeanwhile = e.updated_local_at !== sentAt.get(r.entry_id)?.updatedAt;
      e.last_result = r.status;
      if (['accepted', 'updated', 'duplicate'].includes(r.status)) {
        e.base_version = r.version;
        e.last_error = null;
        if (!editedMeanwhile) {
          e.sync_state = r.conflict ? 'conflict' : 'sent';
          e.server_status = { status: r.review_status || 'pending', note: null };
        }
      } else if (r.status === 'locked') {
        e.sync_state = 'locked';
        e.base_version = r.version;
        e.server_status = { status: 'approved', note: null };
      } else if (r.status === 'conflict') {
        e.sync_state = 'conflict';
      } else {
        // invalid / forbidden: stays on the phone with the reason, shown on
        // the entry screen; re-sent once the agent changes it.
        e.last_error = { status: r.status, errors: r.errors || [], hash: sentAt.get(r.entry_id)?.hash };
      }
      await d.put('entries', e);
    }
  }
}

// ---------------------------------------------------------------------------
// 3. photos (plan §3.4)
// ---------------------------------------------------------------------------
async function uploadPhotos(user) {
  const settings = await store.getSettings();
  const now = Date.now();
  const all = await store.photosFor(user.user_id);
  const pending = [];
  for (const p of all) {
    if (p.upload_state === 'done' || p.upload_state === 'rejected') continue;
    const entry = await store.getEntry(p.entry_id);
    if (!entry || !SERVER_HAS_ENTRY.has(entry.sync_state)) continue; // entry not on the server yet
    if (p.next_attempt_at && p.next_attempt_at > now) continue; // backing off
    pending.push(p);
  }
  if (!pending.length) return { uploaded: 0, waiting: 0 };
  // Entry text always syncs; only photos wait for Wi-Fi (#11).
  if (settings.wifi_only_photos && !onWifi()) return { uploaded: 0, waiting: pending.length, waitingForWifi: true };

  let uploaded = 0;
  // One at a time: a 2 GB phone shouldn't hold several photos in memory.
  for (const p of pending) {
    if (!navigator.onLine) break;
    try {
      if (await uploadOne(user, p)) uploaded += 1;
    } catch (err) {
      await photoFailed(p, err);
      // A network failure will fail for the next photo too; stop this run.
      if (!(err instanceof ApiError) || err.code === 'network') break;
    }
  }
  return { uploaded, waiting: pending.length - uploaded };
}

async function setPhoto(p, patch) {
  const d = await store.db();
  const cur = await d.get('photos', p.photo_id);
  if (cur) await d.put('photos', { ...cur, ...patch });
}

async function uploadOne(user, p) {
  // A photo stuck in 'uploading' (app closed mid-upload) is simply tried
  // again: the same key is overwritten, so a retry never duplicates.
  await setPhoto(p, { upload_state: 'uploading' });
  const target = await api(`/photos/${p.photo_id}/upload-url`, { method: 'POST', token: user.token });

  if (target.status !== 'uploaded') {
    if (!p.blob) throw new ApiError('Photo file missing on the phone', { code: 'no_blob' });
    // Exactly what S3 expects for a presigned POST: the fields, then the
    // file. No Authorization header: the signed URL is the permission.
    const form = new FormData();
    for (const [k, v] of Object.entries(target.upload.fields)) form.append(k, v);
    form.append('file', p.blob, `${p.photo_id}.jpg`);
    let res;
    try {
      res = await fetch(target.upload.url, { method: 'POST', body: form, signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS) });
    } catch {
      throw new ApiError('Photo upload interrupted', { code: 'network' });
    }
    if (!res.ok) throw new ApiError(`Photo upload refused (${res.status})`, { status: res.status, code: 'upload_refused' });
    await countBytes(p.blob.size);

    try {
      await api(`/photos/${p.photo_id}/confirm`, { method: 'POST', token: user.token });
    } catch (err) {
      if (err.code === 'not_image') {
        // Can't be fixed by retrying: mark it so it stops being sent.
        await setPhoto(p, { upload_state: 'rejected', last_error: err.message });
        return false;
      }
      throw err;
    }
  }
  // Uploaded and confirmed: drop the full-size blob to free phone storage,
  // keep the small thumbnail for the lists (plan §3.1).
  await setPhoto(p, { upload_state: 'done', blob: null, attempts: 0, next_attempt_at: null, last_error: null });
  return true;
}

async function photoFailed(p, err) {
  const attempts = (p.attempts || 0) + 1;
  await setPhoto(p, {
    upload_state: 'waiting',
    attempts,
    next_attempt_at: Date.now() + backoffDelay(attempts),
    last_error: err.message,
  });
}

export { ApiError };
