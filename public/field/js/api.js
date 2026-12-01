// Calls to /field/api/*. One place for the bearer token, timeouts, the
// "signed out by an admin" case and the data-used counter.
import { getMeta, setMeta } from './db.js';

export class ApiError extends Error {
  constructor(message, { status = 0, code = 'network', fields = [] } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

// Listeners for "this token no longer works" (revoked/expired). app.js uses
// it to send the agent back to sign-in with the right message.
const authListeners = new Set();
export const onAuthFailure = (fn) => authListeners.add(fn);

// 20 s timeout: on a weak 2G/3G signal a request can hang for minutes. Better
// to give up, keep everything queued, and try again on the next trigger.
const TIMEOUT_MS = 20_000;

export async function api(path, { method = 'GET', token, body } = {}) {
  const headers = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  let payload;
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }

  let res;
  try {
    res = await fetch(`/field/api${path}`, {
      method, headers, body: payload,
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: 'no-store',
    });
  } catch {
    throw new ApiError('No connection. Your work is saved on this phone.', { code: 'network' });
  }

  const text = await res.text();
  await countBytes((payload?.length || 0) + text.length);
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { /* non-JSON error page */ }

  if (!res.ok) {
    const err = new ApiError(data.error || `Server error (${res.status})`, { status: res.status, code: data.code || 'server', fields: data.fields || [] });
    if (res.status === 401 && token) authListeners.forEach((fn) => fn(err));
    throw err;
  }
  return data;
}

// "Data used this month" on the Me screen (plan §4). An estimate: JSON
// bytes each way, plus photo bytes once uploads exist (Phase 2). Headers
// and TLS overhead aren't counted, so the real figure is a bit higher.
async function countBytes(n) {
  const month = new Date().toISOString().slice(0, 7);
  const usage = await getMeta('data_used', { month, bytes: 0 });
  const next = usage.month === month ? { month, bytes: usage.bytes + n } : { month, bytes: n };
  await setMeta('data_used', next);
}
export { countBytes };
