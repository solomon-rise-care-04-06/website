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
const { hasPermission, requirePermission, ROLE_LABELS } = require('../middleware/permissions');
const { csrfToken, requireCsrf } = require('../middleware/csrf');
const { requireSameOrigin } = require('../lib/same-origin');
const { z } = require('zod');
const review = require('../lib/review');
const { parseFilters, toQuery } = require('../lib/list-filters');
const conflicts = require('../lib/conflicts');
const staffActions = require('../lib/staff-actions');
const { createStorage } = require('../lib/storage');

const router = express.Router();

const READ_ROLES = ['admin', 'editor', 'viewer'];
const WRITE_ROLES = ['admin', 'editor'];
const canRead = requireLogin(...READ_ROLES);
const canWrite = requireLogin(...WRITE_ROLES);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Only these two page trees. The rest of /admin and the public site keep
// helmet's site-wide policy untouched.
const PAGES = ['/review', '/conflicts', '/field-devices', '/playbook'];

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

// Every /admin page (Heidi's too): whether the shared navigation
// (views/admin/navigation.ejs) shows our Field phones, Playbook and
// Newsletter links. Same rules as the routes: Field phones for
// admin/editor, Playbook with playbook:edit, Newsletter for every staff role. Only sets template variables; never blocks anything.
router.use((req, res, next) => {
  const user = req.session && req.session.user;
  res.locals.navFieldDevices = Boolean(user && WRITE_ROLES.includes(user.role));
  res.locals.navPlaybook = Boolean(user && hasPermission(user.role, 'playbook:edit'));
  res.locals.navNewsletter = Boolean(user && READ_ROLES.includes(user.role));
  next();
});

// /admin/newsletters (donor updates, routes/admin-newsletter.js). Mounted
// here so app.js stays as it is; it sets its own headers and checks.
router.use(require('./admin-newsletter'));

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
//   plus search and filters (lib/list-filters.js, review.LIST_FILTERS):
//   q, project, pillar, type, from, to
// ---------------------------------------------------------------------------
router.get('/review', canRead, async (req, res, next) => {
  try {
    const page = Number.parseInt(req.query.page, 10);
    const filters = parseFilters(review.LIST_FILTERS, req.query);
    const [data, options] = await Promise.all([
      review.listEntries({ status: String(req.query.status || 'pending'), page, filters: filters.values }),
      review.listFilterOptions(),
    ]);
    res.render('admin/review-list', {
      title: 'Review field entries', ...data, ...adminNavigation(req.session.user), flash: takeFlash(req),
      filters, options, toQuery,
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
  // A removed (withdrawn) photo gets no link at all: its files are deleted.
  const storage = createStorage();
  for (const p of detail.photos) {
    p.url = p.upload_status === 'uploaded' && !p.is_withdrawn ? await storage.getPhotoUrl(p.photo_id, 'web') : null;
  }
  detail.people = await staffActions.entryConsents(entryId);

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

// "Use suggestion" is a plain GET form (?use_<field>=A|B, ?use_keep=A|B for a
// pair): it only pre-checks radios on this page. Nothing is saved until
// staff press Resolve. Anything that isn't a differing field is ignored.
function prefillFrom(q, detail) {
  if (detail.conflict.resolved_at) return null;
  const side = (v) => (v === 'A' ? 'left' : v === 'B' ? 'right' : null);
  const picks = {};
  for (const r of detail.rows) {
    const s = r.state === 'differs' ? side(q[`use_${r.key}`]) : null;
    if (s) picks[r.key] = s;
  }
  const keep = detail.conflict.conflict_type === 'same_business_month' ? side(q.use_keep) : null;
  return Object.keys(picks).length || keep ? { picks, keep } : null;
}

async function renderConflict(req, res, conflictId, { status = 200, message = null, suggestion = null, detail = null } = {}) {
  const d = detail || await conflicts.getConflictDetail(conflictId);
  if (!d) return notFound(res);
  res.status(status).render('admin/conflict-detail', {
    title: `Conflict ${conflictId}`, navCurrent: 'conflicts', ...d, ...adminNavigation(req.session.user),
    message: message || takeFlash(req), suggestion, prefill: prefillFrom(req.query || {}, d),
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

// One AI call (lib/conflicts.js suggestMerge, 10 s cap). The answer is shown
// on this response only: it isn't stored, and it never resolves anything.
// Same gates as Resolve: admin/editor, same-origin, Heidi's CSRF token.
router.post('/conflicts/:conflictId/suggest', canWrite, requireSameOrigin, requireCsrf, async (req, res, next) => {
  try {
    if (!CONFLICT_ID_RE.test(req.params.conflictId)) return notFound(res);
    const conflictId = Number(req.params.conflictId);
    const out = await conflicts.suggestMerge({ conflictId });
    if (!out) return notFound(res);
    if (out.status === 'resolved') {
      return renderConflict(req, res, conflictId, { status: 409, detail: out.detail, message: { type: 'error', text: 'Already resolved. There’s nothing to suggest.' } });
    }
    const { detail, ...suggestion } = out;
    await renderConflict(req, res, conflictId, { detail, suggestion });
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
    const words = { kept_server: 'kept A', kept_incoming: 'kept B', merged: 'merged A and B' };
    req.session.reviewFlash = {
      type: 'success',
      text: `Conflict resolved: ${words[out.resolution]}. The entry is back in the review queue as version ${out.version}.`,
    };
    res.redirect(303, '/admin/conflicts');
  } catch (err) {
    next(err);
  }
});

// ===========================================================================
// Phase 6b staff actions. Each POST: login + role, same-origin, Heidi's CSRF
// token, then the action (lib/staff-actions.js), which writes audit_log in
// the same transaction.
// ===========================================================================
const guardPost = [requireSameOrigin, requireCsrf];
const wrap = (fn) => async (req, res, next) => { try { await fn(req, res, next); } catch (err) { next(err); } };
const filesWarning = (n) => (n ? ` But ${n === 1 ? 'its files' : `the files of ${n} photos`} couldn’t be deleted from storage yet; tell the technical contact (runbook: "Withdrawn photo files still in storage").` : '');

// ---------------------------------------------------------------------------
// Withdraw consent / remove photo: a confirmation page first (GET), then
// the POST. No JavaScript confirm(): the page works with the strict CSP, a
// keyboard and a screen reader, and shows exactly what will happen.
// ---------------------------------------------------------------------------
router.get('/review/:entryId/consents/:consentId/withdraw', canWrite, entryParam, wrap(async (req, res) => {
  if (!UUID_RE.test(req.params.consentId)) return notFound(res);
  const consent = await staffActions.getEntryConsent(req.entryId, req.params.consentId.toLowerCase());
  if (!consent) return notFound(res);
  res.render('admin/field/confirm', {
    title: 'Withdraw consent', kind: 'consent', entryId: req.entryId, consent, photo: null, ...adminNavigation(req.session.user),
  });
}));

post('/review/:entryId/consents/:consentId/withdraw', async (req, res) => {
  if (!UUID_RE.test(req.params.consentId)) return notFound(res);
  const reason = typeof req.body.reason === 'string' ? req.body.reason.trim().slice(0, 200) : '';
  const out = await staffActions.withdrawConsent({
    entryId: req.entryId, consentId: req.params.consentId.toLowerCase(), reason, userId: req.session.user.id, ip: req.ip,
  });
  if (out.result === 'not_found') return notFound(res);
  if (out.result === 'already') {
    req.session.reviewFlash = { type: 'info', text: `${out.personName}’s consent was already withdrawn. Nothing was changed.` };
  } else {
    const failed = out.filesNotDeleted.length;
    req.session.reviewFlash = {
      type: failed ? 'error' : 'success',
      text: `Consent withdrawn for ${out.personName}. ${out.photoIds.length} photo${out.photoIds.length === 1 ? '' : 's'} removed`
        + `${out.storyCount ? ` and ${out.storyCount} stor${out.storyCount === 1 ? 'y' : 'ies'} withdrawn` : ''}; none of it can appear publicly.${filesWarning(failed)}`,
    };
  }
  res.redirect(303, `/admin/review/${req.entryId}`);
});

router.get('/review/:entryId/photos/:photoId/remove', canWrite, entryParam, wrap(async (req, res) => {
  if (!UUID_RE.test(req.params.photoId)) return notFound(res);
  const photo = await staffActions.getEntryPhoto(req.entryId, req.params.photoId.toLowerCase());
  if (!photo) return notFound(res);
  const url = photo.is_withdrawn ? null : await createStorage().getPhotoUrl(photo.photo_id, 'thumb');
  res.render('admin/field/confirm', {
    title: 'Remove photo', kind: 'photo', entryId: req.entryId, consent: null, photo: { ...photo, url }, ...adminNavigation(req.session.user),
  });
}));

post('/review/:entryId/photos/:photoId/remove', async (req, res) => {
  if (!UUID_RE.test(req.params.photoId)) return notFound(res);
  const out = await staffActions.removePhoto({
    entryId: req.entryId, photoId: req.params.photoId.toLowerCase(), userId: req.session.user.id, ip: req.ip,
  });
  if (out.result === 'not_found') return notFound(res);
  req.session.reviewFlash = out.result === 'already'
    ? { type: 'info', text: 'That photo was already removed. Nothing was changed.' }
    : { type: out.filesNotDeleted.length ? 'error' : 'success', text: `Photo removed. It can’t appear publicly.${filesWarning(out.filesNotDeleted.length)}` };
  res.redirect(303, `/admin/review/${req.entryId}`);
});

// ---------------------------------------------------------------------------
// GET /admin/field-devices: phones that can still sync. Admin and editor.
// ---------------------------------------------------------------------------
router.get('/field-devices', canWrite, wrap(async (req, res) => {
  res.render('admin/field/devices', {
    title: 'Field phones', navCurrent: 'field-devices', devices: await staffActions.listFieldDevices(),
    flash: takeFlash(req), ...adminNavigation(req.session.user),
  });
}));

router.post('/field-devices/:sessionId/sign-out', canWrite, ...guardPost, wrap(async (req, res) => {
  if (!UUID_RE.test(req.params.sessionId)) return notFound(res);
  const out = await staffActions.signOutDevice({ sessionId: req.params.sessionId.toLowerCase(), userId: req.session.user.id, ip: req.ip });
  req.session.reviewFlash = out.result === 'ok'
    ? { type: 'success', text: `Signed out ${out.agentName}’s phone${out.deviceLabel ? ` (${out.deviceLabel})` : ''}. Its next sync goes to the sign-in screen.` }
    : { type: 'info', text: 'That phone was already signed out. Nothing was changed.' };
  res.redirect(303, '/admin/field-devices');
}));

// ---------------------------------------------------------------------------
// GET /admin/playbook: cards' Pijin text, drafts first. playbook:edit.
// ---------------------------------------------------------------------------
const canEditPlaybook = [requireLogin(...READ_ROLES), requirePermission('playbook:edit')];

// ?q=&status=&topic= (zod). A bad value is dropped, never guessed at;
// status defaults to waiting. Carried as a query string on every link.
const PLAYBOOK_FILTER = {
  q: z.string().trim().max(100),
  status: z.enum(['waiting', 'approved', 'all']),
  topic: z.string().regex(/^[a-z][a-z0-9_]{0,19}$/),
};
function playbookFilters(query) {
  const f = { status: 'waiting' };
  for (const [key, schema] of Object.entries(PLAYBOOK_FILTER)) {
    const out = typeof query[key] === 'string' ? schema.safeParse(query[key]) : null;
    if (out?.success && out.data !== '') f[key] = out.data;
  }
  const qs = new URLSearchParams(Object.entries(f)).toString();
  return { f, qs };
}
// Any "[...]" left in the card text, e.g. "[add one from a real SRCA visit]".
const PLACEHOLDER_RE = /\[[^\]\n]{1,200}\]/;

router.get('/playbook', ...canEditPlaybook, wrap(async (req, res) => {
  const { f, qs } = playbookFilters(req.query);
  const list = await staffActions.listPisCardsFiltered(f);
  res.render('admin/field/playbook', {
    title: 'Playbook: Pijin text', navCurrent: 'playbook', ...list, filters: f, qs,
    flash: takeFlash(req), ...adminNavigation(req.session.user),
  });
}));

router.get('/playbook/:cardId', ...canEditPlaybook, wrap(async (req, res) => {
  const cardId = Number(req.params.cardId);
  if (!Number.isInteger(cardId) || cardId < 1) return notFound(res);
  const card = await staffActions.getPisCard(cardId);
  if (!card) return notFound(res);
  const { qs } = playbookFilters(req.query);
  const texts = [card.en, card.pis].filter(Boolean)
    .flatMap((t) => [t.title, t.problem_signs, t.what_to_say, t.exercise]);
  res.render('admin/field/playbook-card', {
    title: `Playbook: ${card.card_code}`, navCurrent: 'playbook', card, qs,
    hasPlaceholder: texts.some((t) => PLACEHOLDER_RE.test(t || '')),
    flash: takeFlash(req), ...adminNavigation(req.session.user),
  });
}));

// Approval itself is unchanged (staffActions.approvePisCard). Afterwards:
// the next waiting card that matches the same filters, or the list.
router.post('/playbook/:cardId/approve-pis', ...canEditPlaybook, ...guardPost, wrap(async (req, res) => {
  const cardId = Number(req.params.cardId);
  if (!Number.isInteger(cardId) || cardId < 1) return notFound(res);
  const out = await staffActions.approvePisCard({ cardId, userId: req.session.user.id, ip: req.ip });
  if (out.result === 'not_found') return notFound(res);
  req.session.reviewFlash = out.result === 'ok'
    ? { type: 'success', text: `Approved the Pijin text of ${out.cardCode}. Phones show it without the DRAFT label after their next sync.` }
    : { type: 'info', text: `${out.cardCode} was already approved. Nothing was changed.` };
  const { f, qs } = playbookFilters(req.query);
  const { cards } = await staffActions.listPisCardsFiltered({ ...f, status: 'waiting' });
  const next = cards.find((c) => c.card_id !== cardId);
  res.redirect(303, next ? `/admin/playbook/${next.card_id}?${qs}` : `/admin/playbook?${qs}`);
}));

module.exports = router;
