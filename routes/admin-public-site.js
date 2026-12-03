// /admin/site/team, /admin/site/partners, /admin/site/documents: what the
// public About, Contact and Accountability pages list. Owner: Michael.
// Rules and storage: lib/public-site.js; files: lib/site-uploads.js.
//
// Access (middleware/permissions.js); roles are named as well, so the field
// role stays out even if it's ever given content permissions:
//   read    viewer, editor, admin   (content:read)
//   change  editor, admin           (content:publish: changes go live, so
//                                    only people who may publish may make them)
//   field   nothing
// Every POST: role, then same-origin, then the form body (capped at 12 MB
// before it's read), then Heidi's CSRF token. Every change is audited.
//
// They publish directly (with "Show on the public site" as the gate, new
// items start hidden) rather than through lib/versions.js drafts; see the
// header of lib/public-site.js for why.
const express = require('express');
const requireLogin = require('../middleware/requireLogin');
const { hasPermission, requirePermission, ROLE_LABELS } = require('../middleware/permissions');
const { csrfToken, requireCsrf } = require('../middleware/csrf');
const { requireSameOrigin } = require('../lib/same-origin');
const { createStorage } = require('../lib/storage');
const site = require('../lib/public-site');
const uploads = require('../lib/site-uploads');
const { saveSession } = require('../lib/session-save');

const router = express.Router();
const canRead = [requireLogin('admin', 'editor', 'viewer'), requirePermission('content:read')];
const canEdit = [requireLogin('admin', 'editor'), requirePermission('content:publish')];

let storage;
const store = () => (storage ??= createStorage());

// The multipart body: capped, then split into fields and one file. A body
// over the cap is answered 413 without being read in full.
const rawForm = express.raw({ type: 'multipart/form-data', limit: uploads.MAX_FORM_BYTES });
function readUpload(req, res, next) {
  rawForm(req, res, (error) => {
    if (error) {
      if (error.type === 'entity.too.large') return res.status(413).send('That file is too big. Photos and logos: up to 12 MB before resizing. Documents: up to 10 MB.');
      return next(error);
    }
    try {
      const { fields, files } = uploads.readForm(req.body, req.get('content-type'));
      req.body = fields;
      req.uploads = files;
      return next();
    } catch (e) {
      if (e.code === 'BAD_UPLOAD') return res.status(400).send(e.message);
      return next(e);
    }
  });
}
const guardUpload = [requireSameOrigin, readUpload, requireCsrf];
const guardPost = [requireSameOrigin, express.urlencoded({ extended: false, limit: '4kb' }), requireCsrf];

const notFound = (res) => res.status(404).render('public/404', { title: 'Not found' });
const when = new Intl.DateTimeFormat('en-AU', { timeZone: 'Pacific/Guadalcanal', day: 'numeric', month: 'short', year: 'numeric' });
const showWhen = (d) => (d ? when.format(new Date(d)) : '');

function privatePage(req, res, next) {
  const user = req.session.user;
  Object.assign(res.locals, {
    navCurrent: 'content',
    canManageStaff: !user.localPreview && hasPermission(user.role, 'staff:manage'),
    canReadAudit: !user.localPreview && hasPermission(user.role, 'audit:read'),
    canEditSite: ['admin', 'editor'].includes(user.role) && hasPermission(user.role, 'content:publish'),
    csrfToken: csrfToken(req),
    account: { email: user.email, roleLabel: ROLE_LABELS[user.role] || user.role || 'Staff' },
    site, showWhen, mediaUrl: site.mediaUrl, sizeLabel: site.sizeLabel,
  });
  res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'same-origin' });
  next();
}
const takeFlash = (req) => { const f = req.session.siteFlash || null; delete req.session.siteFlash; return f; };
const kindParam = (req, res, next) => (site.isKind(req.params.kind) ? next() : notFound(res));

// ----- lists ---------------------------------------------------------------
router.get('/site/:kind', ...canRead, kindParam, privatePage, async (req, res, next) => {
  try {
    const rows = await site.list(req.params.kind);
    const message = takeFlash(req);
    await saveSession(req);
    res.render('admin/site-list', { title: site.KINDS[req.params.kind].title, kind: req.params.kind, rows, message });
  } catch (error) { next(error); }
});

// ----- add -----------------------------------------------------------------
const formPage = (res, { kind, item = null, values = {}, errors = {}, message = null, status = 200 }) =>
  res.status(status).render('admin/site-form', {
    title: item ? (item.full_name || item.name || item.title) : `Add a ${site.KINDS[kind].label}`,
    kind, item, values, errors, message,
  });

router.get('/site/:kind/new', ...canEdit, kindParam, privatePage, (req, res) => {
  const defaults = req.params.kind === 'documents' ? { doc_type: '' } : {};
  formPage(res, { kind: req.params.kind, values: defaults });
});

// Turns the uploaded file (if any) into what's stored, or an error message.
async function prepareFile(kind, req, { required }) {
  const field = site.KINDS[kind].file;
  const f = req.uploads?.[field];
  if (!f) return required ? { error: kind === 'documents' ? 'Choose a PDF file.' : null } : {};
  try {
    if (kind === 'team') return { file: await uploads.teamPhoto(f.data) };
    if (kind === 'partners') return { file: await uploads.partnerLogo(f.data) };
    return { file: uploads.checkPdf(f.data) };
  } catch (e) {
    if (e.code === 'BAD_UPLOAD') return { error: e.message };
    throw e;
  }
}

router.post('/site/:kind/new', ...canEdit, kindParam, ...guardUpload, privatePage, async (req, res, next) => {
  const { kind } = req.params;
  try {
    const { values, errors = {} } = site.validate(kind, req.body);
    const { file, error: fileError } = await prepareFile(kind, req, { required: kind === 'documents' });
    if (fileError) errors[site.KINDS[kind].file] = fileError;
    if (!values || Object.keys(errors).length) {
      return formPage(res, { kind, values: req.body, errors, status: 400, message: { type: 'error', text: 'Nothing was saved. Fix the fields marked below.' } });
    }
    const out = await site.create({ kind, values, file, userId: req.session.user.id, ip: req.ip, storage: store() });
    req.session.siteFlash = { type: 'status', text: `Saved.${values[site.KINDS[kind].visibleCol] ? ' It’s on the public site now.' : ' It’s hidden from the public site until you tick “Show”.'}` };
    await saveSession(req);
    return res.redirect(303, `/admin/site/${kind}/${out.id}`);
  } catch (error) { return next(error); }
});

// ----- one item ------------------------------------------------------------
const formValues = (kind, item) => {
  const v = {};
  for (const col of site.KINDS[kind].columns) v[col] = item[col] ?? '';
  return v;
};

router.get('/site/:kind/:id', ...canRead, kindParam, privatePage, async (req, res, next) => {
  try {
    const item = await site.get(req.params.kind, req.params.id);
    if (!item) return notFound(res);
    const message = takeFlash(req);
    await saveSession(req);
    return formPage(res, { kind: req.params.kind, item, values: formValues(req.params.kind, item), message });
  } catch (error) { return next(error); }
});

router.post('/site/:kind/:id', ...canEdit, kindParam, ...guardUpload, privatePage, async (req, res, next) => {
  const { kind, id } = req.params;
  try {
    const item = await site.get(kind, id);
    if (!item) return notFound(res);
    const { values, errors = {} } = site.validate(kind, req.body);
    const { file, error: fileError } = await prepareFile(kind, req, { required: false });
    if (fileError) errors[site.KINDS[kind].file] = fileError;
    if (!values || Object.keys(errors).length) {
      return formPage(res, { kind, item, values: req.body, errors, status: 400, message: { type: 'error', text: 'Nothing was saved. Fix the fields marked below.' } });
    }
    const out = await site.update({ kind, id, values, file, userId: req.session.user.id, ip: req.ip, storage: store() });
    if (!out.ok) return notFound(res);
    req.session.siteFlash = { type: 'status', text: out.unchanged ? 'Nothing changed, so nothing was saved.' : 'Saved. The public site shows the change now.' };
    await saveSession(req);
    return res.redirect(303, `/admin/site/${kind}/${id}`);
  } catch (error) { return next(error); }
});

// The stored file for staff, shown or not (the public route serves only shown ones).
router.get('/site/:kind/:id/file', ...canRead, kindParam, async (req, res, next) => {
  try {
    const { kind } = req.params;
    const item = await site.get(kind, req.params.id);
    const key = item?.[site.KINDS[kind].fileCol];
    if (!key || key === 'pending') return notFound(res);
    const data = await store().getObject(key);
    if (!data) return notFound(res);
    const type = { team: 'image/jpeg', partners: 'image/webp', documents: 'application/pdf' }[kind];
    res.set({ 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    if (kind === 'documents') res.set('Content-Security-Policy', "sandbox; default-src 'none'");
    return res.send(data);
  } catch (error) { return next(error); }
});

router.post('/site/:kind/:id/delete', ...canEdit, kindParam, ...guardPost, async (req, res, next) => {
  const { kind, id } = req.params;
  try {
    const item = await site.get(kind, id);
    if (!item) return notFound(res);
    const out = await site.remove({ kind, id, userId: req.session.user.id, ip: req.ip, storage: store() });
    req.session.siteFlash = out.ok
      ? { type: 'status', text: `Deleted “${item.full_name || item.name || item.title}”.` }
      : { type: 'error', text: out.error };
    await saveSession(req);
    return res.redirect(303, out.ok ? `/admin/site/${kind}` : `/admin/site/${kind}/${id}`);
  } catch (error) { return next(error); }
});

module.exports = router;
