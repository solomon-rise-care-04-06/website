// Staff actions added in Phase 6b, behind our admin pages
// (routes/admin-field.js):
//   * withdraw a person's consent, and remove one photo, from /admin/review
//   * sign out a lost phone, from /admin/field-devices
//   * approve a card's Pijin text, from /admin/playbook
//
// Every action runs in one transaction with its audit_log row, so the record
// of who did it and the change itself can never disagree. Photo files are
// deleted from storage only AFTER the transaction commits: if the database
// change failed, the files must still be there; if the file delete fails,
// the photo is already hidden everywhere (v_public_photos, the review page
// stops issuing links) and staff are told the files are still in storage.
// (Python equivalent: a `with conn:` block, then the S3 calls.)
const db = require('../db/pool');
const { createStorage } = require('./storage');

const DRAFT_MARKER = '(DRAFT, needs SRCA review.)';
// Same pattern as the runbook's SQL used to strip (end of title, any spaces before).
const DRAFT_RE = /\s*\(DRAFT, needs SRCA review\.\)$/;

async function withTransaction(fn) {
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function audit(client, { userId, action, table, recordId, details, ip }) {
  await client.query(
    `INSERT INTO audit_log (user_id, action, table_name, record_id, details, ip_address)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [userId, action, table, String(recordId), details, ip || null]
  );
}

// Delete each photo's files; returns the ids whose files couldn't be deleted.
async function deletePhotoFiles(photoIds, storage = createStorage()) {
  const failed = [];
  for (const id of photoIds) {
    try {
      await storage.deletePhoto(id);
    } catch (err) {
      console.error('Could not delete photo files:', id, err.name || err.message);
      failed.push(id);
    }
  }
  return failed;
}

// ---------------------------------------------------------------------------
// Consent and photos (/admin/review/:entryId)
// ---------------------------------------------------------------------------

// Everyone named in an entry: in its photos or its story. One row per
// person, with how many photos and stories (anywhere) their consent covers.
async function entryConsents(entryId) {
  const { rows } = await db.query(
    `WITH ids AS (
       SELECT pc.consent_id FROM photo_consent pc JOIN photo ph ON ph.photo_id = pc.photo_id WHERE ph.entry_id = $1
       UNION
       SELECT sc.consent_id FROM story_consent sc JOIN story s ON s.story_id = sc.story_id WHERE s.entry_id = $1
     )
     SELECT c.consent_id, c.person_name, c.is_minor, c.guardian_name, c.allow_website, c.allow_newsletter,
            c.given_at, c.withdrawn_at, c.withdrawn_reason, w.full_name AS withdrawn_by_name,
            (SELECT count(*)::int FROM photo_consent pc WHERE pc.consent_id = c.consent_id) AS photo_count,
            (SELECT count(*)::int FROM story_consent sc WHERE sc.consent_id = c.consent_id) AS story_count
       FROM consent_record c JOIN ids USING (consent_id)
       LEFT JOIN app_user w ON w.user_id = c.withdrawn_by
      ORDER BY c.person_name`,
    [entryId]
  );
  return rows;
}

async function getEntryConsent(entryId, consentId) {
  return (await entryConsents(entryId)).find((c) => c.consent_id === consentId) || null;
}

async function getEntryPhoto(entryId, photoId) {
  const { rows: [p] } = await db.query(
    `SELECT photo_id, alt_text, has_people, is_withdrawn, withdrawn_at FROM photo WHERE photo_id = $1 AND entry_id = $2`,
    [photoId, entryId]
  );
  return p || null;
}

// The person no longer agrees: their consent is withdrawn, EVERY photo that
// shows them is removed (files deleted), and every story that names them is
// set to status 'withdrawn', so none of it can appear publicly again.
async function withdrawConsent({ entryId, consentId, reason, userId, ip, storage }) {
  const out = await withTransaction(async (client) => {
    const { rows: [c] } = await client.query(
      `SELECT c.consent_id, c.person_name, c.withdrawn_at FROM consent_record c
        WHERE c.consent_id = $1
          AND (EXISTS (SELECT 1 FROM photo_consent pc JOIN photo ph ON ph.photo_id = pc.photo_id
                        WHERE pc.consent_id = c.consent_id AND ph.entry_id = $2)
            OR EXISTS (SELECT 1 FROM story_consent sc JOIN story s ON s.story_id = sc.story_id
                        WHERE sc.consent_id = c.consent_id AND s.entry_id = $2))
        FOR UPDATE OF c`,
      [consentId, entryId]
    );
    if (!c) return { result: 'not_found' };
    if (c.withdrawn_at) return { result: 'already', personName: c.person_name };

    await client.query(
      `UPDATE consent_record SET withdrawn_at = now(), withdrawn_by = $2, withdrawn_reason = $3 WHERE consent_id = $1`,
      [consentId, userId, reason || null]
    );
    const { rows: photos } = await client.query(
      `UPDATE photo SET is_withdrawn = true, withdrawn_at = now(), withdrawn_by = $2
        WHERE photo_id IN (SELECT photo_id FROM photo_consent WHERE consent_id = $1) AND NOT is_withdrawn
        RETURNING photo_id`,
      [consentId, userId]
    );
    const { rows: stories } = await client.query(
      `UPDATE story SET status = 'withdrawn', updated_at = now()
        WHERE story_id IN (SELECT story_id FROM story_consent WHERE consent_id = $1) AND status <> 'withdrawn'
        RETURNING story_id`,
      [consentId]
    );
    const photoIds = photos.map((p) => p.photo_id);
    await audit(client, {
      userId, ip, action: 'consent_withdrawn', table: 'consent_record', recordId: consentId,
      details: { entry_id: entryId, reason: reason || null, photos_removed: photoIds, stories_withdrawn: stories.map((s) => s.story_id) },
    });
    return { result: 'ok', personName: c.person_name, photoIds, storyCount: stories.length };
  });
  if (out.result !== 'ok') return out;
  out.filesNotDeleted = await deletePhotoFiles(out.photoIds, storage);
  return out;
}

async function removePhoto({ entryId, photoId, userId, ip, storage }) {
  const out = await withTransaction(async (client) => {
    const { rows: [p] } = await client.query(
      `SELECT photo_id, is_withdrawn FROM photo WHERE photo_id = $1 AND entry_id = $2 FOR UPDATE`,
      [photoId, entryId]
    );
    if (!p) return { result: 'not_found' };
    if (p.is_withdrawn) return { result: 'already' };
    await client.query(
      `UPDATE photo SET is_withdrawn = true, withdrawn_at = now(), withdrawn_by = $2 WHERE photo_id = $1`,
      [photoId, userId]
    );
    await audit(client, { userId, ip, action: 'photo_removed', table: 'photo', recordId: photoId, details: { entry_id: entryId } });
    return { result: 'ok' };
  });
  if (out.result !== 'ok') return out;
  out.filesNotDeleted = await deletePhotoFiles([photoId], storage);
  return out;
}

// ---------------------------------------------------------------------------
// Field devices (/admin/field-devices)
// ---------------------------------------------------------------------------

// Phones that can still sync: not revoked, not expired, agent still active.
async function listFieldDevices() {
  const { rows } = await db.query(
    `SELECT s.session_id, s.device_label, s.created_at, s.last_seen_at, s.expires_at,
            u.full_name, u.email
       FROM field_session s JOIN app_user u ON u.user_id = s.user_id
      WHERE s.revoked_at IS NULL AND s.expires_at > now() AND u.is_active
      ORDER BY u.full_name, s.last_seen_at DESC NULLS LAST`
  );
  return rows;
}

// The phone's next request gets 401 "revoked" (lib/field-auth.js), and the
// app goes to the sign-in screen. Its unsent entries stay on the phone.
async function signOutDevice({ sessionId, userId, ip }) {
  return withTransaction(async (client) => {
    const { rows: [s] } = await client.query(
      `UPDATE field_session s SET revoked_at = now(), revoked_by = $2
         FROM app_user u
        WHERE s.session_id = $1 AND s.revoked_at IS NULL AND u.user_id = s.user_id
        RETURNING s.device_label, u.full_name, u.email`,
      [sessionId, userId]
    );
    if (!s) return { result: 'not_found' };
    await audit(client, {
      userId, ip, action: 'device_signed_out', table: 'field_session', recordId: sessionId,
      details: { agent_email: s.email, device_label: s.device_label },
    });
    return { result: 'ok', agentName: s.full_name, deviceLabel: s.device_label };
  });
}

// ---------------------------------------------------------------------------
// Playbook cards (/admin/playbook)
// ---------------------------------------------------------------------------

async function listPisCards() {
  const { rows } = await db.query(
    `SELECT c.card_id, c.card_code, c.topic, en.title AS en_title,
            pis.title AS pis_title, pis.problem_signs, pis.what_to_say, pis.exercise
       FROM playbook_card c
       JOIN playbook_card_text pis ON pis.card_id = c.card_id AND pis.lang = 'pis'
       LEFT JOIN playbook_card_text en ON en.card_id = c.card_id AND en.lang = 'en'
      ORDER BY c.sort_order, c.card_code`
  );
  return rows.map((r) => ({ ...r, is_draft: DRAFT_RE.test(r.pis_title), pis_title_clean: r.pis_title.replace(DRAFT_RE, '') }));
}

// The review table (/admin/playbook): filtered in SQL, values as $n params.
// status: 'waiting' (Pijin title still ends with DRAFT_MARKER), 'approved',
// or 'all'. q matches the code, both titles and the card text, any case;
// % and _ in q match literally. -> { cards, total (all cards), waiting, topics }.
const SEARCH_COLUMNS = ['c.card_code', 'en.title', 'pis.title', 'pis.problem_signs', 'pis.what_to_say',
  'pis.exercise', 'en.problem_signs', 'en.what_to_say', 'en.exercise'];
const IS_DRAFT_SQL = 'right(pis.title, length($1)) = $1';

async function listPisCardsFiltered({ q, status = 'waiting', topic } = {}) {
  const params = [DRAFT_MARKER];
  const where = [];
  if (status === 'waiting') where.push(IS_DRAFT_SQL);
  if (status === 'approved') where.push(`NOT (${IS_DRAFT_SQL})`);
  if (topic) {
    params.push(topic);
    where.push(`c.topic = $${params.length}`);
  }
  if (q) {
    params.push(`%${q.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`);
    const p = `$${params.length}`;
    where.push(`(${SEARCH_COLUMNS.map((c) => `${c} ILIKE ${p} ESCAPE '\\'`).join(' OR ')})`);
  }
  const { rows } = await db.query(
    `SELECT c.card_id, c.card_code, c.topic, c.updated_at, en.title AS en_title, pis.title AS pis_title
       FROM playbook_card c
       JOIN playbook_card_text pis ON pis.card_id = c.card_id AND pis.lang = 'pis'
       LEFT JOIN playbook_card_text en ON en.card_id = c.card_id AND en.lang = 'en'
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY c.sort_order, c.card_code`, params);
  const { rows: [n] } = await db.query(
    `SELECT count(*)::int AS total, count(*) FILTER (WHERE ${IS_DRAFT_SQL})::int AS waiting
       FROM playbook_card c JOIN playbook_card_text pis ON pis.card_id = c.card_id AND pis.lang = 'pis'`, [DRAFT_MARKER]);
  const { rows: topics } = await db.query('SELECT DISTINCT topic FROM playbook_card ORDER BY topic');
  return {
    cards: rows.map((r) => ({ ...r, is_draft: DRAFT_RE.test(r.pis_title), pis_title_clean: r.pis_title.replace(DRAFT_RE, '') })),
    total: n.total, waiting: n.waiting, topics: topics.map((t) => t.topic),
  };
}

// One card with both languages, for /admin/playbook/:cardId.
async function getPisCard(cardId) {
  const { rows } = await db.query(
    `SELECT c.card_id, c.card_code, c.topic, c.updated_at, t.lang, t.title, t.problem_signs, t.what_to_say, t.exercise
       FROM playbook_card c JOIN playbook_card_text t ON t.card_id = c.card_id
      WHERE c.card_id = $1`, [cardId]);
  const pis = rows.find((r) => r.lang === 'pis');
  if (!pis) return null;
  return {
    card_id: pis.card_id, card_code: pis.card_code, topic: pis.topic, updated_at: pis.updated_at,
    en: rows.find((r) => r.lang === 'en') || null, pis,
    is_draft: DRAFT_RE.test(pis.title), pis_title_clean: pis.title.replace(DRAFT_RE, ''),
  };
}

// Approving = removing the marker from the Pijin title (the phone shows the
// DRAFT badge while it's there). Phones get the new title on their next sync.
async function approvePisCard({ cardId, userId, ip }) {
  return withTransaction(async (client) => {
    const { rows: [t] } = await client.query(
      `SELECT t.title, c.card_code FROM playbook_card_text t JOIN playbook_card c ON c.card_id = t.card_id
        WHERE t.card_id = $1 AND t.lang = 'pis' FOR UPDATE OF t`,
      [cardId]
    );
    if (!t) return { result: 'not_found' };
    if (!DRAFT_RE.test(t.title)) return { result: 'already', cardCode: t.card_code };
    const title = t.title.replace(DRAFT_RE, '');
    await client.query(`UPDATE playbook_card_text SET title = $2 WHERE card_id = $1 AND lang = 'pis'`, [cardId, title]);
    // Phones fetch only cards whose playbook_card.updated_at moved since their
    // last sync (routes/field-api.js bootstrap), so bump it, or they'd keep
    // showing DRAFT forever.
    await client.query(
      `UPDATE playbook_card SET updated_at = now(), updated_by = $2, version = version + 1 WHERE card_id = $1`,
      [cardId, userId]
    );
    await audit(client, {
      userId, ip, action: 'pis_card_approved', table: 'playbook_card_text', recordId: cardId,
      details: { card_code: t.card_code, lang: 'pis', title },
    });
    return { result: 'ok', cardCode: t.card_code, title };
  });
}

module.exports = {
  entryConsents, getEntryConsent, getEntryPhoto, withdrawConsent, removePhoto,
  listFieldDevices, signOutDevice, listPisCards, listPisCardsFiltered, getPisCard, approvePisCard, DRAFT_MARKER,
};
