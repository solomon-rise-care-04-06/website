const {
  createCipheriv,
  createDecipheriv,
  createHmac,
  createHash,
  randomBytes,
  scrypt: scryptCallback,
  timingSafeEqual,
} = require('node:crypto');
const { promisify } = require('node:util');
const { query } = require('../db/pool');

const scrypt = promisify(scryptCallback);
const PASSWORD_N = 1 << 15;
const PASSWORD_R = 8;
const PASSWORD_P = 1;
const PASSWORD_BYTES = 64;
const PASSWORD_MAXMEM = 64 * 1024 * 1024;
const TOTP_PERIOD_SECONDS = 30;
const TOTP_DIGITS = 6;
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Encode(bytes) {
  let result = '';
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      result += BASE32_ALPHABET[(buffer >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) result += BASE32_ALPHABET[(buffer << (5 - bits)) & 31];
  return result;
}

function base32Decode(value) {
  if (typeof value !== 'string' || !/^[A-Z2-7]+$/i.test(value)) throw new Error('Invalid MFA secret.');
  let buffer = 0;
  let bits = 0;
  const output = [];
  for (const character of value.toUpperCase()) {
    buffer = (buffer << 5) | BASE32_ALPHABET.indexOf(character);
    bits += 5;
    if (bits >= 8) {
      output.push((buffer >>> (bits - 8)) & 255);
      bits -= 8;
      buffer &= (1 << bits) - 1;
    }
  }
  return Buffer.from(output);
}

function generateTotpSecret() {
  return base32Encode(randomBytes(20));
}

function totpForStep(secret, step) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac('sha1', base32Decode(secret)).update(counter).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary = ((digest[offset] & 0x7f) << 24)
    | ((digest[offset + 1] & 0xff) << 16)
    | ((digest[offset + 2] & 0xff) << 8)
    | (digest[offset + 3] & 0xff);
  return String(binary % (10 ** TOTP_DIGITS)).padStart(TOTP_DIGITS, '0');
}

// Returns the matched time step so callers can reject code replay.
function verifyTotp(secret, token, now = Date.now()) {
  if (typeof token !== 'string' || !/^\d{6}$/.test(token)) return null;
  const currentStep = Math.floor(now / 1000 / TOTP_PERIOD_SECONDS);
  const supplied = Buffer.from(token);
  let matchedStep = null;
  for (const offset of [0, -1, 1]) {
    const step = currentStep + offset;
    if (step < 0) continue;
    const expected = Buffer.from(totpForStep(secret, step));
    if (timingSafeEqual(supplied, expected) && matchedStep === null) matchedStep = step;
  }
  return matchedStep;
}

function encryptionKey() {
  const configured = process.env.MFA_ENCRYPTION_KEY;
  if (!configured || !/^[a-f0-9]{64}$/i.test(configured)) {
    throw new Error('MFA_ENCRYPTION_KEY must be a 64-character hexadecimal key.');
  }
  return Buffer.from(configured, 'hex');
}

function encryptTotpSecret(secret) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv);
  cipher.setAAD(Buffer.from('srca-totp:v1'));
  const ciphertext = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return `v1.${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${ciphertext.toString('base64url')}`;
}

function decryptTotpSecret(value) {
  const parts = typeof value === 'string' ? value.split('.') : [];
  if (parts.length !== 4 || parts[0] !== 'v1') throw new Error('Stored MFA secret is invalid.');
  const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(parts[1], 'base64url'));
  decipher.setAAD(Buffer.from('srca-totp:v1'));
  decipher.setAuthTag(Buffer.from(parts[2], 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(parts[3], 'base64url')), decipher.final()]).toString('utf8');
}

async function hashPassword(password) {
  const salt = randomBytes(16);
  const derived = await scrypt(password, salt, PASSWORD_BYTES, {
    N: PASSWORD_N,
    r: PASSWORD_R,
    p: PASSWORD_P,
    maxmem: PASSWORD_MAXMEM,
  });
  return `scrypt$${PASSWORD_N}$${PASSWORD_R}$${PASSWORD_P}$${salt.toString('hex')}$${derived.toString('hex')}`;
}

async function verifyPassword(password, encoded) {
  const parts = typeof encoded === 'string' ? encoded.split('$') : [];
  const validFormat = parts.length === 6
    && parts[0] === 'scrypt'
    && parts[1] === String(PASSWORD_N)
    && parts[2] === String(PASSWORD_R)
    && parts[3] === String(PASSWORD_P)
    && /^[a-f0-9]{32}$/i.test(parts[4])
    && /^[a-f0-9]{128}$/i.test(parts[5]);
  const salt = validFormat ? Buffer.from(parts[4], 'hex') : Buffer.alloc(16);
  const expected = validFormat ? Buffer.from(parts[5], 'hex') : Buffer.alloc(PASSWORD_BYTES);
  const derived = await scrypt(password, salt, PASSWORD_BYTES, {
    N: PASSWORD_N,
    r: PASSWORD_R,
    p: PASSWORD_P,
    maxmem: PASSWORD_MAXMEM,
  });
  return validFormat && timingSafeEqual(derived, expected);
}

function safeEqual(a, b) {
  const left = createHash('sha256').update(a).digest();
  const right = createHash('sha256').update(b).digest();
  return timingSafeEqual(left, right);
}

// MFA policy. Admin, editor and viewer: an authenticator code is always
// required. Field agents: recommended, not required. A field agent who never
// set one up signs in to /field with their password; one who did set one up
// still needs the code (no downgrade). Why: docs/field-app-handoff.md,
// threat model, "Field agents: authenticator optional".
const MFA_OPTIONAL_ROLES = ['field'];
const codeRequired = (user) => !MFA_OPTIONAL_ROLES.includes(user.role) || Boolean(user.mfa_enabled);

// Per-account lockout for field sign-ins (on top of the per-IP rate limits):
// 10 attempts within 15 minutes that didn't end in a successful sign-in lock
// the account for the rest of that window. The count lives in audit_log, so
// it survives restarts and is shared by every server.
//
// audit_log is APPEND-ONLY: on RDS the app's role (srca_app) has only SELECT
// and INSERT on it, by design, so nothing here ever UPDATEs or DELETEs a row
// (an earlier version deleted a row after a good password, which failed on
// RDS with a 500; test/field-login-audit.test.js runs sign-in as a role with
// only SELECT and INSERT so that can't come back). Instead:
// - every attempt writes a 'field_login_try' row (record_id = the account)
//   BEFORE its password is checked (beginSignInAttempt);
// - a successful sign-in writes a 'field_login' row after it: /field's login
//   route does (with the new session), and /admin/login does for a field
//   account whose password was right (passSignInAttempt);
// - the lockout counts 'field_login_try' rows in the last 15 minutes that are
//   newer than the account's last 'field_login' row. So a success resets the
//   count, an attempt still being checked counts, and nothing is deleted;
// - returning an authenticator prompt records which password check passed.
//   That check no longer counts against the limit on failed sign-ins;
// - a failed attempt also writes 'field_login_fail' for the audit page. Only
//   the try rows are counted, so a failure is never counted twice.
//
// Safe when many sign-ins for one account arrive at the same moment: the
// count and the try row happen under a per-account Postgres advisory lock,
// so a burst can't slip more than 10 guesses past the check; the single
// 'field_lockout' row is written under the same lock (failSignInAttempt).
// The lock is held only for those few quick statements, never during scrypt.
const LOCKOUT_FAILURES = 10;
const LOCKOUT_MINUTES = 15;
const LOCK_NAMESPACE = 0x5ca1; // first key of pg_advisory_xact_lock(int, int)

// The account's last successful sign-in ('field_login' rows have user_id =
// the account: /field writes them with table_name 'field_session').
const LAST_LOGIN_SQL = `COALESCE((SELECT max(created_at) FROM audit_log WHERE action = 'field_login' AND user_id = $1::int), '-infinity')`;
const RECENT_TRIES_SQL = `
  SELECT count(*)::int AS n FROM audit_log AS attempt
   WHERE attempt.action = 'field_login_try' AND attempt.table_name = 'app_user' AND attempt.record_id = $1::int::text
     AND attempt.created_at > now() - make_interval(mins => $2)
     AND attempt.created_at > ${LAST_LOGIN_SQL}
     AND NOT EXISTS (
       SELECT 1 FROM audit_log AS passed
        WHERE passed.action = 'field_password_ok' AND passed.table_name = 'app_user'
          AND passed.record_id = attempt.record_id AND passed.details->>'attempt_id' = attempt.audit_id::text
     )`;

async function recentFailures(userId, db = { query }) {
  const { rows } = await db.query(RECENT_TRIES_SQL, [Number(userId), LOCKOUT_MINUTES]);
  return rows[0].n;
}

async function isLockedOut(userId) {
  return (await recentFailures(userId)) >= LOCKOUT_FAILURES;
}

// Runs fn(client) in a transaction holding this account's advisory lock.
async function withAccountLock(userId, fn) {
  const { pool } = require('../db/pool');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1, $2)', [LOCK_NAMESPACE, Number(userId)]);
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

const insertAttemptRow = (db, action, userId, ip, details = {}) => db.query(
  `INSERT INTO audit_log (user_id, action, table_name, record_id, details, ip_address)
   VALUES (NULL, $1, 'app_user', $2::int::text, $3::jsonb, $4::inet) RETURNING audit_id`,
  [action, Number(userId), JSON.stringify(details), ip || null]);

// Before checking a password: returns { locked: true } (nothing written), or
// { attemptId } after writing this attempt's 'field_login_try' row.
async function beginSignInAttempt(userId, ip = null) {
  return withAccountLock(userId, async (db) => {
    if (await recentFailures(userId, db) >= LOCKOUT_FAILURES) return { locked: true };
    const { rows: [row] } = await insertAttemptRow(db, 'field_login_try', userId, ip);
    return { attemptId: row.audit_id, userId: Number(userId) };
  });
}

// /admin/login: a field account's password was right. Writes the
// 'field_login' row that resets the count (an INSERT, never a DELETE).
// /field doesn't call this: its login route writes 'field_login' itself,
// with the new session, once the sign-in has fully succeeded.
async function passSignInAttempt(attempt, ip = null, via = 'admin_login') {
  if (!attempt?.attemptId) return;
  await query(
    `INSERT INTO audit_log (user_id, action, table_name, record_id, details, ip_address)
     VALUES ($1::int, 'field_login', 'app_user', $1::int::text, $2::jsonb, $3::inet)`,
    [attempt.userId, JSON.stringify({ via }), ip || null]);
}

// The attempt failed: its try row already counts. Writes a 'field_login_fail'
// row for the audit page, and 'field_lockout' if the account is now at the
// limit and this lockout hasn't been logged yet.
async function failSignInAttempt(userId, ip = null) {
  await withAccountLock(userId, async (db) => {
    await insertAttemptRow(db, 'field_login_fail', userId, ip);
    if (await recentFailures(userId, db) < LOCKOUT_FAILURES) return;
    await db.query(
      `INSERT INTO audit_log (user_id, action, table_name, record_id, details, ip_address)
       SELECT NULL, 'field_lockout', 'app_user', $1::int::text, $2::jsonb, $3::inet
        WHERE NOT EXISTS (
          SELECT 1 FROM audit_log
           WHERE action = 'field_lockout' AND table_name = 'app_user' AND record_id = $1::int::text
             AND created_at > now() - make_interval(mins => $4)
             AND created_at > ${LAST_LOGIN_SQL})`,
      [Number(userId), JSON.stringify({ failures: LOCKOUT_FAILURES, minutes: LOCKOUT_MINUTES }), ip || null, LOCKOUT_MINUTES]);
  });
}

// One failed sign-in, start to finish. Returns false if the account was
// already locked (nothing recorded).
async function recordFailedSignIn(userId, ip = null) {
  const attempt = await beginSignInAttempt(userId, ip);
  if (attempt.locked) return false;
  await failSignInAttempt(userId, ip);
  return true;
}

// Shared /field and /admin authentication contract. The test/development stub
// remains opt-in for the field workflow and cannot run in production; it
// follows the same MFA policy, with 000000 as the only valid code.
// The opt-in prompt result contains only the role and never signs the user in.
// All credential failures return null.
async function verifyPasswordAndTotp(email, password, code, { ip = null, promptForCode = false } = {}) {
  const stubPassword = process.env.FIELD_STUB_PASSWORD;
  const useStub = ['development', 'test'].includes(process.env.NODE_ENV) && Boolean(stubPassword);
  const result = await query(
    `SELECT user_id, full_name, role, password_hash, mfa_secret_enc,
            mfa_enabled, mfa_last_used_step, is_active
     FROM app_user WHERE lower(email) = lower($1) LIMIT 1`,
    [String(email || '')]
  );
  const user = result.rows[0];
  if (!user || !user.is_active) return null;
  const attempt = await beginSignInAttempt(user.user_id, ip);
  if (attempt.locked) return null;

  const fail = async () => { await failSignInAttempt(user.user_id, ip); return null; };
  // A right password (and code) writes nothing here: the caller writes the
  // 'field_login' row that resets the lockout count once the sign-in has
  // really succeeded (routes/field-api.js, after creating the session).
  const ok = async () => {
    return { user_id: user.user_id, full_name: user.full_name, role: user.role, mfa_enabled: Boolean(user.mfa_enabled) };
  };
  const needsCode = codeRequired(user);
  const passwordMatches = useStub
    ? safeEqual(String(password || ''), stubPassword)
    : await verifyPassword(String(password || ''), user.password_hash);

  if (!passwordMatches) return fail();
  if (!needsCode) return ok();
  if (!useStub && (!user.mfa_enabled || !user.mfa_secret_enc)) return fail();
  if (promptForCode && !code) {
    await insertAttemptRow({ query }, 'field_password_ok', user.user_id, ip, {
      attempt_id: String(attempt.attemptId),
    });
    return { codeRequired: true, role: user.role };
  }
  if (useStub) return safeEqual(String(code || ''), '000000') ? ok() : fail();

  const matchedStep = verifyTotp(decryptTotpSecret(user.mfa_secret_enc), String(code || ''));
  if (matchedStep === null) return fail();
  const updated = await query(
    `UPDATE app_user SET mfa_last_used_step = $1
     WHERE user_id = $2 AND is_active = true AND mfa_enabled = true
       AND (mfa_last_used_step IS NULL OR mfa_last_used_step < $1)
     RETURNING user_id`,
    [matchedStep, user.user_id]
  );
  return updated.rowCount ? ok() : fail();
}

module.exports = {
  MFA_OPTIONAL_ROLES,
  LOCKOUT_FAILURES,
  LOCKOUT_MINUTES,
  codeRequired,
  isLockedOut,
  beginSignInAttempt,
  passSignInAttempt,
  failSignInAttempt,
  recordFailedSignIn,
  decryptTotpSecret,
  encryptTotpSecret,
  generateTotpSecret,
  hashPassword,
  verifyPassword,
  verifyPasswordAndTotp,
  verifyTotp,
};
