// payload_sha256: ONE canonicalizer, used by the phone AND the server
// (plan §3.3). The phone imports this file as an ES module; the server
// require()s the very same file (Node 22 can require an ES module), so the
// two sides can't drift apart.
//
// Pure JS: no DOM, no Node-only APIs. Hashing uses globalThis.crypto.subtle,
// which exists in browsers, service workers and Node 22.
//
// Why a hash at all: if the phone sends a batch, the server saves it, and the
// answer is lost on a bad line, the phone sends the same entries again. The
// server sees the same hash and answers "duplicate" instead of creating a
// conflict with itself.

// Fields that are about syncing or the phone itself, not the entry's
// content. A retry after a lost response has a new base_version, so it must
// not change the hash; sync_state etc. never leave the phone, but dropping
// them here means a stray one can't break the match either.
export const NOT_CONTENT = new Set([
  'base_version', 'payload_sha256',
  // phone-only bookkeeping (IndexedDB records)
  'sync_state', 'server_status', 'updated_local_at', 'user_id', 'photo_ids',
  'last_error', 'last_result',
  // photo blobs and upload state
  'blob', 'thumb', 'upload_state', 'attempts', 'next_attempt_at', 'previewUrl', 'isNew',
]);

// Deterministic JSON: object keys sorted at every level, NOT_CONTENT keys and
// undefined values dropped (JSON.stringify drops undefined too, so an
// undefined on the phone and a missing key on the server look the same),
// arrays kept in order (order can matter, e.g. photo order).
// Numbers are written by JSON.stringify, which the ECMAScript spec defines
// as the shortest string that round-trips the exact double, identically in
// every engine. Nothing is rounded or reformatted: 5200.5 stays 5200.5.
// (Python equivalent: json.dumps(obj, sort_keys=True, separators=(',', ':')),
// minus the excluded keys.)
export function canonicalJson(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? 'null' : canonicalJson(v))).join(',')}]`;
  switch (typeof value) {
    case 'number':
      if (!Number.isFinite(value)) throw new TypeError('payload contains a non-finite number');
      return JSON.stringify(value);
    case 'string':
    case 'boolean':
      return JSON.stringify(value);
    case 'object': {
      const keys = Object.keys(value).filter((k) => !NOT_CONTENT.has(k) && value[k] !== undefined).sort();
      return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
    }
    default:
      throw new TypeError(`payload contains a ${typeof value}`);
  }
}

// SHA-256 of the canonical JSON's UTF-8 bytes, as 64 lowercase hex chars.
export async function payloadSha256(entry) {
  const bytes = new TextEncoder().encode(canonicalJson(entry));
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
