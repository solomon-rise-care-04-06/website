// /admin/newsletters: make, check and publish a donor update / newsletter,
// and put it on the public /news page. Owner: Michael. Logic in
// lib/newsletter.js; this file is pages and access only.
//
// Mounted from routes/admin-field.js (so app.js is unchanged), under /admin.
// Access, same as the review pages:
//   * GET: admin, editor, viewer (viewer reads everything, no buttons).
//   * POST: admin and editor only, plus a same-origin Origin header
//     (lib/same-origin.js) and Heidi's CSRF token (middleware/csrf.js).
//   * Create, approve-and-publish, source changes, hide and delete write audit_log
//     in the same transaction (lib/newsletter.js).
const express = require('express');
const requireLogin = require('../middleware/requireLogin');
const { hasPermission, ROLE_LABELS } = require('../middleware/permissions');
const { csrfToken, requireCsrf } = require('../middleware/csrf');
const { requireSameOrigin } = require('../lib/same-origin');
const newsletter = require('../lib/newsletter');
const subscribers = require('../lib/subscribers');

const router = express.Router();
const READ_ROLES = ['admin', 'editor', 'viewer'];
const WRITE_ROLES = ['admin', 'editor'];
const canRead = requireLogin(...READ_ROLES);
const canWrite = requireLogin(...WRITE_ROLES);
const guardPost = [canWrite, requireSameOrigin, requireCsrf];
const wrap = (fn) => async (req, res, next) => { try { await fn(req, res, next); } catch (err) { next(err); } };
const notFound = (res) => res.status(404).render('public/404', { title: 'Page not found' });
const idParam = (req) => {
  const id = Number(req.params.id);
  return Number.isInteger(id) && id > 0 && id < 2 ** 31 ? id : null;
};

// Public image only. The library checks the public issue and current cover
// consent again when the browser requests it.
router.get('/newsletters/public-cover/:slug/:photoId', wrap(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const bytes = await newsletter.readPublishedCover(req.params.slug, req.params.photoId);
  if (!bytes) return res.sendStatus(404);
  res.type('jpeg').send(bytes);
}));

// Same headers as the review pages: drafts can hold unpublished text, and
// previews carry short-lived photo links, so never cache. same-origin
// referrers so our own form POSTs carry an Origin the check accepts. With
// S3 photos, the preview's images come from the bucket.
router.use('/newsletters', (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  res.set('Referrer-Policy', 'same-origin');
  if (process.env.STORAGE_DRIVER === 's3' && process.env.S3_BUCKET) {
    const s3 = `https://${process.env.S3_BUCKET}.s3.${process.env.AWS_REGION || 'us-west-2'}.amazonaws.com`;
    const csp = res.get('Content-Security-Policy');
    if (csp) res.set('Content-Security-Policy', csp.replace(/img-src ([^;]*)/, `img-src $1 ${s3}`));
  }
  const user = req.session && req.session.user;
  res.locals.navCurrent = 'newsletters';
  res.locals.fmtTime = fmtTime;
  res.locals.canWrite = Boolean(user && WRITE_ROLES.includes(user.role));
  if (req.session) res.locals.csrfToken = csrfToken(req);
  res.locals.account = user ? { email: user.email, roleLabel: ROLE_LABELS[user.role] || user.role || 'Staff' } : null;
  if (user) {
    res.locals.canManageStaff = !user.localPreview && hasPermission(user.role, 'staff:manage');
    res.locals.canReadAudit = !user.localPreview && hasPermission(user.role, 'audit:read');
  }
  next();
});

// Honiara time, like the review pages.
const timeFmt = new Intl.DateTimeFormat('en-AU', {
  timeZone: 'Pacific/Guadalcanal', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit',
});
const fmtTime = (t) => (t ? timeFmt.format(new Date(t)) : '—');

function takeFlash(req) {
  const f = req.session.newsletterFlash || null;
  delete req.session.newsletterFlash;
  return f;
}

// key: the status the list table shows (lib/status-labels.js: hidden,
// on_news -> Published, or the stored status). text/chip: the detail page.
const STATUS = (n) => {
  if (n.web_hidden_at) return { key: 'hidden', text: 'Hidden from /news', chip: 'review-chip--red' };
  if (n.web_published_at) return { key: 'on_news', text: 'On /news', chip: 'review-chip--yellow' };
  return { key: n.status, text: n.status === 'draft' ? 'Draft' : n.status, chip: '' };
};

// ---------------------------------------------------------------------------
// List + "New draft"
// ---------------------------------------------------------------------------
async function renderList(req, res, { status = 200, error = null, values = null } = {}) {
  const issues = await newsletter.listForAdmin();
  res.status(status).render('admin/newsletter-list', {
    title: 'Newsletter', issues: issues.map((n) => ({ ...n, state: STATUS(n) })),
    period: values || newsletter.defaultPeriod(), error, flash: takeFlash(req),
  });
}

router.get('/newsletters', canRead, wrap((req, res) => renderList(req, res)));

router.post('/newsletters', ...guardPost, wrap(async (req, res) => {
  const values = { start: String(req.body.period_start || ''), end: String(req.body.period_end || '') };
  const out = await newsletter.createDraft({ start: values.start, end: values.end, userId: req.session.user.id, ip: req.ip });
  if (out.result === 'invalid') return renderList(req, res, { status: 400, error: out.error, values });
  if (out.result === 'empty') {
    return renderList(req, res, { status: 422, values, error: 'There are no approved entries, stories or photos in that period yet, so there is nothing to write about.' });
  }
  if (out.result === 'exists') {
    req.session.newsletterFlash = { type: 'info', text: 'There is already an issue for exactly that period. Here it is.' };
    return res.redirect(303, `/admin/newsletters/${out.id}`);
  }
  req.session.newsletterFlash = draftFlash('Draft created', out);
  res.redirect(303, `/admin/newsletters/${out.id}`);
}));

function draftFlash(what, out) {
  if (out.aiGenerated && !out.fallbackReason) {
    return { type: 'success', text: `${what}. The AI wrote the sentences; check each one against the figures below before approving.` };
  }
  if (out.aiGenerated) {
    return { type: 'info', text: `${what}. The AI wrote most sentences; some are from the template because ${out.fallbackReason}.` };
  }
  return { type: 'info', text: `${what} from the built-in template, because ${out.fallbackReason}. The layout and figures are the same; edit the text or Redraft to try the AI again.` };
}

// ---------------------------------------------------------------------------
// Subscribers (Frankie). Defined before /newsletters/:id so "subscribers"
// is never read as an issue id.
//   * GET: admin, editor, viewer (viewer reads, no buttons).
//   * Add / unsubscribe: admin and editor, guarded like every POST here.
//   * CSV export: admin only. Every add, unsubscribe and export is audited.
// ---------------------------------------------------------------------------
const canExport = requireLogin('admin');

async function renderSubscribers(req, res, { status = 200, error = null, values = null } = {}) {
  const search = String(req.query.q || '').slice(0, 100);
  const { rows, counts } = await subscribers.listForAdmin({ search });
  // Grouped staff nav (#67): mark Newsletter -> Subscribers as the current page.
  res.locals.navCurrent = 'newsletter-subscribers';
  res.status(status).render('admin/newsletter-subscribers', {
    title: 'Newsletter subscribers', subscribers: rows, counts, search, error,
    values: values || { email: '', first_name: '' }, flash: takeFlash(req),
    canExport: Boolean(req.session.user && req.session.user.role === 'admin'),
  });
}

router.get('/newsletters/subscribers', canRead, wrap((req, res) => renderSubscribers(req, res)));

router.get('/newsletters/subscribers.csv', canExport, wrap(async (req, res) => {
  const { rows } = await subscribers.listForAdmin();
  const csv = subscribers.toCsv(rows);
  await subscribers.audit({
    userId: req.session.user.id, action: 'subscriber_export', recordId: null,
    details: { rows: rows.filter((r) => !r.unsubscribed_at).length }, ip: req.ip,
  });
  res.set('Content-Disposition', `attachment; filename="srca-newsletter-subscribers-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.type('text/csv').send(csv);
}));

router.post('/newsletters/subscribers', ...guardPost, wrap(async (req, res) => {
  const values = { email: String(req.body.email || ''), first_name: String(req.body.first_name || '') };
  if (req.body.asked !== 'yes') {
    return renderSubscribers(req, res, { status: 422, values, error: 'Tick the box to confirm this person asked to receive updates.' });
  }
  const out = await subscribers.subscribe({ email: values.email, firstName: values.first_name, source: 'staff' });
  if (out.result === 'invalid') return renderSubscribers(req, res, { status: 422, values, error: out.error });
  if (out.result === 'unsubscribed') {
    return renderSubscribers(req, res, {
      status: 409, values,
      error: 'This person unsubscribed. They can sign up again on the News page.',
    });
  }
  await subscribers.audit({ userId: req.session.user.id, action: 'subscriber_add', recordId: out.contactId, details: { source: 'staff' }, ip: req.ip });
  req.session.newsletterFlash = { type: 'success', text: 'Subscriber added. They’ll get the next issue that’s approved.' };
  res.redirect(303, '/admin/newsletters/subscribers');
}));

router.post('/newsletters/subscribers/:contactId/unsubscribe', ...guardPost, wrap(async (req, res) => {
  const id = Number(req.params.contactId);
  if (!Number.isInteger(id) || id <= 0 || id >= 2 ** 31) return notFound(res);
  const out = await subscribers.unsubscribeById(id);
  if (out) await subscribers.audit({ userId: req.session.user.id, action: 'subscriber_unsub', recordId: id, details: { by: 'staff' }, ip: req.ip });
  req.session.newsletterFlash = out
    ? { type: 'success', text: `${out.email} is unsubscribed. They won’t get any more issues.` }
    : { type: 'info', text: 'That person wasn’t subscribed. Nothing was changed.' };
  res.redirect(303, '/admin/newsletters/subscribers');
}));

// ---------------------------------------------------------------------------
// One issue: edit (drafts), preview, figures with their source entries
// ---------------------------------------------------------------------------
async function renderDetail(req, res, id, { status = 200, error = null, values = null } = {}) {
  const data = await newsletter.getForAdmin(id);
  if (!data) return notFound(res);
  const n = data.newsletter;
  res.status(status).render('admin/newsletter-detail', {
    title: n.subject || `Newsletter draft, ${n.periodLabel}`, ...data, state: STATUS(n),
    values: values || { subject: n.subject || '', summary: n.summary || '', body: n.body_html || '' },
    error, flash: takeFlash(req), limits: newsletter.LIMITS,
  });
}

router.get('/newsletters/:id', canRead, wrap(async (req, res) => {
  const id = idParam(req);
  if (!id) return notFound(res);
  await renderDetail(req, res, id);
}));

router.post('/newsletters/:id', ...guardPost, wrap(async (req, res) => {
  const id = idParam(req);
  if (!id) return notFound(res);
  const values = { subject: String(req.body.subject || ''), summary: String(req.body.summary || ''), body: String(req.body.body_html || '') };
  const out = await newsletter.saveDraft({ id, ...values });
  if (out.result === 'invalid') return renderDetail(req, res, id, { status: 400, error: out.error, values });
  req.session.newsletterFlash = out.result === 'ok'
    ? { type: 'success', text: 'Draft saved. The preview below shows exactly what /news will show.' }
    : { type: 'info', text: 'Only drafts can be edited. Nothing was changed.' };
  res.redirect(303, `/admin/newsletters/${id}`);
}));

// Redraft (drafts only): rebuild the text for the same period and ask the AI
// again, so staff can retry without deleting. Audited as newsletter_redraft.
router.post('/newsletters/:id/redraft', ...guardPost, wrap(async (req, res) => {
  const id = idParam(req);
  if (!id) return notFound(res);
  const out = await newsletter.redraftDraft({ id, userId: req.session.user.id, ip: req.ip });
  if (out.result === 'not_found') return notFound(res);
  if (out.result === 'empty') {
    return renderDetail(req, res, id, { status: 422, error: 'There are no approved entries, stories or photos in this period any more, so nothing was redrafted.' });
  }
  req.session.newsletterFlash = out.result === 'ok'
    ? draftFlash('Redrafted', out)
    : { type: 'info', text: 'Only drafts can be redrafted. Nothing was changed.' };
  res.redirect(303, `/admin/newsletters/${id}`);
}));

router.post('/newsletters/:id/cover', ...guardPost, wrap(async (req, res) => {
  const id = idParam(req);
  if (!id) return notFound(res);
  const out = await newsletter.selectCover({ id, photoId: req.body.photo_id });
  if (out.result === 'not_found') return notFound(res);
  if (out.result === 'invalid') return renderDetail(req, res, id, { status: 422, error: out.error });
  req.session.newsletterFlash = out.result === 'ok'
    ? { type: 'success', text: 'Cover photo saved at the start of the text.' }
    : { type: 'info', text: 'Only drafts can be edited.' };
  res.redirect(303, `/admin/newsletters/${id}`);
}));

for (const action of ['add', 'remove']) {
  router.post(`/newsletters/:id/sources/${action}`, ...guardPost, wrap(async (req, res) => {
    const id = idParam(req);
    if (!id) return notFound(res);
    const remove = action === 'remove';
    const out = await newsletter.changeSource({ id, entryId: req.body.entry_id, remove, userId: req.session.user.id, ip: req.ip });
    if (out.result === 'not_found') return notFound(res);
    if (out.result === 'invalid') return renderDetail(req, res, id, { status: 422, error: out.error });
    req.session.newsletterFlash = out.result === 'ok'
      ? { type: 'success', text: remove ? 'Source removed.' : 'Source added.' }
      : { type: 'info', text: out.result === 'unchanged' ? 'The source list is already up to date.' : 'Only drafts can be edited.' };
    res.redirect(303, `/admin/newsletters/${id}#sources-title`);
  }));
}

router.post('/newsletters/:id/publish', ...guardPost, wrap(async (req, res) => {
  const id = idParam(req);
  if (!id) return notFound(res);
  const out = await newsletter.approveAndPublish({ id, userId: req.session.user.id, ip: req.ip });
  if (out.result === 'not_found') return notFound(res);
  if (out.result === 'incomplete') return renderDetail(req, res, id, { status: 422, error: out.error });
  if (out.result === 'ok') {
    // The approval is committed; emails go out in the background (sendIssue).
    if (out.recipients) newsletter.sendInBackground(id);
    const people = `${out.recipients} subscriber${out.recipients === 1 ? '' : 's'}`;
    const emailing = !out.recipients
      ? ' No one is subscribed yet, so no emails went out.'
      : newsletter.sendEnabled()
        ? ` Emailing ${people}.`
        : ` Email to ${people} is queued but not sent: sending is switched off on this server.`;
    req.session.newsletterFlash = { type: 'success', text: `Published at /news/${out.slug}.${emailing}` };
  } else {
    req.session.newsletterFlash = { type: 'info', text: 'This issue was already approved. Nothing was changed.' };
  }
  res.redirect(303, `/admin/newsletters/${id}`);
}));

// "Retry failed": failed emails go back in the queue and sending restarts.
router.post('/newsletters/:id/retry-failed', ...guardPost, wrap(async (req, res) => {
  const id = idParam(req);
  if (!id) return notFound(res);
  if (!newsletter.sendEnabled()) {
    req.session.newsletterFlash = { type: 'info', text: 'Email sending is switched off on this server, so nothing was sent.' };
    return res.redirect(303, `/admin/newsletters/${id}#email-title`);
  }
  const out = await newsletter.retryFailed({ id, userId: req.session.user.id, ip: req.ip });
  if (out.result === 'not_found') return notFound(res);
  const queued = out.result === 'ok' ? out.retried + out.waiting : 0;
  if (queued) newsletter.sendInBackground(id);
  req.session.newsletterFlash = out.result === 'not_on_web'
    ? { type: 'info', text: 'This issue isn’t on /news, so its emails can’t be retried.' }
    : queued
      ? { type: 'success', text: `Sending ${queued} email${queued === 1 ? '' : 's'}. Refresh this page to see progress.` }
      : { type: 'info', text: 'No failed or waiting emails to send.' };
  res.redirect(303, `/admin/newsletters/${id}#email-title`);
}));

router.post('/newsletters/:id/hide', ...guardPost, wrap(async (req, res) => {
  const id = idParam(req);
  if (!id) return notFound(res);
  const out = await newsletter.hideFromWeb({ id, reason: req.body.reason, userId: req.session.user.id, ip: req.ip });
  if (out.result === 'invalid') return renderDetail(req, res, id, { status: 400, error: out.error });
  req.session.newsletterFlash = out.result === 'ok'
    ? { type: 'success', text: 'Hidden. It’s no longer on /news, and its link now shows “page not found”.' }
    : { type: 'info', text: 'This issue isn’t on /news. Nothing was changed.' };
  res.redirect(303, `/admin/newsletters/${id}`);
}));

// Delete: a confirmation page first (no JavaScript confirm()), then the POST.
router.get('/newsletters/:id/delete', canWrite, wrap(async (req, res) => {
  const id = idParam(req);
  if (!id) return notFound(res);
  const data = await newsletter.getForAdmin(id);
  if (!data) return notFound(res);
  res.render('admin/newsletter-delete', { title: 'Delete draft', newsletter: data.newsletter });
}));

router.post('/newsletters/:id/delete', ...guardPost, wrap(async (req, res) => {
  const id = idParam(req);
  if (!id) return notFound(res);
  const out = await newsletter.deleteDraft({ id, userId: req.session.user.id, ip: req.ip });
  if (out.result !== 'ok') {
    req.session.newsletterFlash = { type: 'info', text: 'Only drafts can be deleted. Nothing was changed.' };
    return res.redirect(303, `/admin/newsletters/${id}`);
  }
  req.session.newsletterFlash = { type: 'success', text: 'Draft deleted.' };
  res.redirect(303, '/admin/newsletters');
}));

module.exports = router;
