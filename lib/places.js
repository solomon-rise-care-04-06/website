// Projects and businesses ("places"): the admin list, create, edit and
// archive behind /admin/places (routes/admin-places.js). Owner: Michael.
//
// Field entries point at these rows, so nothing is ever deleted. "Archive"
// sets status = 'closed': the field app keeps the place (old entries and
// reports still show it) but leaves it out of the pick list for new entries
// (public/field/js/place-filter.js pickablePlaces). Every write sets
// updated_at = now(), which is how a phone's next sync (/api/field/bootstrap
// ?since=...) learns about the change.
//
// A business's "what it does" line has ONE edit path: Site content
// (lib/versions.js, /admin/content/businesses/:id), so its version history
// stays in one place. Here it is only typed once, when the business is
// created, and that first text goes through the same versions flow
// (saveDraft + publish), so it is version 1 of that history.
//
// The slug is made from the name when the place is created and then kept, so
// public links to /businesses/<slug> and the map don't break on a rename.
const { z } = require('zod');
const { pool, query } = require('../db/pool');
const versions = require('./versions');

// Solomon Islands, with a margin: Shortland Islands in the north-west to
// Anuta / Fataka in the south-east.
const BOUNDS = Object.freeze({ lat: [-12.5, -5.0], lng: [155.0, 170.5] });

const KINDS = Object.freeze({
  project: { table: 'project', idCol: 'project_id', label: 'project', statuses: ['active', 'paused', 'closed'] },
  business: { table: 'business', idCol: 'business_id', label: 'business', statuses: ['startup', 'operating', 'closed'] },
});
const STATUS_LABELS = Object.freeze({
  active: 'Active', paused: 'Paused', startup: 'Starting up', operating: 'Operating', closed: 'Closed (archived)',
});

const isKind = (k) => Object.prototype.hasOwnProperty.call(KINDS, k);

// ---------------------------------------------------------------------------
// Validation (zod). Form values arrive as strings; empty means "not set".
// ---------------------------------------------------------------------------
const blank = (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v);
const trimmed = (v) => (typeof v === 'string' ? v.trim() : v);
const optionalText = (max, label) => z.preprocess((v) => blank(trimmed(v)),
  z.string().max(max, `${label}: at most ${max} characters.`).refine((s) => !/[<>]/.test(s), `${label}: plain text only, no < or > signs.`).optional());
const idField = (msg) => z.preprocess((v) => blank(trimmed(v)), z.coerce.number({ error: msg }).int(msg).positive(msg));
const optionalId = (msg) => z.preprocess((v) => blank(trimmed(v)), z.coerce.number({ error: msg }).int(msg).positive(msg).optional());
const coord = (axis) => {
  const [lo, hi] = BOUNDS[axis];
  const name = axis === 'lat' ? 'Latitude' : 'Longitude';
  const msg = `${name} must be a number between ${lo} and ${hi} (inside Solomon Islands).`;
  return z.preprocess((v) => blank(trimmed(v)), z.coerce.number({ error: msg }).min(lo, msg).max(hi, msg).optional());
};
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const optionalDate = (label) => z.preprocess((v) => blank(trimmed(v)), z.string()
  .refine((d) => DAY.test(d) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d, `${label}: enter a date (YYYY-MM-DD).`)
  .optional());

const common = {
  name: z.preprocess(trimmed, z.string({ error: 'Enter a name.' }).min(1, 'Enter a name.').max(120, 'Name: at most 120 characters.')
    .refine((s) => !/[<>]/.test(s), 'Name: plain text only, no < or > signs.')),
  pillar_id: idField('Choose a pillar.'),
  province_id: optionalId('Choose a province from the list.'),
  latitude: coord('lat'),
  longitude: coord('lng'),
  is_public: z.preprocess((v) => v === 'on' || v === 'true' || v === true, z.boolean()),
};
const bothOrNeither = (v, ctx) => {
  if ((v.latitude === undefined) !== (v.longitude === undefined)) {
    const field = v.latitude === undefined ? 'latitude' : 'longitude';
    ctx.addIssue({ code: 'custom', path: [field], message: 'Enter both latitude and longitude, or leave both empty.' });
  }
};
const SCHEMAS = {
  project: z.object({
    ...common,
    summary: optionalText(300, 'Summary'),
    status: z.enum(KINDS.project.statuses, { error: 'Choose a status.' }),
  }).superRefine(bothOrNeither),
  business: z.object({
    ...common,
    project_id: idField('Choose the project that started this business.'),
    what_it_does: optionalText(300, 'What it does'),
    start_date: optionalDate('Start date'),
    self_sustain_target_sbd: z.preprocess((v) => blank(trimmed(v)), z.coerce.number({ error: 'Monthly target: enter a number of SBD, 0 or more.' })
      .min(0, 'Monthly target: enter a number of SBD, 0 or more.').max(9_999_999_999, 'Monthly target: that number is too large.').optional()),
    target_date: optionalDate('Target date'),
    status: z.enum(KINDS.business.statuses, { error: 'Choose a status.' }),
  }).superRefine(bothOrNeither),
};

// -> { values } or { errors: { field: message } } (first message per field)
function validate(kind, raw) {
  const out = SCHEMAS[kind].safeParse(raw || {});
  if (out.success) return { values: out.data };
  const errors = {};
  for (const issue of out.error.issues) {
    const field = String(issue.path[0] || 'form');
    if (!errors[field]) errors[field] = issue.message;
  }
  return { errors };
}

// "Auki Water Tanks" -> "auki-water-tanks"
function slugify(name) {
  return String(name || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 100) || 'place';
}
async function uniqueSlug(db, kind, name) {
  const base = slugify(name);
  const { rows } = await db.query(`SELECT slug FROM ${KINDS[kind].table} WHERE slug = $1 OR slug LIKE $2`, [base, `${base}-%`]);
  const taken = new Set(rows.map((r) => r.slug));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n += 1) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------
async function listPlaces(db = { query }) {
  const [projects, businesses] = await Promise.all([
    db.query(
      `SELECT p.project_id AS id, p.name, p.slug, p.status, p.is_public, pl.name AS pillar, pr.name AS province,
              (SELECT count(*)::int FROM business b WHERE b.project_id = p.project_id) AS businesses,
              (SELECT count(*)::int FROM field_entry e WHERE e.project_id = p.project_id) AS entries
         FROM project p JOIN pillar pl ON pl.pillar_id = p.pillar_id LEFT JOIN province pr ON pr.province_id = p.province_id
        ORDER BY (p.status = 'closed'), p.name`),
    db.query(
      `SELECT b.business_id AS id, b.name, b.slug, b.status, b.is_public, pl.name AS pillar, pr.name AS province,
              p.name AS project, (SELECT count(*)::int FROM field_entry e WHERE e.business_id = b.business_id) AS entries
         FROM business b JOIN pillar pl ON pl.pillar_id = b.pillar_id JOIN project p ON p.project_id = b.project_id
         LEFT JOIN province pr ON pr.province_id = b.province_id
        ORDER BY (b.status = 'closed'), b.name`),
  ]);
  return { projects: projects.rows, businesses: businesses.rows };
}

async function getPlace(kind, id, db = { query }) {
  if (!isKind(kind)) return null;
  const { table, idCol } = KINDS[kind];
  const { rows: [row] } = await db.query(
    `SELECT t.*, pl.name AS pillar_name, pr.name AS province_name${kind === 'business' ? ', p.name AS project_name' : ''}
       FROM ${table} t JOIN pillar pl ON pl.pillar_id = t.pillar_id LEFT JOIN province pr ON pr.province_id = t.province_id
       ${kind === 'business' ? 'JOIN project p ON p.project_id = t.project_id' : ''}
      WHERE t.${idCol} = $1`, [id]);
  if (!row) return null;
  return { ...row, id: row[idCol], kind };
}

// Choices for the forms. Parent projects: every project that isn't closed,
// plus the business's current one even if it is.
async function formOptions({ currentProjectId = null } = {}, db = { query }) {
  const [pillars, provinces, projects] = await Promise.all([
    db.query('SELECT pillar_id, name FROM pillar ORDER BY sort_order, name'),
    db.query('SELECT province_id, name FROM province ORDER BY name'),
    db.query(`SELECT project_id, name, status FROM project WHERE status IS DISTINCT FROM 'closed' OR project_id = $1 ORDER BY name`, [currentProjectId]),
  ]);
  return { pillars: pillars.rows, provinces: provinces.rows, projects: projects.rows };
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------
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

const audit = (db, { userId, action, table, id, details, ip }) => db.query(
  `INSERT INTO audit_log (user_id, action, table_name, record_id, details, ip_address) VALUES ($1, $2, $3, $4, $5, $6)`,
  [userId, action, table, String(id), JSON.stringify(details), ip || null]);

// The references the form points at must exist (a crafted request could
// send any number).
async function checkRefs(db, kind, v) {
  const errors = {};
  const exists = async (sql, id) => (await db.query(sql, [id])).rowCount > 0;
  if (!(await exists('SELECT 1 FROM pillar WHERE pillar_id = $1', v.pillar_id))) errors.pillar_id = 'Choose a pillar.';
  if (v.province_id !== undefined && !(await exists('SELECT 1 FROM province WHERE province_id = $1', v.province_id))) {
    errors.province_id = 'Choose a province from the list.';
  }
  if (kind === 'business' && !(await exists('SELECT 1 FROM project WHERE project_id = $1', v.project_id))) {
    errors.project_id = 'Choose the project that started this business.';
  }
  return errors;
}

// The columns each kind writes (what_it_does is not here: see the top).
const COLUMNS = {
  project: ['name', 'pillar_id', 'summary', 'province_id', 'latitude', 'longitude', 'status', 'is_public'],
  business: ['name', 'project_id', 'pillar_id', 'province_id', 'latitude', 'longitude', 'start_date',
    'self_sustain_target_sbd', 'target_date', 'status', 'is_public'],
};
const nullIfUnset = (v) => (v === undefined ? null : v);
// pg reads a DATE as local midnight, so use the local parts.
const dayOf = (d) => (d instanceof Date
  ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : d);
// Comparable form of a stored value, for the audit's before/after.
const comparable = (v) => {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return dayOf(v);
  if (typeof v === 'boolean') return v;
  const n = Number(v);
  return Number.isFinite(n) && String(v).trim() !== '' && /^-?\d/.test(String(v)) && !DAY.test(String(v)) ? n : String(v);
};

async function createPlace({ kind, raw, userId, ip, canPublishText = true }) {
  if (!isKind(kind)) return { ok: false, notFound: true };
  const parsed = validate(kind, raw);
  if (parsed.errors) return { ok: false, errors: parsed.errors };
  const v = parsed.values;
  let text = null;
  if (kind === 'business' && v.what_it_does) {
    const cleaned = versions.cleanText(v.what_it_does, versions.KINDS.business.maxLength());
    if (cleaned.error) return { ok: false, errors: { what_it_does: cleaned.error } };
    text = cleaned.text;
  }
  const out = await inTransaction(async (db) => {
    const errors = await checkRefs(db, kind, v);
    if (Object.keys(errors).length) return { ok: false, errors };
    // One create at a time per kind, so two staff adding "Auki Market" at
    // once get auki-market and auki-market-2, not a unique-index error.
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`place-slug-${kind}`]);
    const slug = await uniqueSlug(db, kind, v.name);
    const cols = COLUMNS[kind];
    const { rows: [row] } = await db.query(
      `INSERT INTO ${KINDS[kind].table} (slug, ${cols.join(', ')}, created_at, updated_at)
       VALUES ($1, ${cols.map((_, i) => `$${i + 2}`).join(', ')}, now(), now()) RETURNING ${KINDS[kind].idCol} AS id`,
      [slug, ...cols.map((c) => nullIfUnset(v[c]))]);
    await audit(db, {
      userId, ip, action: `${kind}_create`, table: KINDS[kind].table, id: row.id,
      details: { slug, ...Object.fromEntries(cols.map((c) => [c, nullIfUnset(v[c])])) },
    });
    return { ok: true, id: row.id, slug };
  });
  // The first "what it does" text: version 1 in Site content's history.
  if (out.ok && text) {
    const saved = await versions.saveDraft({ kind: 'business', id: out.id, text, userId, ip });
    out.textStatus = 'draft';
    if (saved.ok && canPublishText) {
      const published = await versions.publish({ kind: 'business', id: out.id, userId, ip });
      if (published.ok) out.textStatus = 'published';
    }
  }
  return out;
}

async function updatePlace({ kind, id, raw, userId, ip }) {
  if (!isKind(kind)) return { ok: false, notFound: true };
  const parsed = validate(kind, raw);
  if (parsed.errors) return { ok: false, errors: parsed.errors };
  const v = parsed.values;
  return inTransaction(async (db) => {
    const { table, idCol } = KINDS[kind];
    const { rows: [before] } = await db.query(`SELECT * FROM ${table} WHERE ${idCol} = $1 FOR UPDATE`, [id]);
    if (!before) return { ok: false, notFound: true };
    const errors = await checkRefs(db, kind, v);
    if (Object.keys(errors).length) return { ok: false, errors };
    const cols = COLUMNS[kind];
    const changes = {};
    for (const c of cols) {
      const a = comparable(before[c]);
      const b = comparable(nullIfUnset(v[c]));
      if (a !== b) changes[c] = [a, b];
    }
    if (!Object.keys(changes).length) return { ok: true, unchanged: true };
    await db.query(
      `UPDATE ${table} SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')}, updated_at = now() WHERE ${idCol} = $1`,
      [id, ...cols.map((c) => nullIfUnset(v[c]))]);
    await audit(db, { userId, ip, action: `${kind}_edit`, table, id, details: { changes } });
    return { ok: true, changes };
  });
}

// Archive = status 'closed'. Kept, never deleted.
async function archivePlace({ kind, id, userId, ip }) {
  if (!isKind(kind)) return { ok: false, notFound: true };
  return inTransaction(async (db) => {
    const { table, idCol } = KINDS[kind];
    const { rows: [before] } = await db.query(`SELECT status FROM ${table} WHERE ${idCol} = $1 FOR UPDATE`, [id]);
    if (!before) return { ok: false, notFound: true };
    if (before.status === 'closed') return { ok: true, unchanged: true };
    await db.query(`UPDATE ${table} SET status = 'closed', updated_at = now() WHERE ${idCol} = $1`, [id]);
    await audit(db, { userId, ip, action: `${kind}_archive`, table, id, details: { status: [before.status, 'closed'] } });
    return { ok: true };
  });
}

module.exports = {
  KINDS, STATUS_LABELS, BOUNDS, isKind, dayOf,
  validate, slugify, listPlaces, getPlace, formOptions, createPlace, updatePlace, archivePlace,
};
