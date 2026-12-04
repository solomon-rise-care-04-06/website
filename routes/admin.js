// Staff authentication uses passwords plus authenticator-app TOTP. Admin-only
// account management is separate from editor workflow permissions.
// MFA policy (lib/auth.js): required for admin, editor and viewer; recommended
// for field agents, who may choose "Skip for now" at first sign-in.
//
// IS 403 (login + access control, meaningful metric): staff sign-in, MFA and
// logout, then the staff dashboard (GET /) that shows signed-in users their
// metrics. Main decision: sign-in is two steps (password, then a 6-digit
// authenticator code) and the session only counts as logged in after both,
// because a leaked password alone must not open donor and field records.
const express = require('express');
const rateLimit = require('express-rate-limit');
const QRCode = require('qrcode');
const { pool, query } = require('../db/pool');
const requireLogin = require('../middleware/requireLogin');
const { ROLE_LABELS, hasPermission, requirePermission } = require('../middleware/permissions');
const { csrfToken, requireCsrf } = require('../middleware/csrf');
const PostgresRateLimitStore = require('../middleware/postgresRateLimitStore');
const {
  MFA_OPTIONAL_ROLES,
  beginSignInAttempt,
  passSignInAttempt,
  failSignInAttempt,
  decryptTotpSecret,
  encryptTotpSecret,
  generateTotpSecret,
  hashPassword,
  verifyPassword,
  verifyTotp,
} = require('../lib/auth');

const { loadOverview } = require('../lib/overview');
const { deleteStaff, idsFrom } = require('../lib/staff-delete');
const { describeKr } = require('../lib/okr');

const router = express.Router();
const STAFF_ROLES = Object.keys(ROLE_LABELS);
const AUTH_STYLESHEETS = ['/css/tokens.css', '/css/components.css?v=2', '/css/fonts.css', '/css/admin-auth.css?v=4'];
// admin-goals.css (Overview strip and action list) is Michael's, Dec 2026,
// kept out of admin.css. The nav is styled by admin-chrome.css (#75).
const ADMIN_STYLESHEETS = ['/css/tokens.css', '/css/components.css?v=2', '/css/fonts.css', '/css/admin.css?v=8', '/css/admin-goals.css?v=13'];
// 10 failed tries per 15 minutes slows password and code guessing.
// skipSuccessfulRequests: staff who type their password right aren't counted.
// The Postgres store shares the count across every Beanstalk instance;
// an in-memory count would reset per instance and let guesses spread out.
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  message: 'Too many sign-in attempts. Wait a little while and try again.',
  ...(pool ? { store: new PostgresRateLimitStore('admin-login') } : {}),
});
const mfaLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  message: 'Too many code attempts. Wait a little while and try again.',
  ...(pool ? { store: new PostgresRateLimitStore('admin-mfa') } : {}),
});

function isLocalPreviewRequest(req) {
  if (process.env.NODE_ENV === 'production' || process.env.ENABLE_LOCAL_ADMIN_PREVIEW !== 'true') return false;
  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)) return false;
  try {
    const host = new URL(`http://${req.get('host')}`).hostname;
    return ['localhost', '127.0.0.1', '[::1]', '::1'].includes(host);
  } catch {
    return false;
  }
}

// The page to return to after sign-in. Only /admin paths are allowed, so a
// crafted login link can't bounce a staff member to another site (open
// redirect). "//" and line breaks are refused for the same reason.
function safeNext(value) {
  if (typeof value === 'string' && (value === '/admin' || value.startsWith('/admin/'))
    && !value.startsWith('//') && !/[\r\n]/.test(value)) return value;
  return '/admin';
}

function renderLogin(req, res, { error = '', status = 200, next = '/admin' } = {}) {
  // no-store on every auth page: a shared office browser's Back button must not
  // show a cached sign-in form with its CSRF token.
  res.set('Cache-Control', 'no-store');
  res.status(status).render('admin/login', {
    title: 'Staff sign in',
    csrfToken: csrfToken(req),
    next: safeNext(next),
    error,
    stylesheets: AUTH_STYLESHEETS,
  });
}

// A new session ID at each step up in trust (password passed, MFA passed).
// This stops session fixation: an ID an attacker planted before sign-in is
// thrown away, so it never becomes a logged-in session.
function sessionRegenerate(req) {
  return new Promise((resolve, reject) => {
    req.session.regenerate((error) => (error ? reject(error) : resolve()));
  });
}

// The half-signed-in user between the password and the MFA code. Only their ID
// is kept in the session, and it expires after 10 minutes, so an abandoned
// sign-in can't be finished later. The account is re-read so a disable in the
// meantime still blocks it.
async function loadPendingUser(req) {
  const userId = req.session?.pendingAuthUserId;
  const startedAt = req.session?.pendingAuthStartedAt;
  if (!Number.isSafeInteger(Number(userId)) || Number(userId) <= 0
    || !Number.isFinite(startedAt) || Date.now() - startedAt > 10 * 60 * 1000) return null;
  const result = await query(
    `SELECT user_id, email, full_name, role, is_active, mfa_enabled, mfa_secret_enc
     FROM app_user WHERE user_id = $1`,
    [Number(userId)]
  );
  const user = result.rows[0];
  return user && user.is_active && STAFF_ROLES.includes(user.role) ? user : null;
}

async function completeLogin(req, res, user, { withAuthenticator = true } = {}) {
  const next = safeNext(req.session.pendingNext);
  await sessionRegenerate(req);
  // Field agents only set up their account here; they get no staff session
  // and do their work in the field app, which signs in on its own.
  if (user.role === 'field') {
    return res.set('Cache-Control', 'no-store').render('admin/field-ready', {
      title: 'Field app setup complete',
      withAuthenticator,
      stylesheets: AUTH_STYLESHEETS,
    });
  }
  req.session.user = {
    id: user.user_id,
    user_id: user.user_id,
    email: user.email,
    full_name: user.full_name,
    role: user.role,
    mfaPassed: true,
  };
  req.session.csrfToken = csrfToken(req);
  res.redirect(next);
}

function renderMfa(req, res, { error = '', status = 200 } = {}) {
  res.set('Cache-Control', 'no-store');
  res.status(status).render('admin/mfa', {
    title: 'Verify sign in', error,
    csrfToken: csrfToken(req), stylesheets: AUTH_STYLESHEETS,
  });
}

// optional: a field agent, who sees "(recommended)" and a Skip for now button.
function totpProvisioningUri(email, secret) {
  const issuer = 'Solomon Rise & Care';
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(email)}`;
  const params = new URLSearchParams({
    secret,
    issuer,
    algorithm: 'SHA1',
    digits: '6',
    period: '30',
  });
  // Authenticator URI readers may treat "+" as a literal plus in the issuer.
  return `otpauth://totp/${label}?${params.toString().replaceAll('+', '%20')}`;
}

async function renderEnrollment(req, res, { email, secret = '', error = '', status = 200, optional = false }) {
  let qrCode = '';
  let qrError = '';
  if (secret) {
    try {
      qrCode = await QRCode.toDataURL(totpProvisioningUri(email, secret), {
        errorCorrectionLevel: 'M',
        margin: 4,
        width: 240,
        color: { light: '#00000000' },
      });
    } catch {
      // Keep manual setup available if QR rendering fails.
      qrError = 'The QR code is unavailable.';
    }
  }
  res.set('Cache-Control', 'no-store');
  res.status(status).render('admin/enroll-mfa', {
    title: optional ? 'Set up an authenticator (recommended)' : 'Set up MFA', secret, error, optional, qrCode, qrError,
    csrfToken: csrfToken(req), stylesheets: AUTH_STYLESHEETS,
  });
}

function renderStaff(res, req, staff, { notice = '', error = '', status = 200 } = {}) {
  const permissionRows = [
    { label: 'View dashboard and read records', roles: ['admin', 'editor', 'viewer'] },
    { label: 'Review field entries', roles: ['admin', 'editor'] },
    { label: 'Resolve sync conflicts', roles: ['admin', 'editor'] },
    { label: 'Edit playbook and supporter drafts', roles: ['admin', 'editor'] },
    { label: 'Manage staff accounts and roles', roles: ['admin'] },
    { label: 'Export CRM data and view audit records', roles: ['admin'] },
    { label: 'Read site content and version history', roles: ['admin', 'editor', 'viewer'] },
    { label: 'Save and restore site content drafts', roles: ['admin', 'editor'] },
    { label: 'Publish site content', roles: ['admin', 'editor'] },
  ];
  res.set('Cache-Control', 'no-store');
  res.status(status).render('admin/staff', {
    title: 'Staff and access',
    currentUser: req.session.user,
    staff,
    roleLabels: ROLE_LABELS,
    permissionRows,
    csrfToken: csrfToken(req),
    notice,
    error,
    stylesheets: ADMIN_STYLESHEETS,
  });
}

// Opt-in local preview remains available for styling work without a database.
router.get('/preview', (req, res) => {
  if (!isLocalPreviewRequest(req)) return res.sendStatus(404);
  req.session.user = {
    id: null,
    user_id: null,
    email: 'local-preview@localhost',
    full_name: 'Local preview',
    role: 'admin',
    mfaPassed: true,
    localPreview: true,
  };
  res.redirect('/admin');
});

router.get('/login', (req, res) => {
  if (req.session?.user?.mfaPassed) return res.redirect('/admin');
  renderLogin(req, res, { next: req.query.next });
});

router.post('/login', loginLimiter, requireCsrf, async (req, res) => {
  const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = typeof req.body.password === 'string' ? req.body.password : '';
  const next = safeNext(req.body.next);
  if (!email || email.length > 255 || Buffer.byteLength(password, 'utf8') > 1024) {
    return renderLogin(req, res, { error: 'Email or password is incorrect.', status: 401, next });
  }

  try {
    const result = await query(
      `SELECT user_id, email, full_name, role, password_hash, is_active, mfa_enabled, mfa_secret_enc
       FROM app_user WHERE lower(email) = $1`,
      [email]
    );
    const account = result.rows[0];
    // Field accounts may have no authenticator, so their password is guarded
    // by the same per-account lockout as /field sign-ins (lib/auth.js).
    const fieldAccount = account && MFA_OPTIONAL_ROLES.includes(account.role);
    // Counted before the check, so simultaneous guesses can't pass the limit.
    const attempt = fieldAccount ? await beginSignInAttempt(account.user_id, req.ip) : null;
    const locked = Boolean(attempt?.locked);
    // Always run the hash, locked or not, so timing doesn't reveal a lockout.
    const passwordMatches = await verifyPassword(password, account?.password_hash) && !locked;
    if (attempt && !locked) {
      if (passwordMatches) await passSignInAttempt(attempt, req.ip); // writes 'field_login' (append-only)
      else await failSignInAttempt(account.user_id, req.ip);
    }
    // One message for every failure (no such email, wrong password, locked,
    // disabled), so the form can't be used to find out which emails have accounts.
    if (!account || locked || !passwordMatches || !account.is_active || !STAFF_ROLES.includes(account.role)) {
      return renderLogin(req, res, { error: 'Email or password is incorrect.', status: 401, next });
    }
    if (account.mfa_enabled && !account.mfa_secret_enc) {
      return renderLogin(req, res, { error: 'MFA is not configured correctly. Contact an administrator.', status: 503, next });
    }

    // Password is right, but this is not a login yet: only pendingAuthUserId
    // is set, never session.user, until the MFA step passes.
    await sessionRegenerate(req);
    req.session.pendingAuthUserId = account.user_id;
    req.session.pendingAuthStartedAt = Date.now();
    req.session.pendingNext = next;
    req.session.csrfToken = csrfToken(req);
    res.redirect(account.mfa_enabled ? '/admin/mfa' : '/admin/enroll-mfa');
  } catch (error) {
    const configError = error.message.includes('MFA_ENCRYPTION_KEY');
    renderLogin(req, res, {
      error: configError ? 'MFA encryption is not configured. Contact an administrator.' : 'Staff sign-in is unavailable until the database is ready.',
      status: 503,
      next,
    });
  }
});

router.get('/mfa', async (req, res) => {
  try {
    const account = await loadPendingUser(req);
    if (!account) return renderLogin(req, res, { error: 'Your sign-in session expired. Please start again.', status: 401 });
    if (!account.mfa_enabled || !account.mfa_secret_enc) return res.redirect('/admin/enroll-mfa');
    renderMfa(req, res);
  } catch {
    renderLogin(req, res, { error: 'Staff sign-in is unavailable until the database is ready.', status: 503 });
  }
});

router.post('/mfa', mfaLimiter, requireCsrf, async (req, res) => {
  let account;
  try {
    account = await loadPendingUser(req);
    if (!account || !account.mfa_enabled || !account.mfa_secret_enc) {
      return renderLogin(req, res, { error: 'Your sign-in session expired. Please start again.', status: 401 });
    }
    const token = typeof req.body.code === 'string' ? req.body.code : '';
    const secret = decryptTotpSecret(account.mfa_secret_enc);
    const matchedStep = verifyTotp(secret, token);
    if (matchedStep === null) return renderMfa(req, res, { error: 'That code was not accepted. Check the current code and try again.', status: 401 });

    // Records the code's time step and only succeeds if it's newer than the
    // last one used, so a code seen over someone's shoulder can't be replayed
    // while it's still valid. One SQL statement, so two requests racing with
    // the same code can't both pass.
    const update = await query(
      `WITH verified AS (
         UPDATE app_user SET mfa_last_used_step = $1
         WHERE user_id = $2 AND is_active = true AND mfa_enabled = true
           AND mfa_secret_enc = $3
           AND (mfa_last_used_step IS NULL OR mfa_last_used_step < $1)
         RETURNING user_id, role
       ), audited AS (
         INSERT INTO audit_log (user_id, action, table_name, record_id, details, ip_address)
         SELECT user_id, 'mfa_verify', 'app_user', user_id::text, '{}'::jsonb, $4::inet
         FROM verified WHERE role = 'field'
       )
       SELECT role FROM verified`,
      [matchedStep, account.user_id, account.mfa_secret_enc, req.ip]
    );
    if (!update.rowCount) return renderMfa(req, res, { error: 'That code has already been used. Wait for the next code and try again.', status: 401 });
    return await completeLogin(req, res, { ...account, role: update.rows[0].role });
  } catch (error) {
    renderMfa(req, res, {
      error: error.message.includes('MFA_ENCRYPTION_KEY')
        ? 'MFA verification is not configured. Contact an administrator.'
        : 'MFA verification is temporarily unavailable. Please try again shortly.',
      status: 503,
    });
  }
});

router.get('/enroll-mfa', async (req, res) => {
  try {
    const account = await loadPendingUser(req);
    if (!account) return renderLogin(req, res, { error: 'Your sign-in session expired. Please start again.', status: 401 });
    if (account.mfa_enabled && account.mfa_secret_enc) return res.redirect('/admin/mfa');

    // The new secret is kept encrypted even in the session row, and is saved
    // to the account only after the user proves their app works (POST below).
    let encryptedSecret = req.session.pendingTotpSecret;
    if (!encryptedSecret) {
      encryptedSecret = encryptTotpSecret(generateTotpSecret());
      req.session.pendingTotpSecret = encryptedSecret;
    }
    const secret = decryptTotpSecret(encryptedSecret);
    await renderEnrollment(req, res, { email: account.email, secret, optional: MFA_OPTIONAL_ROLES.includes(account.role) });
  } catch (error) {
    await renderEnrollment(req, res, {
      email: 'your account',
      error: error.message.includes('MFA_ENCRYPTION_KEY')
        ? 'MFA setup is unavailable until MFA_ENCRYPTION_KEY is configured.'
        : 'MFA setup is temporarily unavailable. Please try again shortly.',
      status: 503,
    });
  }
});

router.post('/enroll-mfa', mfaLimiter, requireCsrf, async (req, res) => {
  let account;
  try {
    account = await loadPendingUser(req);
    if (!account) return renderLogin(req, res, { error: 'Your sign-in session expired. Please start again.', status: 401 });
    const encryptedSecret = req.session.pendingTotpSecret;
    if (!encryptedSecret) return res.redirect('/admin/enroll-mfa');
    const secret = decryptTotpSecret(encryptedSecret);
    const token = typeof req.body.code === 'string' ? req.body.code : '';
    const matchedStep = verifyTotp(secret, token);
    if (matchedStep === null) return await renderEnrollment(req, res, { email: account.email, secret, error: 'That code was not accepted. Check the current code and try again.', status: 401, optional: MFA_OPTIONAL_ROLES.includes(account.role) });

    const result = await query(
      `WITH enabled AS (
         UPDATE app_user
         SET mfa_secret_enc = $1, mfa_enabled = true, mfa_last_used_step = $2
         WHERE user_id = $3 AND is_active = true AND mfa_enabled = false
         RETURNING user_id, role
       ), audited AS (
         INSERT INTO audit_log (user_id, action, table_name, record_id, details, ip_address)
         SELECT user_id, 'mfa_enroll', 'app_user', user_id::text, '{}'::jsonb, $4::inet FROM enabled
       )
       SELECT role FROM enabled`,
      [encryptedSecret, matchedStep, account.user_id, req.ip]
    );
    if (!result.rowCount) return renderLogin(req, res, { error: 'MFA setup could not be saved. Contact an administrator.', status: 503 });
    return await completeLogin(req, res, { ...account, role: result.rows[0].role });
  } catch (error) {
    await renderEnrollment(req, res, {
      email: account?.email || 'your account',
      error: error.message.includes('MFA_ENCRYPTION_KEY')
        ? 'MFA setup is unavailable until MFA_ENCRYPTION_KEY is configured.'
        : 'MFA setup is temporarily unavailable. Please try again shortly.',
      status: 503,
    });
  }
});

// "Skip for now": field agents only. Admin, editor and viewer get 403 and
// stay on the setup page; MFA is required for them.
router.post('/enroll-mfa/skip', mfaLimiter, requireCsrf, async (req, res) => {
  try {
    const account = await loadPendingUser(req);
    if (!account) return renderLogin(req, res, { error: 'Your sign-in session expired. Please start again.', status: 401 });
    if (!MFA_OPTIONAL_ROLES.includes(account.role)) return res.status(403).send('An authenticator is required for this account.');
    if (account.mfa_enabled && account.mfa_secret_enc) return res.redirect('/admin/mfa');
    const result = await query(
      `INSERT INTO audit_log (user_id, action, table_name, record_id, details, ip_address)
       SELECT user_id, 'mfa_skip', 'app_user', user_id::text, '{}'::jsonb, $2::inet
       FROM app_user WHERE user_id = $1 AND is_active = true AND mfa_enabled = false AND role = ANY($3::text[])
       RETURNING record_id`,
      [account.user_id, req.ip, MFA_OPTIONAL_ROLES]
    );
    if (!result.rowCount) return renderLogin(req, res, { error: 'Your sign-in session expired. Please start again.', status: 401 });
    delete req.session.pendingTotpSecret;
    return await completeLogin(req, res, account, { withAuthenticator: false });
  } catch {
    renderLogin(req, res, { error: 'Staff sign-in is unavailable until the database is ready.', status: 503 });
  }
});

// Logout is a POST with a CSRF token, not a GET link, so another site can't
// sign staff out. destroy() deletes the session row in Postgres, so the old
// cookie is useless even if it was copied.
router.post('/logout', requireCsrf, (req, res) => {
  req.session.destroy(() => res.redirect('/'));
});

// All routes below require a fresh password + MFA session.
// This sits after the sign-in routes on purpose: they must stay reachable by
// someone who isn't logged in yet.
router.use(requireLogin());

// The staff dashboard: the first page after sign-in and where logged-in users
// see their metrics (field queues, goal progress, open actions).
// Two checks: requireLogin above (who are you?) and dashboard:view here
// (may your role see this?). The page is no-store so the figures are always
// current and never cached on a shared computer.
router.get('/', requirePermission('dashboard:view'), async (req, res) => {
  const user = req.session.user;
  const overview = user.localPreview
    ? { goals: null, actions: null, showActions: true, showFieldMetrics: false }
    : await loadOverview(user.role);

  res.set('Cache-Control', 'no-store').render('admin/dashboard', {
    title: 'Staff dashboard',
    user,
    roleLabel: user.localPreview ? 'Local preview' : (ROLE_LABELS[user.role] || 'Staff'),
    // These only decide which links to show. /staff and /audit check the same
    // permission themselves, so a hidden link isn't the only protection.
    canManageStaff: !user.localPreview && hasPermission(user.role, 'staff:manage'),
    canReadAudit: !user.localPreview && hasPermission(user.role, 'audit:read'),
    ...overview,
    describeKr,
    csrfToken: csrfToken(req),
    stylesheets: ADMIN_STYLESHEETS,
  });
});

router.get('/staff', requirePermission('staff:manage'), async (req, res) => {
  try {
    const result = await query(
      `SELECT user_id, email, full_name, role, is_active, mfa_enabled
       FROM app_user WHERE role = ANY($1::text[])
       ORDER BY lower(email)`,
      [STAFF_ROLES]
    );
    const notices = {
      created: 'Account created. Admins, editors and viewers must set up MFA at first sign-in; field agents are asked to (recommended).',
      role: 'Staff role updated.',
      disabled: 'Staff account disabled.',
      reactivated: 'Staff account reactivated.',
      mfaReset: 'Authenticator reset. Admins, editors and viewers must set it up again before signing in; a field agent can sign in with their password and is asked to set it up again.',
    };
    // After a delete (lib/staff-delete.js): how many went, how many were kept.
    const deleted = Math.max(0, Number(req.query.deleted) || 0);
    const kept = Math.max(0, Number(req.query.kept) || 0);
    if (req.query.notice === 'deleted') {
      notices.deleted = `${deleted} ${deleted === 1 ? 'account' : 'accounts'} deleted.`
        + (kept ? ` ${kept} kept because ${kept === 1 ? 'it has' : 'they have'} recorded work; disable ${kept === 1 ? 'it' : 'them'} instead.` : '');
    }
    const errors = {
      duplicate: 'An account with that email already exists.',
      invalid: 'Check the email, role, and password, then try again.',
      lastAdmin: 'The last active admin account cannot be demoted or disabled.',
      self: 'You cannot change or disable your own account here.',
      noneSelected: 'Tick at least one account to delete.',
    };
    renderStaff(res, req, result.rows, {
      notice: notices[req.query.notice] || '',
      error: errors[req.query.error] || '',
    });
  } catch {
    res.status(503).send('Staff management is temporarily unavailable.');
  }
});

router.get('/audit', requirePermission('audit:read'), async (req, res) => {
  try {
    const result = await query(
      `SELECT log.audit_id, log.action AS action_key, log.details, log.created_at,
              coalesce(actor.email, gone_actor.email || ' (deleted)') AS actor_email,
              coalesce(subject.email, gone_subject.email || ' (deleted)') AS subject_email
       FROM audit_log log
       LEFT JOIN app_user actor ON actor.user_id = log.user_id
       LEFT JOIN app_user subject ON subject.user_id = CASE
         WHEN log.table_name = 'app_user' AND log.record_id ~ '^[0-9]+$' THEN log.record_id::integer
       END
       -- A deleted account (lib/staff-delete.js): its 'account_delete' row
       -- says which email that user number was.
       LEFT JOIN LATERAL (
         SELECT d.details->>'email' AS email FROM audit_log d
         WHERE actor.user_id IS NULL AND d.action = 'account_delete' AND d.record_id = log.user_id::text LIMIT 1
       ) gone_actor ON true
       LEFT JOIN LATERAL (
         SELECT d.details->>'email' AS email FROM audit_log d
         WHERE subject.user_id IS NULL AND log.table_name = 'app_user'
           AND d.action = 'account_delete' AND d.record_id = log.record_id LIMIT 1
       ) gone_subject ON true
       WHERE log.table_name = 'app_user'
       ORDER BY log.created_at DESC, log.audit_id DESC
       LIMIT 100`
    );
    res.set('Cache-Control', 'no-store').render('admin/audit', {
      title: 'Admin audit log',
      currentUser: req.session.user,
      events: result.rows,
      csrfToken: csrfToken(req),
      stylesheets: ADMIN_STYLESHEETS,
    });
  } catch {
    res.status(503).send('The admin audit log is temporarily unavailable.');
  }
});

router.post('/staff', requirePermission('staff:manage'), requireCsrf, async (req, res) => {
  const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const fullName = typeof req.body.full_name === 'string' ? req.body.full_name.trim() : '';
  const role = req.body.role;
  const password = typeof req.body.password === 'string' ? req.body.password : '';
  const passwordConfirm = typeof req.body.password_confirm === 'string' ? req.body.password_confirm : '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 255
    || !fullName || fullName.length > 100
    || !STAFF_ROLES.includes(role) || password.length < 12
    || Buffer.byteLength(password, 'utf8') > 1024 || password !== passwordConfirm) {
    return res.redirect('/admin/staff?error=invalid');
  }
  try {
    const passwordHash = await hashPassword(password);
    await query(
      `WITH created AS (
         INSERT INTO app_user (email, full_name, role, password_hash, is_active, mfa_enabled)
         VALUES ($2, $3, $4, $5, true, false)
         RETURNING user_id, email, full_name, role
       )
       INSERT INTO audit_log (user_id, action, table_name, record_id, details, ip_address)
       SELECT $1, 'account_create', 'app_user', user_id::text,
              jsonb_build_object('email', email, 'full_name', full_name, 'role', role), $6::inet
       FROM created
       RETURNING record_id`,
      [req.session.user.user_id, email, fullName, role, passwordHash, req.ip]
    );
    res.redirect('/admin/staff?notice=created');
  } catch (error) {
    if (error.code === '23505') return res.redirect('/admin/staff?error=duplicate');
    res.status(503).send('The staff account could not be created. Please try again.');
  }
});

router.post('/staff/:userId/role', requirePermission('staff:manage'), requireCsrf, async (req, res) => {
  const userId = Number(req.params.userId);
  const role = req.body.role;
  if (!Number.isSafeInteger(userId) || userId <= 0 || !STAFF_ROLES.includes(role)) return res.redirect('/admin/staff?error=invalid');
  if (userId === Number(req.session.user.user_id)) return res.redirect('/admin/staff?error=self');
  try {
    const result = await query(
      `WITH changed AS (
         UPDATE app_user AS target SET role = $1
         WHERE target.user_id = $2 AND target.role = ANY($5::text[])
           AND (target.role <> 'admin' OR $1 = 'admin' OR EXISTS (
             SELECT 1 FROM app_user other
             WHERE other.role = 'admin' AND other.is_active = true AND other.user_id <> target.user_id
           ))
         RETURNING target.user_id, target.role
       )
       INSERT INTO audit_log (user_id, action, table_name, record_id, details, ip_address)
       SELECT $3, 'role_change', 'app_user', user_id::text, jsonb_build_object('role', role), $4::inet
       FROM changed
       RETURNING record_id`,
      [role, userId, req.session.user.user_id, req.ip, STAFF_ROLES]
    );
    if (!result.rowCount) return res.redirect('/admin/staff?error=lastAdmin');
    res.redirect('/admin/staff?notice=role');
  } catch {
    res.status(503).send('The staff role could not be updated. Please try again.');
  }
});

router.post('/staff/:userId/status', requirePermission('staff:manage'), requireCsrf, async (req, res) => {
  const userId = Number(req.params.userId);
  const isActive = req.body.is_active === 'true' ? true : req.body.is_active === 'false' ? false : null;
  if (!Number.isSafeInteger(userId) || userId <= 0 || isActive === null) return res.redirect('/admin/staff?error=invalid');
  if (userId === Number(req.session.user.user_id)) return res.redirect('/admin/staff?error=self');
  try {
    const result = await query(
      `WITH changed AS (
         UPDATE app_user AS target SET is_active = $1
         WHERE target.user_id = $2 AND target.role = ANY($5::text[])
           AND ($1 = true OR target.role <> 'admin' OR EXISTS (
             SELECT 1 FROM app_user other
             WHERE other.role = 'admin' AND other.is_active = true AND other.user_id <> target.user_id
           ))
         RETURNING target.user_id, target.is_active
       )
       INSERT INTO audit_log (user_id, action, table_name, record_id, details, ip_address)
       SELECT $3, 'status_change', 'app_user', user_id::text, jsonb_build_object('is_active', is_active), $4::inet
       FROM changed
       RETURNING record_id`,
      [isActive, userId, req.session.user.user_id, req.ip, STAFF_ROLES]
    );
    if (!result.rowCount) return res.redirect('/admin/staff?error=lastAdmin');
    res.redirect(`/admin/staff?notice=${isActive ? 'reactivated' : 'disabled'}`);
  } catch {
    res.status(503).send('Staff access could not be updated. Please try again.');
  }
});

router.post('/staff/:userId/mfa-reset', requirePermission('staff:manage'), requireCsrf, async (req, res) => {
  const userId = Number(req.params.userId);
  if (!Number.isSafeInteger(userId) || userId <= 0) return res.redirect('/admin/staff?error=invalid');
  if (userId === Number(req.session.user.user_id)) return res.redirect('/admin/staff?error=self');
  try {
    await query(
      `WITH changed AS (
         UPDATE app_user
         SET mfa_enabled = false, mfa_secret_enc = NULL, mfa_last_used_step = NULL
         WHERE user_id = $1 AND role = ANY($4::text[])
         RETURNING user_id
       )
       INSERT INTO audit_log (user_id, action, table_name, record_id, details, ip_address)
       SELECT $2, 'mfa_reset', 'app_user', user_id::text, '{}'::jsonb, $3::inet FROM changed
       RETURNING record_id`,
      [userId, req.session.user.user_id, req.ip, STAFF_ROLES]
    );
    res.redirect('/admin/staff?notice=mfaReset');
  } catch {
    res.status(503).send('MFA access could not be reset. Please try again.');
  }
});

// Delete accounts (lib/staff-delete.js). GET shows what will happen, using
// a rolled-back dry run, so nothing changes until the admin confirms.
router.get('/staff/delete', requirePermission('staff:manage'), async (req, res) => {
  const ids = idsFrom(req.query.ids);
  if (!ids.length) return res.redirect('/admin/staff?error=noneSelected');
  try {
    const results = await deleteStaff(ids, { actorId: req.session.user.user_id, dryRun: true });
    res.set('Cache-Control', 'no-store').render('admin/staff-delete', {
      title: 'Delete staff accounts',
      currentUser: req.session.user,
      roleLabels: ROLE_LABELS,
      willDelete: results.filter((r) => r.status === 'deleted'),
      willKeep: results.filter((r) => r.status === 'kept'),
      includesSelf: results.some((r) => r.status === 'self'),
      csrfToken: csrfToken(req),
      stylesheets: ADMIN_STYLESHEETS,
    });
  } catch {
    res.status(503).send('Staff accounts could not be checked. Please try again.');
  }
});

router.post('/staff/delete', requirePermission('staff:manage'), requireCsrf, async (req, res) => {
  const ids = idsFrom(req.body.ids);
  if (!ids.length) return res.redirect('/admin/staff?error=noneSelected');
  try {
    const results = await deleteStaff(ids, { actorId: req.session.user.user_id, ip: req.ip });
    const count = (status) => results.filter((r) => r.status === status).length;
    res.redirect(`/admin/staff?notice=deleted&deleted=${count('deleted')}&kept=${count('kept')}`);
  } catch {
    res.status(503).send('Staff accounts could not be deleted. Please try again.');
  }
});

module.exports = router;
