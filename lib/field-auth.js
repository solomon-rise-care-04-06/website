// Field app sign-in tokens (plan §3.2, decision #2).
//
// IS 403 (login + access control): how field staff sign in on a phone and
// how every field API call is checked. It's the second login path next to the
// staff site's cookie session (routes/admin.js), and the reasons it differs
// are below.
//
// Why a bearer token instead of the admin's session cookie: one shared phone
// can hold several agents (#1), each with their own token in IndexedDB, and
// the app picks which one to send. A cookie jar has only one login per site.
// (Python equivalent: a hand-rolled version of DRF's TokenAuthentication.)
//
// Only the SHA-256 of the token is stored. A leaked database backup therefore
// can't be replayed against the API; the raw token exists only on the phone.
// SHA-256 (not bcrypt) is fine here because the token is 32 random bytes:
// there's nothing to brute-force, unlike a human-chosen password.
const crypto = require('crypto');
const { query } = require('../db/pool');

const TOKEN_DAYS = 30;
// Roles allowed to sign in on a phone. admin/editor are allowed for testing
// and demos (plan §3.2); viewers have no reason to record entries.
const FIELD_ROLES = ['field', 'admin', 'editor'];

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

async function createFieldSession({ userId, deviceId, deviceLabel }) {
  const token = crypto.randomBytes(32).toString('base64url');
  const sessionId = crypto.randomUUID();
  const { rows } = await query(
    `INSERT INTO field_session (session_id, device_id, user_id, device_label, token_hash, expires_at)
     VALUES ($1, $2, $3, $4, $5, now() + make_interval(days => $6))
     RETURNING session_id, expires_at`,
    [sessionId, deviceId, userId, deviceLabel ? String(deviceLabel).slice(0, 60) : null, sha256(token), TOKEN_DAYS]
  );
  // The raw token is returned exactly once, here, and never logged.
  return { token, sessionId: rows[0].session_id, expiresAt: rows[0].expires_at };
}

// Express middleware: checks "Authorization: Bearer <token>" and sets
// req.fieldUser. (Like a Flask @login_required decorator, but as a function
// the router runs before the handler.)
//
// 401 responses carry a `code` so the phone can say the right thing:
//   revoked -> "This phone was signed out by an admin."
//   expired -> "Please sign in again" (30 days passed)
//   invalid -> unknown token / no header
function requireFieldUser() {
  return async (req, res, next) => {
    try {
      const match = /^Bearer ([A-Za-z0-9_-]{20,100})$/.exec(req.get('authorization') || '');
      if (!match) return res.status(401).json({ error: 'Sign in required', code: 'invalid' });
      // Checked against the database on every request (not a self-contained
      // token), so an admin's revoke or account disable takes effect at once.

      const { rows } = await query(
        `SELECT s.session_id, s.device_id, s.expires_at, s.revoked_at,
                u.user_id, u.full_name, u.role, u.is_active
           FROM field_session s JOIN app_user u ON u.user_id = s.user_id
          WHERE s.token_hash = $1`,
        [sha256(match[1])]
      );
      const s = rows[0];
      if (!s) return res.status(401).json({ error: 'Sign in required', code: 'invalid' });
      if (s.revoked_at || !s.is_active) {
        return res.status(401).json({ error: 'This phone was signed out by an admin.', code: 'revoked' });
      }
      if (new Date(s.expires_at) <= new Date()) {
        return res.status(401).json({ error: 'Your sign-in has expired. Please sign in again.', code: 'expired' });
      }
      if (!FIELD_ROLES.includes(s.role)) {
        return res.status(403).json({ error: 'This account cannot use the field app.', code: 'role' });
      }

      req.fieldUser = { user_id: s.user_id, full_name: s.full_name, role: s.role, session_id: s.session_id, device_id: s.device_id };

      // last_seen_at feeds Heidi's field-staff page. Updated at most once a
      // minute so a busy sync doesn't write this row on every request.
      await query(
        `UPDATE field_session SET last_seen_at = now()
          WHERE session_id = $1 AND (last_seen_at IS NULL OR last_seen_at < now() - interval '1 minute')`,
        [s.session_id]
      );
      next();
    } catch (err) {
      next(err);
    }
  };
}

module.exports = { createFieldSession, requireFieldUser, FIELD_ROLES, TOKEN_DAYS, sha256 };
