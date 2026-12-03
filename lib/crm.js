// CRM for contact inquiries (/admin/inquiries). Owner: Michael (Heidi approved
// handing over routes/admin-inquiries.js and views/admin/inquiry-*.ejs).
//
// One contact per email address (contact.email is UNIQUE, and the public form
// upserts on it), so a repeat submitter is ONE contact with several inquiries.
// Status and owner belong to the contact; "responded" belongs to each inquiry.
//
// Status history is never written here: the contact_status_log trigger
// (db/schema.sql) writes it on every status change, and reads who did it from
// app.user_id, which saveContact sets for its transaction.
//
// "Needs a reply": an inquiry that isn't spam, has no first_response_at, and
// has waited MORE than 5 business days. Business days are counted in Honiara
// dates: every Monday-Friday after the day it arrived, up to and including
// today. So an inquiry from a Monday needs a reply from the Tuesday after next;
// one from a Saturday counts from the Monday. (No public holidays.)
// The rule lives in waitingSql (for filtering and counting in the database)
// and businessDaysBetween (the same rule in JS); a test checks they agree.
const { pool, query } = require('../db/pool');

const TZ = 'Pacific/Guadalcanal';
const REPLY_AFTER_DAYS = 5;
const PAGE_SIZE = 50;
const EXPORT_LIMIT = 5000;

const TYPES = {
  donor: 'Giving', funder: 'Funding', university: 'University partnership',
  business: 'Business partnership', volunteer_mentor: 'Volunteer or mentor', other: 'Other',
};
const STATUSES = { new: 'New', contacted: 'Contacted', in_conversation: 'In conversation', partner_donor: 'Partner/Donor', closed: 'Closed' };
const STAFF_ROLES = ['admin', 'editor', 'viewer'];

// ---------------------------------------------------------------------------
// Business days
// ---------------------------------------------------------------------------
const honiaraDate = (t) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(t));

// Mon-Fri dates after `from`'s Honiara date, up to and including `to`'s.
function businessDaysBetween(from, to) {
  const start = new Date(`${honiaraDate(from)}T00:00:00Z`);
  const end = new Date(`${honiaraDate(to)}T00:00:00Z`);
  let n = 0;
  for (let d = new Date(start.getTime() + 86400000); d <= end; d = new Date(d.getTime() + 86400000)) {
    const day = d.getUTCDay();
    if (day !== 0 && day !== 6) n += 1;
  }
  return n;
}
const needsReply = ({ submittedAt, firstResponseAt, isSpam = false, now = new Date() }) =>
  !isSpam && !firstResponseAt && businessDaysBetween(submittedAt, now) > REPLY_AFTER_DAYS;

// The same count in SQL, for inquiry alias `i` and a timestamptz parameter.
const waitingSql = (nowParam) => `(SELECT count(*)::int FROM generate_series(
    (i.submitted_at AT TIME ZONE '${TZ}')::date + 1, (${nowParam}::timestamptz AT TIME ZONE '${TZ}')::date, interval '1 day') AS d
  WHERE extract(isodow FROM d) < 6)`;
const needsReplySql = (nowParam) => `(NOT i.is_spam AND i.first_response_at IS NULL AND ${waitingSql(nowParam)} > ${REPLY_AFTER_DAYS})`;

// ---------------------------------------------------------------------------
// Filters: anything not on these lists is ignored, never passed to SQL.
// ---------------------------------------------------------------------------
function parseFilters(src = {}) {
  const one = (v) => (Array.isArray(v) ? v[0] : v);
  const str = (v) => (typeof one(v) === 'string' ? one(v).trim() : '');
  const f = {};
  if (TYPES[str(src.type)]) f.type = str(src.type);
  if (STATUSES[str(src.status)]) f.status = str(src.status);
  if (/^[a-z0-9-]{1,50}$/.test(str(src.pillar))) f.pillar = str(src.pillar);
  const owner = str(src.owner);
  if (owner === 'none' || /^[1-9]\d{0,9}$/.test(owner)) f.owner = owner;
  if (str(src.needs_reply) === '1') f.needs_reply = '1';
  if (str(src.spam) === '1') f.spam = '1';
  const q = str(src.q).slice(0, 100);
  if (q) f.q = q;
  return f;
}
const pageOf = (src = {}) => Math.min(100000, Math.max(1, parseInt(Array.isArray(src.page) ? src.page[0] : src.page, 10) || 1));

// WHERE clause for the filters. $1 is always "now".
function whereFor(f, now) {
  const params = [now];
  const add = (v) => { params.push(v); return `$${params.length}`; };
  const where = [];
  if (!f.spam) where.push('NOT i.is_spam');
  if (f.type) where.push(`i.inquiry_type = ${add(f.type)}`);
  if (f.status) where.push(`c.status = ${add(f.status)}`);
  if (f.pillar) where.push(`EXISTS (SELECT 1 FROM inquiry_pillar ip JOIN pillar p USING (pillar_id) WHERE ip.inquiry_id = i.inquiry_id AND p.slug = ${add(f.pillar)})`);
  if (f.owner === 'none') where.push('c.owner_user_id IS NULL');
  else if (f.owner) where.push(`c.owner_user_id = ${add(Number(f.owner))}`);
  if (f.needs_reply) where.push(needsReplySql('$1'));
  if (f.q) {
    const like = add(`%${f.q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`);
    where.push(`(c.email ILIKE ${like} OR concat_ws(' ', c.first_name, c.last_name) ILIKE ${like})`);
  }
  return { sql: where.length ? `WHERE ${where.join(' AND ')}` : '', params };
}

const LIST_COLUMNS = `
  i.inquiry_id, i.inquiry_type, i.submitted_at, i.first_response_at, i.is_spam,
  c.contact_id, c.first_name, c.last_name, c.email, c.status, o.name AS organization,
  u.full_name AS owner_name, c.owner_user_id,
  ARRAY(SELECT p.name FROM inquiry_pillar ip JOIN pillar p USING (pillar_id) WHERE ip.inquiry_id = i.inquiry_id ORDER BY p.sort_order) AS pillars,
  ${waitingSql('$1')} AS waiting_days, ${needsReplySql('$1')} AS needs_reply`;
const LIST_FROM = `
  FROM inquiry i JOIN contact c USING (contact_id)
  LEFT JOIN organization o ON o.org_id = c.org_id
  LEFT JOIN app_user u ON u.user_id = c.owner_user_id`;

async function listInquiries({ filters = {}, page = 1, now = new Date() } = {}) {
  const { sql, params } = whereFor(filters, now);
  // $1 ("now") is only used by some filters; the CTE gives it a type always.
  const { rows: [{ total }] } = await query(
    `WITH args AS (SELECT $1::timestamptz AS now) SELECT count(*)::int AS total ${LIST_FROM} CROSS JOIN args ${sql}`, params);
  const { rows } = await query(
    `SELECT ${LIST_COLUMNS} ${LIST_FROM} ${sql} ORDER BY i.submitted_at DESC, i.inquiry_id DESC
      LIMIT ${PAGE_SIZE} OFFSET ${(page - 1) * PAGE_SIZE}`, params);
  return { rows, total, page, pageSize: PAGE_SIZE, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)) };
}

async function countNeedsReply(now = new Date()) {
  const { rows: [r] } = await query(`SELECT count(*)::int AS n FROM inquiry i WHERE ${needsReplySql('$1')}`, [now]);
  return r.n;
}

// Active staff who can own a contact.
async function listStaff() {
  const { rows } = await query(
    `SELECT user_id, full_name, role FROM app_user WHERE is_active AND role = ANY($1) ORDER BY full_name, user_id`, [STAFF_ROLES]);
  return rows;
}
async function listPillars() {
  return (await query(`SELECT slug, name FROM pillar ORDER BY sort_order, name`)).rows;
}

// ---------------------------------------------------------------------------
// Record page
// ---------------------------------------------------------------------------
async function getRecord(inquiryId, now = new Date()) {
  const { rows: [inq] } = await query(`
    SELECT i.*, ${waitingSql('$2')} AS waiting_days, ${needsReplySql('$2')} AS needs_reply,
           c.first_name, c.last_name, c.email, c.phone, c.role_title, c.country_code, c.state_region,
           c.status, c.owner_user_id, c.org_id, c.consent_to_contact, c.consent_at, c.newsletter_opt_in, c.unsubscribed_at,
           o.name AS organization, u.full_name AS owner_name,
           ARRAY(SELECT p.name FROM inquiry_pillar ip JOIN pillar p USING (pillar_id) WHERE ip.inquiry_id = i.inquiry_id ORDER BY p.sort_order) AS pillars,
           ARRAY(SELECT s.name FROM inquiry_support_type ist JOIN support_type s USING (support_type_id) WHERE ist.inquiry_id = i.inquiry_id ORDER BY s.support_type_id) AS support
      FROM inquiry i JOIN contact c USING (contact_id)
      LEFT JOIN organization o ON o.org_id = c.org_id
      LEFT JOIN app_user u ON u.user_id = c.owner_user_id
     WHERE i.inquiry_id = $1`, [inquiryId, now]);
  if (!inq) return null;
  const cid = inq.contact_id;

  const [inquiries, history, notes, emails, orgContacts] = await Promise.all([
    query(`SELECT i.inquiry_id, i.inquiry_type, i.submitted_at, i.first_response_at, i.is_spam, i.message FROM inquiry i
            WHERE i.contact_id = $1 ORDER BY i.submitted_at DESC, i.inquiry_id DESC`, [cid]),
    query(`SELECT h.from_status, h.to_status, h.changed_at, u.full_name AS by_name FROM contact_status_history h
             LEFT JOIN app_user u ON u.user_id = h.changed_by WHERE h.contact_id = $1 ORDER BY h.changed_at DESC, h.history_id DESC`, [cid]),
    query(`SELECT n.note_id, n.body, n.created_at, u.full_name AS author FROM contact_note n JOIN app_user u ON u.user_id = n.author_id
            WHERE n.contact_id = $1 ORDER BY n.created_at DESC, n.note_id DESC`, [cid]),
    // Emails to this contact: by contact, by one of their inquiries, or by address.
    query(`SELECT e.email_id, e.template, e.subject, e.status, e.to_address, e.inquiry_id, COALESCE(e.sent_at, e.approved_at) AS at
             FROM email_log e
            WHERE (e.contact_id = $1 OR e.inquiry_id IN (SELECT inquiry_id FROM inquiry WHERE contact_id = $1) OR e.to_address = $2)
              AND NOT (e.template = 'reply' AND e.status IN ('draft', 'approved')) -- a reply being written isn't sent yet
            ORDER BY at DESC NULLS LAST, e.email_id DESC`, [cid, inq.email]),
    inq.org_id
      ? query(`SELECT c.contact_id, c.first_name, c.last_name, c.email, c.role_title,
                      (SELECT max(inquiry_id) FROM inquiry WHERE contact_id = c.contact_id AND NOT is_spam) AS latest_inquiry_id
                 FROM contact c WHERE c.org_id = $1 AND c.contact_id <> $2 ORDER BY c.last_name, c.first_name, c.contact_id`, [inq.org_id, cid])
      : Promise.resolve({ rows: [] }),
  ]);

  const timeline = [
    ...inquiries.rows.map((r) => ({ kind: 'inquiry', at: r.submitted_at, ...r, current: r.inquiry_id === inq.inquiry_id })),
    ...history.rows.map((r) => ({ kind: 'status', at: r.changed_at, ...r })),
    ...notes.rows.map((r) => ({ kind: 'note', at: r.created_at, ...r })),
    ...emails.rows.map((r) => ({ kind: 'email', ...r })),
  ];
  // Newest first; an unsent email draft (no date) goes last.
  const ts = (x) => (x.at ? new Date(x.at).getTime() : Number.MIN_SAFE_INTEGER);
  timeline.sort((a, b) => ts(b) - ts(a));

  // The last owner email for this inquiry, so the page can say it failed.
  const { rows: [ownerEmail] } = await query(
    `SELECT status, to_address, created FROM (SELECT status, to_address, email_id AS created FROM email_log
      WHERE inquiry_id = $1 AND template = 'owner_assigned' ORDER BY email_id DESC LIMIT 1) x`, [inquiryId]);

  return { inquiry: inq, timeline, notes: notes.rows, orgContacts: orgContacts.rows, inquiryCount: inquiries.rows.length, ownerEmail: ownerEmail || null };
}

// ---------------------------------------------------------------------------
// Changes. Each returns { ok: true, ... } or { ok: false, error }.
// ---------------------------------------------------------------------------
const audit = (db, { userId, action, table, recordId, details, ip }) => db.query(
  `INSERT INTO audit_log (user_id, action, table_name, record_id, details, ip_address) VALUES ($1, $2, $3, $4, $5, $6)`,
  [userId, action, table, recordId == null ? null : String(recordId), details, ip || null]);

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

// Status and owner, saved together. Only what changed is written and audited.
async function saveContact({ inquiryId, userId, status, ownerId, ip }) {
  if (!STATUSES[status]) return { ok: false, error: 'Choose a status.' };
  const owner = ownerId === '' || ownerId == null ? null : /^[1-9]\d{0,9}$/.test(String(ownerId)) ? Number(ownerId) : NaN;
  if (Number.isNaN(owner)) return { ok: false, error: 'Choose an owner from the list.' };
  return inTransaction(async (db) => {
    const { rows: [c] } = await db.query(
      `SELECT c.contact_id, c.status, c.owner_user_id FROM contact c JOIN inquiry i USING (contact_id) WHERE i.inquiry_id = $1 FOR UPDATE OF c`, [inquiryId]);
    if (!c) return { ok: false, notFound: true };
    if (owner !== null) {
      const { rows: [u] } = await db.query(`SELECT 1 FROM app_user WHERE user_id = $1 AND is_active AND role = ANY($2)`, [owner, STAFF_ROLES]);
      if (!u) return { ok: false, error: 'Choose an owner from the list.' };
    }
    const changed = [];
    if (c.status === status && c.owner_user_id === owner) return { ok: true, changed };
    // The status trigger reads this to fill contact_status_history.changed_by.
    await db.query(`SELECT set_config('app.user_id', $1, true)`, [String(userId)]);
    await db.query(`UPDATE contact SET status = $2, owner_user_id = $3, updated_at = now() WHERE contact_id = $1`, [c.contact_id, status, owner]);
    if (c.status !== status) {
      changed.push('status');
      await audit(db, { userId, action: 'crm_status', table: 'contact', recordId: c.contact_id, details: { inquiry_id: inquiryId, from: c.status, to: status }, ip });
    }
    if (c.owner_user_id !== owner) {
      changed.push('owner');
      await audit(db, { userId, action: 'crm_owner', table: 'contact', recordId: c.contact_id, details: { inquiry_id: inquiryId, from: c.owner_user_id, to: owner }, ip });
    }
    return { ok: true, changed };
  });
}

async function markResponded({ inquiryId, userId, ip }) {
  return inTransaction(async (db) => {
    const { rows: [i] } = await db.query(
      `UPDATE inquiry SET first_response_at = now() WHERE inquiry_id = $1 AND first_response_at IS NULL RETURNING inquiry_id`, [inquiryId]);
    if (!i) {
      const { rowCount } = await db.query(`SELECT 1 FROM inquiry WHERE inquiry_id = $1`, [inquiryId]);
      return rowCount ? { ok: true, already: true } : { ok: false, notFound: true };
    }
    await audit(db, { userId, action: 'crm_responded', table: 'inquiry', recordId: inquiryId, details: {}, ip });
    return { ok: true };
  });
}

async function inquiryWorkEnabled() {
  // Existing CRM reads and the directory work during a rolling release
  // before the additive inquiry-work migration is applied.
  const { rows: [row] } = await query("SELECT to_regclass('public.inquiry_work') IS NOT NULL AS enabled");
  return row.enabled;
}

async function getInquiryWork(inquiryId, db = { query }) {
  const { rows: [work] } = await db.query(
    `SELECT i.inquiry_id, i.is_spam, c.first_name, c.last_name, c.email,
            EXISTS (SELECT 1 FROM university_application a WHERE a.inquiry_id = i.inquiry_id) AS is_application,
            w.approved_at, staff.full_name AS approved_by_name, w.project_id, w.business_id
       FROM inquiry i JOIN contact c USING (contact_id)
       LEFT JOIN inquiry_work w USING (inquiry_id)
       LEFT JOIN app_user staff ON staff.user_id = w.approved_by
      WHERE i.inquiry_id = $1`, [inquiryId]);
  return work || null;
}

async function listInquiryWorkSources() {
  if (!await inquiryWorkEnabled()) return [];
  const { rows } = await query(
    'SELECT inquiry_id, project_id, business_id FROM inquiry_work WHERE project_id IS NOT NULL OR business_id IS NOT NULL'
  );
  return rows;
}

async function lockInquiryWork(inquiryId, db) {
  // The inquiry exists before its approval row. Lock it first so two staff
  // cannot approve or convert the same inquiry at the same time.
  const { rowCount } = await db.query('SELECT 1 FROM inquiry WHERE inquiry_id = $1 FOR UPDATE', [inquiryId]);
  return rowCount ? getInquiryWork(inquiryId, db) : null;
}

function inquiryWorkRestriction(work) {
  if (work.is_spam) return 'An inquiry marked as spam can’t be used to create a project or business.';
  if (work.is_application) return 'This university application is already linked to a project.';
  return null;
}

async function approveInquiryWork({ inquiryId, userId, ip }) {
  return inTransaction(async (db) => {
    const work = await lockInquiryWork(inquiryId, db);
    if (!work) return { ok: false, notFound: true };
    const error = inquiryWorkRestriction(work);
    if (error) return { ok: false, error };
    if (work.approved_at) return { ok: true, already: true };

    await db.query('INSERT INTO inquiry_work (inquiry_id, approved_by) VALUES ($1, $2)', [inquiryId, userId]);
    await audit(db, { userId, action: 'crm_work_approve', table: 'inquiry', recordId: inquiryId, details: {}, ip });
    return { ok: true };
  });
}

async function listActiveProjects() {
  const { rows } = await query('SELECT project_id, name FROM project WHERE status = $1 ORDER BY name, project_id', ['active']);
  return rows;
}

async function createInquiryWork({ inquiryId, userId, kind, values, ip }) {
  const name = typeof values.name === 'string' ? values.name.trim() : '';
  const summary = typeof values.summary === 'string' ? values.summary.trim() : '';
  const isBusiness = kind === 'business';
  const projectId = typeof values.project_id === 'string' && /^[1-9]\d{0,9}$/.test(values.project_id)
    ? Number(values.project_id) : 0;
  const pillar = typeof values.pillar === 'string' ? values.pillar : '';
  const errors = {};
  if (!name || name.length > 120 || name.includes('\0')) errors.name = 'Enter a name of up to 120 characters.';
  if (summary.length > 300 || summary.includes('\0')) errors.summary = 'Keep the description to 300 characters or fewer.';
  if (isBusiness && (!projectId || projectId > 2147483647)) errors.project_id = 'Choose a related project.';
  if (!isBusiness && !pillar) errors.pillar = 'Choose a pillar.';

  return inTransaction(async (db) => {
    const work = await lockInquiryWork(inquiryId, db);
    if (!work) return { ok: false, notFound: true };
    if (work.project_id || work.business_id) return { ok: true, already: true };
    const error = inquiryWorkRestriction(work) || (!work.approved_at ? 'Approve the inquiry before creating a record.' : null);
    if (error) return { ok: false, error };
    if (Object.keys(errors).length) return { ok: false, errors };

    const slugBase = name.normalize('NFKD').replace(/\p{Mark}/gu, '').toLowerCase()
      .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 100).replace(/-+$/g, '');
    const slug = `${slugBase || kind}-inquiry-${inquiryId}`;
    const { rows: [created] } = isBusiness
      ? await db.query(
        `INSERT INTO business (project_id, pillar_id, name, slug, what_it_does, status, is_public)
         SELECT project_id, pillar_id, $2, $3, $4, 'startup', false FROM project WHERE project_id = $1 AND status = 'active'
         ON CONFLICT (slug) DO NOTHING RETURNING business_id AS id`, [projectId, name, slug, summary || null])
      : await db.query(
        `INSERT INTO project (pillar_id, name, slug, summary, status, is_public)
         SELECT pillar_id, $2, $3, $4, 'active', false FROM pillar WHERE slug = $1
         ON CONFLICT (slug) DO NOTHING RETURNING project_id AS id`, [pillar, name, slug, summary || null]);
    if (!created) return { ok: false, errors: isBusiness
      ? { project_id: 'Choose an active project, or change the name if the record already exists.' }
      : { pillar: 'Choose a listed pillar, or change the name if the record already exists.' } };

    await db.query(
      `UPDATE inquiry_work SET project_id = $2, business_id = $3, converted_by = $4, converted_at = now() WHERE inquiry_id = $1`,
      [inquiryId, isBusiness ? null : created.id, isBusiness ? created.id : null, userId]);
    await audit(db, {
      userId, action: 'crm_work_create', table: kind, recordId: created.id, details: { inquiry_id: inquiryId }, ip,
    });
    return { ok: true };
  });
}

const NOTE_MAX = 4000;
async function addNote({ inquiryId, userId, body, ip }) {
  const text = typeof body === 'string' ? body.trim() : '';
  if (!text) return { ok: false, error: 'Write the note first.' };
  if (text.length > NOTE_MAX) return { ok: false, error: `Keep the note under ${NOTE_MAX.toLocaleString('en')} characters.` };
  return inTransaction(async (db) => {
    const { rows: [i] } = await db.query(`SELECT contact_id FROM inquiry WHERE inquiry_id = $1`, [inquiryId]);
    if (!i) return { ok: false, notFound: true };
    const { rows: [n] } = await db.query(
      `INSERT INTO contact_note (contact_id, author_id, body) VALUES ($1, $2, $3) RETURNING note_id`, [i.contact_id, userId, text]);
    // The note text stays in contact_note; the audit row says who and where.
    await audit(db, { userId, action: 'crm_note', table: 'contact_note', recordId: n.note_id, details: { contact_id: i.contact_id, inquiry_id: inquiryId, length: text.length }, ip });
    return { ok: true, noteId: n.note_id };
  });
}

const EMAIL_RE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]{2,}$/;
// A new contact at this inquiry's organization (staff-added: no consent recorded).
async function addOrgContact({ inquiryId, userId, name, email, role, ip }) {
  const n = typeof name === 'string' ? name.trim().replace(/\s+/g, ' ') : '';
  const e = typeof email === 'string' ? email.trim() : '';
  const r = typeof role === 'string' ? role.trim() : '';
  const errors = {};
  if (!n) errors.name = 'Enter their name.';
  const [first, ...rest] = n.split(' ');
  const last = rest.join(' ');
  if (first.length > 60 || last.length > 60) errors.name = 'Keep the name shorter.';
  if (!EMAIL_RE.test(e) || e.length > 254) errors.email = 'Enter an email address like name@example.org.';
  if (r.length > 100) errors.role = 'Keep the role under 100 characters.';
  if (Object.keys(errors).length) return { ok: false, errors, error: Object.values(errors)[0] };
  return inTransaction(async (db) => {
    const { rows: [i] } = await db.query(
      `SELECT c.org_id FROM inquiry i JOIN contact c USING (contact_id) WHERE i.inquiry_id = $1`, [inquiryId]);
    if (!i) return { ok: false, notFound: true };
    if (!i.org_id) return { ok: false, error: 'This contact isn’t linked to an organization.' };
    const { rows: [existing] } = await db.query(`SELECT contact_id, org_id FROM contact WHERE email = $1`, [e]);
    if (existing) {
      return { ok: false, errors: { email: 'x' }, error: existing.org_id === i.org_id
        ? 'That person is already a contact at this organization.'
        : 'A contact with this email already exists. Open their inquiry to link them.' };
    }
    const { rows: [c] } = await db.query(
      `INSERT INTO contact (email, first_name, last_name, org_id, role_title) VALUES ($1, $2, $3, $4, $5) RETURNING contact_id`,
      [e, first, last || null, i.org_id, r || null]);
    await audit(db, { userId, action: 'crm_contact_add', table: 'contact', recordId: c.contact_id, details: { org_id: i.org_id, inquiry_id: inquiryId }, ip });
    return { ok: true, contactId: c.contact_id };
  });
}

// ---------------------------------------------------------------------------
// CSV export (admins). Every cell is quoted; a cell that a spreadsheet would
// run as a formula (starts with = + - @, or a tab / carriage return) gets a
// leading apostrophe, so it's shown as text.
// ---------------------------------------------------------------------------
function csvCell(value) {
  let s = value == null ? '' : value instanceof Date ? value.toISOString() : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}
const CSV_HEADER = ['Inquiry ID', 'Received (UTC)', 'Name', 'Email', 'Organization', 'Type', 'Pillars', 'Status', 'Owner',
  'First response (UTC)', 'Business days waiting', 'Needs a reply', 'Spam'];

async function exportCsv({ filters = {}, userId, ip, now = new Date() }) {
  const { sql, params } = whereFor(filters, now);
  const { rows } = await query(
    `SELECT ${LIST_COLUMNS} ${LIST_FROM} ${sql} ORDER BY i.submitted_at DESC, i.inquiry_id DESC LIMIT ${EXPORT_LIMIT}`, params);
  const lines = [CSV_HEADER, ...rows.map((r) => [
    r.inquiry_id, r.submitted_at, [r.first_name, r.last_name].filter(Boolean).join(' '), r.email, r.organization,
    TYPES[r.inquiry_type], r.pillars.join('; '), STATUSES[r.status], r.owner_name, r.first_response_at,
    r.first_response_at ? '' : r.waiting_days, r.needs_reply ? 'yes' : 'no', r.is_spam ? 'yes' : 'no',
  ])].map((cells) => cells.map(csvCell).join(','));
  await audit({ query }, { userId, action: 'crm_export', table: 'inquiry', recordId: null, details: { filters, rows: rows.length, capped: rows.length === EXPORT_LIMIT }, ip });
  return { csv: `﻿${lines.join('\r\n')}\r\n`, rows: rows.length };
}

module.exports = {
  TYPES, STATUSES, PAGE_SIZE, REPLY_AFTER_DAYS, EXPORT_LIMIT, TZ,
  businessDaysBetween, needsReply, parseFilters, pageOf, csvCell,
  listInquiries, countNeedsReply, listStaff, listPillars, getRecord,
  inquiryWorkEnabled, getInquiryWork, listInquiryWorkSources, inquiryWorkRestriction,
  approveInquiryWork, createInquiryWork, listActiveProjects,
  saveContact, markResponded, addNote, addOrgContact, exportCsv,
};
