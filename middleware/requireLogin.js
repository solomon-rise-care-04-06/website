// Gates staff pages (IS 403 requirement: a login that controls access).
//
// Pass the roles allowed on a route, e.g. requireLogin('admin') for CSV export.
// With no roles given, any logged-in staff member can see the page.
// The real login + MFA flow lands in routes/admin.js; this only checks the session.
module.exports = function requireLogin(...roles) {
  return (req, res, next) => {
    const user = req.session && req.session.user;
    if (!user || !user.mfaPassed) {
      return res.redirect(`/admin/login?next=${encodeURIComponent(req.originalUrl)}`);
    }
    if (roles.length && !roles.includes(user.role)) {
      return res.status(403).send('You do not have access to this page.');
    }
    next();
  };
};
