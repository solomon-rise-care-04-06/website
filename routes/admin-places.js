// /admin/places: add and edit SRCA's projects and businesses (lib/places.js).
//
//   GET  /admin/places                         list (everyone who reads field work)
//   GET  /admin/places/new?kind=project|business   the add form
//   POST /admin/places/new?kind=project|business   create
//   GET  /admin/places/:kind/:id               one place (form for editors, facts for viewers)
//   POST /admin/places/:kind/:id               edit
//   POST /admin/places/:kind/:id/archive       status -> closed (no delete)
//
// Access (middleware/permissions.js), reusing the field permissions because
// these rows are what field entries are about:
//   field:read    viewer, editor, admin   read
//   field:review  editor, admin           create, edit, archive
// Not content:edit: field agents hold that one (for their own text), and
// they must not change the place list. Every POST: role, then same-origin,
// then the CSRF token. Each create, edit and archive writes an audit_log row.
const express = require('express');
const requireLogin = require('../middleware/requireLogin');
const { hasPermission, requirePermission, ROLE_LABELS } = require('../middleware/permissions');
const { csrfToken, requireCsrf } = require('../middleware/csrf');
const { requireSameOrigin } = require('../lib/same-origin');
const { saveSession } = require('../lib/session-save');
const places = require('../lib/places');

const router = express.Router();
const canRead = [requireLogin('admin', 'editor', 'viewer'), requirePermission('field:read')];
const canEdit = [requireLogin('admin', 'editor'), requirePermission('field:review')];
const guardPost = [requireSameOrigin, requireCsrf];

const validId = (v) => /^[1-9]\d{0,9}$/.test(v) && Number(v) <= 2147483647;
const notFound = (res) => res.status(404).render('public/404', { title: 'Not found' });
const dateOnly = new Intl.DateTimeFormat('en-AU', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });
const showDate = (d) => (d ? dateOnly.format(new Date(`${places.dayOf(d)}T00:00:00Z`)) : '');
const sbd = (n) => (n == null ? '' : `SBD ${Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 })}`);

function privatePage(req, res, next) {
  const user = req.session.user;
  Object.assign(res.locals, {
    navCurrent: 'places',
    canManageStaff: !user.localPreview && hasPermission(user.role, 'staff:manage'),
    canReadAudit: !user.localPreview && hasPermission(user.role, 'audit:read'),
    canEditPlaces: hasPermission(user.role, 'field:review'),
    canPublishContent: hasPermission(user.role, 'content:publish'),
    csrfToken: csrfToken(req),
    account: { email: user.email, roleLabel: ROLE_LABELS[user.role] || user.role || 'Staff' },
    STATUS_LABELS: places.STATUS_LABELS, KINDS: places.KINDS, BOUNDS: places.BOUNDS, showDate, sbd,
  });
  res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'same-origin' });
  next();
}
const takeFlash = (req) => { const f = req.session.placesFlash || null; delete req.session.placesFlash; return f; };
const kindLabel = (kind) => places.KINDS[kind].label;

// What a form shows for a stored row.
function formValues(place) {
  const v = {};
  for (const [k, val] of Object.entries(place)) v[k] = val instanceof Date ? places.dayOf(val) : val;
  v.self_sustain_target_sbd = place.self_sustain_target_sbd == null ? '' : String(Number(place.self_sustain_target_sbd));
  v.latitude = place.latitude == null ? '' : String(Number(place.latitude));
  v.longitude = place.longitude == null ? '' : String(Number(place.longitude));
  return v;
}

router.get('/places', ...canRead, privatePage, async (req, res, next) => {
  try {
    const { projects, businesses } = await places.listPlaces();
    const message = takeFlash(req);
    await saveSession(req);
    res.render('admin/places-list', { title: 'Projects & businesses', projects, businesses, message });
  } catch (error) { next(error); }
});

async function renderNew(req, res, kind, { status = 200, values = null, errors = {} } = {}) {
  const options = await places.formOptions();
  res.status(status).render('admin/place-edit', {
    title: `Add a ${kindLabel(kind)}`, kind, place: null, options, errors,
    values: values || { status: kind === 'project' ? 'active' : 'startup', is_public: 'on' },
    message: Object.keys(errors).length ? { type: 'error', text: 'Check the fields marked below.' } : null,
  });
}

router.get('/places/new', ...canEdit, privatePage, async (req, res, next) => {
  try {
    const kind = String(req.query.kind || '');
    if (!places.isKind(kind)) return notFound(res);
    await renderNew(req, res, kind);
  } catch (error) { next(error); }
});

router.post('/places/new', ...canEdit, ...guardPost, privatePage, async (req, res, next) => {
  try {
    const kind = String(req.query.kind || '');
    if (!places.isKind(kind)) return notFound(res);
    const out = await places.createPlace({
      kind, raw: req.body, userId: req.session.user.id, ip: req.ip,
      canPublishText: hasPermission(req.session.user.role, 'content:publish'),
    });
    if (!out.ok) return renderNew(req, res, kind, { status: 400, values: req.body, errors: out.errors || {} });
    req.session.placesFlash = { type: 'success', text: `${kind === 'project' ? 'Project' : 'Business'} added. Phones get it at their next sync.` };
    await saveSession(req);
    res.redirect(303, `/admin/places/${kind}/${out.id}`);
  } catch (error) { next(error); }
});

async function renderPlace(req, res, kind, id, { status = 200, values = null, errors = {} } = {}) {
  const place = await places.getPlace(kind, id);
  if (!place) return notFound(res);
  const options = await places.formOptions({ currentProjectId: place.project_id || null });
  const message = Object.keys(errors).length ? { type: 'error', text: 'Check the fields marked below. Nothing was saved.' } : takeFlash(req);
  await saveSession(req);
  res.status(status).render('admin/place-edit', {
    title: place.name, kind, place, options, errors, message,
    values: values || { ...formValues(place), is_public: place.is_public ? 'on' : '' },
  });
}

const placeParams = (req) => {
  const { kind, id } = req.params;
  return places.isKind(kind) && validId(id) ? { kind, id: Number(id) } : null;
};

router.get('/places/:kind/:id', ...canRead, privatePage, async (req, res, next) => {
  try {
    const p = placeParams(req);
    if (!p) return notFound(res);
    await renderPlace(req, res, p.kind, p.id);
  } catch (error) { next(error); }
});

router.post('/places/:kind/:id', ...canEdit, ...guardPost, privatePage, async (req, res, next) => {
  try {
    const p = placeParams(req);
    if (!p) return notFound(res);
    const out = await places.updatePlace({ ...p, raw: req.body, userId: req.session.user.id, ip: req.ip });
    if (out.notFound) return notFound(res);
    if (!out.ok) return renderPlace(req, res, p.kind, p.id, { status: 400, values: req.body, errors: out.errors || {} });
    req.session.placesFlash = out.unchanged
      ? { type: 'info', text: 'Nothing had changed, so nothing was saved.' }
      : { type: 'success', text: 'Saved. Phones get the change at their next sync.' };
    await saveSession(req);
    res.redirect(303, `/admin/places/${p.kind}/${p.id}`);
  } catch (error) { next(error); }
});

router.post('/places/:kind/:id/archive', ...canEdit, ...guardPost, privatePage, async (req, res, next) => {
  try {
    const p = placeParams(req);
    if (!p) return notFound(res);
    const out = await places.archivePlace({ ...p, userId: req.session.user.id, ip: req.ip });
    if (out.notFound) return notFound(res);
    req.session.placesFlash = out.unchanged
      ? { type: 'info', text: 'Already archived.' }
      : { type: 'success', text: 'Archived (status Closed). It leaves the phones’ pick list at their next sync; old entries and reports keep it.' };
    await saveSession(req);
    res.redirect(303, `/admin/places/${p.kind}/${p.id}`);
  } catch (error) { next(error); }
});

module.exports = router;
