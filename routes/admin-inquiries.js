// /admin/inquiries: the contact CRM. Owner: Michael (handed over by Heidi).
// The work is in lib/crm.js; this file checks access, parses forms, renders.
//
// Access (Heidi's middleware/permissions.js):
//   crm:read   viewer, editor, admin   list, record
//   crm:edit   editor, admin           status + owner, Mark responded, notes, contacts
//   crm:export admin                   CSV export
//   crm:edit   editor, admin           Run triage, Accept/Change, Draft a reply, Save draft, Send
//   staff:manage admin                 pillar focus per staff member (given to the AI)
// requireLogin also sends anyone not signed in (or without MFA) to /admin/login.
// Every POST: role, then same-origin, then Heidi's CSRF token.
const express = require('express');
const requireLogin = require('../middleware/requireLogin');
const { hasPermission, requirePermission, ROLE_LABELS } = require('../middleware/permissions');
const { csrfToken, requireCsrf } = require('../middleware/csrf');
const { requireSameOrigin } = require('../lib/same-origin');
const crm = require('../lib/crm');
const university = require('../lib/university');
const crmAi = require('../lib/crm-ai');
const mail = require('../lib/crm-mail');
const { query } = require('../db/pool');
const { saveSession } = require('../lib/session-save');

const router = express.Router();
const canRead = [requireLogin('admin', 'editor', 'viewer'), requirePermission('crm:read')];
const canEdit = [requireLogin('admin', 'editor'), requirePermission('crm:edit')];
const canExport = [requireLogin('admin'), requirePermission('crm:export')];
const canCreateWork = [...canEdit, requirePermission('projects:edit')];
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
    canSetFocus: !user.localPreview && hasPermission(user.role, 'staff:manage'),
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
router.param('workKind', (_req, res, next, kind) => (
  kind === 'project' || kind === 'business' ? next() : notFound(res)
));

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
    const [list, needsReplyCount, staff, pillars, aiRate, focus] = await Promise.all([
      crm.listInquiries({ filters, page }), crm.countNeedsReply(), crm.listStaff(), crm.listPillars(), crmAi.overrideRate(),
      res.locals.canSetFocus ? crmAi.loadStaff() : Promise.resolve(null),
    ]);
    const flash = takeFlash(req);
    await saveSession(req);
    res.render('admin/inquiry-list', {
      title: 'Contact inquiries', filters, list, needsReplyCount, staff, pillars, listQuery, aiRate, focus,
      flash, filtered: Object.keys(filters).some((k) => k !== 'spam'),
    });
  } catch (error) { next(error); }
});

// Pillar focus per staff member (admins). Replaces the whole table.
router.post('/inquiries/staff-focus', requireLogin('admin'), requirePermission('staff:manage'), ...guardPost, async (req, res, next) => {
  try {
    const [staff, pillars] = await Promise.all([crm.listStaff(), crm.listPillars()]);
    const slugs = new Set(pillars.map((p) => p.slug));
    const rows = [];
    for (const s of staff) {
      const raw = req.body[`focus_${s.user_id}`];
      for (const slug of (Array.isArray(raw) ? raw : raw ? [raw] : [])) if (slugs.has(slug)) rows.push([s.user_id, slug]);
    }
    await query(`DELETE FROM staff_pillar_focus`);
    for (const [userId, slug] of rows) {
      await query(`INSERT INTO staff_pillar_focus SELECT $1, pillar_id FROM pillar WHERE slug = $2 ON CONFLICT DO NOTHING`, [userId, slug]);
    }
    await query(`INSERT INTO audit_log (user_id, action, table_name, details, ip_address) VALUES ($1, 'crm_focus', 'staff_pillar_focus', $2, $3)`,
      [req.session.user.id, { rows: rows.length }, req.ip || null]);
    req.session.crmFlash = { type: 'success', staffFocusSaved: true, text: 'Pillar focus saved. The AI will use it for future owner suggestions.' };
    await saveSession(req);
    res.redirect(303, '/admin/inquiries#focus-title');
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
  const user = req.session.user;
  // The university application panel (lib/university.js, its forms in
  // routes/admin-projects.js): only when this inquiry has an application
  // and the role may see projects.
  const canSeeProjects = hasPermission(user.role, 'projects:read');
  const [record, staff, pillars, triage, draft, application, work] = await Promise.all([
    crm.getRecord(inquiryId), crm.listStaff(), crm.listPillars(), crmAi.getTriage(inquiryId), mail.currentDraft(inquiryId),
    canSeeProjects ? university.getPanel(inquiryId, user.id) : null,
    canSeeProjects ? crm.inquiryWorkEnabled().then((enabled) => enabled ? crm.getInquiryWork(inquiryId) : null) : null,
  ]);
  if (!record) return notFound(res);
  // What was typed in a panel form that didn't save (set by admin-projects).
  const panelValues = req.session.crmValues || {};
  delete req.session.crmValues;
  const flash = message || takeFlash(req);
  await saveSession(req); // the flash is gone for good before the page is sent (lib/session-save.js)
  res.status(status).render('admin/inquiry-detail', {
    title: contactName(record.inquiry), ...record, staff, pillars, triage, draft, message: flash, values,
    application, panelValues, work, canEditProjects: hasPermission(user.role, 'projects:edit'),
  });
}

router.get('/inquiries/:inquiryId', ...canRead, privatePage, async (req, res, next) => {
  try { await renderRecord(req, res, Number(req.params.inquiryId)); } catch (error) { next(error); }
});

function workSection(inquiryId) {
  return `/admin/inquiries/${inquiryId}#inquiry-work-title`;
}

async function requireInquiryWork(_req, res, next) {
  try {
    if (!await crm.inquiryWorkEnabled()) return res.status(503).send('Creating work from inquiries is temporarily unavailable.');
    next();
  } catch (error) { next(error); }
}

router.post('/inquiries/:inquiryId/work/approve', ...canCreateWork, ...guardPost, requireInquiryWork, privatePage, async (req, res, next) => {
  const inquiryId = Number(req.params.inquiryId);
  try {
    const out = await crm.approveInquiryWork({ inquiryId, userId: req.session.user.id, ip: req.ip });
    if (out.notFound) return notFound(res);
    if (!out.ok) return renderRecord(req, res, inquiryId, { status: 409, message: { type: 'error', text: out.error } });
    req.session.crmFlash = { type: 'success', text: 'Inquiry approved for a project or business.' };
    await saveSession(req);
    res.redirect(303, workSection(inquiryId));
  } catch (error) { next(error); }
});

async function renderWorkForm(req, res, { status = 200, values = {}, errors = {} } = {}) {
  const inquiryId = Number(req.params.inquiryId);
  const kind = req.params.workKind;
  const work = await crm.getInquiryWork(inquiryId);
  if (!work) return notFound(res);
  if (work.project_id || work.business_id) return res.redirect(303, workSection(inquiryId));
  const error = crm.inquiryWorkRestriction(work) || (!work.approved_at ? 'Approve the inquiry before creating a record.' : null);
  if (error) return renderRecord(req, res, inquiryId, { status: 409, message: { type: 'error', text: error } });
  const choices = kind === 'business' ? await crm.listActiveProjects() : await crm.listPillars();
  res.status(status).render('admin/inquiry-work', { title: `Create ${kind}`, kind, work, choices, values, errors });
}

router.get('/inquiries/:inquiryId/work/:workKind', ...canCreateWork, requireInquiryWork, privatePage, async (req, res, next) => {
  try { await renderWorkForm(req, res); } catch (error) { next(error); }
});

router.post('/inquiries/:inquiryId/work/:workKind', ...canCreateWork, ...guardPost, requireInquiryWork, privatePage, async (req, res, next) => {
  const inquiryId = Number(req.params.inquiryId);
  const kind = req.params.workKind;
  try {
    const out = await crm.createInquiryWork({
      inquiryId, userId: req.session.user.id, kind, values: req.body || {}, ip: req.ip,
    });
    if (out.notFound) return notFound(res);
    if (out.errors) return renderWorkForm(req, res, { status: 422, values: req.body, errors: out.errors });
    if (!out.ok) return renderRecord(req, res, inquiryId, { status: 409, message: { type: 'error', text: out.error } });
    if (!out.already) {
      req.session.crmFlash = { type: 'success', text: kind === 'business' ? 'Business created.' : 'Project created.' };
      await saveSession(req);
    }
    res.redirect(303, workSection(inquiryId));
  } catch (error) { next(error); }
});

// The four editing forms share this: run, then redirect (303) with a flash,
// or show the record again with the error and what was typed.
const edit = (path, run, success) => router.post(`/inquiries/:inquiryId/${path}`, ...canEdit, ...guardPost, privatePage, async (req, res, next) => {
  try {
    const inquiryId = Number(req.params.inquiryId);
    const origin = `${req.protocol}://${req.get('host')}`;
    const out = await run({ inquiryId, userId: req.session.user.id, body: req.body || {}, ip: req.ip, origin });
    if (out.notFound) return notFound(res);
    if (!out.ok) {
      return renderRecord(req, res, inquiryId, { status: 400, message: { type: 'error', text: out.error }, values: { form: path, errors: out.errors || {}, ...req.body } });
    }
    req.session.crmFlash = { type: out.warn ? 'error' : 'success', text: success(out) };
    const anchor = { notes: '#notes-title', triage: '#triage-title' }[path.split('/')[0]] || (path.startsWith('reply') ? '#write-reply-title' : '');
    await saveSession(req);
    res.redirect(303, `/admin/inquiries/${inquiryId}${anchor}`);
  } catch (error) { next(error); }
});

// After an owner change: email the new owner (not when you chose yourself).
// The save has already succeeded either way.
async function withOwnerEmail(out, { inquiryId, userId, origin }) {
  if (!out.ok || !out.ownerChanged) return out;
  const { rows: [c] } = await query(`SELECT c.owner_user_id FROM contact c JOIN inquiry i USING (contact_id) WHERE i.inquiry_id = $1`, [inquiryId]);
  let note;
  try {
    note = await mail.notifyOwner({ inquiryId, ownerId: c.owner_user_id, byUserId: userId, requestOrigin: origin });
  } catch (err) {
    console.error('[crm] owner email failed:', err.code || err.name);
    note = { sent: false };
  }
  return { ...out, ownerEmail: note, warn: note.sent === false };
}
const ownerNote = (out) => (out.ownerEmail && out.ownerEmail.sent === false ? ' Couldn’t email the owner.'
  : out.ownerEmail && out.ownerEmail.sent ? ' The new owner was emailed.' : '');

edit('contact', async (a) => {
  const out = await crm.saveContact({ inquiryId: a.inquiryId, userId: a.userId, status: a.body.status, ownerId: a.body.owner, ip: a.ip });
  return withOwnerEmail({ ...out, ownerChanged: Boolean(out.ok && out.changed.includes('owner')) }, a);
}, (out) => (out.changed.length ? `Saved: ${out.changed.join(' and ')} changed.${ownerNote(out)}` : 'Nothing changed.'));
edit('responded', ({ inquiryId, userId, ip }) => crm.markResponded({ inquiryId, userId, ip }),
  (out) => (out.already ? 'This inquiry was already marked as responded.' : 'Marked as responded.'));
edit('notes', ({ inquiryId, userId, body, ip }) => crm.addNote({ inquiryId, userId, body: body.body, ip }), () => 'Note added.');
// AI triage (lib/crm-ai.js). Never blocks: a down AI leaves it untriaged.
edit('triage', async ({ inquiryId, userId, ip }) => {
  const out = await crmAi.runTriage({ inquiryId, userId, ip });
  return out.unavailable ? { ok: true, warn: true, unavailable: true } : out;
}, (out) => (out.unavailable
  ? 'The AI is unavailable right now, so nothing was triaged. The inquiry is saved as it was; try again later.'
  : 'AI triage done. Accept or change each suggestion.'));
const FIELD_LABELS = { type: 'Type', pillars: 'Pillars', value: 'Likely value', spam: 'Spam', owner: 'Owner' };
for (const field of crmAi.FIELDS) {
  edit(`triage/${field}`, async (a) => withOwnerEmail(
    await crmAi.decide({ inquiryId: a.inquiryId, userId: a.userId, field, decision: a.body.decision === 'accept' ? 'accept' : 'change', value: a.body.value, ip: a.ip }), a),
  (out) => `${FIELD_LABELS[field]}: ${out.changed ? 'changed' : 'accepted'}.${ownerNote(out)}`);
}

// Reply to the submitter. Draft (AI) and Save never send; only Send does.
edit('reply/draft', async ({ inquiryId, userId, ip }) => {
  const out = await crmAi.draftReply({ inquiryId, userId, ip });
  return out.unavailable ? { ok: true, warn: true, unavailable: true } : out;
}, (out) => (out.unavailable ? 'The AI is unavailable right now, so no draft was written. You can write the reply yourself.'
  : `Draft written. Edit it, then Send or Copy. Nothing has been sent.${out.warnings.length ? ` Check these numbers, which aren't in their message: ${out.warnings.join(', ')}.` : ''}`));
edit('reply/save', ({ inquiryId, userId, body, ip }) => mail.saveReplyDraft({ inquiryId, userId, subject: body.subject, body: body.body, ip }),
  () => 'Draft saved. Nothing has been sent.');
edit('reply/send', ({ inquiryId, userId, body, ip }) => mail.sendReply({ inquiryId, userId, subject: body.subject, body: body.body, ip }),
  (out) => `Reply sent to ${out.to}. Marked as responded.`);

edit('org-contacts', ({ inquiryId, userId, body, ip }) => crm.addOrgContact({ inquiryId, userId, name: body.name, email: body.email, role: body.role, ip }),
  () => 'Contact added to this organization.');

module.exports = router;
