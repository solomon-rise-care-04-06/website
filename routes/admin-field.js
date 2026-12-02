// /admin/review (Phase 3) and, in Phase 4, /admin/conflicts. Owner: Michael.
// Heidi links these into her admin navigation (plan §5, #15); this file never
// touches her routes/admin.js.
//
// Mounted in app.js BEFORE routes/admin.js, at the same /admin prefix, so
// these paths are answered here and everything else falls through to Heidi.
//
// Access (plan §5):
//   * Heidi's requireLogin (middleware/requireLogin.js) gates every page:
//     not signed in or mfaPassed !== true -> redirect to /admin/login;
//     a role not listed -> 403.
//   * GET: admin, editor, viewer (viewer sees everything, read only).
//   * POST: admin, editor. A viewer gets 403 from the server even if they
//     craft the request by hand; the buttons are also hidden for them.
//   * POST also needs a same-origin Origin header (lib/same-origin.js).
const express = require('express');
const requireLogin = require('../middleware/requireLogin');
const { hasPermission, ROLE_LABELS } = require('../middleware/permissions');
const { csrfToken, requireCsrf } = require('../middleware/csrf');
const { requireSameOrigin } = require('../lib/same-origin');
const review = require('../lib/review');
const conflicts = require('../lib/conflicts');
const { createStorage } = require('../lib/storage');

const router = express.Router();

const READ_ROLES = ['admin', 'editor', 'viewer'];
const WRITE_ROLES = ['admin', 'editor'];
const canRead = requireLogin(...READ_ROLES);
const canWrite = requireLogin(...WRITE_ROLES);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Only these two page trees. The rest of /admin and the public site keep
// helmet's site-wide policy untouched.
const PAGES = ['/review', '/conflicts'];

// These pages hold people's names, consents and GPS: never cache them in the
// browser or a proxy. With S3 photos, the pages show presigned S3 URLs, so
// the bucket's origin is added to img-src HERE ONLY (the site-wide CSP from
// helmet in app.js only allows 'self').
router.use(PAGES, (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  // helmet's default Referrer-Policy is no-referrer, and under that policy a
  // browser sends `Origin: null` (and no Referer) on a form POST, so the
  // same-origin check (lib/same-origin.js) refused every real submission.
  // same-origin still sends nothing to other sites, but sends our own origin
  // on our own forms. (Found by test/e2e/conflicts.spec.js: the vitest tests
  // set the Origin header by hand, so they couldn't see it.)
  res.set('Referrer-Policy', 'same-origin');
  if (process.env.STORAGE_DRIVER === 's3' && process.env.S3_BUCKET) {
    const s3 = `https://${process.env.S3_BUCKET}.s3.${process.env.AWS_REGION || 'us-west-2'}.amazonaws.com`;
    const csp = res.get('Content-Security-Policy');
    if (csp) res.set('Content-Security-Policy', csp.replace(/img-src ([^;]*)/, `img-src $1 ${s3}`));
  }
  next();
});

// ---------------------------------------------------------------------------
// View helpers
// ---------------------------------------------------------------------------
const ENTRY_TYPES = { visit: 'Visit', people_served: 'People served', business_metrics: 'Business numbers', story: 'Story' };
// Times are shown in Honiara time: that's when the agent actually did the
// work, and "recorded at 7 pm" means something only in the field's clock.
const timeFmt = new Intl.DateTimeFormat('en-AU', {
  timeZone: 'Pacific/Guadalcanal', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit',
});
const fmtTime = (t) => (t ? `${timeFmt.format(new Date(t))}` : '—');
const fmtNum = (n) => (n == null ? '—' : Number(n).toLocaleString('en-AU', { maximumFractionDigits: 2 }));

function adminNavigation(user) {
  return {
    canManageStaff: !user.localPreview && hasPermission(user.role, 'staff:manage'),
    canReadAudit: !user.localPreview && hasPermission(user.role, 'audit:read'),
  };
}

router.use(PAGES, (req, res, next) => {
  const user = req.session && req.session.user;
  res.locals.entryTypes = ENTRY_TYPES;
  res.locals.fmtTime = fmtTime;
  res.locals.fmtNum = fmtNum;
  res.locals.canWrite = Boolean(user && WRITE_ROLES.includes(user.role));
  // Heidi's CSRF token (middleware/csrf.js), the same one her own forms use:
  // a hidden _csrf field in every form here, checked by requireCsrf on every
  // POST. And the account area from her dashboard (email, role, Log out).
  if (req.session) res.locals.csrfToken = csrfToken(req);
  res.locals.account = user ? { email: user.email, roleLabel: ROLE_LABELS[user.role] || user.role || 'Staff' } : null;
  next();
});

// One-shot message carried across a redirect (Post/Redirect/Get), so a
// browser refresh after Approve doesn't re-send the form.
function takeFlash(req) {
  const f = req.session.reviewFlash || null;
  delete req.session.reviewFlash;
  return f;
}

// ---------------------------------------------------------------------------
// GET /admin/review?status=pending|approved|rejected&page=N
// ---------------------------------------------------------------------------
router.get('/review', canRead, async (req, res, next) => {
  try {
    const page = Number.parseInt(req.query.page, 10);
    const data = await review.listEntries({ status: String(req.query.status || 'pending'), page });
    res.render('admin/review-list', {
      title: 'Review field entries', ...data, ...adminNavigation(req.session.user), flash: takeFlash(req),
    });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// GET /admin/review/:entryId
// ---------------------------------------------------------------------------
async function renderDetail(req, res, entryId, { status = 200, message = null, errors = {}, values = null } = {}) {
  const detail = await review.getEntryDetail(entryId);
  if (!detail) return res.status(404).render('public/404', { title: 'Page not found' });

  // Signed, expiring photo URLs (local HMAC link or S3 presigned GET).
  // Photos still uploading from the phone have no file yet.
  const storage = createStorage();
  for (const p of detail.photos) {
    p.url = p.upload_status === 'uploaded' ? await storage.getPhotoUrl(p.photo_id, 'web') : null;
  }

  const { entry, metrics } = detail;
  // The edit form shows what was submitted if it failed validation,
  // otherwise the saved values.
  const form = values || {
    version: entry.version,
    entry_date: entry.entry_date,
    people_served: entry.people_served ?? '',
    note: entry.note ?? '',
    ...Object.fromEntries(review.METRIC_FIELDS.map((k) => [k, metrics ? metrics[k] ?? '' : ''])),
  };
  form.version = entry.version;

  res.status(status).render('admin/review-detail', {
    title: `Review: ${entry.place}`,
    ...detail,
    ...adminNavigation(req.session.user),
    form,
    errors,
    message: message || takeFlash(req),
  });
}

router.get('/review/:entryId', canRead, async (req, res, next) => {
  try {
    if (!UUID_RE.test(req.params.entryId)) return res.status(404).render('public/404', { title: 'Page not found' });
    await renderDetail(req, res, req.params.entryId.toLowerCase());
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// POST actions. Order matters: login/role first (so a viewer or field user
// gets 403 and a non-MFA session is sent to log in), then the Origin check.
// ---------------------------------------------------------------------------
function entryParam(req, res, next) {
  if (!UUID_RE.test(req.params.entryId)) return res.status(404).render('public/404', { title: 'Page not found' });
  req.entryId = req.params.entryId.toLowerCase();
  next();
}
// Gates, in order: login + role, same-origin (lib/same-origin.js), then
// Heidi's CSRF token. Both checks stay: same-origin refuses a cross-site
// POST even if a token ever leaked, and the token covers browsers or
// proxies that strip Origin.
const post = (path, handler) => router.post(path, canWrite, requireSameOrigin, requireCsrf, entryParam, async (req, res, next) => {
  try {
    await handler(req, res);
  } catch (err) {
    next(err);
  }
});

const ALREADY = (s) => `Already ${s}. Nothing was changed.`;

post('/review/:entryId/approve', async (req, res) => {
  const out = await review.approveEntry({
    entryId: req.entryId,
    userId: req.session.user.id,
    featureInNewsletter: req.body.feature_in_newsletter === 'on',
    ip: req.ip,
  });
  if (out.result === 'not_found') return res.status(404).render('public/404', { title: 'Page not found' });
  if (out.result === 'already') {
    return renderDetail(req, res, req.entryId, { status: 409, message: { type: 'error', text: ALREADY(out.review_status) } });
  }
  if (out.result === 'conflict') {
    return renderDetail(req, res, req.entryId, {
      status: 409,
      message: { type: 'error', text: 'This entry has an open sync conflict. Resolve it in Conflicts before approving.' },
    });
  }
  req.session.reviewFlash = { type: 'success', text: 'Approved. It now counts on the public site.' };
  res.redirect(303, '/admin/review');
});

post('/review/:entryId/reject', async (req, res) => {
  const out = await review.rejectEntry({
    entryId: req.entryId, userId: req.session.user.id, note: req.body.review_note, ip: req.ip,
  });
  if (out.result === 'not_found') return res.status(404).render('public/404', { title: 'Page not found' });
  if (out.result === 'invalid') {
    return renderDetail(req, res, req.entryId, { status: 400, errors: { review_note: out.error } });
  }
  if (out.result === 'already') {
    return renderDetail(req, res, req.entryId, { status: 409, message: { type: 'error', text: ALREADY(out.review_status) } });
  }
  req.session.reviewFlash = { type: 'success', text: 'Sent back to the field agent with your note.' };
  res.redirect(303, '/admin/review');
});

post('/review/:entryId/edit', async (req, res) => {
  const out = await review.editEntry({ entryId: req.entryId, userId: req.session.user.id, form: req.body, ip: req.ip });
  if (out.result === 'not_found') return res.status(404).render('public/404', { title: 'Page not found' });
  if (out.result === 'invalid') {
    return renderDetail(req, res, req.entryId, {
      status: 400, errors: out.errors, values: req.body,
      message: { type: 'error', text: 'Some values need fixing. Nothing was saved.' },
    });
  }
  if (out.result === 'stale') {
    // Re-render with the CURRENT copy (the reload), not the reviewer's
    // values, so they see what changed before trying again.
    return renderDetail(req, res, req.entryId, {
      status: 409,
      message: { type: 'error', text: 'This entry changed since you opened it. The page now shows the latest version; make your change again.' },
    });
  }
  if (out.result === 'not_pending') {
    return renderDetail(req, res, req.entryId, {
      status: 409, message: { type: 'error', text: `Only pending entries can be edited. This one is ${out.review_status}.` },
    });
  }
  req.session.reviewFlash = { type: 'success', text: `Saved. The entry is now version ${out.version}.` };
  res.redirect(303, `/admin/review/${req.entryId}`);
});

// ===========================================================================
// /admin/conflicts (Phase 4)
// ===========================================================================
const CONFLICT_ID_RE = /^[1-9][0-9]{0,9}$/;
const notFound = (res) => res.status(404).render('public/404', { title: 'Page not found' });

router.get('/conflicts', canRead, async (req, res, next) => {
  try {
    const data = await conflicts.listConflicts();
    res.render('admin/conflicts-list', {
      title: 'Sync conflicts', navCurrent: 'conflicts', ...data, ...adminNavigation(req.session.user), flash: takeFlash(req),
    });
  } catch (err) {
    next(err);
  }
});

async function renderConflict(req, res, conflictId, { status = 200, message = null } = {}) {
  const detail = await conflicts.getConflictDetail(conflictId);
  if (!detail) return notFound(res);
  res.status(status).render('admin/conflict-detail', {
    title: `Conflict ${conflictId}`, navCurrent: 'conflicts', ...detail, ...adminNavigation(req.session.user),
    message: message || takeFlash(req),
  });
}

router.get('/conflicts/:conflictId', canRead, async (req, res, next) => {
  try {
    if (!CONFLICT_ID_RE.test(req.params.conflictId)) return notFound(res);
    await renderConflict(req, res, Number(req.params.conflictId));
  } catch (err) {
    next(err);
  }
});

// Same gate order as the review POSTs: login + role, same-origin, CSRF.
router.post('/conflicts/:conflictId/resolve', canWrite, requireSameOrigin, requireCsrf, async (req, res, next) => {
  try {
    if (!CONFLICT_ID_RE.test(req.params.conflictId)) return notFound(res);
    const conflictId = Number(req.params.conflictId);
    const out = await conflicts.resolveConflict({ conflictId, userId: req.session.user.id, form: req.body || {}, ip: req.ip });
    if (out.result === 'not_found') return notFound(res);
    if (out.result === 'already') {
      return renderConflict(req, res, conflictId, { status: 409, message: { type: 'error', text: 'Already resolved. Nothing was changed.' } });
    }
    if (out.result === 'stale') {
      return renderConflict(req, res, conflictId, {
        status: 409,
        message: { type: 'error', text: 'One of these entries changed since you opened this page. The page now shows the latest copies; choose again.' },
      });
    }
    if (out.result === 'invalid') {
      return renderConflict(req, res, conflictId, { status: 400, message: { type: 'error', text: out.error } });
    }
    const words = { kept_server: 'kept the left copy', kept_incoming: 'kept the right copy', merged: 'merged the two copies' };
    req.session.reviewFlash = {
      type: 'success',
      text: `Conflict resolved: ${words[out.resolution]}. The entry is back in the review queue as version ${out.version}.`,
    };
    res.redirect(303, '/admin/conflicts');
  } catch (err) {
    next(err);
  }
});

module.exports = router;
