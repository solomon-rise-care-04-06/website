const { query } = require('../db/pool');
const { ROLE_PERMISSIONS } = require('./permissions');

function isLoopbackAddress(address) {
  return ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(address);
}

function isLocalPreviewRequest(req) {
  if (process.env.NODE_ENV === 'production' || process.env.ENABLE_LOCAL_ADMIN_PREVIEW !== 'true') return false;
  if (!isLoopbackAddress(req.socket.remoteAddress)) return false;
  try {
    const host = new URL(`http://${req.get('host')}`).hostname;
    return ['localhost', '127.0.0.1', '[::1]', '::1'].includes(host);
  } catch {
    return false;
  }
}

function expireSession(req, res) {
  req.session.destroy(() => res.redirect(`/admin/login?next=${encodeURIComponent(req.originalUrl)}`));
}

// Real sessions re-read role and active/MFA state on every request so a staff
// change takes effect immediately. Field MFA is optional by policy. The
// isolated local preview has no DB user.
module.exports = function requireLogin(...roles) {
  return async (req, res, next) => {
    const user = req.session && req.session.user;
    if (!user || !user.mfaPassed) {
      return res.redirect(`/admin/login?next=${encodeURIComponent(req.originalUrl)}`);
    }

    if (user.localPreview) {
      if (!isLocalPreviewRequest(req)) return expireSession(req, res);
      if (roles.length && !roles.includes('admin')) return res.status(403).send('You do not have access to this page.');
      return next();
    }

    try {
      const result = await query(
        `SELECT user_id, email, full_name, role, is_active, mfa_enabled
         FROM app_user WHERE user_id = $1`,
        [user.user_id]
      );
      const current = result.rows[0];
      const fieldMaySkipMfa = current?.role === 'field';
      if (!current || !current.is_active || (!current.mfa_enabled && !fieldMaySkipMfa) || !ROLE_PERMISSIONS[current.role]) {
        return expireSession(req, res);
      }

      req.session.user = {
        id: current.user_id,
        user_id: current.user_id,
        email: current.email,
        full_name: current.full_name,
        role: current.role,
        mfaPassed: true,
      };
      if (roles.length && !roles.includes(current.role)) {
        return res.status(403).send('You do not have access to this page.');
      }
      next();
    } catch {
      res.status(503).send('Staff access is temporarily unavailable. Please try again shortly.');
    }
  };
};
