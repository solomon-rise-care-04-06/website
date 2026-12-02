// Test helper: "log in" a staff member for the /admin pages.
//
// A fast stand-in for Heidi's real login (POST /admin/login + /admin/mfa,
// which test/e2e/admin-actions.spec.js uses for real, via staff-login.js).
// Instead of adding a test-only login route to the app (which could ship by
// accident), this writes a session straight into the Postgres session store
// the app uses (connect-pg-simple's "session" table) and returns the signed
// cookie express-session expects. The session has the same shape as
// Heidi's completeLogin():
//   req.session.user = { id, user_id, email, full_name, role, mfaPassed }
// plus her CSRF token (middleware/csrf.js keeps it in req.session.csrfToken),
// returned as `csrf` so tests can send it as _csrf.
//
// Her requireLogin re-reads app_user on every request and signs out anyone
// inactive, without an enrolled authenticator (mfa_enabled), or without a
// staff role. So for a staff role this also marks the user's authenticator
// as enrolled, as it would be after /admin/enroll-mfa.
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
// the app under test uses. Returns { sid, cookie, name, value, csrf }.
const STAFF_ROLES = ['admin', 'editor', 'viewer'];
async function createStaffSession(db, { id, role, mfaPassed = true }, secret) {
  if (!secret) throw new Error('createStaffSession needs the app SESSION_SECRET');
  await ensureSessionTable(db);
  const { rows: [u] } = await db.query(
    `UPDATE app_user SET mfa_enabled = mfa_enabled OR $2 WHERE user_id = $1 RETURNING email, full_name`,
    [id, STAFF_ROLES.includes(role)]);
  if (!u) throw new Error(`createStaffSession: no app_user ${id}`);
  const sid = crypto.randomBytes(24).toString('base64url');
  const expires = new Date(Date.now() + EIGHT_HOURS);
  const csrf = crypto.randomBytes(32).toString('base64url'); // same shape as csrfToken()
  const sess = {
    cookie: { originalMaxAge: EIGHT_HOURS, expires: expires.toISOString(), httpOnly: true, path: '/', sameSite: 'lax' },
    user: { id, user_id: id, email: u.email, full_name: u.full_name, role, mfaPassed },
    csrfToken: csrf,
  };
  await db.query(`INSERT INTO "session" (sid, sess, expire) VALUES ($1, $2, $3)`, [sid, sess, expires]);
  const value = `s:${signature.sign(sid, secret)}`;
  return { sid, name: 'connect.sid', value, cookie: `connect.sid=${encodeURIComponent(value)}`, csrf };
}

module.exports = { createStaffSession };
