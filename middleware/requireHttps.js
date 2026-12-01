// Redirects plain HTTP to HTTPS (IS 404 requirement).
//
// TLS ends at the load balancer, so the app itself always receives HTTP. The ALB
// tells us what the client originally used in the X-Forwarded-Proto header.
// Doing the redirect here, instead of in an nginx .ebextensions file, keeps the
// rule in plain JavaScript where every teammate can read it.
module.exports = function requireHttps(req, res, next) {
  const isProd = process.env.NODE_ENV === 'production';
  const proto = req.get('x-forwarded-proto');
  if (isProd && proto && proto !== 'https' && req.path !== '/healthz') {
    return res.redirect(301, `https://${req.get('host')}${req.originalUrl}`);
  }
  next();
};
