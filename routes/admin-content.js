// /admin/content: drafts, publishing and history for business profiles and
// page text. Owner: Michael. The rules are in lib/versions.js; this file
// checks access, reads forms, renders and redirects.
//
// Access (middleware/permissions.js):
//   content:read     viewer, field, editor, admin   the list, each item, its history
//   content:edit     field, editor, admin           save a draft or restore
//   content:publish  editor, admin                  publish a draft
// requireLogin also sends anyone not signed in (or without MFA) to /admin/login.
// Every POST: role, then same-origin, then Heidi's CSRF token.
//
// URLs: /admin/content (both lists), /admin/businesses/:id and
// /admin/pages/:id (one item), each with POST .../draft, .../publish and
// .../restore. The item comes from the URL, never from the form.
const express = require('express');
const requireLogin = require('../middleware/requireLogin');
const { hasPermission, requirePermission, ROLE_LABELS } = require('../middleware/permissions');
const { csrfToken, requireCsrf } = require('../middleware/csrf');
const { requireSameOrigin } = require('../lib/same-origin');
const versions = require('../lib/versions');
const { saveSession } = require('../lib/session-save');

const router = express.Router();
const canRead = [requireLogin(), requirePermission('content:read')];
const canEdit = [requireLogin(), requirePermission('content:edit')];
const canPublish = [requireLogin(), requirePermission('content:publish')];
const guardPost = [requireSameOrigin, requireCsrf];

// URL segment -> lib/versions.js kind
const SEGMENTS = { businesses: 'business', pages: 'content' };
const STATUS_LABELS = { draft: 'Draft', published: 'Live', archived: 'Older version' };
const when = new Intl.DateTimeFormat('en-AU', { timeZone: 'Pacific/Guadalcanal', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
const showWhen = (d) => (d ? when.format(new Date(d)) : '');
const validId = (v) => /^[1-9]\d{0,9}$/.test(v) && Number(v) <= 2147483647;
const notFound = (res) => res.status(404).render('public/404', { title: 'Not found' });

function privatePage(req, res, next) {
  const user = req.session.user;
  Object.assign(res.locals, {
    navCurrent: 'content',
    canManageStaff: !user.localPreview && hasPermission(user.role, 'staff:manage'),
    canReadAudit: !user.localPreview && hasPermission(user.role, 'audit:read'),
    canEditContent: hasPermission(user.role, 'content:edit'),
    canPublishContent: hasPermission(user.role, 'content:publish'),
    // Team, partners and documents (routes/admin-public-site.js): not the field role.
    canListSite: ['admin', 'editor', 'viewer'].includes(user.role),
    csrfToken: csrfToken(req),
    account: { email: user.email, roleLabel: ROLE_LABELS[user.role] || user.role || 'Staff' },
    STATUS_LABELS, showWhen, paragraphs: versions.paragraphs,
  });
  res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'same-origin' });
  next();
}
const takeFlash = (req) => { const f = req.session.contentFlash || null; delete req.session.contentFlash; return f; };

router.get('/content', ...canRead, privatePage, async (req, res, next) => {
  try {
    const [businesses, blocks] = await Promise.all([versions.listBusinesses(), versions.listBlocks()]);
    const message = takeFlash(req);
    await saveSession(req);
    res.render('admin/content-list', { title: 'Site content', businesses, blocks, message });
  } catch (error) { next(error); }
});
// Old-style list URLs from the plan go to the matching part of the page.
router.get('/businesses', ...canRead, (_req, res) => res.redirect('/admin/content#businesses-title'));
router.get('/pages', ...canRead, (_req, res) => res.redirect('/admin/content#pages-title'));

async function renderItem(req, res, segment, id, { status = 200, message = null, draftText = null } = {}) {
  const item = await versions.getItem(SEGMENTS[segment], id);
  if (!item) return notFound(res);
  const flash = message || takeFlash(req);
  await saveSession(req);
  res.status(status).render('admin/content-item', {
    title: item.name, item, segment, message: flash,
    draftText: draftText ?? item.draft ?? item.live ?? '',
  });
}

router.param('itemId', (_req, res, next, id) => (validId(id) ? next() : notFound(res)));
router.param('versionId', (_req, res, next, id) => (validId(id) ? next() : notFound(res)));

for (const segment of Object.keys(SEGMENTS)) {
  const kind = SEGMENTS[segment];

  router.get(`/${segment}/:itemId`, ...canRead, privatePage, async (req, res, next) => {
    try { await renderItem(req, res, segment, Number(req.params.itemId)); } catch (error) { next(error); }
  });

  // Each POST does one thing, then redirects to the item (or shows the form
  // again, with the error and what was typed, if the text was refused).
  const done = async (req, res, id, out, success) => {
    if (out.ok) {
      req.session.contentFlash = { type: 'success', text: success };
      await saveSession(req);
      return res.redirect(303, `/admin/${segment}/${id}#draft-title`);
    }
    if (out.code === 'not_found') return notFound(res);
    return renderItem(req, res, segment, id, {
      status: 400, message: { type: 'error', text: out.error }, draftText: req.body?.text,
    });
  };

  router.post(`/${segment}/:itemId/draft`, ...canEdit, ...guardPost, privatePage, async (req, res, next) => {
    try {
      const id = Number(req.params.itemId);
      const out = await versions.saveDraft({ kind, id, text: req.body?.text, userId: req.session.user.id, ip: req.ip });
      await done(req, res, id, out, 'Draft saved. The public site still shows the live text until you publish.');
    } catch (error) { next(error); }
  });

  router.post(`/${segment}/:itemId/publish`, ...canPublish, ...guardPost, privatePage, async (req, res, next) => {
    try {
      const id = Number(req.params.itemId);
      const out = await versions.publish({ kind, id, userId: req.session.user.id, ip: req.ip });
      await done(req, res, id, out, 'Published. The public site shows the new text now.');
    } catch (error) { next(error); }
  });

  router.post(`/${segment}/:itemId/restore/:versionId`, ...canEdit, ...guardPost, privatePage, async (req, res, next) => {
    try {
      const id = Number(req.params.itemId);
      const out = await versions.restoreAsDraft({
        kind, id, versionId: Number(req.params.versionId), userId: req.session.user.id, ip: req.ip,
      });
      await done(req, res, id, out, 'That version is now the draft. Read it, then publish it if it’s right.');
    } catch (error) { next(error); }
  });
}

module.exports = router;
