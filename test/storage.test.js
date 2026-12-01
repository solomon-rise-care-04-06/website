// Storage driver tests (local driver only; S3 is exercised through the same
// interface on Beanstalk). Covers the photo rules from plan §3.4 and §8:
// EXIF stripped, non-images rejected, confirm is safe to repeat.
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import storageModule from '../lib/storage.js';

const { createStorage, processPhoto, keyFor } = storageModule;
const FIX = path.join(__dirname, 'fixtures');
const PHOTO_ID = '6f1c2b6e-1d2a-4c55-9a51-0b7f3c2d9e10';

let tmpDir;
let storage;

beforeAll(async () => {
  // A fresh temp folder per run, so tests never read photos a previous run left.
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'srca-storage-'));
  storage = createStorage({ driver: 'local', rootDir: tmpDir });
});

afterAll(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

describe('processPhoto', () => {
  it('shrinks a 4 MB camera photo to the 1600 px / 500 KB budget', async () => {
    const out = await processPhoto(await fs.readFile(path.join(FIX, 'photo-4mb.jpg')));
    expect(Math.max(out.width, out.height)).toBe(1600);
    expect(out.bytes).toBeLessThanOrEqual(500 * 1024);
  });

  it('strips EXIF (including GPS) and keeps a portrait photo upright', async () => {
    const input = await fs.readFile(path.join(FIX, 'photo-portrait-exif.jpg'));
    // Sanity check: the fixture really does carry EXIF and orientation 6.
    const before = await sharp(input).metadata();
    expect(before.exif).toBeDefined();
    expect(before.orientation).toBe(6);

    const out = await processPhoto(input);
    for (const buf of [out.original, out.web, out.thumb]) {
      const meta = await sharp(buf).metadata();
      expect(meta.exif).toBeUndefined();
      expect(meta.orientation).toBeUndefined();
    }
    // Stored 1600x1200 with "rotate 90°", so the upright result is portrait.
    expect(out.height).toBeGreaterThan(out.width);
  });

  it('makes 1024 px web and 320 px thumbnail copies', async () => {
    const out = await processPhoto(await fs.readFile(path.join(FIX, 'photo-4mb.jpg')));
    const web = await sharp(out.web).metadata();
    const thumb = await sharp(out.thumb).metadata();
    expect(Math.max(web.width, web.height)).toBe(1024);
    expect(Math.max(thumb.width, thumb.height)).toBe(320);
  });

  it('rejects a file that is not an image', async () => {
    await expect(processPhoto(Buffer.from('<?php echo "hi"; ?>'))).rejects.toMatchObject({ code: 'NOT_AN_IMAGE' });
  });
});

describe('local storage driver', () => {
  it('only builds keys from a real UUID (no path tricks)', () => {
    expect(() => keyFor('../../etc/passwd', 'original')).toThrow(/UUID/);
    expect(keyFor(PHOTO_ID, 'thumb')).toBe(`photos/thumb/${PHOTO_ID}.jpg`);
  });

  it('returns an upload target shaped like an S3 presigned POST', async () => {
    const target = await storage.createUpload(PHOTO_ID);
    expect(target.url).toBe(`/field/api/photos/${PHOTO_ID}/local-upload`);
    expect(target.fields['Content-Type']).toBe('image/jpeg');
    expect(target.maxBytes).toBe(1.5 * 1024 * 1024);
  });

  it('confirmPhoto returns null before the phone has uploaded', async () => {
    expect(await storage.confirmPhoto('00000000-0000-4000-8000-000000000000')).toBeNull();
  });

  // Byte-for-byte idempotency is the confirm route's job (it checks
  // upload_status in the DB first, Phase 2). At the storage level, "harmless"
  // means: no error, same keys, same dimensions, still no EXIF.
  it('confirming twice is harmless: same files, same size, no EXIF', async () => {
    await storage.putObject(keyFor(PHOTO_ID, 'original'), await fs.readFile(path.join(FIX, 'photo-portrait-exif.jpg')));

    const first = await storage.confirmPhoto(PHOTO_ID);
    const second = await storage.confirmPhoto(PHOTO_ID);

    expect({ w: second.width, h: second.height }).toEqual({ w: first.width, h: first.height });
    const files = await fs.readdir(path.join(tmpDir, 'photos', 'original'));
    expect(files.filter((f) => f.endsWith('.jpg'))).toEqual([`${PHOTO_ID}.jpg`]);
    for (const size of ['original', 'web', 'thumb']) {
      const meta = await sharp(await storage.getObject(keyFor(PHOTO_ID, size))).metadata();
      expect(meta.exif).toBeUndefined();
    }
  });

  it('readTarget points /media at a file for local, nothing for a missing photo', async () => {
    expect(await storage.readTarget(keyFor(PHOTO_ID, 'web'))).toHaveProperty('file');
    expect(await storage.readTarget(keyFor('00000000-0000-4000-8000-000000000000', 'web'))).toBeNull();
  });
});
