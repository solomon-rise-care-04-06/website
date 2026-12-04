// The university project board. Owner: Michael.
//
// Universities apply through the public contact form (Ash's donor-site): the
// form saves the inquiry and, in the same transaction, calls
// createApplication() below. Staff then work on the application from that
// inquiry's page (/admin/inquiries/:id) and see every project's applications
// on /admin/projects (routes/admin-projects.js).
//
// The flow, and the rules this file enforces on the server (never only in
// the form):
//   1. A project is open, closed or funded. Applications are accepted only
//      while it's open AND its apply-by date (Honiara time) hasn't passed.
//   2. Each staff member scores each rubric criterion (0 to max_points, one
//      decimal). A reviewer only ever changes their own scores.
//   3. Approve or Reject. Rejecting needs a reason, which staff can see later.
//   4. For an approved application, staff add milestones. Their funding can
//      never add up to more than the project's funding.
//   5. Per milestone: the team's progress report is recorded, staff approve
//      it, then the money is released. Release only after approval, with one
//      exception: milestone 1 is start-up money (parts, travel), so it can be
//      released as soon as the application is approved.
//
// Every change writes one audit_log row (action names fit VARCHAR(20)).
// Functions return { ok: true, ... } or { ok: false, error } with a message
// staff can read; they throw only on unexpected database errors.
const { pool } = require('../db/pool');

const TZ = 'Pacific/Guadalcanal'; // same as lib/crm.js: deadlines are Honiara dates
const PROJECT_STATUSES = ['open', 'closed', 'funded'];
const LIMITS = { title: 150, problem: 4000, skills: 300, proposal: 4000, note: 500, report: 4000, milestoneTitle: 120, comment: 300 };
const TEAM_SIZE = { min: 1, max: 20 };

// ---------------------------------------------------------------------------
// Input checks. Each returns the clean value, or undefined when invalid.
// ---------------------------------------------------------------------------
const text = (v, max, { required = true } = {}) => {
  if (Array.isArray(v) || (v != null && typeof v !== 'string')) return undefined;
  const t = (v || '').replace(/\r\n/g, '\n').trim();
  if (!t) return required ? undefined : null;
  return t.length <= max ? t : undefined;
};
const id = (v) => (typeof v === 'number' || (typeof v === 'string' && /^[1-9]\d{0,9}$/.test(v))) && Number(v) > 0 && Number(v) <= 2147483647
  ? Number(v) : undefined;
// Dollars: "1500", "1,500" or "$1500.50". Kept as a string so Postgres does
// the sums in NUMERIC, never in floating point.
const money = (v) => {
  if (typeof v !== 'string' && typeof v !== 'number') return undefined;
  const t = String(v).trim().replace(/^\$/, '').replace(/,/g, '');
  return /^\d{1,8}(\.\d{1,2})?$/.test(t) ? t : undefined;
};
const isoDate = (v) => {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return undefined;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v ? v : undefined;
};

const audit = (db, { userId, action, table, recordId, details, ip }) => db.query(
  `INSERT INTO audit_log (user_id, action, table_name, record_id, details, ip_address) VALUES ($1, $2, $3, $4, $5, $6)`,
  [userId ?? null, action, table, recordId == null ? null : String(recordId), details ?? null, ip || null]);

async function inTransaction(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query(out && out.ok === false ? 'ROLLBACK' : 'COMMIT');
    return out;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
const fail = (error, extra = {}) => ({ ok: false, error, ...extra });

// "Still taking applications" in SQL: open, and apply_by is today or later
// in Honiara (a project with no date stays open until staff close it).
const ACCEPTING = `p.status = 'open' AND (p.apply_by IS NULL OR p.apply_by >= (now() AT TIME ZONE '${TZ}')::date)`;
const PROJECT_COLUMNS = `p.uproject_id, p.title, p.problem_statement, p.skills_needed, p.funding_usd, p.apply_by, p.status,
  p.pillar_id, pl.name AS pillar_name, p.created_at, p.updated_at, (${ACCEPTING}) AS accepting`;

// ---------------------------------------------------------------------------
// For the public site (Ash). Each takes an optional db (his own pool or a
// client); the default is this app's pool.
// ---------------------------------------------------------------------------

// Projects taking applications now, soonest deadline first.
async function listOpenProjects(db = pool) {
  const { rows } = await db.query(`SELECT ${PROJECT_COLUMNS} FROM university_project p
    LEFT JOIN pillar pl ON pl.pillar_id = p.pillar_id
    WHERE ${ACCEPTING} ORDER BY p.apply_by NULLS LAST, p.title`);
  return rows;
}

// One project, whatever its status (check .accepting before offering Apply).
async function getProject(uprojectId, db = pool) {
  const pid = id(uprojectId);
  if (!pid) return null;
  const { rows: [row] } = await db.query(`SELECT ${PROJECT_COLUMNS} FROM university_project p
    LEFT JOIN pillar pl ON pl.pillar_id = p.pillar_id WHERE p.uproject_id = $1`, [pid]);
  return row || null;
}

// Adds an application ON THE CALLER'S TRANSACTION (client must be inside
// BEGIN), right after the inquiry INSERT, so the inquiry and application
// are saved together or not at all.
// The project row is locked FOR SHARE first, so staff closing the project at
// the same moment either finishes first (and this refuses) or waits until
// this commits; two applicants never block each other.
// Refusals return { ok: false, code, error } WITHOUT inserting anything, so
// the caller decides whether to roll back or keep the inquiry. code is
// 'invalid', 'not_found', 'closed' or 'past_deadline'.
async function createApplication(client, { contactId, inquiryId, uprojectId, teamSize, proposal }) {
  const cid = id(contactId);
  const iid = inquiryId == null || inquiryId === '' ? null : id(inquiryId);
  const pid = id(uprojectId);
  const size = teamSize == null || teamSize === '' ? null : Number(teamSize);
  const body = text(proposal, LIMITS.proposal);
  if (!cid || iid === undefined) return fail('Missing contact or inquiry.', { code: 'invalid' });
  if (!pid) return fail('Choose a project.', { code: 'invalid' });
  if (size !== null && !(Number.isInteger(size) && size >= TEAM_SIZE.min && size <= TEAM_SIZE.max)) {
    return fail(`Team size must be a whole number from ${TEAM_SIZE.min} to ${TEAM_SIZE.max}.`, { code: 'invalid' });
  }
  if (!body) return fail(`Tell us about your team's plan (up to ${LIMITS.proposal} characters).`, { code: 'invalid' });

  const { rows: [p] } = await client.query(
    `SELECT p.status, p.apply_by, (${ACCEPTING}) AS accepting FROM university_project p WHERE p.uproject_id = $1 FOR SHARE`, [pid]);
  if (!p) return fail('That project no longer exists.', { code: 'not_found' });
  if (p.status !== 'open') return fail('That project is no longer taking applications.', { code: 'closed' });
  if (!p.accepting) return fail('The deadline to apply for that project has passed.', { code: 'past_deadline' });

  const { rows: [app] } = await client.query(
    `INSERT INTO university_application (uproject_id, contact_id, inquiry_id, team_size, proposal)
     VALUES ($1, $2, $3, $4, $5) RETURNING application_id`, [pid, cid, iid, size, body]);
  await audit(client, { userId: null, action: 'uapp_create', table: 'university_application', recordId: app.application_id,
    details: { uproject_id: pid, inquiry_id: iid } });
  return { ok: true, applicationId: app.application_id };
}

// ---------------------------------------------------------------------------
// Staff: projects (/admin/projects)
// ---------------------------------------------------------------------------

// Every project with how many applications it has, by status.
async function listProjects() {
  const { rows } = await pool.query(`SELECT ${PROJECT_COLUMNS},
      count(a.application_id)::int AS applications,
      count(a.application_id) FILTER (WHERE a.status = 'submitted')::int AS to_review,
      count(a.application_id) FILTER (WHERE a.status = 'approved')::int AS approved
    FROM university_project p
    LEFT JOIN pillar pl ON pl.pillar_id = p.pillar_id
    LEFT JOIN university_application a ON a.uproject_id = p.uproject_id
    GROUP BY p.uproject_id, pl.name
    ORDER BY CASE WHEN ${ACCEPTING} THEN 0 WHEN p.status = 'funded' THEN 1 ELSE 2 END, p.apply_by NULLS LAST, p.title`);
  return rows;
}

async function listPillars() {
  return (await pool.query(`SELECT pillar_id, name FROM pillar ORDER BY sort_order, name`)).rows;
}

// Create (no uprojectId) or edit a project. Status changes go through
// setProjectStatus so each one is its own audit row.
async function saveProject({ uprojectId, values = {}, userId, ip }) {
  const errors = {};
  const title = text(values.title, LIMITS.title);
  const problem = text(values.problem_statement, LIMITS.problem);
  const skills = text(values.skills_needed, LIMITS.skills, { required: false });
  const funding = values.funding_usd === '' || values.funding_usd == null ? null : money(values.funding_usd);
  const applyBy = values.apply_by === '' || values.apply_by == null ? null : isoDate(values.apply_by);
  const pillarId = values.pillar_id === '' || values.pillar_id == null ? null : id(values.pillar_id);
  if (!title) errors.title = `Give the project a title (up to ${LIMITS.title} characters).`;
  if (!problem) errors.problem_statement = `Describe the problem (up to ${LIMITS.problem} characters).`;
  if (skills === undefined) errors.skills_needed = `Up to ${LIMITS.skills} characters.`;
  if (funding === undefined) errors.funding_usd = 'Enter an amount in US dollars, like 2500 or 2500.50.';
  if (applyBy === undefined) errors.apply_by = 'Enter a date like 2027-03-31.';
  if (pillarId === undefined) errors.pillar_id = 'Choose a pillar from the list.';
  if (Object.keys(errors).length) return fail('Check the highlighted fields.', { errors });

  return inTransaction(async (db) => {
    if (pillarId && !(await db.query(`SELECT 1 FROM pillar WHERE pillar_id = $1`, [pillarId])).rowCount) {
      return fail('Check the highlighted fields.', { errors: { pillar_id: 'Choose a pillar from the list.' } });
    }
    const fields = [title, problem, skills, funding, applyBy, pillarId];
    if (!uprojectId) {
      const { rows: [p] } = await db.query(`INSERT INTO university_project (title, problem_statement, skills_needed, funding_usd, apply_by, pillar_id)
        VALUES ($1, $2, $3, $4, $5, $6) RETURNING uproject_id`, fields);
      await audit(db, { userId, action: 'uproject_create', table: 'university_project', recordId: p.uproject_id, details: { title }, ip });
      return { ok: true, uprojectId: p.uproject_id, created: true };
    }
    const pid = id(uprojectId);
    const { rows: [old] } = await db.query(`SELECT * FROM university_project WHERE uproject_id = $1 FOR UPDATE`, [pid]);
    if (!old) return { ok: false, notFound: true };
    // Milestones already promised can't be more than the new funding.
    if (funding !== null) {
      const { rows: [m] } = await db.query(`SELECT COALESCE(sum(m.funding_usd), 0) > $2::numeric AS over FROM milestone m
        JOIN university_application a USING (application_id) WHERE a.uproject_id = $1`, [pid, funding]);
      if (m.over) return fail('Check the highlighted fields.', { errors: { funding_usd: 'The milestones already add up to more than this. Lower them first.' } });
    }
    await db.query(`UPDATE university_project SET title = $2, problem_statement = $3, skills_needed = $4, funding_usd = $5,
      apply_by = $6, pillar_id = $7, updated_at = now() WHERE uproject_id = $1`, [pid, ...fields]);
    const was = { title: old.title, funding_usd: old.funding_usd, apply_by: old.apply_by && isoString(old.apply_by), pillar_id: old.pillar_id };
    await audit(db, { userId, action: 'uproject_edit', table: 'university_project', recordId: pid,
      details: { before: was, after: { title, funding_usd: funding, apply_by: applyBy, pillar_id: pillarId } }, ip });
    return { ok: true, uprojectId: pid };
  });
}
const isoString = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d));

async function setProjectStatus({ uprojectId, status, userId, ip }) {
  const pid = id(uprojectId);
  if (!PROJECT_STATUSES.includes(status)) return fail('Unknown status.');
  return inTransaction(async (db) => {
    const { rows: [old] } = await db.query(`SELECT status FROM university_project WHERE uproject_id = $1 FOR UPDATE`, [pid]);
    if (!old) return { ok: false, notFound: true };
    if (old.status === status) return { ok: true, unchanged: true, status };
    await db.query(`UPDATE university_project SET status = $2, updated_at = now() WHERE uproject_id = $1`, [pid, status]);
    await audit(db, { userId, action: 'uproject_status', table: 'university_project', recordId: pid, details: { from: old.status, to: status }, ip });
    return { ok: true, status };
  });
}

// Applications for one project, best first: each reviewer's total, averaged
// over the reviewers who scored it (so one generous reviewer can't outrank
// two careful ones). Unscored applications go last.
async function listApplications(uprojectId) {
  const { rows } = await pool.query(`
    WITH totals AS (
      SELECT application_id, reviewer_id, sum(score) AS total FROM application_score GROUP BY application_id, reviewer_id)
    SELECT a.application_id, a.inquiry_id, a.status, a.team_size, a.submitted_at,
      c.first_name, c.last_name, c.email, o.name AS org_name,
      round(avg(t.total), 1) AS avg_total, count(t.reviewer_id)::int AS reviewers
    FROM university_application a
    JOIN contact c ON c.contact_id = a.contact_id
    LEFT JOIN organization o ON o.org_id = c.org_id
    LEFT JOIN totals t ON t.application_id = a.application_id
    WHERE a.uproject_id = $1
    GROUP BY a.application_id, c.contact_id, o.name
    ORDER BY avg(t.total) DESC NULLS LAST, a.submitted_at`, [id(uprojectId)]);
  return rows;
}

async function listCriteria(db = pool) {
  return (await db.query(`SELECT criterion_id, name, description, max_points FROM rubric_criterion ORDER BY criterion_id`)).rows;
}
const maxTotal = (criteria) => criteria.reduce((sum, c) => sum + c.max_points, 0);

// ---------------------------------------------------------------------------
// Staff: one application (the panel on /admin/inquiries/:id)
// ---------------------------------------------------------------------------

// Everything the panel shows, or null when this inquiry has no application.
async function getPanel(inquiryId, viewerId) {
  const iid = id(inquiryId);
  if (!iid) return null;
  const { rows: [app] } = await pool.query(`
    SELECT a.*, p.title AS project_title, p.funding_usd AS project_funding, p.status AS project_status,
      u.full_name AS decided_by_name
    FROM university_application a
    JOIN university_project p ON p.uproject_id = a.uproject_id
    LEFT JOIN app_user u ON u.user_id = a.decided_by
    WHERE a.inquiry_id = $1`, [iid]);
  if (!app) return null;
  const [criteria, scores, milestones] = await Promise.all([
    listCriteria(),
    pool.query(`SELECT s.reviewer_id, u.full_name, s.criterion_id, s.score, s.comment, s.scored_at
      FROM application_score s JOIN app_user u ON u.user_id = s.reviewer_id
      WHERE s.application_id = $1 ORDER BY u.full_name, s.criterion_id`, [app.application_id]),
    pool.query(`SELECT m.*, ra.full_name AS approved_by_name, rr.full_name AS released_by_name
      FROM milestone m
      LEFT JOIN app_user ra ON ra.user_id = m.report_approved_by
      LEFT JOIN app_user rr ON rr.user_id = m.released_by
      WHERE m.application_id = $1 ORDER BY m.milestone_no`, [app.application_id]),
  ]);
  // One row per reviewer with their total, for the "Everyone's scores" table.
  const byReviewer = new Map();
  for (const s of scores.rows) {
    const r = byReviewer.get(s.reviewer_id) || { reviewerId: s.reviewer_id, name: s.full_name, total: 0, scores: {} };
    r.total += Number(s.score);
    r.scores[s.criterion_id] = { score: Number(s.score), comment: s.comment };
    byReviewer.set(s.reviewer_id, r);
  }
  const reviewers = [...byReviewer.values()];
  const mine = byReviewer.get(viewerId)?.scores || {};
  const promised = milestones.rows.reduce((sum, m) => sum + Number(m.funding_usd), 0);
  const released = milestones.rows.filter((m) => m.status === 'released').reduce((sum, m) => sum + Number(m.funding_usd), 0);
  return {
    application: app, criteria, maxTotal: maxTotal(criteria), reviewers, mine,
    average: reviewers.length ? Math.round((reviewers.reduce((s, r) => s + r.total, 0) / reviewers.length) * 10) / 10 : null,
    milestones: milestones.rows.map((m) => ({ ...m, canRelease: canRelease(m, app.status) })),
    funding: { project: app.project_funding == null ? null : Number(app.project_funding), promised, released },
  };
}

// Save this reviewer's scores for every criterion. Only while the
// application is still being decided (submitted). Only the reviewer's own
// rows are written: ON CONFLICT on (application, criterion, reviewer).
async function saveScores({ applicationId, reviewerId, scores = {}, comments = {}, ip }) {
  const aid = id(applicationId);
  return inTransaction(async (db) => {
    const { rows: [app] } = await db.query(`SELECT status FROM university_application WHERE application_id = $1 FOR UPDATE`, [aid]);
    if (!app) return { ok: false, notFound: true };
    if (app.status !== 'submitted') return fail('Scores can only change before the application is approved or rejected.');
    const criteria = await listCriteria(db);
    const errors = {};
    const clean = [];
    for (const c of criteria) {
      const raw = scores[c.criterion_id];
      const value = typeof raw === 'string' && /^\d{1,2}(\.\d)?$/.test(raw.trim()) ? Number(raw.trim())
        : typeof raw === 'number' ? raw : NaN;
      const comment = text(comments[c.criterion_id], LIMITS.comment, { required: false });
      if (!(Number.isFinite(value) && value >= 0 && value <= c.max_points && Math.round(value * 10) === value * 10)) {
        errors[`score_${c.criterion_id}`] = `${c.name}: a number from 0 to ${c.max_points} (one decimal place at most).`;
      } else if (comment === undefined) {
        errors[`score_${c.criterion_id}`] = `${c.name}: the comment can be up to ${LIMITS.comment} characters.`;
      } else clean.push({ criterionId: c.criterion_id, value, comment });
    }
    if (Object.keys(errors).length) return fail(Object.values(errors).join(' '), { errors });
    for (const s of clean) {
      await db.query(`INSERT INTO application_score (application_id, criterion_id, reviewer_id, score, comment)
        VALUES ($1, $2, $3, $4, $5)
        ON CONFLICT (application_id, criterion_id, reviewer_id) DO UPDATE SET score = EXCLUDED.score, comment = EXCLUDED.comment, scored_at = now()`,
      [aid, s.criterionId, reviewerId, s.value, s.comment]);
    }
    const total = clean.reduce((sum, s) => sum + s.value, 0);
    await audit(db, { userId: reviewerId, action: 'uapp_score', table: 'university_application', recordId: aid,
      details: { scores: Object.fromEntries(clean.map((s) => [s.criterionId, s.value])), total }, ip });
    return { ok: true, total, maxTotal: maxTotal(criteria) };
  });
}

// Approve or reject a submitted application. Rejecting needs a reason (the
// team will ask why; staff record it here so anyone can answer).
async function decide({ applicationId, decision, note, userId, ip }) {
  const aid = id(applicationId);
  if (!['approve', 'reject'].includes(decision)) return fail('Choose Approve or Reject.');
  const reason = text(note, LIMITS.note, { required: decision === 'reject' });
  if (reason === undefined) {
    return fail(decision === 'reject' ? `Give a reason for rejecting (up to ${LIMITS.note} characters).` : `The note can be up to ${LIMITS.note} characters.`,
      { errors: { note: true } });
  }
  return inTransaction(async (db) => {
    const { rows: [app] } = await db.query(`SELECT status FROM university_application WHERE application_id = $1 FOR UPDATE`, [aid]);
    if (!app) return { ok: false, notFound: true };
    if (app.status !== 'submitted') return fail(`This application was already ${app.status}.`);
    const status = decision === 'approve' ? 'approved' : 'rejected';
    await db.query(`UPDATE university_application SET status = $2, decided_by = $3, decided_at = now(), decision_note = $4
      WHERE application_id = $1`, [aid, status, userId, reason]);
    await audit(db, { userId, action: 'uapp_decide', table: 'university_application', recordId: aid, details: { status, note: reason }, ip });
    return { ok: true, status };
  });
}

// Add the next milestone to an approved application. The project and
// application rows are locked so two staff adding at once can't together
// promise more than the project's funding.
async function addMilestone({ applicationId, values = {}, userId, ip }) {
  const aid = id(applicationId);
  const title = text(values.title, LIMITS.milestoneTitle);
  const due = values.due_date === '' || values.due_date == null ? null : isoDate(values.due_date);
  const amount = money(values.funding_usd);
  const errors = {};
  if (!title) errors.milestone_title = `Give the milestone a title (up to ${LIMITS.milestoneTitle} characters).`;
  if (due === undefined) errors.due_date = 'Enter a date like 2027-03-31.';
  if (amount === undefined) errors.funding_usd = 'Enter an amount in US dollars, like 500.';
  if (Object.keys(errors).length) return fail(Object.values(errors).join(' '), { errors });
  return inTransaction(async (db) => {
    const { rows: [app] } = await db.query(`SELECT a.status, a.uproject_id, p.funding_usd FROM university_application a
      JOIN university_project p USING (uproject_id) WHERE a.application_id = $1 FOR UPDATE OF a, p`, [aid]);
    if (!app) return { ok: false, notFound: true };
    if (app.status !== 'approved') return fail('Approve the application before adding milestones.');
    if (app.funding_usd == null) return fail('Set the project’s funding on /admin/projects first.');
    // Everything promised on this project (all its applications) plus this one.
    const { rows: [sum] } = await db.query(`SELECT COALESCE(sum(m.funding_usd), 0) + $2::numeric AS total,
        COALESCE(sum(m.funding_usd), 0) + $2::numeric > $3::numeric AS over,
        (SELECT COALESCE(max(milestone_no), 0) + 1 FROM milestone WHERE application_id = $4) AS next_no
      FROM milestone m JOIN university_application a USING (application_id) WHERE a.uproject_id = $1`,
    [app.uproject_id, amount, app.funding_usd, aid]);
    if (sum.over) {
      return fail(`That would promise $${Number(sum.total).toLocaleString('en-US')} in total, more than the project’s $${Number(app.funding_usd).toLocaleString('en-US')}.`,
        { errors: { funding_usd: true } });
    }
    const { rows: [m] } = await db.query(`INSERT INTO milestone (application_id, milestone_no, title, due_date, funding_usd)
      VALUES ($1, $2, $3, $4, $5) RETURNING milestone_id, milestone_no`, [aid, sum.next_no, title, due, amount]);
    await audit(db, { userId, action: 'milestone_add', table: 'milestone', recordId: m.milestone_id,
      details: { application_id: aid, milestone_no: m.milestone_no, funding_usd: amount }, ip });
    return { ok: true, milestoneNo: m.milestone_no };
  });
}

// Release rule (see the top of this file). Exported for the page's buttons.
function canRelease(m, applicationStatus) {
  if (m.status === 'released' || applicationStatus !== 'approved') return false;
  return m.status === 'approved' || Number(m.milestone_no) === 1;
}

// The three milestone steps share this: lock the milestone (and its
// application), check the step is allowed, change it, audit it.
async function milestoneStep({ milestoneId, applicationId, userId, ip }, check, apply, action) {
  const mid = id(milestoneId);
  return inTransaction(async (db) => {
    const { rows: [m] } = await db.query(`SELECT m.*, a.status AS app_status FROM milestone m
      JOIN university_application a USING (application_id)
      WHERE m.milestone_id = $1 AND m.application_id = $2 FOR UPDATE OF m, a`, [mid, id(applicationId)]);
    if (!m) return { ok: false, notFound: true };
    const problem = check(m);
    if (problem) return fail(problem);
    const details = await apply(db, m);
    await audit(db, { userId, action, table: 'milestone', recordId: mid, details: { milestone_no: m.milestone_no, ...details }, ip });
    return { ok: true, milestoneNo: m.milestone_no };
  });
}

// Staff paste in (or summarise) the progress report the team sent.
async function recordReport({ milestoneId, applicationId, report, userId, ip }) {
  const body = text(report, LIMITS.report);
  if (!body) return fail(`Paste in the team’s progress report (up to ${LIMITS.report} characters).`, { errors: { report: true } });
  return milestoneStep({ milestoneId, applicationId, userId, ip },
    (m) => (m.status !== 'open' && m.status !== 'reported' ? 'This milestone’s report was already approved.' : null),
    async (db, m) => {
      await db.query(`UPDATE milestone SET progress_report = $2, report_submitted_at = now(), status = 'reported' WHERE milestone_id = $1`, [m.milestone_id, body]);
      return { replaced: m.status === 'reported' };
    }, 'milestone_report');
}

async function approveReport({ milestoneId, applicationId, userId, ip }) {
  return milestoneStep({ milestoneId, applicationId, userId, ip },
    (m) => (m.status !== 'reported' ? 'Record the progress report before approving it.' : null),
    async (db, m) => {
      await db.query(`UPDATE milestone SET status = 'approved', report_approved_by = $2, report_approved_at = now() WHERE milestone_id = $1`, [m.milestone_id, userId]);
      return {};
    }, 'milestone_approve');
}

// Marks the money as sent. Staff send it outside the app (bank transfer);
// this records who released it and when.
async function releaseFunds({ milestoneId, applicationId, userId, ip }) {
  return milestoneStep({ milestoneId, applicationId, userId, ip },
    (m) => {
      if (m.status === 'released') return 'This milestone’s funds were already released.';
      if (m.app_status !== 'approved') return 'The application isn’t approved.';
      if (!canRelease(m, m.app_status)) return 'Approve this milestone’s progress report before releasing its funds.';
      return null;
    },
    async (db, m) => {
      await db.query(`UPDATE milestone SET status = 'released', funds_released_at = now(), released_by = $2 WHERE milestone_id = $1`, [m.milestone_id, userId]);
      return { funding_usd: m.funding_usd, before_report: m.status !== 'approved' };
    }, 'milestone_release');
}

module.exports = {
  TZ, PROJECT_STATUSES, LIMITS, TEAM_SIZE,
  listOpenProjects, getProject, createApplication,
  listProjects, listPillars, saveProject, setProjectStatus, listApplications, listCriteria,
  getPanel, saveScores, decide, addMilestone, recordReport, approveReport, releaseFunds, canRelease,
};
