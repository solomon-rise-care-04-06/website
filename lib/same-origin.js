// CSRF protection for the review/conflict POST forms. Owner: Michael.
//
// There's no CSRF token library on main yet (Heidi's login is still a stub),
// so these pages use two layers that need no token:
//   1. The session cookie is SameSite=Lax (app.js). A form on another site
//      that POSTs here gets no session cookie, so it arrives logged out.
//   2. This middleware: every POST must carry an Origin header (or, for the
//      rare browser that omits it, a Referer) on OUR host. A cross-site form
//      can't fake either header, since the browser sets them.
// Together they cover what a CSRF token would.
//
// The pages that hold these forms must send Referrer-Policy: same-origin
// (routes/admin-field.js). Under helmet's default no-referrer, browsers send
// `Origin: null` on form POSTs and this check would refuse every one. If Heidi adds token-based
// CSRF later, keep this check too: it costs nothing.
//
// Behind the Beanstalk load balancer req.protocol comes from
// X-Forwarded-Proto (app.js sets 'trust proxy'), and the ALB passes the Host
// header through, so `${req.protocol}://${req.get('host')}` is the public URL.
function requireSameOrigin(req, res, next) {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();

  const expected = `${req.protocol}://${req.get('host')}`;
  let source = req.get('origin');
  if (!source || source === 'null') {
    const ref = req.get('referer');
    try {
      source = ref ? new URL(ref).origin : null;
    } catch {
      source = null;
    }
  }
  if (source !== expected) {
    return res.status(403).send('This form was sent from another site, so it was refused. Reload the page and try again.');
  }
  next();
}

module.exports = { requireSameOrigin };
