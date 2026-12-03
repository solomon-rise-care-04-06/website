// Staff authentication uses passwords plus authenticator-app TOTP. Admin-only
// account management is separate from editor workflow permissions.
// MFA policy (lib/auth.js): required for admin, editor and viewer; recommended
// for field agents, who may choose "Skip for now" at first sign-in.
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

const router = express.Router();
const STAFF_ROLES = Object.keys(ROLE_LABELS);
const AUTH_STYLESHEETS = ['/css/tokens.css', '/css/components.css', '/css/fonts.css', '/css/admin-auth.css'];
const ADMIN_STYLESHEETS = ['/css/tokens.css', '/css/components.css', '/css/fonts.css', '/css/admin.css'];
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

function safeNext(value) {
  if (typeof value === 'string' && (value === '/admin' || value.startsWith('/admin/'))
    && !value.startsWith('//') && !/[\r\n]/.test(value)) return value;
  return '/admin';
}

function renderLogin(req, res, { error = '', status = 200, next = '/admin' } = {}) {
  res.set('Cache-Control', 'no-store');
  res.status(status).render('admin/login', {
    title: 'Staff sign in',
    csrfToken: csrfToken(req),
    next: safeNext(next),
    error,
    stylesheets: AUTH_STYLESHEETS,
  });
}

function sessionRegenerate(req) {
  return new Promise((resolve, reject) => {
    req.session.regenerate((error) => (error ? reject(error) : resolve()));
  });
}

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

async function completeLogin(req, res, user) {
  const next = safeNext(req.session.pendingNext);
  await sessionRegenerate(req);
  req.session.user = {
    id: user.user_id,
    user_id: user.user_id,
    email: user.email,
    full_name: user.full_name,
    role: user.role,
    mfaPassed: true,
  };
  req.session.csrfToken = csrfToken(req);
  res.redirect(user.role === 'field' ? '/admin/content' : next);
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
  return `otpauth://totp/${label}?${params.toString()}`;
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
    { label: 'Read site content and version history', roles: ['admin', 'editor', 'viewer', 'field'] },
    { label: 'Save and restore site content drafts', roles: ['admin', 'editor', 'field'] },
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
  if (req.session?.user?.mfaPassed) {
    return res.redirect(req.session.user.role === 'field' ? '/admin/content' : '/admin');
  }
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
    if (!account || locked || !passwordMatches || !account.is_active || !STAFF_ROLES.includes(account.role)) {
      return renderLogin(req, res, { error: 'Email or password is incorrect.', status: 401, next });
    }
    if (account.mfa_enabled && !account.mfa_secret_enc) {
      return renderLogin(req, res, { error: 'MFA is not configured correctly. Contact an administrator.', status: 503, next });
    }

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
    return await completeLogin(req, res, account);
  } catch {
    renderLogin(req, res, { error: 'Staff sign-in is unavailable until the database is ready.', status: 503 });
  }
});

router.post('/logout', requireCsrf, (req, res) => {
  req.session.destroy(() => res.redirect('/'));
});

// Routes below require an authenticated session and then check each role's
// permission. Field sessions are limited to site-content permissions.
router.use(requireLogin());

router.get('/', requirePermission('dashboard:view'), async (req, res) => {
  const user = req.session.user;
  let metrics = null;
  if (!user.localPreview) {
    try {
      const result = await query(
        `SELECT
           (SELECT count(*)::int FROM field_entry WHERE review_status = 'pending') AS pending_entries,
           (SELECT count(*)::int FROM sync_conflict WHERE resolved_at IS NULL) AS open_conflicts,
           (SELECT count(DISTINCT member.user_id)::int
            FROM app_user member
            JOIN field_session session ON session.user_id = member.user_id
            JOIN sync_log sync ON sync.session_id = session.session_id
            WHERE member.role = 'field' AND member.is_active
              AND sync.finished_at >= now() - interval '168 hours'
              AND sync.finished_at <= now()) AS recently_synced_staff`
      );
      metrics = result.rows[0];
    } catch (error) {
      console.error('Could not load admin dashboard metrics:', error.code || error.name);
    }
  }

  res.set('Cache-Control', 'no-store').render('admin/dashboard', {
    title: 'Staff dashboard',
    user,
    roleLabel: user.localPreview ? 'Local preview' : (ROLE_LABELS[user.role] || 'Staff'),
    canManageStaff: !user.localPreview && hasPermission(user.role, 'staff:manage'),
    canReadAudit: !user.localPreview && hasPermission(user.role, 'audit:read'),
    metrics,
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
    const errors = {
      duplicate: 'An account with that email already exists.',
      invalid: 'Check the email, role, and password, then try again.',
      lastAdmin: 'The last active admin account cannot be demoted or disabled.',
      self: 'You cannot change or disable your own account here.',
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
              actor.email AS actor_email, subject.email AS subject_email
       FROM audit_log log
       LEFT JOIN app_user actor ON actor.user_id = log.user_id
       LEFT JOIN app_user subject ON subject.user_id = CASE
         WHEN log.table_name = 'app_user' AND log.record_id ~ '^[0-9]+$' THEN log.record_id::integer
       END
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

module.exports = router;
