// /admin/projects lists active work. The university board and application
// forms use the workflows in lib/university.js.
//
// Access (middleware/permissions.js):
//   projects:read  viewer, editor, admin   project list and pages, the panel
//   projects:edit  editor, admin           create/edit/close projects, score,
//                                          approve/reject, milestones
// requireLogin also sends anyone not signed in (or without MFA) to /admin/login.
// Every POST: role, then same-origin, then Heidi's CSRF token.
const express = require('express');
const requireLogin = require('../middleware/requireLogin');
const { hasPermission, requirePermission, ROLE_LABELS } = require('../middleware/permissions');
const { csrfToken, requireCsrf } = require('../middleware/csrf');
const { requireSameOrigin } = require('../lib/same-origin');
const uni = require('../lib/university');
const { listInquiryWorkSources } = require('../lib/crm');
const { query } = require('../db/pool');
const { saveSession } = require('../lib/session-save');
const { parseFilters, buildWhere, matchRow } = require('../lib/list-filters');

const router = express.Router();
const canRead = [requireLogin('admin', 'editor', 'viewer'), requirePermission('projects:read')];
const canEdit = [requireLogin('admin', 'editor'), requirePermission('projects:edit')];
const guardPost = [requireSameOrigin, requireCsrf];

const STATUS_LABELS = { open: 'Open', closed: 'Closed', funded: 'Funded' };
const APP_STATUS_LABELS = { submitted: 'To review', approved: 'Approved', rejected: 'Rejected', withdrawn: 'Withdrawn' };
const dateOnly = new Intl.DateTimeFormat('en-AU', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });
const showDate = (d) => (d ? dateOnly.format(d instanceof Date ? d : new Date(`${d}T00:00:00Z`)) : '');
const isoDate = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : d || '');
const dollars = (n) => (n == null ? '' : `$${Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 })}`);
const notFound = (res, what = 'Project') => res.status(404).render('public/404', { title: `${what} not found` });
const validId = (v) => /^[1-9]\d{0,9}$/.test(v) && Number(v) <= 2147483647;

function privatePage(req, res, next) {
  const user = req.session.user;
  Object.assign(res.locals, {
    navCurrent: 'projects',
    canManageStaff: !user.localPreview && hasPermission(user.role, 'staff:manage'),
    canReadAudit: !user.localPreview && hasPermission(user.role, 'audit:read'),
    canEditProjects: hasPermission(user.role, 'projects:edit'),
    csrfToken: csrfToken(req),
    account: { email: user.email, roleLabel: ROLE_LABELS[user.role] || user.role || 'Staff' },
    STATUS_LABELS, APP_STATUS_LABELS, showDate, isoDate, dollars,
  });
  res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'same-origin' });
  next();
}
const takeFlash = (req) => { const f = req.session.projectFlash || null; delete req.session.projectFlash; return f; };

router.param('uprojectId', (_req, res, next, id) => (validId(id) ? next() : notFound(res)));

// ---------------------------------------------------------------------------
// Project list, with the "Add a project" form for editors and admins
// ---------------------------------------------------------------------------
async function renderList(req, res, { status = 200, message = null, values = {} } = {}) {
  const [projects, pillars] = await Promise.all([uni.listProjects(), uni.listPillars()]);
  const flash = message || takeFlash(req);
  await saveSession(req); // the flash is gone for good before the page is sent
  res.status(status).render('admin/projects-list', {
    title: 'University projects', projects, pillars, message: flash, values,
  });
}
// Search and filters for Active work (lib/list-filters.js).
const WORK_STATUSES = ['active', 'startup', 'operating', 'open', 'funded'];
const WORK_FILTERS = Object.freeze({
  q: { kind: 'search', label: 'Search by name', columns: ['w.name', 'w.related_project'] },
  pillar: { kind: 'slug', label: 'Pillar', column: 'w.pillar_slug' },
  status: { kind: 'enum', label: 'Status', column: 'w.status', values: WORK_STATUSES },
});

router.get('/projects', ...canRead, privatePage, async (req, res, next) => {
  try {
    const filters = parseFilters(WORK_FILTERS, req.query);
    const params = [];
    const { clauses } = buildWhere(WORK_FILTERS, filters.values, params);
    const [{ rows }, universityProjects, sources, { rows: pillars }] = await Promise.all([
      query(`SELECT * FROM (
             SELECT 'project' AS kind, p.project_id AS id, p.name, p.status, p.is_public,
                    pl.name AS pillar, pl.slug AS pillar_slug, NULL::text AS related_project
               FROM project p JOIN pillar pl USING (pillar_id)
              WHERE p.status = 'active'
              UNION ALL
             SELECT 'business', b.business_id, b.name, b.status, b.is_public,
                    pl.name, pl.slug, p.name
               FROM business b JOIN pillar pl USING (pillar_id)
               JOIN project p USING (project_id)
              WHERE b.status IN ('active', 'operating', 'startup')
             ) w
             ${clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''}`, params),
      uni.listProjects(),
      listInquiryWorkSources(),
      query(`SELECT pillar_id, slug, name FROM pillar ORDER BY sort_order, name`),
    ]);
    const slugOf = new Map(pillars.map((p) => [p.pillar_id, p.slug]));
    const inquiryByWork = new Map(sources.map((row) => [
      row.project_id ? `project-${row.project_id}` : `business-${row.business_id}`, row.inquiry_id,
    ]));
    const work = rows.map((row) => ({ ...row, inquiry_id: inquiryByWork.get(`${row.kind}-${row.id}`) }));
    // University projects come from lib/university.js (its "accepting" rule),
    // so the same filters are applied here rather than in SQL.
    work.push(...universityProjects.filter((p) => p.accepting || p.status === 'funded')
      .filter((p) => matchRow(WORK_FILTERS, filters.values, { q: [p.title], pillar: slugOf.get(p.pillar_id), status: p.status }))
      .map((p) => ({ kind: 'university', id: p.uproject_id, name: p.title, pillar: p.pillar_name, status: p.status })));
    work.sort((a, b) => a.name.localeCompare(b.name, 'en-AU') || a.kind.localeCompare(b.kind) || a.id - b.id);
    res.render('admin/open-projects', { title: 'Open projects', work, filters, pillars, WORK_STATUSES });
  } catch (error) { next(error); }
});

router.get('/projects/university', ...canRead, privatePage, async (req, res, next) => {
  try { await renderList(req, res); } catch (error) { next(error); }
});
router.post('/projects', ...canEdit, ...guardPost, privatePage, async (req, res, next) => {
  try {
    const out = await uni.saveProject({ values: req.body || {}, userId: req.session.user.id, ip: req.ip });
    if (!out.ok) return renderList(req, res, { status: 400, message: { type: 'error', text: out.error }, values: { ...req.body, errors: out.errors || {} } });
    req.session.projectFlash = { type: 'success', text: 'Project added.' };
    await saveSession(req);
    res.redirect(303, `/admin/projects/${out.uprojectId}`);
  } catch (error) { next(error); }
});

// ---------------------------------------------------------------------------
// One project: its details (editable), status, and applications by score
// ---------------------------------------------------------------------------
async function renderProject(req, res, uprojectId, { status = 200, message = null, values = null } = {}) {
  const [project, applications, pillars, criteria] = await Promise.all([
    uni.getProject(uprojectId), uni.listApplications(uprojectId), uni.listPillars(), uni.listCriteria(),
  ]);
  if (!project) return notFound(res);
  const maxTotal = criteria.reduce((s, c) => s + c.max_points, 0);
  const flash = message || takeFlash(req);
  await saveSession(req);
  res.status(status).render('admin/project-detail', {
    title: project.title, project, applications, pillars, maxTotal, message: flash,
    values: values || { ...project, apply_by: isoDate(project.apply_by), funding_usd: project.funding_usd ?? '', errors: {} },
  });
}
router.get('/projects/:uprojectId', ...canRead, privatePage, async (req, res, next) => {
  try { await renderProject(req, res, Number(req.params.uprojectId)); } catch (error) { next(error); }
});
router.post('/projects/:uprojectId', ...canEdit, ...guardPost, privatePage, async (req, res, next) => {
  try {
    const id = Number(req.params.uprojectId);
    const out = await uni.saveProject({ uprojectId: id, values: req.body || {}, userId: req.session.user.id, ip: req.ip });
    if (out.notFound) return notFound(res);
    if (!out.ok) {
      return renderProject(req, res, id, { status: 400, message: { type: 'error', text: out.error }, values: { ...req.body, errors: out.errors || {} } });
    }
    req.session.projectFlash = { type: 'success', text: 'Project saved.' };
    await saveSession(req);
    res.redirect(303, `/admin/projects/${id}`);
  } catch (error) { next(error); }
});
router.post('/projects/:uprojectId/status', ...canEdit, ...guardPost, privatePage, async (req, res, next) => {
  try {
    const id = Number(req.params.uprojectId);
    const out = await uni.setProjectStatus({ uprojectId: id, status: req.body?.status, userId: req.session.user.id, ip: req.ip });
    if (out.notFound) return notFound(res);
    req.session.projectFlash = out.ok
      ? { type: 'success', text: out.unchanged ? 'Nothing changed.' : 'Project status saved.' }
      : { type: 'error', text: out.error };
    await saveSession(req);
    res.redirect(303, `/admin/projects/${id}`);
  } catch (error) { next(error); }
});

// ---------------------------------------------------------------------------
// The application panel's forms (shown on /admin/inquiries/:id). The
// application is always looked up from the inquiry in the URL, never taken
// from the form. Success and errors go back to that page as a flash (the
// inquiry page's own flash), with what was typed kept for the form.
// ---------------------------------------------------------------------------
const panelPost = (path, run, success) => router.post(`/inquiries/:inquiryId/application/${path}`, ...canEdit, ...guardPost, async (req, res, next) => {
  try {
    const { inquiryId, milestoneId } = req.params;
    if (!validId(inquiryId) || (milestoneId !== undefined && !validId(milestoneId))) return notFound(res, 'Application');
    const { rows: [app] } = await query(`SELECT application_id FROM university_application WHERE inquiry_id = $1`, [Number(inquiryId)]);
    if (!app) return notFound(res, 'Application');
    const out = await run({ applicationId: app.application_id, milestoneId: milestoneId && Number(milestoneId), userId: req.session.user.id, body: req.body || {}, ip: req.ip });
    if (out.notFound) return notFound(res, 'Milestone');
    req.session.crmFlash = out.ok ? { type: 'success', text: success(out) } : { type: 'error', text: out.error };
    // Keep what was typed when it didn't save (lib/crm's values shape).
    if (!out.ok) req.session.crmValues = { form: `application/${path.split('/').pop()}`, milestoneId: milestoneId && Number(milestoneId), ...req.body, _csrf: undefined };
    await saveSession(req); // before the redirect: see lib/session-save.js
    res.redirect(303, `/admin/inquiries/${inquiryId}#application-title`);
  } catch (error) { next(error); }
});

// Scores arrive as score_<criterion id> and comment_<criterion id>.
const pick = (body, prefix) => Object.fromEntries(Object.entries(body)
  .filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k.slice(prefix.length), v]));
panelPost('scores', ({ applicationId, userId, body, ip }) => uni.saveScores({
  applicationId, reviewerId: userId, scores: pick(body, 'score_'), comments: pick(body, 'comment_'), ip,
}), (out) => `Your scores are saved: ${out.total} of ${out.maxTotal}.`);
panelPost('decide', ({ applicationId, userId, body, ip }) => uni.decide({ applicationId, decision: body.decision, note: body.note, userId, ip }),
  (out) => (out.status === 'approved' ? 'Application approved. Add its milestones below.' : 'Application rejected. The reason is saved.'));
panelPost('milestones', ({ applicationId, userId, body, ip }) => uni.addMilestone({ applicationId, values: { title: body.milestone_title, due_date: body.due_date, funding_usd: body.funding_usd }, userId, ip }),
  (out) => `Milestone ${out.milestoneNo} added.`);
panelPost('milestones/:milestoneId/report', ({ applicationId, milestoneId, userId, body, ip }) => uni.recordReport({ applicationId, milestoneId, report: body.report, userId, ip }),
  (out) => `Progress report recorded for milestone ${out.milestoneNo}. Approve it when you’ve read it.`);
panelPost('milestones/:milestoneId/approve', ({ applicationId, milestoneId, userId, ip }) => uni.approveReport({ applicationId, milestoneId, userId, ip }),
  (out) => `Milestone ${out.milestoneNo}’s report approved. Its funds can now be released.`);
panelPost('milestones/:milestoneId/release', ({ applicationId, milestoneId, userId, ip }) => uni.releaseFunds({ applicationId, milestoneId, userId, ip }),
  (out) => `Milestone ${out.milestoneNo}’s funds are marked as released.`);

module.exports = router;
module.exports.helpers = { STATUS_LABELS, APP_STATUS_LABELS, showDate, isoDate, dollars };
