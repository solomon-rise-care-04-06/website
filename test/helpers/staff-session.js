// Test helper: "log in" a staff member for the /admin pages.
//
// Tests unrelated to login can use an authenticated fixture without submitting
// passwords and TOTP codes. The app still reads the account from Postgres.
//
// CommonJS so both vitest and Playwright can require it.
// (Python equivalent: Django's client.force_login().)
const crypto = require('crypto');
const signature = require('cookie-signature');

const EIGHT_HOURS = 1000 * 60 * 60 * 8;

// Same table connect-pg-simple creates (node_modules/connect-pg-simple/table.sql).
// The app's store only creates it on first use, which may be after this runs.
async function ensureSessionTable(db) {
  await db.query(`CREATE TABLE IF NOT EXISTS "session" (
    "sid" varchar NOT NULL COLLATE "default" PRIMARY KEY,
    "sess" json NOT NULL,
    "expire" timestamp(6) NOT NULL)`);
  await db.query(`CREATE INDEX IF NOT EXISTS "IDX_session_expire" ON "session" ("expire")`);
}

// db: a pg Pool or Client on the TEST database. secret: the SESSION_SECRET
// the app under test uses. Returns { sid, cookie, name, value }.
async function createStaffSession(db, { id, role, mfaPassed = true }, secret) {
  if (!secret) throw new Error('createStaffSession needs the app SESSION_SECRET');
  await ensureSessionTable(db);
  if (mfaPassed && ['admin', 'editor', 'viewer'].includes(role)) {
    await db.query('UPDATE app_user SET mfa_enabled = true WHERE user_id = $1 AND role = $2', [id, role]);
  }
  const sid = crypto.randomBytes(24).toString('base64url');
  const expires = new Date(Date.now() + EIGHT_HOURS);
  const sess = {
    cookie: { originalMaxAge: EIGHT_HOURS, expires: expires.toISOString(), httpOnly: true, path: '/', sameSite: 'lax' },
    user: { id, user_id: id, role, mfaPassed },
  };
  await db.query(`INSERT INTO "session" (sid, sess, expire) VALUES ($1, $2, $3)`, [sid, sess, expires]);
  const value = `s:${signature.sign(sid, secret)}`;
  return { sid, name: 'connect.sid', value, cookie: `connect.sid=${encodeURIComponent(value)}` };
}

module.exports = { createStaffSession };
