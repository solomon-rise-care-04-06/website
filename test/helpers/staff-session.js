// Test helper: "log in" a staff member for the /admin pages.
//
// Heidi's real login (POST /admin/login, bcrypt + TOTP) isn't on main yet, so
// tests can't sign in through it. Instead of adding a test-only login route
// to the app (which could ship by accident), this writes a session straight
// into the same Postgres session store the app uses (connect-pg-simple's
// "session" table) and returns the signed cookie express-session expects.
// The app then sees exactly what Heidi's login will produce:
//   req.session.user = { id, role, mfaPassed }
// When her login lands, tests can switch to it without touching the routes.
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
  const sid = crypto.randomBytes(24).toString('base64url');
  const expires = new Date(Date.now() + EIGHT_HOURS);
  const sess = {
    cookie: { originalMaxAge: EIGHT_HOURS, expires: expires.toISOString(), httpOnly: true, path: '/', sameSite: 'lax' },
    user: { id, role, mfaPassed },
  };
  await db.query(`INSERT INTO "session" (sid, sess, expire) VALUES ($1, $2, $3)`, [sid, sess, expires]);
  const value = `s:${signature.sign(sid, secret)}`;
  return { sid, name: 'connect.sid', value, cookie: `connect.sid=${encodeURIComponent(value)}` };
}

module.exports = { createStaffSession };
