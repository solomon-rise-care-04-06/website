// Test helper: a staff member who can sign in through Heidi's REAL login
// (POST /admin/login with a password, then /admin/mfa with an authenticator
// code). Used by test/e2e/admin-actions.spec.js to prove our /admin/review
// and /admin/conflicts pages work with her session, not just with the
// session our staff-session.js helper writes.
//
// The password hash and the encrypted TOTP secret are made with Heidi's own
// functions (lib/auth.js), so the app stores and checks them exactly as for
// a real account. Needs MFA_ENCRYPTION_KEY: the same test-only key as the
// app under test (playwright.config.js sets both).
// CommonJS so both vitest and Playwright can require it.
const crypto = require('crypto');
const { hashPassword, encryptTotpSecret, generateTotpSecret } = require('../../lib/auth');

// TOTP as in lib/auth.js (RFC 6238: SHA-1, 30 s, 6 digits), which doesn't
// export its code generator. Only the test computes codes; the app verifies.
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32Decode(value) {
  let buffer = 0; let bits = 0; const out = [];
  for (const ch of value.toUpperCase()) {
    buffer = (buffer << 5) | B32.indexOf(ch); bits += 5;
    if (bits >= 8) { out.push((buffer >>> (bits - 8)) & 255); bits -= 8; buffer &= (1 << bits) - 1; }
  }
  return Buffer.from(out);
}
function totp(secret, now = Date.now()) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(now / 1000 / 30)));
  const d = crypto.createHmac('sha1', base32Decode(secret)).update(counter).digest();
  const o = d[d.length - 1] & 0x0f;
  const bin = ((d[o] & 0x7f) << 24) | (d[o + 1] << 16) | (d[o + 2] << 8) | d[o + 3];
  return String(bin % 1e6).padStart(6, '0');
}

// Creates (or replaces) an active staff user with an enrolled authenticator.
// Returns { userId, email, password, code() }.
async function createStaffLogin(db, { email, role = 'editor', fullName = 'Test Staff' }) {
  const password = `pw-${crypto.randomBytes(12).toString('hex')}`;
  const secret = generateTotpSecret();
  const { rows: [u] } = await db.query(
    `INSERT INTO app_user (email, full_name, role, password_hash, mfa_secret_enc, mfa_enabled, is_active)
     VALUES ($1, $2, $3, $4, $5, true, true)
     ON CONFLICT (email) DO UPDATE SET role = EXCLUDED.role, password_hash = EXCLUDED.password_hash,
       mfa_secret_enc = EXCLUDED.mfa_secret_enc, mfa_enabled = true, is_active = true, mfa_last_used_step = NULL
     RETURNING user_id`,
    [email, fullName, role, await hashPassword(password), encryptTotpSecret(secret)]);
  return { userId: u.user_id, email, password, code: () => totp(secret) };
}

module.exports = { createStaffLogin, totp };
