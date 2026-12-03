// /field/api/*: the JSON API the field app's phone code calls. Owner: Michael.
//
// Phase 1: login, logout, bootstrap. Phase 2: sync, photo upload + confirm.
// Everything is JSON in and out; the phone never gets HTML from here, and the
// service worker never caches these responses (plan §6: data lives in
// IndexedDB, not in the HTTP cache).
const express = require('express');
const rateLimit = require('express-rate-limit');
const { z } = require('zod');

const { query } = require('../db/pool');
const { verifyPasswordAndTotp } = require('../lib/auth');
const { createFieldSession, requireFieldUser, FIELD_ROLES } = require('../lib/field-auth');
const { processSync, entrySnapshot } = require('../lib/sync');
const { answerQuestions } = require('../lib/coach');
const { createStorage, keyFor } = require('../lib/storage');

const router = express.Router();

// Never let a proxy or the browser cache API answers: they contain one
// agent's data, and a shared phone has several agents.
router.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

// ---------------------------------------------------------------------------
// POST /field/api/login  { email, password, code, prompt_for_code, device_id, device_label }
// ---------------------------------------------------------------------------

// Brute-force protection: 10 attempts per IP per 15 minutes. Generous enough
// for a training day where several agents sign in from one office Wi-Fi
// (one public IP), strict enough to make guessing a 6-digit code hopeless.
// FIELD_LOGIN_RATE_LIMIT raises it for the browser test server only (one
// IP signs in more than 10 times in a full run). With NODE_ENV=production
// the variable is ignored and the limit is always 10
// (test/field-mfa-optional.test.js proves it).
const FIELD_LOGIN_LIMIT = 10;
function fieldLoginRateLimit(env = process.env) {
  if (env.NODE_ENV === 'production') return FIELD_LOGIN_LIMIT;
  const configured = Number(env.FIELD_LOGIN_RATE_LIMIT);
  return Number.isInteger(configured) && configured > 0 ? configured : FIELD_LOGIN_LIMIT;
}
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: fieldLoginRateLimit(),
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many sign-in attempts. Wait 15 minutes and try again.', code: 'rate_limited' },
  // A verified password prompt and its code submission form one sign-in.
  skipSuccessfulRequests: true,
  requestWasSuccessful: (_req, res) => res.statusCode === 202,
});

// zod checks the shape before anything touches the database. (Python
// equivalent: a pydantic model.) Limits are generous but bounded, so a huge
// body can't make bcrypt (Heidi's real check) burn CPU.
const LoginBody = z.object({
  email: z.string().trim().email().max(255),
  password: z.string().min(1).max(200),
  // Optional: field agents without an authenticator sign in with their
  // password alone (lib/auth.js, MFA policy). Everyone else needs it, and
  // lib/auth.js refuses them without it.
  code: z.union([z.literal(''), z.string().regex(/^\d{6}$/, 'Enter the 6-digit code from your authenticator app')]).optional(),
  prompt_for_code: z.boolean().optional(),
  device_id: z.string().uuid(),
  device_label: z.string().max(60).optional(),
});

router.post('/login', loginLimiter, async (req, res, next) => {
  try {
    const parsed = LoginBody.safeParse(req.body);
    if (!parsed.success) return res.status(400).json(validationError(parsed.error));
    const { email, password, code, prompt_for_code, device_id, device_label } = parsed.data;

    const user = await verifyPasswordAndTotp(email, password, code, { ip: req.ip, promptForCode: prompt_for_code });
    // Credential failures share a response. Only a verified password can
    // receive the authenticator prompt, and the prompt carries no session.
    if (!user) return res.status(401).json({ error: 'Email, password or code is not right.', code: 'bad_credentials' });
    if (!FIELD_ROLES.includes(user.role)) {
      return res.status(403).json({ error: 'This account cannot use the field app.', code: 'role' });
    }
    if (user.codeRequired) return res.status(202).json({ code_required: true });

    const session = await createFieldSession({ userId: user.user_id, deviceId: device_id, deviceLabel: device_label });
    await query(`UPDATE app_user SET last_login_at = now() WHERE user_id = $1`, [user.user_id]);
    await audit(user.user_id, 'field_login', 'field_session', session.sessionId, { device_id }, req.ip);

    res.json({
      token: session.token,
      session_id: session.sessionId,
      expires_at: session.expiresAt,
      // mfa_enabled: the Me tab recommends an authenticator when it's false.
      user: { user_id: user.user_id, full_name: user.full_name, role: user.role, mfa_enabled: user.mfa_enabled },
    });
  } catch (err) {
    next(err);
  }
});

// Everything below needs a valid bearer token.
router.use(requireFieldUser());

// POST /field/api/logout: the agent signs this phone out themselves. The
// server side is "revoke this token"; the phone keeps any unsynced entries.
router.post('/logout', async (req, res, next) => {
  try {
    await query(
      `UPDATE field_session SET revoked_at = now(), revoked_by = $2 WHERE session_id = $1 AND revoked_at IS NULL`,
      [req.fieldUser.session_id, req.fieldUser.user_id]
    );
    await audit(req.fieldUser.user_id, 'field_logout', 'field_session', req.fieldUser.session_id, null, req.ip);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// GET /field/api/bootstrap?since=<server_time from the last call>
//
// Plan §3.3 step 1. Returns reference data (projects, businesses, playbook
// cards) plus changes to THIS agent's own entries and answered questions.
// With no `since` it sends everything: the first run after sign-in.
//
// `since` is the server_time this endpoint returned last time, never the
// phone's clock (phone clocks in the field are often wrong). We also go back
// 5 minutes from it: a row written by a transaction that started before our
// last call but committed after it would otherwise be missed. Re-sending a
// few rows is harmless because the phone just overwrites them.
// ---------------------------------------------------------------------------
const OVERLAP = "interval '5 minutes'";

router.get('/bootstrap', async (req, res, next) => {
  try {
    const since = parseSince(req.query.since);
    if (since === 'bad') return res.status(400).json({ error: 'since must be an ISO timestamp', code: 'validation' });
    const me = req.fieldUser.user_id;

    // Taken FIRST, so anything that changes while we're querying is caught
    // by the next call instead of falling into a gap.
    const { rows: [{ server_time }] } = await query(`SELECT now() AS server_time`);

    // Pillar comes from the place (3NF: it's not stored on the entry), so the
    // phone gets the pillar name with each project and business. Each
    // business carries its project_id, so the phone can SHOW a business's
    // project (read-only); entries about a business store business_id only.
    const projects = await query(
      `SELECT p.project_id, p.name, pl.name AS pillar, p.latitude::float AS latitude,
              p.longitude::float AS longitude, p.status
         FROM project p JOIN pillar pl ON pl.pillar_id = p.pillar_id
        WHERE ($1::timestamptz IS NULL OR p.updated_at > $1::timestamptz - ${OVERLAP})
        ORDER BY p.name`,
      [since]
    );
    const businesses = await query(
      `SELECT b.business_id, b.project_id, b.name, pl.name AS pillar, b.latitude::float AS latitude,
              b.longitude::float AS longitude, b.status
         FROM business b JOIN pillar pl ON pl.pillar_id = b.pillar_id
        WHERE ($1::timestamptz IS NULL OR b.updated_at > $1::timestamptz - ${OVERLAP})
        ORDER BY b.name`,
      [since]
    );

    // Cards in both languages in one round trip; json_object_agg builds
    // { en: {...}, pis: {...} } per card inside Postgres. Inactive cards are
    // sent too (is_active=false) so the phone knows to remove them.
    const cards = await query(
      `SELECT c.card_id, c.card_code, c.topic, c.sort_order, c.version, c.is_active,
              COALESCE(json_object_agg(t.lang, json_build_object(
                'title', t.title, 'problem_signs', t.problem_signs,
                'what_to_say', t.what_to_say, 'exercise', t.exercise))
                FILTER (WHERE t.lang IS NOT NULL), '{}') AS texts
         FROM playbook_card c LEFT JOIN playbook_card_text t ON t.card_id = c.card_id
        WHERE ($1::timestamptz IS NULL OR c.updated_at > $1::timestamptz - ${OVERLAP})
        GROUP BY c.card_id
        ORDER BY c.topic, c.sort_order`,
      [since]
    );

    // Status of this agent's own entries: approved / rejected + note / a
    // reviewer's edit (new version) / an open conflict. Only this agent's
    // rows (#1): another agent's statuses never reach this phone.
    // A conflict counts for BOTH entries it names: same_entry uses entry_id,
    // and a same_business_month pair also names other_entry_id (which may
    // belong to a different agent, whose phone must show the pill too).
    const entries = await query(
      `SELECT e.entry_id, e.version, e.review_status, e.review_note, e.updated_at,
              EXISTS (SELECT 1 FROM sync_conflict sc
                       WHERE (sc.entry_id = e.entry_id OR sc.other_entry_id = e.entry_id)
                         AND sc.resolved_at IS NULL) AS has_open_conflict
         FROM field_entry e
        WHERE e.recorded_by = $1
          AND ($2::timestamptz IS NULL
               OR e.updated_at > $2::timestamptz - ${OVERLAP}
               OR EXISTS (SELECT 1 FROM sync_conflict sc
                           WHERE (sc.entry_id = e.entry_id OR sc.other_entry_id = e.entry_id)
                             AND GREATEST(sc.detected_at, sc.resolved_at) > $2::timestamptz - ${OVERLAP}))`,
      [me, since]
    );

    // On an incremental call, an entry the SERVER changed (a reviewer's edit,
    // a conflict resolution) comes with its full server copy, so the phone
    // can replace the content it shows instead of keeping a stale copy under
    // a new version number (see applyServerRow in sync-engine.js). Version 1
    // is what the phone sent, so it has nothing new. Skipped on a full
    // bootstrap to stay inside the 100 KB budget (plan §6).
    if (since !== null) {
      for (const row of entries.rows) {
        if (row.version > 1 && row.review_status !== 'approved') row.server_copy = await entrySnapshot({ query }, row.entry_id);
      }
    }

    const questions = await query(
      `SELECT q.question_id, q.answer_text, q.answered_at,
              COALESCE(array_agg(qc.card_id) FILTER (WHERE qc.card_id IS NOT NULL), '{}') AS card_ids
         FROM coach_question q LEFT JOIN coach_question_card qc ON qc.question_id = q.question_id
        WHERE q.asked_by = $1 AND q.answer_text IS NOT NULL
          AND ($2::timestamptz IS NULL OR q.answered_at > $2::timestamptz - ${OVERLAP})
        GROUP BY q.question_id`,
      [me, since]
    );

    res.json({
      server_time,
      full: since === null,
      user: { user_id: me, full_name: req.fieldUser.full_name, role: req.fieldUser.role },
      projects: projects.rows,
      businesses: businesses.rows,
      cards: cards.rows,
      entries: entries.rows,
      questions: questions.rows,
    });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// POST /field/api/sync  (plan §3.3 step 2). All the rules live in lib/sync.js;
// the route only connects the signed-in agent and their session.
// ---------------------------------------------------------------------------
router.post('/sync', async (req, res, next) => {
  try {
    const out = await processSync({
      body: req.body,
      user: { user_id: req.fieldUser.user_id },
      sessionId: req.fieldUser.session_id,
    });
    // Plan §7: answer this agent's waiting Coach questions now, inside this
    // request, capped at 15 s. Anything not answered stays queued for the next
    // sync. A failure here must never fail the sync itself: the entries are
    // already saved, and the phone would otherwise send them again.
    let coach = { answered: [], pending: 0, stopped: null };
    try {
      coach = await answerQuestions({ userId: req.fieldUser.user_id });
    } catch (err) {
      console.error('[coach] answering failed:', err.message);
    }
    const { rows: [{ server_time }] } = await query(`SELECT now() AS server_time`);
    // The answers also come back here, so the badge can appear after this
    // sync instead of waiting for the next bootstrap.
    res.json({ server_time, ...out, answers: coach.answered, questions_pending: coach.pending });
  } catch (err) {
    if (err.status === 400) {
      return res.status(400).json({ error: 'The sync batch was not in the right shape.', code: 'validation', fields: err.fields });
    }
    next(err);
  }
});

// ---------------------------------------------------------------------------
// Photos (plan §3.4). The phone calls upload-url, uploads the bytes straight
// to S3 (or /field/local-upload), then calls confirm.
// ---------------------------------------------------------------------------
const storage = createStorage();

// The photo, but only if it's on one of THIS agent's entries. Another
// agent's photo looks exactly like a missing one (404), so ids can't be
// probed.
async function ownPhoto(req) {
  const { photoId } = req.params;
  if (!/^[0-9a-f-]{36}$/i.test(photoId)) return null;
  const { rows: [p] } = await query(
    `SELECT p.photo_id, p.upload_status FROM photo p JOIN field_entry e ON e.entry_id = p.entry_id
      WHERE p.photo_id = $1 AND e.recorded_by = $2`,
    [photoId, req.fieldUser.user_id]
  );
  return p || null;
}

router.post('/photos/:photoId/upload-url', async (req, res, next) => {
  try {
    const p = await ownPhoto(req);
    if (!p) return res.status(404).json({ error: 'Photo not found. Sync the entry first.', code: 'not_found' });
    // Already confirmed: no new URL, so a confirmed photo can't be replaced
    // by a second upload. The phone just marks it done.
    if (p.upload_status === 'uploaded') return res.json({ status: 'uploaded' });
    res.json({ status: 'pending', upload: await storage.createUpload(p.photo_id) });
  } catch (err) {
    next(err);
  }
});

router.post('/photos/:photoId/confirm', async (req, res, next) => {
  try {
    const p = await ownPhoto(req);
    if (!p) return res.status(404).json({ error: 'Photo not found.', code: 'not_found' });
    // The idempotency guard (Phase 0 finding): sharp re-encoding is not
    // byte-identical, so a confirmed photo is never processed again.
    if (p.upload_status === 'uploaded') return res.json({ status: 'uploaded', skipped: true });

    let out;
    try {
      out = await storage.confirmPhoto(p.photo_id);
    } catch (err) {
      if (err.code !== 'NOT_AN_IMAGE') throw err;
      await query(`UPDATE photo SET upload_status = 'failed' WHERE photo_id = $1`, [p.photo_id]);
      return res.status(422).json({ error: 'That upload is not a photo.', code: 'not_image' });
    }
    if (!out) return res.status(409).json({ error: 'The photo has not been uploaded yet.', code: 'not_uploaded' });

    // "AND upload_status <> 'uploaded'": if two confirms raced, only one
    // counts in sync_log.
    const upd = await query(
      `UPDATE photo SET upload_status = 'uploaded', s3_key = $2, thumb_s3_key = $3,
              width_px = $4, height_px = $5, file_bytes = $6
        WHERE photo_id = $1 AND upload_status <> 'uploaded'`,
      [p.photo_id, keyFor(p.photo_id, 'original'), keyFor(p.photo_id, 'thumb'), out.width, out.height, out.bytes]
    );
    if (upd.rowCount === 1) {
      await query(
        `UPDATE sync_log SET photos_confirmed = photos_confirmed + 1
          WHERE sync_id = (SELECT MAX(sync_id) FROM sync_log WHERE session_id = $1)`,
        [req.fieldUser.session_id]
      );
    }
    res.json({ status: 'uploaded', width: out.width, height: out.height, bytes: out.bytes });
  } catch (err) {
    next(err);
  }
});

// JSON errors for the API (the site-wide 404/500 pages are HTML). Details of
// server errors are logged, never sent to the phone.
router.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  console.error('[field-api]', err);
  res.status(500).json({ error: 'Something went wrong on the server. Your entries are safe on the phone.', code: 'server' });
});

function parseSince(v) {
  if (v === undefined || v === '') return null;
  const d = new Date(String(v));
  return Number.isNaN(d.getTime()) ? 'bad' : d.toISOString();
}

function validationError(zodError) {
  return {
    error: 'Some fields are not right.',
    code: 'validation',
    fields: zodError.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
  };
}

// Plan §5: field actions are audited too. audit_log is shared with Heidi's
// admin pages, so the action names are prefixed "field_".
async function audit(userId, action, table, recordId, details, ip) {
  await query(
    `INSERT INTO audit_log (user_id, action, table_name, record_id, details, ip_address)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [userId, action, table, recordId ? String(recordId) : null, details ? JSON.stringify(details) : null, ip || null]
  );
}

module.exports = router;

module.exports.fieldLoginRateLimit = fieldLoginRateLimit;
