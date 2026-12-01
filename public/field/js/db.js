// The phone's database (IndexedDB "srca-field", plan §3.1), through idb.
//
// IndexedDB is the browser's built-in database: it survives closing the app,
// airplane mode and reboots, and can hold Blobs (our photos). idb wraps its
// callback API in promises. (Python equivalent: sqlite3 on the phone, with
// each "store" like a table keyed by its id.)
//
// Shared phones (#1): every agent-owned row carries user_id, and every query
// helper below filters by it. Switching users never deletes anything.
import { openDB } from '../vendor/idb.js';

const DB_NAME = 'srca-field';
const DB_VERSION = 1;

let dbPromise;
export function db() {
  dbPromise ||= openDB(DB_NAME, DB_VERSION, {
    // Runs once per version bump, like a migration. Never delete stores
    // here in a later version without moving their data first: they may
    // hold entries that haven't synced yet.
    upgrade(d, oldVersion) {
      if (oldVersion < 1) {
        d.createObjectStore('meta', { keyPath: 'key' });
        d.createObjectStore('users', { keyPath: 'user_id' });
        d.createObjectStore('ref', { keyPath: 'kind' });
        const entries = d.createObjectStore('entries', { keyPath: 'entry_id' });
        entries.createIndex('user_id', 'user_id');
        const consents = d.createObjectStore('consents', { keyPath: 'consent_id' });
        consents.createIndex('user_id', 'user_id');
        const photos = d.createObjectStore('photos', { keyPath: 'photo_id' });
        photos.createIndex('entry_id', 'entry_id');
        photos.createIndex('user_id', 'user_id');
        const questions = d.createObjectStore('questions', { keyPath: 'question_id' });
        questions.createIndex('user_id', 'user_id');
      }
    },
    // Another tab opened a newer version: close so it isn't blocked forever.
    blocking() {
      dbPromise?.then((d) => d.close());
      dbPromise = null;
    },
  });
  return dbPromise;
}

// ---------- meta (key/value) ----------
export async function getMeta(key, fallback = null) {
  const row = await (await db()).get('meta', key);
  return row ? row.value : fallback;
}
export async function setMeta(key, value) {
  await (await db()).put('meta', { key, value });
}

// A random id for this install, made once and sent with sign-in, so Heidi's
// field-staff page can tell two phones of the same agent apart.
export async function deviceId() {
  let id = await getMeta('device_id');
  if (!id) {
    id = crypto.randomUUID();
    await setMeta('device_id', id);
  }
  return id;
}

// Per-phone settings (plan §3.1): Wi-Fi-only photos (off by default, #11)
// and playbook language (English by default, #4).
export async function getSettings() {
  return { wifi_only_photos: false, playbook_lang: 'en', ...(await getMeta('settings', {})) };
}
export async function saveSettings(patch) {
  await setMeta('settings', { ...(await getSettings()), ...patch });
}

// ---------- users ----------
export const getUser = async (userId) => (await db()).get('users', userId);
export const putUser = async (user) => (await db()).put('users', user);
export const allUsers = async () => (await db()).getAll('users');
export const currentUserId = () => getMeta('current_user_id');
export const setCurrentUserId = (id) => setMeta('current_user_id', id);

// ---------- reference data ----------
export async function getRef(kind) {
  const row = await (await db()).get('ref', kind);
  return row ? row.items : [];
}
// Bootstrap answers with only what changed since last time, so merge by id
// instead of replacing the whole list.
export async function mergeRef(kind, idKey, items, { full = false } = {}) {
  const d = await db();
  const existing = full ? [] : await getRef(kind);
  const byId = new Map(existing.map((x) => [x[idKey], x]));
  for (const item of items) byId.set(item[idKey], item);
  await d.put('ref', { kind, items: [...byId.values()] });
}

// ---------- entries, photos, consents ----------
export async function entriesFor(userId) {
  const rows = await (await db()).getAllFromIndex('entries', 'user_id', userId);
  return rows.sort((a, b) => (b.recorded_at || '').localeCompare(a.recorded_at || ''));
}
export const getEntry = async (id) => (await db()).get('entries', id);
export const photosForEntry = async (entryId) => (await db()).getAllFromIndex('photos', 'entry_id', entryId);
export const photosFor = async (userId) => (await db()).getAllFromIndex('photos', 'user_id', userId);
export const consentsFor = async (userId) => (await db()).getAllFromIndex('consents', 'user_id', userId);
export const getConsent = async (id) => (await db()).get('consents', id);

// Save an entry with its photos and any new consents in ONE transaction:
// either all of it is on the phone or none of it is. A crash halfway can't
// leave a photo pointing at a consent that was never written.
// Everything (compression, hashing) must be finished before this is called:
// an IndexedDB transaction closes itself if we await anything that isn't a
// database call while it's open.
export async function saveEntryBundle({ entry, photos, consents, removedPhotoIds = [] }) {
  const d = await db();
  const tx = d.transaction(['entries', 'photos', 'consents'], 'readwrite');
  await Promise.all([
    tx.objectStore('entries').put(entry),
    ...photos.map((p) => tx.objectStore('photos').put(p)),
    ...consents.map((c) => tx.objectStore('consents').put(c)),
    ...removedPhotoIds.map((id) => tx.objectStore('photos').delete(id)),
    tx.done,
  ]);
}

// Counts for the home banner.
export async function queueCounts(userId) {
  const [entries, photos] = await Promise.all([entriesFor(userId), photosFor(userId)]);
  return {
    // An entry the server refused as invalid isn't "waiting": it needs the
    // agent to fix it, so it counts under needsAttention instead.
    entriesWaiting: entries.filter((e) => e.sync_state === 'local' && !e.last_error).length,
    // 'rejected' = the server said the file isn't a photo; retrying can't help.
    photosWaiting: photos.filter((p) => p.upload_state !== 'done' && p.upload_state !== 'rejected').length,
    needsAttention: entries.filter((e) => (e.server_status?.status === 'rejected' && e.sync_state !== 'local')
      || e.sync_state === 'conflict' || (e.sync_state === 'local' && e.last_error)).length,
  };
}
