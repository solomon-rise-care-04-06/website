// Team, partners and governance documents for the public site. Owner: Michael.
// Admin pages: routes/admin-public-site.js (/admin/site/...). Public pages:
// renderPage() below, called by donor-site/app.js for every page.
//
// Draft -> publish: lib/versions.js handles one text column per item, which
// doesn't fit rows with several fields and a file. So these publish directly,
// and the gate is show/hide: a new row starts hidden, nothing appears on the
// public site until an editor or admin ticks "Show", and every change writes
// an audit_log row with the before and after values.
//
// Delete: only a hidden row that nothing references may be deleted (a team
// member; a document no funding chart cites). Partners are CRM organizations
// that inquiries point at, so they are never deleted here, only hidden.
//
// On the public pages, Ash's markup marks where each list goes:
//   <!-- list:team -->built-in HTML<!-- /list:team -->
// With rows to show, the region becomes the list (written with Ash's existing
// classes, no new styles). With none, or if the database is down, the
// built-in HTML stays, so every page looks exactly as before until staff
// show something.
const crypto = require('crypto');
const { z } = require('zod');
const { pool, query } = require('../db/pool');
const { renderBlocks, escapeHtml } = require('./public-blocks');

const esc = escapeHtml;

// ---------------------------------------------------------------------------
// Field rules (zod 4). Blank inputs become undefined; checkboxes are "on".
// ---------------------------------------------------------------------------
const blank = (v) => (typeof v === 'string' && v.trim() === '' ? undefined : typeof v === 'string' ? v.trim() : v);
// Forms send '' for an empty field, so the blank -> undefined step must run
// BEFORE .optional() is checked: req()/opt() wrap the whole thing.
const req = (schema) => z.preprocess(blank, schema);
const opt = (schema) => z.preprocess(blank, schema.optional());
const plain = (max, label) => z.string({ error: `Enter ${label}.` })
  .max(max, { error: `${label[0].toUpperCase()}${label.slice(1)} can be at most ${max} characters.` })
  .refine((t) => !/[<>]/.test(t), { error: 'Use plain text only: no < or > signs.' })
  // eslint-disable-next-line no-control-regex
  .refine((t) => !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(t), { error: 'The text has hidden control characters. Retype it.' });
const checkbox = z.preprocess((v) => v === 'on' || v === true || v === 'true', z.boolean());

const CONTACT_TYPES = { donor: 'Giving and donations', university: 'Universities and student teams', business: 'Businesses and community partners', general: 'General questions' };
const ORG_TYPES = { foundation: 'Foundation', church: 'Church', university: 'University', business: 'Business', government: 'Government', nonprofit: 'Non-profit', other: 'Other' };
// annual_report..policy are the choices; governance and legal are older rows.
const DOC_TYPES = { annual_report: 'Annual report', financial_statement: 'Financial statement', bylaws: 'Bylaws', policy: 'Policy', governance: 'Governance', legal: 'Legal' };
const DOC_CHOICES = ['annual_report', 'financial_statement', 'bylaws', 'policy'];

const enumOf = (values, msg) => z.enum(values, { error: msg });

const KINDS = Object.freeze({
  team: {
    audit: 'team', table: 'team_member', idCol: 'team_member_id', label: 'team member', title: 'Team',
    file: 'photo', fileCol: 'photo_s3_key', fileLabel: 'Photo',
    schema: z.object({
      full_name: req(plain(100, 'a name')),
      title: opt(plain(100, 'a title')),
      bio: opt(plain(600, 'a short bio')),
      is_board: checkbox,
      is_named_contact: checkbox,
      contact_for_type: opt(enumOf(Object.keys(CONTACT_TYPES), 'Choose what people contact them about.')),
      public_email: opt(z.email({ error: 'Enter a valid email address, or leave it empty.' }).max(255)),
      sort_order: z.preprocess((v) => (blank(v) === undefined ? 0 : Number(v)),
        z.number({ error: 'Order must be a whole number from 0 to 999.' }).int({ error: 'Order must be a whole number from 0 to 999.' })
          .min(0, { error: 'Order must be a whole number from 0 to 999.' }).max(999, { error: 'Order must be a whole number from 0 to 999.' })),
      is_visible: checkbox,
    }).superRefine((v, ctx) => {
      if (v.is_named_contact && !v.contact_for_type) {
        ctx.addIssue({ code: 'custom', path: ['contact_for_type'], message: 'Choose what people contact them about.' });
      }
    }),
    columns: ['full_name', 'title', 'bio', 'is_board', 'is_named_contact', 'contact_for_type', 'public_email', 'sort_order', 'is_visible'],
    visibleCol: 'is_visible',
  },
  partners: {
    audit: 'partner', table: 'organization', idCol: 'org_id', label: 'partner', title: 'Partners',
    file: 'logo', fileCol: 'logo_s3_key', fileLabel: 'Logo',
    schema: z.object({
      name: req(plain(150, 'a name')),
      org_type: opt(enumOf(Object.keys(ORG_TYPES), 'Choose a type, or leave it empty.')),
      website: z.preprocess((v) => {
        const t = blank(v);
        return t && !/^[a-z][a-z0-9+.-]*:/i.test(t) ? `https://${t}` : t;
      }, z.string().max(200, { error: 'The web address can be at most 200 characters.' })
        .refine((u) => { try { const x = new URL(u); return x.protocol === 'https:' && !x.username && !x.password && x.hostname.includes('.'); } catch { return false; } },
          { error: 'Enter a web address starting with https://, or leave it empty.' }).optional()),
      is_public_partner: checkbox,
    }),
    columns: ['name', 'org_type', 'website', 'is_public_partner'],
    visibleCol: 'is_public_partner',
  },
  documents: {
    audit: 'document', table: 'governance_document', idCol: 'document_id', label: 'document', title: 'Documents',
    file: 'pdf', fileCol: 's3_key', fileLabel: 'PDF file',
    schema: z.object({
      title: req(plain(150, 'a title')),
      doc_type: req(enumOf(Object.keys(DOC_TYPES), 'Choose the type of document.')),
      fiscal_year: z.preprocess((v) => (blank(v) === undefined ? undefined : Number(v)),
        z.number({ error: 'Year must be like 2025.' }).int({ error: 'Year must be like 2025.' })
          .min(2000, { error: 'Year must be 2000 or later.' }).max(2100, { error: 'Year must be like 2025.' }).optional()),
      is_public: checkbox,
    }),
    columns: ['title', 'doc_type', 'fiscal_year', 'is_public'],
    visibleCol: 'is_public',
  },
});
const isKind = (k) => Object.prototype.hasOwnProperty.call(KINDS, k);

// raw form -> { values } or { errors: { field: message } } (first per field).
function validate(kind, raw) {
  const out = KINDS[kind].schema.safeParse(raw || {});
  if (out.success) {
    const values = {};
    for (const col of KINDS[kind].columns) values[col] = out.data[col] ?? null;
    return { values };
  }
  const errors = {};
  for (const issue of out.error.issues) {
    const key = issue.path[0] ?? 'form';
    if (!errors[key]) errors[key] = issue.message;
  }
  return { errors };
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------
const SELECT = {
  team: `SELECT team_member_id AS id, * FROM team_member`,
  partners: `SELECT org_id AS id, * FROM organization`,
  documents: `SELECT d.document_id AS id, d.*, u.full_name AS uploaded_by_name,
                     EXISTS (SELECT 1 FROM fund_allocation a WHERE a.source_document_id = d.document_id) AS is_referenced
                FROM governance_document d LEFT JOIN app_user u ON u.user_id = d.uploaded_by`,
};
const ORDER = {
  team: 'ORDER BY sort_order, full_name, team_member_id',
  partners: 'ORDER BY is_public_partner DESC, name, org_id',
  documents: 'ORDER BY d.fiscal_year DESC NULLS LAST, d.title, d.document_id',
};

async function list(kind, db = { query }) {
  return (await db.query(`${SELECT[kind]} ${ORDER[kind]}`)).rows;
}

async function get(kind, id, db = { query }) {
  if (!/^[1-9]\d{0,9}$/.test(String(id)) || Number(id) > 2147483647) return null;
  const where = kind === 'documents' ? 'd.document_id' : KINDS[kind].idCol;
  return (await db.query(`${SELECT[kind]} WHERE ${where} = $1`, [Number(id)])).rows[0] || null;
}

// ---------------------------------------------------------------------------
// Changing. Each in one transaction with the row locked; the stored file is
// written first and the old one removed only after the commit, so a failure
// never leaves a row pointing at a missing file.
// ---------------------------------------------------------------------------
const audit = (db, userId, action, table, recordId, details, ip) => db.query(
  `INSERT INTO audit_log (user_id, action, table_name, record_id, details, ip_address)
   VALUES ($1, $2, $3, $4, $5, $6)`,
  [userId, action, table, String(recordId), JSON.stringify(details), ip || null]);

async function inTransaction(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

const fileKey = (kind, id, ext, title = '') => {
  const rand = crypto.randomBytes(6).toString('hex');
  if (kind === 'documents') {
    const slug = String(title).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'document';
    return `docs/${id}-${slug}-${rand}.${ext}`;
  }
  return `site/${kind}/${id}-${rand}.${ext}`;
};

// { kind, values, file?: {data, contentType, ext, bytes}, userId, ip, storage }
async function create({ kind, values, file, userId, ip, storage }) {
  const k = KINDS[kind];
  const cols = [...k.columns];
  const vals = cols.map((c) => values[c]);
  if (kind === 'documents') {
    // s3_key is NOT NULL: hold the row with a placeholder key, then set the
    // real one (it carries the id) in the same transaction.
    cols.push('s3_key', 'file_bytes', 'uploaded_by', 'published_at');
    vals.push('pending', file.bytes, userId, values.is_public ? new Date() : null);
  }
  const placeholders = vals.map((_, i) => `$${i + 1}`).join(', ');
  let written = null;
  try {
    return await inTransaction(async (db) => {
      const { rows: [row] } = await db.query(
        `INSERT INTO ${k.table} (${cols.join(', ')}) VALUES (${placeholders}) RETURNING ${k.idCol} AS id`, vals);
      let key = null;
      if (file) {
        key = fileKey(kind, row.id, file.ext, values.title);
        await storage.putObject(key, file.data, file.contentType);
        written = key;
        await db.query(`UPDATE ${k.table} SET ${k.fileCol} = $2 WHERE ${k.idCol} = $1`, [row.id, key]);
      }
      await audit(db, userId, `${k.audit}_create`, k.table, row.id, { values, file: key ? { key, bytes: file.data.length } : null }, ip);
      return { ok: true, id: row.id };
    });
  } catch (error) {
    if (written) await storage.deleteObject(written).catch(() => {});
    throw error;
  }
}

// Saves changed fields and (optionally) a new file. No change -> no write, no audit.
async function update({ kind, id, values, file, userId, ip, storage }) {
  const k = KINDS[kind];
  let written = null;
  let oldKey = null;
  try {
    const out = await inTransaction(async (db) => {
      const { rows: [before] } = await db.query(`SELECT * FROM ${k.table} WHERE ${k.idCol} = $1 FOR UPDATE`, [Number(id)]);
      if (!before) return { ok: false, code: 'not_found' };
      const changes = {};
      for (const col of k.columns) {
        const a = before[col] ?? null;
        const b = values[col] ?? null;
        if (String(a) !== String(b)) changes[col] = [a, b];
      }
      const sets = Object.keys(changes).map((col, i) => `${col} = $${i + 2}`);
      const params = [Number(id), ...Object.keys(changes).map((c) => values[c])];
      if (file) {
        const key = fileKey(kind, id, file.ext, values.title || before.title);
        await storage.putObject(key, file.data, file.contentType);
        written = key;
        oldKey = before[k.fileCol];
        changes[k.fileCol] = [oldKey, key];
        sets.push(`${k.fileCol} = $${params.length + 1}`);
        params.push(key);
        if (kind === 'documents') { sets.push(`file_bytes = $${params.length + 1}`); params.push(file.bytes); }
      }
      if (!sets.length) return { ok: true, unchanged: true };
      if (kind === 'documents' && values.is_public && !before.published_at) sets.push('published_at = now()');
      sets.push('updated_at = now()');
      await db.query(`UPDATE ${k.table} SET ${sets.join(', ')} WHERE ${k.idCol} = $1`, params);
      const visibility = changes[k.visibleCol] ? (values[k.visibleCol] ? 'show' : 'hide') : null;
      await audit(db, userId, `${k.audit}_edit`, k.table, id, { changes, ...(visibility ? { visibility } : {}) }, ip);
      return { ok: true };
    });
    if (out.ok && oldKey && written) await storage.deleteObject(oldKey).catch(() => {});
    if (!out.ok && written) await storage.deleteObject(written).catch(() => {});
    return out;
  } catch (error) {
    if (written) await storage.deleteObject(written).catch(() => {});
    throw error;
  }
}

// Real delete, only for a hidden row nothing references.
async function remove({ kind, id, userId, ip, storage }) {
  const k = KINDS[kind];
  if (kind === 'partners') return { ok: false, code: 'not_allowed', error: 'Partners are organizations in the contact list, so they can be hidden but not deleted.' };
  const out = await inTransaction(async (db) => {
    const { rows: [row] } = await db.query(`SELECT * FROM ${k.table} WHERE ${k.idCol} = $1 FOR UPDATE`, [Number(id)]);
    if (!row) return { ok: false, code: 'not_found', error: 'Not found.' };
    if (row[k.visibleCol]) return { ok: false, code: 'visible', error: `Hide this ${k.label} first. Only hidden items can be deleted.` };
    if (kind === 'documents') {
      const { rows: [ref] } = await db.query('SELECT 1 FROM fund_allocation WHERE source_document_id = $1 LIMIT 1', [Number(id)]);
      if (ref) return { ok: false, code: 'referenced', error: 'The funding chart cites this document, so it can be hidden but not deleted.' };
    }
    await db.query(`DELETE FROM ${k.table} WHERE ${k.idCol} = $1`, [Number(id)]);
    const kept = Object.fromEntries(k.columns.map((c) => [c, row[c]]));
    await audit(db, userId, `${k.audit}_delete`, k.table, id, { deleted: kept, file: row[k.fileCol] || null }, ip);
    return { ok: true, key: row[k.fileCol] };
  });
  if (out.ok && out.key && out.key !== 'pending') await storage.deleteObject(out.key).catch(() => {});
  return out;
}

// ---------------------------------------------------------------------------
// Public pages
// ---------------------------------------------------------------------------
const mediaUrl = (key) => `/site-media/${key.split('/').slice(1).map(encodeURIComponent).join('/')}`;
const docUrl = (doc) => `/documents/${doc.document_id}`;
const sizeLabel = (bytes) => (bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

function memberHtml(m) {
  const text = `<h3 class="srca-heading--sage-large">${esc(m.full_name)}</h3>${m.title ? `\n      <p>${esc(m.title)}</p>` : ''}${m.bio ? `\n      <p>${esc(m.bio)}</p>` : ''}`;
  if (!m.photo_s3_key) return `<div>\n      ${text}\n    </div>`;
  return `<div class="founders-layout">
    <img class="story-photo" src="${esc(mediaUrl(m.photo_s3_key))}" width="600" height="600" loading="lazy" alt="${esc(m.full_name)}">
    <div>
      ${text}
    </div>
  </div>`;
}

function renderTeam(members) {
  const group = (rows, id, heading) => (rows.length ? `<section class="content-section" aria-labelledby="${id}">
  <h2 class="srca-heading--hunter" id="${id}">${heading}</h2>
  ${rows.map(memberHtml).join('\n  ')}
</section>` : '');
  return [group(members.filter((m) => m.is_board), 'board-title', 'Board'),
    group(members.filter((m) => !m.is_board), 'leadership-title', 'Leadership')].filter(Boolean).join('\n\n');
}

function renderNamedContacts(members) {
  if (!members.length) return '';
  const items = members.map((m) => {
    const about = CONTACT_TYPES[m.contact_for_type] || CONTACT_TYPES.general;
    const email = m.public_email ? `: <a href="mailto:${esc(m.public_email)}">${esc(m.public_email)}</a>` : '';
    return `<li>${esc(about)}: ${esc(m.full_name)}${m.title ? `, ${esc(m.title)}` : ''}${email}</li>`;
  });
  return `<h3 class="srca-heading--sage-large">Who to contact</h3>
  <ul>
    ${items.join('\n    ')}
  </ul>`;
}

function renderPartners(orgs) {
  if (!orgs.length) return '';
  const items = orgs.map((o) => {
    const logo = o.logo_s3_key ? `<img src="${esc(mediaUrl(o.logo_s3_key))}" width="160" height="80" loading="lazy" alt=""> ` : '';
    const name = `${logo}${esc(o.name)}`;
    return `<li>${o.website ? `<a href="${esc(o.website)}" rel="noreferrer">${name}</a>` : name}</li>`;
  });
  return `<section class="content-section" aria-labelledby="partners-title">
  <h2 class="srca-heading--hunter" id="partners-title">Partners</h2>
  <ul>
    ${items.join('\n    ')}
  </ul>
</section>`;
}

function renderDocuments(docs) {
  if (!docs.length) return '';
  const items = docs.map((d) => {
    const facts = [DOC_TYPES[d.doc_type] || 'Document', d.fiscal_year, `PDF, ${sizeLabel(d.file_bytes || 0)}`].filter(Boolean).join(', ');
    return `<li><a href="${docUrl(d)}">${esc(d.title)}</a> (${esc(facts)})</li>`;
  });
  return `<ul>
      ${items.join('\n      ')}
    </ul>`;
}

const LISTS = {
  team: {
    sql: `SELECT * FROM team_member WHERE is_visible ORDER BY sort_order, full_name, team_member_id`,
    render: renderTeam,
  },
  named_contacts: {
    sql: `SELECT * FROM team_member WHERE is_visible AND is_named_contact ORDER BY sort_order, full_name, team_member_id`,
    render: renderNamedContacts,
  },
  partners: {
    sql: `SELECT * FROM organization WHERE is_public_partner ORDER BY name, org_id`,
    render: renderPartners,
  },
  governance_documents: {
    sql: `SELECT * FROM governance_document WHERE is_public AND s3_key <> 'pending' ORDER BY fiscal_year DESC NULLS LAST, title, document_id`,
    render: renderDocuments,
  },
};
const LIST_REGION = /<!-- list:([a-z_]+) -->([\s\S]*?)<!-- \/list:\1 -->/g;

// Fills page text blocks and list regions. Lists are read fresh (they're
// small and change rarely, and a hidden person must disappear at once).
async function renderPage(html) {
  let out = await renderBlocks(html);
  const wanted = [...new Set([...out.matchAll(LIST_REGION)].map((m) => m[1]).filter((n) => LISTS[n]))];
  const filled = {};
  await Promise.all(wanted.map(async (name) => {
    try {
      filled[name] = LISTS[name].render((await query(LISTS[name].sql)).rows);
    } catch (error) {
      console.error(`Public ${name} query failed:`, error.code || error.name);
    }
  }));
  out = out.replace(LIST_REGION, (_m, name, builtIn) => filled[name] || builtIn);
  return out;
}

// For routes/site-media.js: is this stored key shown on the public site?
async function publicFile(key) {
  const { rows } = await query(`
    SELECT 'image/jpeg' AS type FROM team_member WHERE photo_s3_key = $1 AND is_visible
    UNION ALL SELECT 'image/webp' FROM organization WHERE logo_s3_key = $1 AND is_public_partner
    LIMIT 1`, [key]);
  return rows[0] || null;
}

async function publicDocument(id) {
  if (!/^[1-9]\d{0,9}$/.test(String(id)) || Number(id) > 2147483647) return null;
  const { rows } = await query(
    `SELECT document_id, title, s3_key FROM governance_document WHERE document_id = $1 AND is_public AND s3_key <> 'pending'`, [Number(id)]);
  return rows[0] || null;
}

module.exports = {
  KINDS, CONTACT_TYPES, ORG_TYPES, DOC_TYPES, DOC_CHOICES, isKind, validate,
  list, get, create, update, remove,
  renderPage, renderTeam, renderNamedContacts, renderPartners, renderDocuments,
  publicFile, publicDocument, mediaUrl, sizeLabel, LIST_REGION,
};
