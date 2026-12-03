// /admin/inquiries: the contact CRM. Owner: Michael (handed over by Heidi).
// The work is in lib/crm.js; this file checks access, parses forms, renders.
//
// Access (Heidi's middleware/permissions.js):
//   crm:read   viewer, editor, admin   list, record
//   crm:edit   editor, admin           status + owner, Mark responded, notes, contacts
//   crm:export admin                   CSV export
// requireLogin also sends anyone not signed in (or without MFA) to /admin/login.
// Every POST: role, then same-origin, then Heidi's CSRF token.
const express = require('express');
const requireLogin = require('../middleware/requireLogin');
const { hasPermission, requirePermission, ROLE_LABELS } = require('../middleware/permissions');
const { csrfToken, requireCsrf } = require('../middleware/csrf');
const { requireSameOrigin } = require('../lib/same-origin');
const crm = require('../lib/crm');

const router = express.Router();
const canRead = [requireLogin('admin', 'editor', 'viewer'), requirePermission('crm:read')];
const canEdit = [requireLogin('admin', 'editor'), requirePermission('crm:edit')];
const canExport = [requireLogin('admin'), requirePermission('crm:export')];
const guardPost = [requireSameOrigin, requireCsrf];

const dateFormat = new Intl.DateTimeFormat('en-AU', { timeZone: crm.TZ, day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
const displayDate = (value) => (value ? dateFormat.format(new Date(value)) : '');
const contactName = (c) => [c.first_name, c.last_name].filter(Boolean).join(' ') || c.email;
const waiting = (r) => (r.first_response_at ? 'Replied'
  : r.waiting_days === 0 ? 'Today' : `${r.waiting_days} business day${r.waiting_days === 1 ? '' : 's'}`);
const notFound = (res) => res.status(404).render('public/404', { title: 'Inquiry not found' });

// Locals for Heidi's shell (views/admin/field/shell-head.ejs) and the views.
function privatePage(req, res, next) {
  const user = req.session.user;
  Object.assign(res.locals, {
    navCurrent: 'inquiries',
    canManageStaff: !user.localPreview && hasPermission(user.role, 'staff:manage'),
    canReadAudit: !user.localPreview && hasPermission(user.role, 'audit:read'),
    canEdit: hasPermission(user.role, 'crm:edit'),
    canExport: hasPermission(user.role, 'crm:export'),
    csrfToken: csrfToken(req),
    account: { email: user.email, roleLabel: ROLE_LABELS[user.role] || user.role || 'Staff' },
    TYPES: crm.TYPES, STATUSES: crm.STATUSES, displayDate, contactName, waiting,
  });
  res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'same-origin' });
  next();
}
const takeFlash = (req) => { const f = req.session.crmFlash || null; delete req.session.crmFlash; return f; };

router.param('inquiryId', (_req, res, next, id) => {
  if (!/^[1-9]\d{0,9}$/.test(id) || Number(id) > 2147483647) return notFound(res);
  next();
});

// Query string for the list with these filters (and optional page).
const listQuery = (filters, page) => {
  const p = new URLSearchParams(filters);
  if (page > 1) p.set('page', String(page));
  const s = p.toString();
  return s ? `?${s}` : '';
};

router.get('/inquiries', ...canRead, privatePage, async (req, res, next) => {
  try {
    const filters = crm.parseFilters(req.query);
    const page = crm.pageOf(req.query);
    const [list, needsReplyCount, staff, pillars] = await Promise.all([
      crm.listInquiries({ filters, page }), crm.countNeedsReply(), crm.listStaff(), crm.listPillars(),
    ]);
    res.render('admin/inquiry-list', {
      title: 'Contact inquiries', filters, list, needsReplyCount, staff, pillars, listQuery,
      flash: takeFlash(req), filtered: Object.keys(filters).some((k) => k !== 'spam'),
    });
  } catch (error) { next(error); }
});

// CSV of the current filters (the list's hidden fields). A POST, so it needs
// the CSRF token; it writes an audit row with the filters and row count.
router.post('/inquiries/export', ...canExport, ...guardPost, async (req, res, next) => {
  try {
    const filters = crm.parseFilters(req.body || {});
    const { csv } = await crm.exportCsv({ filters, userId: req.session.user.id, ip: req.ip });
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: crm.TZ }).format(new Date());
    res.set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="srca-inquiries-${day}.csv"`,
      'Cache-Control': 'no-store',
    });
    res.send(csv);
  } catch (error) { next(error); }
});

async function renderRecord(req, res, inquiryId, { status = 200, message = null, values = {} } = {}) {
  const [record, staff] = await Promise.all([crm.getRecord(inquiryId), crm.listStaff()]);
  if (!record) return notFound(res);
  res.status(status).render('admin/inquiry-detail', {
    title: contactName(record.inquiry), ...record, staff, message: message || takeFlash(req), values,
  });
}

router.get('/inquiries/:inquiryId', ...canRead, privatePage, async (req, res, next) => {
  try { await renderRecord(req, res, Number(req.params.inquiryId)); } catch (error) { next(error); }
});

// The four editing forms share this: run, then redirect (303) with a flash,
// or show the record again with the error and what was typed.
const edit = (path, run, success) => router.post(`/inquiries/:inquiryId/${path}`, ...canEdit, ...guardPost, privatePage, async (req, res, next) => {
  try {
    const inquiryId = Number(req.params.inquiryId);
    const out = await run({ inquiryId, userId: req.session.user.id, body: req.body || {}, ip: req.ip });
    if (out.notFound) return notFound(res);
    if (!out.ok) {
      return renderRecord(req, res, inquiryId, { status: 400, message: { type: 'error', text: out.error }, values: { form: path, errors: out.errors || {}, ...req.body } });
    }
    req.session.crmFlash = { type: 'success', text: success(out) };
    res.redirect(303, `/admin/inquiries/${inquiryId}${path === 'notes' ? '#notes-title' : ''}`);
  } catch (error) { next(error); }
});

edit('contact', ({ inquiryId, userId, body, ip }) => crm.saveContact({ inquiryId, userId, status: body.status, ownerId: body.owner, ip }),
  (out) => (out.changed.length ? `Saved: ${out.changed.join(' and ')} changed.` : 'Nothing changed.'));
edit('responded', ({ inquiryId, userId, ip }) => crm.markResponded({ inquiryId, userId, ip }),
  (out) => (out.already ? 'This inquiry was already marked as responded.' : 'Marked as responded.'));
edit('notes', ({ inquiryId, userId, body, ip }) => crm.addNote({ inquiryId, userId, body: body.body, ip }), () => 'Note added.');
edit('org-contacts', ({ inquiryId, userId, body, ip }) => crm.addOrgContact({ inquiryId, userId, name: body.name, email: body.email, role: body.role, ip }),
  () => 'Contact added to this organization.');

module.exports = router;
