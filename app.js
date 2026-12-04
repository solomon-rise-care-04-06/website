// SRCA web app entry point.
//
// IS 403 (cookies): the staff login is kept in a session cookie, set up below
// (sessionOptions). The cookie holds only a random session ID; the session data
// itself lives in Postgres. Main decision: the cookie is httpOnly, sameSite
// 'lax', HTTPS-only in production and lasts one workday, so a stolen or
// forgotten login has a small window.
//
// Why one Express app instead of three: the public site, the admin site and the
// field app share one database, one login system and one deploy. On Elastic
// Beanstalk that means one environment to pay for and one thing for SRCA to keep
// running after handoff. Each audience gets its own route prefix:
//   /       public site for donors, funders and partners
//   /admin  staff site (login + MFA, CRM, review queue, dashboard)
//   /field  offline-first PWA for field staff, with the AI mentor chat inside it

require('dotenv').config();

const path = require('path');
const express = require('express');
const helmet = require('helmet');
const session = require('express-session');

const { pool } = require('./db/pool');
const requireHttps = require('./middleware/requireHttps');

const app = express();
app.locals.showDonorStaffLogin = true;
// One-word status labels for every admin table (lib/status-labels.js).
app.locals.statusLabel = require('./lib/status-labels').statusLabel;

// Beanstalk puts an Application Load Balancer in front of the app. Trusting the
// first proxy lets req.secure and req.ip reflect the real client, which the HTTPS
// redirect, secure cookies and rate limiting all depend on.
app.set('trust proxy', 1);

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

// helmet sets safe default security headers (part of our threat model).
// Allow the two Impact Map tile providers.
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        ...helmet.contentSecurityPolicy.getDefaultDirectives(),
        'img-src': ["'self'", 'data:', 'https://tile.openstreetmap.org', 'https://*.tile.openstreetmap.org', 'https://tiles.maps.eox.at'],
        // Local HTTP previews have no TLS endpoint for upgraded asset requests.
        ...(process.env.NODE_ENV === 'production' ? {} : { 'upgrade-insecure-requests': null }),
      },
    },
  })
);

app.use(requireHttps);
app.use(['/admin', '/field'], express.urlencoded({ extended: false }), express.json({ limit: '1mb' }));

// The field app has a stricter CSP than the rest of the site (see
// routes/field.js). It has to run before express.static, which serves the
// field app's files and would otherwise answer first.
app.use('/field', require('./routes/field').securityHeaders);

// gzip for the field app's shell and the shared stylesheets it loads: on a
// slow phone network it cuts the first load by about 100 KB (Lighthouse,
// Phase 6). Only these paths, so nothing else on the site changes. Photos
// are already compressed, and /field/api JSON is small, so it compresses
// text responses only (compression's default filter).
app.use(['/field', '/css'], require('compression')());

// Static files are cached for a day unless a route has set its own cache policy.
app.use(express.static(path.join(__dirname, 'public'), { maxAge: '1d' }));

// Sessions live in Postgres (connect-pg-simple) so a logged-in user stays logged
// in when Beanstalk routes them to a different instance in the other AZ. Without
// a DATABASE_URL (local dev with no DB) we fall back to the in-memory store.
const sessionOptions = {
  // Signs the cookie so a visitor can't forge a session ID. It comes from the
  // environment, never from code; the fallback is for local dev only and is
  // refused in production by the check below.
  secret: process.env.SESSION_SECRET || 'dev-only-change-me',
  // resave false: don't rewrite an unchanged session on every request, which
  // would also let a slow request overwrite a newer one (see lib/session-save.js).
  resave: false,
  // saveUninitialized false: public visitors get no cookie and no session row
  // until they start signing in, so the donor site sets no tracking cookie.
  saveUninitialized: false,
  cookie: {
    // httpOnly: page JavaScript can't read the cookie, so an XSS bug can't
    // steal a staff login.
    httpOnly: true,
    // 'lax' blocks the cookie on cross-site POSTs (a CSRF layer next to the
    // form tokens in middleware/csrf.js) but still sends it when someone
    // follows a link to us, so staff stay signed in from an emailed link.
    sameSite: 'lax',
    // HTTPS-only in production so the cookie never crosses the network in the
    // clear. Off locally because dev runs on plain http://localhost.
    secure: process.env.NODE_ENV === 'production',
    maxAge: 1000 * 60 * 60 * 8, // one workday
  },
};
// Fail at startup rather than run production with a guessable cookie secret
// or a missing MFA key.
if (process.env.NODE_ENV === 'production' && (!process.env.SESSION_SECRET || process.env.SESSION_SECRET === 'dev-only-change-me')) {
  throw new Error('SESSION_SECRET must be configured before running in production.');
}
if (process.env.NODE_ENV === 'production' && !/^[a-f0-9]{64}$/i.test(process.env.MFA_ENCRYPTION_KEY || '')) {
  throw new Error('MFA_ENCRYPTION_KEY must be configured as 64 hexadecimal characters before running in production.');
}
if (pool) {
  const PgStore = require('connect-pg-simple')(session);
  // createTableIfMissing false: the session table comes from our migrations,
  // so the app's database user doesn't need permission to create tables.
  sessionOptions.store = new PgStore({ pool, createTableIfMissing: false });
}
app.use(session(sessionOptions));

// Beanstalk's load balancer pings this to decide whether an instance is healthy.
// It deliberately skips the database so a DB blip doesn't make the ALB kill
// every instance at once.
app.get('/healthz', (req, res) => res.status(200).send('ok'));

// For people and monitoring only, never the load balancer: is the database
// answering? 200 {"db":"ok"} or 503 {"db":"down"}. Why it's separate from
// /healthz: lib/db-health.js.
const { createDbHealth, dbHealthHandler } = require('./lib/db-health');
app.get('/healthz/db', dbHealthHandler(createDbHealth({ getPool: () => require('./db/pool').pool })));

// Nav links that depend on the signed-in role, for every /admin page
// (views/admin/navigation.ejs reads them from res.locals). Hiding a link is
// only a convenience; each route still checks its own permission.
app.use('/admin', (req, res, next) => {
  const role = req.session?.user?.role;
  const { hasPermission } = require('./middleware/permissions');
  res.locals.navDashboard = Boolean(role && hasPermission(role, 'dashboard:view'));
  res.locals.navFieldReview = Boolean(role && hasPermission(role, 'field:read'));
  res.locals.navConflicts = Boolean(role && hasPermission(role, 'conflicts:resolve'));
  res.locals.navInquiries = Boolean(role && hasPermission(role, 'crm:read'));
  res.locals.navProjects = Boolean(role && hasPermission(role, 'projects:read'));
  res.locals.navContent = Boolean(role && hasPermission(role, 'content:read'));
  // The grouped navigation (views/admin/navigation.ejs) decides every link
  // from the role with lib/admin-nav.js, so pages don't each have to pass
  // a flag per link.
  res.locals.navRole = role;
  res.locals.adminNav = require('./lib/admin-nav');
  next();
});
// The feature routers (goals, review queue and conflicts, CRM, projects,
// places, content) are mounted before routes/admin.js, so their paths are
// answered there; everything else under /admin falls through to it.
// Goals page (/admin/okrs). Its own router, next to the other admin routers,
// so routes/admin.js (Heidi's) doesn't grow.
app.use('/admin', require('./routes/admin-okrs'));
app.use('/admin', require('./routes/admin-field'));
app.use('/admin', require('./routes/admin-inquiries'));
app.use('/admin', require('./routes/admin-projects'));
app.use('/admin', require('./routes/admin-places'));
app.use('/admin', require('./routes/admin-content'));
app.use('/admin', require('./routes/admin-public-site'));
app.use('/admin', require('./routes/admin'));
app.use('/field', require('./routes/field'));
app.use('/', require('./routes/site-media'));
app.use('/', require('./routes/public'));

app.use((req, res) => res.status(404).render('public/404', { title: 'Page not found' }));

// Export the app for tests; only listen when run directly (npm start).
if (require.main === module) {
  if (process.env.DB_SECRET_ARN) {
    console.error('DB_SECRET_ARN is loaded by the npm start/dev entrypoint. Start this app with npm start or npm run dev.');
    process.exitCode = 1;
  } else {
  // Beanstalk's Node platform sends traffic to port 8080 by default.
    const port = process.env.PORT || 8080;
    app.listen(port, () => console.log(`SRCA app listening on port ${port}`));
  }
}

module.exports = app;
