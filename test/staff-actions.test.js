// Phase 6b staff actions: withdraw consent, remove a photo, sign out a lost
// phone, approve a card's Pijin text. Each one: who may do it, Heidi's CSRF
// token + same-origin required, the database change, the public view, the
// stored files, the audit_log row, and that doing it twice changes nothing.
import crypto from 'crypto';
import request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeDb } from './helpers/db.js';
import app from '../app.js';
import poolModule from '../db/pool.js';
import { toWireEntryWithHash, toWireConsent } from '../public/field/js/payload.js';
import staffSession from './helpers/staff-session.js';
import storageModule from '../lib/storage.js';
import staffActions from '../lib/staff-actions.js';

const { pool, query } = poolModule;
const { createStaffSession } = staffSession;
const { createStorage, keyFor } = storageModule;
const PASSWORD = process.env.FIELD_STUB_PASSWORD;
const SECRET = process.env.SESSION_SECRET;
const HOST = 'actions.test';
const ORIGIN = `http://${HOST}`;
const uuid = () => crypto.randomUUID();
const SIZES = ['original', 'web', 'thumb'];
// The bootstrap response nests the playbook cards; find ours wherever it is.
const findCard = (body, id) => {
  for (const v of Object.values(body)) {
    const list = Array.isArray(v) ? v : v && typeof v === 'object' ? Object.values(v).find(Array.isArray) : null;
    const hit = Array.isArray(list) && list.find((c) => c && c.card_id === id && c.texts);
    if (hit) return hit;
  }
  return null;
};

describeDb('Phase 6b staff actions', () => {
  let ids, agentToken, cookies, csrf, cardId;
  const deviceId = uuid();
  const storage = createStorage();

  const sync = (body, token = agentToken, device = deviceId) => request(app).post('/field/api/sync')
    .set('Authorization', `Bearer ${token}`).send({ device_id: device, ...body });
  const get = (path, who = 'editor') => request(app).get(path).set('Host', HOST).set('Cookie', cookies[who]);
  const post = (path, form = {}, who = 'editor', { token = true, origin = ORIGIN } = {}) => {
    const r = request(app).post(path).set('Host', HOST).set('Cookie', cookies[who]).type('form');
    if (origin) r.set('Origin', origin);
    return r.send(token ? { _csrf: csrf[who], ...form } : form);
  };
  const audits = async (action, recordId) => (await query(
    `SELECT user_id, details FROM audit_log WHERE action = $1 AND record_id = $2 ORDER BY audit_id`, [action, String(recordId)])).rows;
  const files = async (photoId) => Promise.all(SIZES.map((s) => storage.exists(keyFor(photoId, s))));
  const publicPhoto = async (photoId) => (await query(`SELECT 1 FROM v_public_photos WHERE photo_id = $1`, [photoId])).rowCount === 1;

  const makePhoto = (o = {}) => ({
    photo_id: uuid(), width_px: 1600, height_px: 1200, file_bytes: 300000,
    sha256: crypto.randomBytes(32).toString('hex'), has_people: false, alt_text: 'Market stall', consent_ids: [], ...o,
  });
  // An approved entry whose photos are uploaded and stored, as after a real
  // sync + upload + confirm, so the photos are in v_public_photos.
  const approvedEntry = async ({ photos, consents = [], story = null }) => {
    const e = await toWireEntryWithHash({
      entry_id: uuid(), entry_type: story ? 'story' : 'visit', project_id: ids.school, business_id: null,
      entry_date: '2026-11-20', people_served: 3, latitude: -9.4319, longitude: 159.9556, gps_accuracy_m: 10,
      location_source: 'gps', note: 'Staff actions test', recorded_at: '2026-11-20T01:00:00.000Z', metrics: null, story,
      photo_ids: photos.map((p) => p.photo_id), base_version: 0,
    }, photos);
    const res = await sync({ consents, entries: [e] });
    expect(res.body.results[0].status).toBe('accepted');
    for (const p of photos) {
      for (const s of SIZES) await storage.putObject(keyFor(p.photo_id, s), Buffer.from(`fake ${s}`));
      await query(`UPDATE photo SET upload_status = 'uploaded' WHERE photo_id = $1`, [p.photo_id]);
    }
    await query(`UPDATE field_entry SET review_status = 'approved' WHERE entry_id = $1`, [e.entry_id]);
    return e;
  };

  beforeAll(async () => {
    const login = await request(app).post('/field/api/login')
      .send({ email: 'agent@example.org', password: PASSWORD, code: '000000', device_id: deviceId });
    expect(login.status).toBe(200);
    agentToken = login.body.token;
    await query(`INSERT INTO app_user (email, full_name, role) VALUES
                   ('viewer@example.org', 'Test Viewer', 'viewer'), ('admin@example.org', 'Test Admin', 'admin')
                 ON CONFLICT (email) DO NOTHING`);
    ids = (await query(
      `SELECT (SELECT project_id FROM project WHERE slug='test-school-literacy') AS school,
              (SELECT user_id FROM app_user WHERE email='agent@example.org') AS agent,
              (SELECT user_id FROM app_user WHERE email='editor@example.org') AS editor,
              (SELECT user_id FROM app_user WHERE email='viewer@example.org') AS viewer,
              (SELECT user_id FROM app_user WHERE email='admin@example.org') AS admin`)).rows[0];
    const mk = (id, role) => createStaffSession(pool, { id, role }, SECRET);
    const made = { editor: await mk(ids.editor, 'editor'), admin: await mk(ids.admin, 'admin'), viewer: await mk(ids.viewer, 'viewer') };
    cookies = Object.fromEntries(Object.entries(made).map(([k, v]) => [k, v.cookie]));
    csrf = Object.fromEntries(Object.entries(made).map(([k, v]) => [k, v.csrf]));

    // A test card of our own, so the seeded cards (if any) are left alone.
    cardId = (await query(
      `INSERT INTO playbook_card (card_code, topic, sort_order) VALUES ($1, 'pricing', 999) RETURNING card_id`,
      [`PB-T${Date.now() % 100000}`])).rows[0].card_id;
    await query(
      `INSERT INTO playbook_card_text (card_id, lang, title, problem_signs, what_to_say, exercise) VALUES
         ($1, 'en', 'Price that covers every cost', 'Selling below cost', 'Add up your costs', 'Cost one item'),
         ($1, 'pis', 'Praes wea kavarem evri kost (DRAFT, needs SRCA review.)', 'Salem andanit long kost', 'Kaontem evri kost', 'Kaontem kost blong wan samting')`,
      [cardId]);
  });

  afterAll(async () => {
    await query(`DELETE FROM playbook_card_text WHERE card_id = $1`, [cardId]);
    await query(`DELETE FROM playbook_card WHERE card_id = $1`, [cardId]);
  });

  // -------------------------------------------------------------------------
  it('withdraw consent: confirm page, then every photo removed (files deleted), story withdrawn, audited', async () => {
    const consent = toWireConsent({ consent_id: uuid(), person_name: 'Rose Kiko', method: 'verbal', is_minor: false,
      allow_website: true, allow_newsletter: true, given_at: '2026-11-20T01:00:00.000Z', user_id: ids.agent, synced: false });
    const withRose = makePhoto({ has_people: true, consent_ids: [consent.consent_id], alt_text: 'Rose at her stall' });
    const story = { story_id: uuid(), title: 'Rose’s stall', body: 'Rose sells bread.', language: 'en', consent_ids: [consent.consent_id] };
    const e = await approvedEntry({ photos: [withRose], consents: [consent], story });
    await query(`UPDATE story SET status = 'published' WHERE story_id = $1`, [story.story_id]);
    expect(await publicPhoto(withRose.photo_id)).toBe(true);
    const path = `/admin/review/${e.entry_id}/consents/${consent.consent_id}/withdraw`;

    // The entry page links to a confirmation page; nothing changes on GET.
    const detail = await get(`/admin/review/${e.entry_id}`);
    expect(detail.text).toContain(`href="${path}"`);
    const confirm = await get(path);
    expect(confirm.status).toBe(200);
    expect(confirm.text).toContain('Rose Kiko');
    expect(confirm.text).toMatch(/1 photo showing them will be removed/);
    expect(confirm.text).toContain(`name="_csrf" value="${csrf.editor}"`);
    expect(await publicPhoto(withRose.photo_id)).toBe(true);

    // Viewer: no link, no page, no POST. Missing token / foreign origin: refused.
    expect((await get(`/admin/review/${e.entry_id}`, 'viewer')).text).not.toContain(path);
    expect((await get(path, 'viewer')).status).toBe(403);
    expect((await post(path, {}, 'viewer')).status).toBe(403);
    expect((await post(path, {}, 'editor', { token: false })).status).toBe(403);
    expect((await post(path, {}, 'editor', { origin: 'https://evil.example' })).status).toBe(403);
    expect(await publicPhoto(withRose.photo_id)).toBe(true);

    const res = await post(path, { reason: 'Asked by phone' });
    expect(res.status).toBe(303);
    expect(res.headers.location).toBe(`/admin/review/${e.entry_id}`);
    const c = (await query(`SELECT withdrawn_at, withdrawn_by, withdrawn_reason FROM consent_record WHERE consent_id = $1`, [consent.consent_id])).rows[0];
    expect(c).toMatchObject({ withdrawn_by: ids.editor, withdrawn_reason: 'Asked by phone' });
    expect(c.withdrawn_at).toBeTruthy();
    const ph = (await query(`SELECT is_withdrawn, withdrawn_by FROM photo WHERE photo_id = $1`, [withRose.photo_id])).rows[0];
    expect(ph).toEqual({ is_withdrawn: true, withdrawn_by: ids.editor });
    expect((await query(`SELECT status FROM story WHERE story_id = $1`, [story.story_id])).rows[0].status).toBe('withdrawn');
    expect(await publicPhoto(withRose.photo_id)).toBe(false);
    expect(await files(withRose.photo_id)).toEqual([false, false, false]);
    const [a] = await audits('consent_withdrawn', consent.consent_id);
    expect(a.user_id).toBe(ids.editor);
    expect(a.details).toMatchObject({ entry_id: e.entry_id, reason: 'Asked by phone', photos_removed: [withRose.photo_id], stories_withdrawn: [story.story_id] });

    // The page says so, and no longer offers the action or a photo link.
    const after = await get(`/admin/review/${e.entry_id}`);
    expect(after.text).toContain('Consent withdrawn for Rose Kiko. 1 photo removed and 1 story withdrawn');
    expect(after.text).toContain('Removed. The photo files were deleted.');
    expect(after.text).not.toContain(`href="${path}"`);

    // Twice: nothing changes, no second audit row.
    expect((await post(path)).status).toBe(303);
    expect(await audits('consent_withdrawn', consent.consent_id)).toHaveLength(1);
    expect((await get(`/admin/review/${e.entry_id}`)).text).toContain('already withdrawn');
    // A consent that isn't on this entry: 404.
    expect((await post(`/admin/review/${uuid()}/consents/${consent.consent_id}/withdraw`)).status).toBe(404);
  });

  it('remove photo: confirm page, then hidden from v_public_photos, files deleted, audited', async () => {
    const keep = makePhoto({ alt_text: 'Keep me' });
    const drop = makePhoto({ alt_text: 'Blurry stall' });
    const e = await approvedEntry({ photos: [keep, drop] });
    expect(await publicPhoto(drop.photo_id)).toBe(true);
    const path = `/admin/review/${e.entry_id}/photos/${drop.photo_id}/remove`;

    expect((await get(`/admin/review/${e.entry_id}`)).text).toContain(`href="${path}"`);
    const confirm = await get(path);
    expect(confirm.status).toBe(200);
    expect(confirm.text).toContain('Blurry stall');
    expect((await post(path, {}, 'editor', { token: false })).status).toBe(403);
    expect((await post(path, {}, 'viewer')).status).toBe(403);

    const res = await post(path, {}, 'admin');
    expect(res.status).toBe(303);
    expect(await publicPhoto(drop.photo_id)).toBe(false);
    expect(await publicPhoto(keep.photo_id)).toBe(true);
    expect(await files(drop.photo_id)).toEqual([false, false, false]);
    expect(await files(keep.photo_id)).toEqual([true, true, true]);
    const [a] = await audits('photo_removed', drop.photo_id);
    expect(a).toMatchObject({ user_id: ids.admin, details: { entry_id: e.entry_id } });
    expect((await get(`/admin/review/${e.entry_id}`, 'admin')).text).toContain('Photo removed. It can’t appear publicly.');

    expect((await post(path, {}, 'admin')).status).toBe(303);
    expect(await audits('photo_removed', drop.photo_id)).toHaveLength(1);
  });

  it('if storage refuses the delete, the photo is still hidden and staff are told the files remain', async () => {
    const p = makePhoto();
    const e = await approvedEntry({ photos: [p] });
    const failing = { deletePhoto: async () => { throw Object.assign(new Error('denied'), { name: 'AccessDenied' }); } };
    const out = await staffActions.removePhoto({ entryId: e.entry_id, photoId: p.photo_id, userId: ids.editor, storage: failing });
    expect(out).toMatchObject({ result: 'ok', filesNotDeleted: [p.photo_id] });
    expect(await publicPhoto(p.photo_id)).toBe(false);
    expect(await audits('photo_removed', p.photo_id)).toHaveLength(1);
    await storage.deletePhoto(p.photo_id);
  });

  // -------------------------------------------------------------------------
  it('field phones: lists signed-in phones; "Sign out this phone" revokes it and its next sync gets 401 revoked', async () => {
    const lostDevice = uuid();
    const lost = await request(app).post('/field/api/login')
      .send({ email: 'agent@example.org', password: PASSWORD, code: '000000', device_id: lostDevice, device_label: 'Lost test phone' });
    expect(lost.status).toBe(200);
    const { rows: [s] } = await query(
      `SELECT session_id FROM field_session WHERE device_id = $1 AND revoked_at IS NULL`, [lostDevice]);
    const path = `/admin/field-devices/${s.session_id}/sign-out`;

    expect((await get('/admin/field-devices', 'viewer')).status).toBe(403);
    const page = await get('/admin/field-devices');
    expect(page.status).toBe(200);
    expect(page.text).toContain(`action="${path}"`);
    expect(page.text).toContain('Test Field Agent');
    // Our header links to it.
    expect((await get('/admin/review')).text).toContain('href="/admin/field-devices"');
    expect((await get('/admin/review', 'viewer')).text).not.toContain('href="/admin/field-devices"');

    expect((await post(path, {}, 'viewer')).status).toBe(403);
    expect((await post(path, {}, 'editor', { token: false })).status).toBe(403);
    expect((await post(path, {}, 'editor', { origin: 'https://evil.example' })).status).toBe(403);
    expect((await sync({ entries: [] }, lost.body.token, lostDevice)).status).toBe(200);

    const res = await post(path);
    expect(res.status).toBe(303);
    expect(res.headers.location).toBe('/admin/field-devices');
    const row = (await query(`SELECT revoked_at, revoked_by FROM field_session WHERE session_id = $1`, [s.session_id])).rows[0];
    expect(row.revoked_by).toBe(ids.editor);
    const next = await sync({ entries: [] }, lost.body.token, lostDevice);
    expect(next.status).toBe(401);
    expect(next.body.code).toBe('revoked');
    // The agent's other phone is untouched.
    expect((await sync({ entries: [] })).status).toBe(200);
    const [a] = await audits('device_signed_out', s.session_id);
    expect(a).toMatchObject({ user_id: ids.editor, details: { agent_email: 'agent@example.org' } });

    const after = await get('/admin/field-devices');
    expect(after.text).toContain('Signed out Test Field Agent’s phone');
    expect(after.text).not.toContain(`action="${path}"`);
    expect((await post(path)).status).toBe(303);
    expect(await audits('device_signed_out', s.session_id)).toHaveLength(1);
  });

  // -------------------------------------------------------------------------
  it('playbook: playbook:edit only; "Approve Pijin text" removes the DRAFT marker, audited, phones get it', async () => {
    const path = `/admin/playbook/${cardId}/approve-pis`;
    expect((await get('/admin/playbook', 'viewer')).status).toBe(403);
    expect((await get('/admin/review', 'viewer')).text).not.toContain('href="/admin/playbook"');
    const page = await get('/admin/playbook');
    expect(page.status).toBe(200);
    // The list is a table; each card ID opens the card, where Approve is.
    expect(page.text).toContain(`href="/admin/playbook/${cardId}?status=waiting"`);
    expect(page.text).toContain('Praes wea kavarem evri kost');
    expect(page.text).not.toContain('(DRAFT, needs SRCA review.)');   // shown clean, in the drafts list
    const detail = await get(`/admin/playbook/${cardId}?status=waiting`);
    expect(detail.text).toContain(`action="${path}?status=waiting"`);
    expect(detail.text).toContain('Back to list');

    expect((await post(path, {}, 'viewer')).status).toBe(403);
    expect((await post(path, {}, 'editor', { token: false })).status).toBe(403);
    const pisTitle = async () => (await query(`SELECT title FROM playbook_card_text WHERE card_id = $1 AND lang = 'pis'`, [cardId])).rows[0].title;
    expect(await pisTitle()).toMatch(/\(DRAFT, needs SRCA review\.\)$/);

    const res = await post(path);
    expect(res.status).toBe(303);
    expect(await pisTitle()).toBe('Praes wea kavarem evri kost');
    const [a] = await audits('pis_card_approved', cardId);
    expect(a).toMatchObject({ user_id: ids.editor, details: { lang: 'pis', title: 'Praes wea kavarem evri kost' } });
    expect((await get('/admin/playbook')).text).toContain('Approved the Pijin text of');

    // A phone that last synced before the approval gets the new title on its
    // next (incremental) sync.
    const since = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const boot = await request(app).get(`/field/api/bootstrap?since=${encodeURIComponent(since)}`).set('Authorization', `Bearer ${agentToken}`);
    const card = JSON.stringify(boot.body).includes(`"card_id":${cardId},`)
      ? findCard(boot.body, cardId) : null;
    expect(card?.texts?.pis?.title).toBe('Praes wea kavarem evri kost');
    expect(card.version).toBe(2);

    expect((await post(path)).status).toBe(303);
    expect(await audits('pis_card_approved', cardId)).toHaveLength(1);
    expect((await post('/admin/playbook/99999999/approve-pis')).status).toBe(404);
  });
});
