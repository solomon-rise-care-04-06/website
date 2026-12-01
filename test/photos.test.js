// Photo upload + confirm routes (plan §3.4, §8 "photos"): upload-url refuses
// another agent's photo; confirming twice is harmless (and skipped); a
// non-image is rejected; the stored output has no EXIF.
import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import sharp from 'sharp';
import request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeDb } from './helpers/db.js';
import app from '../app.js';
import poolModule from '../db/pool.js';
import storageModule from '../lib/storage.js';
import { toWireEntryWithHash } from '../public/field/js/payload.js';

const { pool, query } = poolModule;
const { keyFor } = storageModule;
const FIX = path.join(__dirname, 'fixtures');
const PASSWORD = process.env.FIELD_STUB_PASSWORD;
const uuid = () => crypto.randomUUID();
const fileFor = (id, size) => path.join(process.env.UPLOAD_DIR, keyFor(id, size));

describeDb('photo upload and confirm', () => {
  let agentToken, otherToken, projectId;

  const signIn = async (email) =>
    (await request(app).post('/field/api/login').send({ email, password: PASSWORD, code: '000000', device_id: uuid() })).body.token;
  const post = (token, url) => request(app).post(url).set('Authorization', `Bearer ${token}`);

  // Sync one entry with one photo, so the server has a pending photo row.
  async function syncedPhoto(hasPeople = false) {
    const photo = { photo_id: uuid(), width_px: 1600, height_px: 1200, file_bytes: 300000,
      sha256: crypto.randomBytes(32).toString('hex'), has_people: hasPeople, alt_text: 'Market stall', consent_ids: [] };
    const entry = await toWireEntryWithHash({
      entry_id: uuid(), entry_type: 'visit', project_id: projectId, business_id: null, entry_date: '2026-11-20',
      people_served: null, latitude: null, longitude: null, gps_accuracy_m: null, location_source: 'project_default',
      note: 'Visit', recorded_at: '2026-11-20T01:00:00.000Z', metrics: null, story: null, photo_ids: [photo.photo_id], base_version: 0,
    }, [photo]);
    const res = await post(agentToken, '/field/api/sync').send({ device_id: uuid(), entries: [entry] });
    expect(res.body.results[0].status).toBe('accepted');
    return photo.photo_id;
  }

  // Upload exactly as the phone does: multipart form with the presigned
  // fields first, then the file, and NO Authorization header.
  async function upload(target, bytes) {
    let r = request(app).post(target.url);
    for (const [k, v] of Object.entries(target.fields)) r = r.field(k, v);
    return r.attach('file', bytes, { filename: 'photo.jpg', contentType: 'image/jpeg' });
  }

  beforeAll(async () => {
    agentToken = await signIn('agent@example.org');
    otherToken = await signIn('editor@example.org');
    projectId = (await query(`SELECT project_id FROM project WHERE slug = 'test-school-literacy'`)).rows[0].project_id;
  });
  afterAll(async () => {
    await fs.rm(process.env.UPLOAD_DIR, { recursive: true, force: true });
    await pool.end();
  });

  it('upload-url refuses another agent’s photo and an unknown one (same 404)', async () => {
    const id = await syncedPhoto();
    expect((await post(otherToken, `/field/api/photos/${id}/upload-url`)).status).toBe(404);
    expect((await post(agentToken, `/field/api/photos/${uuid()}/upload-url`)).status).toBe(404);
    expect((await request(app).post(`/field/api/photos/${id}/upload-url`)).status).toBe(401);
  });

  it('upload, confirm: re-encoded with no EXIF, thumb + web made, sync_log counts it', async () => {
    const id = await syncedPhoto(false);
    const u = await post(agentToken, `/field/api/photos/${id}/upload-url`);
    expect(u.body.status).toBe('pending');
    expect(u.body.upload.fields['Content-Type']).toBe('image/jpeg');

    // Confirm before uploading: "not uploaded yet", not a 500.
    expect((await post(agentToken, `/field/api/photos/${id}/confirm`)).body.code).toBe('not_uploaded');

    const original = await fs.readFile(path.join(FIX, 'photo-portrait-exif.jpg'));
    expect((await sharp(original).metadata()).exif).toBeDefined(); // fixture really has EXIF (incl. GPS)
    expect((await upload(u.body.upload, original)).status).toBe(204);

    const c = await post(agentToken, `/field/api/photos/${id}/confirm`);
    expect(c.status).toBe(200);
    expect(c.body.status).toBe('uploaded');
    // Orientation 6 applied: the stored photo is portrait.
    expect(c.body.height).toBeGreaterThan(c.body.width);

    for (const size of ['original', 'web', 'thumb']) {
      const meta = await sharp(await fs.readFile(fileFor(id, size))).metadata();
      expect(meta.exif).toBeUndefined();
      expect(meta.orientation).toBeUndefined();
    }
    const row = (await query(`SELECT upload_status, s3_key, thumb_s3_key FROM photo WHERE photo_id = $1`, [id])).rows[0];
    expect(row).toEqual({ upload_status: 'uploaded', s3_key: keyFor(id, 'original'), thumb_s3_key: keyFor(id, 'thumb') });
    const log = await query(`SELECT photos_confirmed FROM sync_log ORDER BY sync_id DESC LIMIT 1`);
    expect(log.rows[0].photos_confirmed).toBe(1);

    // Confirm twice: skipped, files untouched (byte-identical), not counted again.
    const before = await fs.readFile(fileFor(id, 'original'));
    const again = await post(agentToken, `/field/api/photos/${id}/confirm`);
    expect(again.body).toEqual({ status: 'uploaded', skipped: true });
    expect((await fs.readFile(fileFor(id, 'original'))).equals(before)).toBe(true);
    expect((await query(`SELECT photos_confirmed FROM sync_log ORDER BY sync_id DESC LIMIT 1`)).rows[0].photos_confirmed).toBe(1);

    // And no new upload URL for a confirmed photo.
    expect((await post(agentToken, `/field/api/photos/${id}/upload-url`)).body).toEqual({ status: 'uploaded' });
  });

  it('a non-image upload is rejected and the photo marked failed', async () => {
    const id = await syncedPhoto();
    const u = await post(agentToken, `/field/api/photos/${id}/upload-url`);
    await upload(u.body.upload, Buffer.from('<html>not a photo</html>'));
    const c = await post(agentToken, `/field/api/photos/${id}/confirm`);
    expect(c.status).toBe(422);
    expect(c.body.code).toBe('not_image');
    expect((await query(`SELECT upload_status FROM photo WHERE photo_id = $1`, [id])).rows[0].upload_status).toBe('failed');
  });

  it('the local upload URL is signed for one photo, and size-limited', async () => {
    const id = await syncedPhoto();
    const u = (await post(agentToken, `/field/api/photos/${id}/upload-url`)).body.upload;
    const small = await fs.readFile(path.join(FIX, 'photo-portrait-exif.jpg'));
    // Same signature, different photo id: refused.
    const forged = { ...u, url: u.url.replace(id, uuid()) };
    expect((await upload(forged, small)).status).toBe(403);
    // Over 1.5 MB: refused (the 4 MB fixture stands in for a phone that skipped resizing).
    const big = await fs.readFile(path.join(FIX, 'photo-4mb.jpg'));
    expect((await upload(u, big)).status).toBe(413);
  });
});
