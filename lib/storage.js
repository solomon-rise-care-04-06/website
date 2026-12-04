// Photo storage driver: STORAGE_DRIVER=local | s3.
//
// IS 403 (external API): field photos go to a private Amazon S3 bucket. Main
// decision: the bucket is never public. Phones upload with a presigned POST,
// and pages show photos through presigned GET URLs that expire within an hour,
// so a withdrawn consent stops a photo from being shown soon after.
//
// Why a driver instead of calling S3 directly: the whole app (and every test)
// has to run on a laptop with no AWS account, and Frankie's bucket may not be
// ready when we demo. Both drivers expose the same methods, so routes never
// know which one they're talking to. (Python equivalent: a small class with
// two implementations picked by an env var, like Django's storage backends.)
//
// Keys are always built here from a validated photo UUID. Routes never pass in
// a free-form path, so a crafted photo_id can't write outside photos/ (local)
// or overwrite another prefix in the bucket (s3).
//
// Flow (plan §3.4):
//   1. createUpload(photoId)  -> where the phone should POST the original
//   2. phone uploads straight to S3 (or to our own server for local)
//   3. confirmPhoto(photoId)  -> re-encode with sharp, write web + thumb copies
const crypto = require('crypto');
const fs = require('fs/promises');
const path = require('path');
const sharp = require('sharp');

// The phone sends at most ~500 KB (plan §3.4), so 1.5 MB leaves headroom for a
// badly compressed photo while still stopping someone using us as free hosting.
const MAX_UPLOAD_BYTES = 1.5 * 1024 * 1024;

// Sizes made on confirm. 1600 matches what the phone already produces, so the
// server cap only matters if a client skipped resizing. 1024 is the public site
// size; 320 is the list thumbnail (same as the phone's own thumbnail).
const SIZES = { original: 1600, web: 1024, thumb: 320 };

// sharp's default pixel limit is ~268 MP. A real 1600 px photo is ~2 MP, so a
// much lower cap blocks "decompression bomb" images that are tiny on the wire
// but would eat the instance's RAM when decoded.
const MAX_INPUT_PIXELS = 40_000_000;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertPhotoId(photoId) {
  if (typeof photoId !== 'string' || !UUID_RE.test(photoId)) {
    const err = new Error('photo_id must be a UUID');
    err.code = 'BAD_PHOTO_ID';
    throw err;
  }
}

function keyFor(photoId, size) {
  assertPhotoId(photoId);
  if (!SIZES[size]) throw new Error(`Unknown photo size: ${size}`);
  return `photos/${size}/${photoId.toLowerCase()}.jpg`;
}

// Re-encode an uploaded image (plan §3.4 step 3). This does three jobs at once:
//   * rejects anything that isn't really an image (sharp throws on decode)
//   * strips ALL metadata, including EXIF GPS: sharp drops metadata unless you
//     call withMetadata(), which we never do. The phone already strips EXIF by
//     drawing through a canvas; this is the server-side second layer.
//   * applies the EXIF orientation first (.rotate() with no argument), so a
//     portrait photo stays portrait after its orientation tag is removed.
// Re-encoding a JPEG that was already compressed loses a little quality. At
// quality 80 that's not visible, and it's the price of not trusting the bytes.
async function processPhoto(buffer) {
  let meta;
  try {
    meta = await sharp(buffer, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();
  } catch (cause) {
    const err = new Error('Upload is not a readable image');
    err.code = 'NOT_AN_IMAGE';
    err.cause = cause;
    throw err;
  }
  if (!meta.width || !meta.height) {
    const err = new Error('Upload is not a readable image');
    err.code = 'NOT_AN_IMAGE';
    throw err;
  }

  const encode = (longEdge, quality) =>
    sharp(buffer, { limitInputPixels: MAX_INPUT_PIXELS })
      .rotate()
      // 'inside' keeps the aspect ratio; withoutEnlargement never upscales a
      // small photo (that would only add bytes, not detail).
      .resize({ width: longEdge, height: longEdge, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality, mozjpeg: true })
      .toBuffer({ resolveWithObject: true });

  // Sequential on purpose: three parallel decodes of the same image would triple
  // peak memory, and a t3.small Beanstalk instance doesn't have much to spare.
  const original = await encode(SIZES.original, 80);
  const web = await encode(SIZES.web, 75);
  const thumb = await encode(SIZES.thumb, 70);

  return {
    original: original.data,
    web: web.data,
    thumb: thumb.data,
    width: original.info.width,
    height: original.info.height,
    bytes: original.data.length,
  };
}

// ---------------------------------------------------------------------------
// local driver: files under ./uploads (or UPLOAD_DIR). Not served by
// express.static, so like the private bucket, photos are only reachable
// through a signed, expiring URL from getPhotoUrl.
// ---------------------------------------------------------------------------
function localDriver({ rootDir }) {
  const fileFor = (key) => path.join(rootDir, key);

  return {
    name: 'local',

    // Same shape as an S3 presigned POST ({ url, fields }) so the phone's upload
    // code has one path: a multipart form POST with no Authorization header.
    // Like S3's, the URL itself is the permission: signed for this one photo,
    // valid 15 minutes. The route that receives it (routes/field.js) checks
    // the signature and enforces MAX_UPLOAD_BYTES itself.
    async createUpload(photoId) {
      assertPhotoId(photoId);
      const id = photoId.toLowerCase();
      const exp = Math.floor(Date.now() / 1000) + 15 * 60;
      return {
        url: `/field/local-upload/${id}?exp=${exp}&sig=${signLocal(`${id}/upload/${exp}`)}`,
        fields: { 'Content-Type': 'image/jpeg' },
        maxBytes: MAX_UPLOAD_BYTES,
      };
    },

    async putObject(key, buffer) {
      const file = fileFor(key);
      await fs.mkdir(path.dirname(file), { recursive: true });
      // Write to a temp file and rename: a crash mid-write never leaves a
      // half-written photo under the real name. rename() replaces atomically,
      // which is what makes "confirm twice" and "retry the upload" harmless.
      const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
      await fs.writeFile(tmp, buffer);
      await fs.rename(tmp, file);
    },

    async getObject(key) {
      try {
        return await fs.readFile(fileFor(key));
      } catch (err) {
        if (err.code === 'ENOENT') return null;
        throw err;
      }
    },

    async exists(key) {
      try {
        await fs.access(fileFor(key));
        return true;
      } catch {
        return false;
      }
    },

    // Deleting a file that's already gone is fine (force), like S3.
    async deleteObject(key) {
      await fs.rm(fileFor(key), { force: true });
    },

    // Local stand-in for an S3 presigned GET (plan §3.4 step 6): a URL with an
    // expiry time and an HMAC signature. The route that serves it (Phase 2)
    // calls verifyLocalPhotoUrl, so a local link expires and can't be edited to
    // point at another photo, just like the real thing. Without the signature
    // anyone could guess /photos/<uuid> URLs from the review page HTML.
    async getPhotoUrl(photoId, size, ttlSeconds = 3600) {
      const key = keyFor(photoId, size);
      if (!(await this.exists(key))) return null;
      const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
      const sig = signLocal(`${photoId.toLowerCase()}/${size}/${exp}`);
      return `/field/photos/${photoId.toLowerCase()}/${size}?exp=${exp}&sig=${sig}`;
    },

    // For the local photo route only: the file to stream, or null.
    localFile(photoId, size) {
      return fileFor(keyFor(photoId, size));
    },
  };
}

// HMAC-SHA256 with the session secret. timingSafeEqual on verify so the
// signature can't be guessed one byte at a time from response timings.
function signLocal(payload) {
  const secret = process.env.SESSION_SECRET || 'dev-only-change-me';
  return crypto.createHmac('sha256', secret).update(payload).digest('base64url');
}
function verifyLocalPhotoUrl(photoId, size, exp, sig) {
  // 'upload' is the pseudo-size createUpload signs for the local POST target.
  if (!UUID_RE.test(String(photoId)) || !(SIZES[size] || size === 'upload')) return false;
  const expNum = Number(exp);
  if (!Number.isInteger(expNum) || expNum < Date.now() / 1000) return false;
  const expected = Buffer.from(signLocal(`${String(photoId).toLowerCase()}/${size}/${expNum}`));
  const given = Buffer.from(String(sig || ''));
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

// ---------------------------------------------------------------------------
// s3 driver: private bucket, phone uploads directly with a presigned POST so
// photo bytes never pass through (or tie up) the Beanstalk instance.
// The AWS SDK is required lazily so local dev and tests never load it.
// ---------------------------------------------------------------------------
function s3Driver({ bucket, region, client }) {
  if (!bucket) throw new Error('STORAGE_DRIVER=s3 needs S3_BUCKET');
  const { S3Client, PutObjectCommand, GetObjectCommand, HeadObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');
  // On Beanstalk the credentials come from the instance role, never from env vars.
  const s3 = client || new S3Client({ region });

  return {
    name: 's3',

    // Presigned POST (not PUT) because only POST policies can enforce a
    // content-length-range: S3 itself rejects anything over 1.5 MB, so a stolen
    // token can't upload a 2 GB file to our bill.
    async createUpload(photoId) {
      const { createPresignedPost } = require('@aws-sdk/s3-presigned-post');
      const key = keyFor(photoId, 'original');
      const post = await createPresignedPost(s3, {
        Bucket: bucket,
        Key: key,
        Conditions: [
          ['content-length-range', 1, MAX_UPLOAD_BYTES],
          ['eq', '$Content-Type', 'image/jpeg'],
        ],
        Fields: { 'Content-Type': 'image/jpeg' },
        // 15 minutes is plenty for one ~400 KB photo, even on a slow 3G line.
        Expires: 15 * 60,
      });
      return { url: post.url, fields: post.fields, maxBytes: MAX_UPLOAD_BYTES };
    },

    async putObject(key, buffer, contentType = 'image/jpeg') {
      await s3.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: buffer, ContentType: contentType }));
    },

    async getObject(key) {
      try {
        const res = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
        return Buffer.from(await res.Body.transformToByteArray());
      } catch (err) {
        if (err.name === 'NoSuchKey' || err.$metadata?.httpStatusCode === 404) return null;
        throw err;
      }
    },

    async exists(key) {
      try {
        await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
        return true;
      } catch (err) {
        if (err.name === 'NotFound' || err.$metadata?.httpStatusCode === 404) return false;
        throw err;
      }
    },

    // S3 answers 204 for a key that doesn't exist, so this is safe to repeat.
    // Needs s3:DeleteObject on photos/* (runbook).
    async deleteObject(key) {
      await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    },

    // 1-hour presigned GET (plan §3.4 step 6). Short-lived on purpose: when
    // consent is withdrawn, /media and the review page stop issuing new links
    // at once, and any link already handed out dies within the hour.
    // It doesn't check the object exists (that would cost a HeadObject per
    // photo on every review page load); a missing photo just shows as broken.
    async getPhotoUrl(photoId, size, ttlSeconds = 3600) {
      const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
      const key = keyFor(photoId, size);
      return getSignedUrl(s3, new GetObjectCommand({ Bucket: bucket, Key: key }), { expiresIn: ttlSeconds });
    },
  };
}

// Build a storage object. Options override env vars, which is how tests point
// the local driver at a temp folder.
function createStorage(opts = {}) {
  const driverName = opts.driver || process.env.STORAGE_DRIVER || 'local';
  let driver;
  if (driverName === 'local') {
    driver = localDriver({ rootDir: opts.rootDir || process.env.UPLOAD_DIR || path.join(__dirname, '..', 'uploads') });
  } else if (driverName === 's3') {
    driver = s3Driver({
      bucket: opts.bucket || process.env.S3_BUCKET,
      region: opts.region || process.env.AWS_REGION,
      client: opts.client,
    });
  } else {
    throw new Error(`Unknown STORAGE_DRIVER "${driverName}" (use local or s3)`);
  }

  return {
    ...driver,

    // Plan §3.4 step 3. Safe to call twice in the sense that matters: the same
    // three keys are overwritten, nothing is duplicated, and EXIF stays gone.
    // It is NOT byte-identical on a second call, because it re-encodes an
    // already re-encoded JPEG (a little quality lost each time). So the confirm
    // ROUTE is the real idempotency guard: it returns early when the DB already
    // says upload_status='uploaded', and upload-url refuses to hand out a new
    // URL for a confirmed photo. (Found by test/storage.test.js in Phase 0.)
    // Returns null if the phone hasn't actually uploaded yet, so the route can
    // answer "not uploaded" instead of 500.
    async confirmPhoto(photoId) {
      const originalKey = keyFor(photoId, 'original');
      const buffer = await driver.getObject(originalKey);
      if (!buffer) return null;
      const out = await processPhoto(buffer);
      await driver.putObject(keyFor(photoId, 'web'), out.web, 'image/jpeg');
      await driver.putObject(keyFor(photoId, 'thumb'), out.thumb, 'image/jpeg');
      // Overwrite the original last, with the stripped re-encode, so nothing
      // that still carries the phone's raw bytes stays in storage.
      await driver.putObject(originalKey, out.original, 'image/jpeg');
      return { width: out.width, height: out.height, bytes: out.bytes };
    },

    // Withdrawn consent / removed photo (Phase 6b): delete every stored copy
    // (original, web, thumb). Safe to call twice. Throws if storage refuses,
    // so the caller can tell staff the files are still there.
    async deletePhoto(photoId) {
      for (const size of Object.keys(SIZES)) await driver.deleteObject(keyFor(photoId, size));
    },
  };
}

module.exports = { createStorage, processPhoto, keyFor, verifyLocalPhotoUrl, MAX_UPLOAD_BYTES, SIZES };
