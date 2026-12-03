// Drafts, publishing and history for what the public site shows. Owner: Michael.
//
// Two kinds of item, one flow (routes/admin-content.js, /admin/content):
//   business  a business profile's "what it does" line. The live text is the
//             business.what_it_does column, which Ash's public pages already
//             read, so publishing copies the text there.
//   content   a page text block (content_block, e.g. home/mission). It has no
//             live column: the live text IS its published content_version
//             row. Ash's pages read it with getPublishedBlock().
//
// The flow: save a draft (as often as you like; there's one open draft per
// item, saved over in place) -> publish (one transaction: the old published
// version becomes 'archived' history, the draft becomes 'published', and for
// a business the live column is updated) -> any older version can be
// restored AS A DRAFT, never straight to the public site, so a person always
// reads it before it goes live.
//
// Every change writes an audit_log row. Nothing is ever DELETEd. Migration
// 005 adds unique indexes so there can only be one draft and one published
// version per item, and every change here locks the item's row first, so two
// staff saving or publishing at the same moment queue instead of clashing.
const { pool, query } = require('../db/pool');

// Plain text only: paragraphs are separated by a blank line. Why not HTML or
// Markdown: the text is shown on the public site, so anything a browser would
// treat as markup is refused rather than trusted (and the pages escape it).
const KINDS = Object.freeze({
  business: {
    label: 'Business profile',
    itemTable: 'business', idCol: 'business_id', versionTable: 'business_version', textCol: 'what_it_does',
    maxLength: () => 300, // business.what_it_does is VARCHAR(300)
  },
  content: {
    label: 'Page text',
    itemTable: 'content_block', idCol: 'block_id', versionTable: 'content_version', textCol: 'body',
    maxLength: (item) => item.max_length || 5000,
  },
});

const audit = (db, userId, action, table, recordId, details, ip) => db.query(
  `INSERT INTO audit_log (user_id, action, table_name, record_id, details, ip_address)
   VALUES ($1, $2, $3, $4, $5, $6)`,
  [userId, action, table, String(recordId), JSON.stringify(details), ip || null]);

// Tidies line endings and spacing, then checks the text. Returns
// { text } or { error } in words staff can act on.
function cleanText(raw, max) {
  const text = String(raw ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n').map((line) => line.replace(/[ \t]+$/g, '')).join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!text) return { error: 'Write some text first.' };
  if (text.length > max) return { error: `That’s ${text.length} characters. The most this place can show is ${max}.` };
  if (/[<>]/.test(text)) return { error: 'Use plain text only: no < or > signs (they look like web page code).' };
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(text)) return { error: 'The text has hidden control characters. Retype it, or paste it as plain text.' };
  return { text };
}

// Splits text into paragraphs for display (the views escape each one).
const paragraphs = (text) => String(text || '').split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------
async function listBusinesses(db = { query }) {
  const { rows } = await db.query(`
    SELECT b.business_id AS id, b.name, b.what_it_does AS live, b.is_public, b.status,
           d.what_it_does AS draft, d.created_at AS draft_at, du.full_name AS draft_by,
           p.published_at, pu.full_name AS published_by
      FROM business b
      LEFT JOIN business_version d ON d.business_id = b.business_id AND d.status = 'draft'
      LEFT JOIN app_user du ON du.user_id = d.created_by
      LEFT JOIN business_version p ON p.business_id = b.business_id AND p.status = 'published'
      LEFT JOIN app_user pu ON pu.user_id = p.published_by
     ORDER BY b.name, b.business_id`);
  return rows;
}

async function listBlocks(db = { query }) {
  const { rows } = await db.query(`
    SELECT c.block_id AS id, c.page_key, c.block_key, c.label AS name, c.max_length,
           p.body AS live, p.published_at, pu.full_name AS published_by,
           d.body AS draft, d.created_at AS draft_at, du.full_name AS draft_by
      FROM content_block c
      LEFT JOIN content_version p ON p.block_id = c.block_id AND p.status = 'published'
      LEFT JOIN app_user pu ON pu.user_id = p.published_by
      LEFT JOIN content_version d ON d.block_id = c.block_id AND d.status = 'draft'
      LEFT JOIN app_user du ON du.user_id = d.created_by
     ORDER BY c.page_key, c.block_key`);
  return rows;
}

// One item with its live text, open draft and full history (newest first).
async function getItem(kind, id, db = { query }) {
  const k = KINDS[kind];
  const list = kind === 'business' ? await listBusinesses(db) : await listBlocks(db);
  const item = list.find((row) => row.id === Number(id));
  if (!item) return null;
  const { rows: history } = await db.query(`
    SELECT v.version_id, v.${k.textCol} AS text, v.status, v.created_at, cu.full_name AS created_by,
           v.published_at, pu.full_name AS published_by
      FROM ${k.versionTable} v
      LEFT JOIN app_user cu ON cu.user_id = v.created_by
      LEFT JOIN app_user pu ON pu.user_id = v.published_by
     WHERE v.${k.idCol} = $1
     ORDER BY COALESCE(v.published_at, v.created_at) DESC, v.version_id DESC`, [Number(id)]);
  return { ...item, kind, kindLabel: k.label, maxLength: k.maxLength(item), history };
}

// For the public site (Ash): the published text of one page block, or null
// when nothing is published yet (show the page's built-in text then). Never
// returns a draft. Pass your own pool as db if you have one.
async function getPublishedBlock(pageKey, blockKey, db = pool) {
  const { rows } = await db.query(`
    SELECT v.body FROM content_block c
      JOIN content_version v ON v.block_id = c.block_id AND v.status = 'published'
     WHERE c.page_key = $1 AND c.block_key = $2`, [String(pageKey), String(blockKey)]);
  return rows[0]?.body ?? null;
}

// ---------------------------------------------------------------------------
// Changing (each in one transaction, item row locked first)
// ---------------------------------------------------------------------------
async function inTransaction(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query(out?.ok === false ? 'ROLLBACK' : 'COMMIT');
    return out;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function lockItem(db, kind, id) {
  const k = KINDS[kind];
  const { rows: [item] } = await db.query(
    `SELECT * FROM ${k.itemTable} WHERE ${k.idCol} = $1 FOR UPDATE`, [Number(id)]);
  return item || null;
}

// Writes text into the item's open draft (or starts one).
async function writeDraft(db, kind, id, text, userId) {
  const k = KINDS[kind];
  const { rows: [draft] } = await db.query(
    `UPDATE ${k.versionTable} SET ${k.textCol} = $2, created_by = $3, created_at = now()
      WHERE ${k.idCol} = $1 AND status = 'draft' RETURNING version_id`, [Number(id), text, userId]);
  if (draft) return draft.version_id;
  const { rows: [row] } = await db.query(
    `INSERT INTO ${k.versionTable} (${k.idCol}, ${k.textCol}, status, created_by)
     VALUES ($1, $2, 'draft', $3) RETURNING version_id`, [Number(id), text, userId]);
  return row.version_id;
}

const liveText = async (db, kind, id, item) => {
  if (kind === 'business') return item.what_it_does;
  const { rows: [p] } = await db.query(
    `SELECT body FROM content_version WHERE block_id = $1 AND status = 'published'`, [Number(id)]);
  return p?.body ?? null;
};

async function saveDraft({ kind, id, text: raw, userId, ip }) {
  if (!KINDS[kind]) throw new Error(`Unknown kind ${kind}`);
  return inTransaction(async (db) => {
    const item = await lockItem(db, kind, id);
    if (!item) return { ok: false, code: 'not_found', error: 'Not found.' };
    const { text, error } = cleanText(raw, KINDS[kind].maxLength(item));
    if (error) return { ok: false, code: 'invalid', error };
    if (text === await liveText(db, kind, id, item)) {
      return { ok: false, code: 'invalid', error: 'That’s the same as the live text, so there’s nothing to save.' };
    }
    const versionId = await writeDraft(db, kind, id, text, userId);
    await audit(db, userId, 'draft_save', KINDS[kind].versionTable, versionId, { kind, id: Number(id), length: text.length }, ip);
    return { ok: true, versionId };
  });
}

async function publish({ kind, id, userId, ip }) {
  if (!KINDS[kind]) throw new Error(`Unknown kind ${kind}`);
  const k = KINDS[kind];
  const out = await inTransaction(async (db) => {
    const item = await lockItem(db, kind, id);
    if (!item) return { ok: false, code: 'not_found', error: 'Not found.' };
    const { rows: [draft] } = await db.query(
      `SELECT version_id, ${k.textCol} AS text FROM ${k.versionTable} WHERE ${k.idCol} = $1 AND status = 'draft'`, [Number(id)]);
    if (!draft) return { ok: false, code: 'no_draft', error: 'There’s no draft to publish. Save a draft first.' };
    // The text was checked when it was saved; check again in case the limit
    // changed since (e.g. a block's max_length was lowered).
    const { error } = cleanText(draft.text, k.maxLength(item));
    if (error) return { ok: false, code: 'invalid', error: `The draft can’t be published: ${error}` };
    // Order matters for the one-published index: archive the old one first.
    await db.query(`UPDATE ${k.versionTable} SET status = 'archived' WHERE ${k.idCol} = $1 AND status = 'published'`, [Number(id)]);
    await db.query(
      `UPDATE ${k.versionTable} SET status = 'published', published_by = $2, published_at = now() WHERE version_id = $1`,
      [draft.version_id, userId]);
    if (kind === 'business') {
      await db.query(`UPDATE business SET what_it_does = $2, updated_at = now() WHERE business_id = $1`, [Number(id), draft.text]);
    }
    await audit(db, userId, 'publish', k.versionTable, draft.version_id, { kind, id: Number(id) }, ip);
    return { ok: true, versionId: draft.version_id };
  });
  // Page text is cached for the public pages (lib/public-blocks.js); clear it
  // once the transaction has committed so the new text shows at once.
  if (out.ok && kind === 'content') require('./public-blocks').clearBlockCache();
  return out;
}

// Copies an older version into the draft. It does NOT publish.
async function restoreAsDraft({ kind, id, versionId, userId, ip }) {
  if (!KINDS[kind]) throw new Error(`Unknown kind ${kind}`);
  const k = KINDS[kind];
  return inTransaction(async (db) => {
    const item = await lockItem(db, kind, id);
    if (!item) return { ok: false, code: 'not_found', error: 'Not found.' };
    // The version must belong to THIS item (the id comes from the URL).
    const { rows: [old] } = await db.query(
      `SELECT ${k.textCol} AS text, status FROM ${k.versionTable} WHERE version_id = $1 AND ${k.idCol} = $2`,
      [Number(versionId), Number(id)]);
    if (!old) return { ok: false, code: 'not_found', error: 'That version isn’t in this item’s history.' };
    if (old.status !== 'archived') return { ok: false, code: 'invalid', error: 'Only an older version can be restored.' };
    const { text, error } = cleanText(old.text, k.maxLength(item));
    if (error) return { ok: false, code: 'invalid', error: `That version can’t be restored: ${error}` };
    const draftId = await writeDraft(db, kind, id, text, userId);
    await audit(db, userId, 'version_restore', k.versionTable, draftId, { kind, id: Number(id), from: Number(versionId) }, ip);
    return { ok: true, versionId: draftId };
  });
}

module.exports = {
  KINDS, cleanText, paragraphs,
  listBusinesses, listBlocks, getItem, getPublishedBlock,
  saveDraft, publish, restoreAsDraft,
};
