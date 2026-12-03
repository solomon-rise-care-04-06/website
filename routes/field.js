// Field app (offline-first PWA). Owner: Michael (backup: Ash).
//
// The UI is static files in public/field/ (index.html, CSS, ES modules),
// served by express.static in app.js. It is NOT rendered with EJS: a page
// that must open with no signal has to be cached by the service worker ahead
// of time, and a server-rendered page can't be (plan §2, decision #17).
//
// This router only adds:
//   * securityHeaders: a stricter Content-Security-Policy for /field, mounted
//     in app.js BEFORE express.static so it covers the static files too
//   * /field/api/*: the JSON API (routes/field-api.js)
//   * /field/photos/...: signed local photo URLs (STORAGE_DRIVER=local only)
//   * /field/local-upload/...: the local stand-in for S3's presigned POST
const express = require('express');
const { createStorage, verifyLocalPhotoUrl, keyFor, MAX_UPLOAD_BYTES } = require('../lib/storage');

const router = express.Router();

// The worker caches the shell for offline use. Direct requests revalidate
// these files so a fresh stylesheet can't be paired with yesterday's script.
const SHELL_PATH = /^\/(?:index\.html|field\.css|sw\.js|manifest\.webmanifest|(?:js|vendor)\/[^/]+\.js)?$/i;

// Why stricter than the site-wide CSP: the phone keeps its bearer token in
// IndexedDB, where any script on the page could read it (plan §3.2). So:
// no inline scripts, no third-party scripts, no inline <style>. The only
// network destinations are our own origin and (Phase 2) the S3 bucket the
// phone uploads photos to. blob: is for photo previews made on the phone.
function securityHeaders(req, res, next) {
  if (SHELL_PATH.test(req.path)) res.set('Cache-Control', 'no-cache');
  const connect = ["'self'"];
  if (process.env.STORAGE_DRIVER === 's3' && process.env.S3_BUCKET) {
    connect.push(`https://${process.env.S3_BUCKET}.s3.${process.env.AWS_REGION || 'us-west-2'}.amazonaws.com`);
  }
  res.set(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self'",
      "img-src 'self' blob: data:",
      `connect-src ${connect.join(' ')}`,
      "worker-src 'self'",
      "manifest-src 'self'",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ].join('; ')
  );
  next();
}

router.use('/api', require('./field-api'));

// Local stand-in for S3 presigned GETs (see lib/storage.js getPhotoUrl). Only
// mounted with the local driver; with S3 the browser goes to S3 directly.
router.get('/photos/:photoId/:size', (req, res) => {
  if ((process.env.STORAGE_DRIVER || 'local') !== 'local') return res.sendStatus(404);
  const { photoId, size } = req.params;
  if (!verifyLocalPhotoUrl(photoId, size, req.query.exp, req.query.sig)) return res.sendStatus(403);
  res.set('Cache-Control', 'private, max-age=3600');
  res.sendFile(createStorage().localFile(photoId, size), (err) => {
    if (err && !res.headersSent) res.sendStatus(404);
  });
});

// Local stand-in for the S3 presigned POST (STORAGE_DRIVER=local only). The
// phone sends exactly what it would send to S3: a multipart form with the
// fields from createUpload, then the file. Like S3, the signed URL is the
// permission (no bearer token), and the size limit is enforced here.
router.post('/local-upload/:photoId',
  express.raw({ type: 'multipart/form-data', limit: MAX_UPLOAD_BYTES + 64 * 1024 }),
  async (req, res, next) => {
    try {
      if ((process.env.STORAGE_DRIVER || 'local') !== 'local') return res.sendStatus(404);
      const { photoId } = req.params;
      if (!verifyLocalPhotoUrl(photoId, 'upload', req.query.exp, req.query.sig)) return res.sendStatus(403);
      const form = parseMultipart(req);
      if (!form || form.fields['Content-Type'] !== 'image/jpeg' || !form.file) return res.sendStatus(400);
      if (form.file.length < 1 || form.file.length > MAX_UPLOAD_BYTES) return res.sendStatus(413);
      await createStorage().putObject(keyFor(photoId, 'original'), form.file);
      res.sendStatus(204); // S3 also answers 204 by default
    } catch (err) {
      next(err);
    }
  });

// A deliberately small multipart/form-data reader for the one form above
// (text fields, then one "file" part). Not a general parser: anything it
// doesn't recognise returns null and the upload is refused. Only used with
// the local driver; production uploads go straight to S3.
// (Python equivalent: what cgi.FieldStorage / werkzeug does, cut down.)
function parseMultipart(req) {
  const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(req.headers['content-type'] || '');
  if (!m || !Buffer.isBuffer(req.body)) return null;
  const delim = Buffer.from(`--${m[1] || m[2]}`);
  const body = req.body;
  const fields = {};
  let file = null;
  let pos = body.indexOf(delim);
  while (pos !== -1) {
    const start = pos + delim.length;
    if (body.slice(start, start + 2).toString() === '--') break; // closing delimiter
    const headerEnd = body.indexOf('\r\n\r\n', start);
    const next = body.indexOf(delim, start);
    if (headerEnd === -1 || next === -1) return null;
    const headers = body.slice(start, headerEnd).toString('utf8');
    const name = /name="([^"]*)"/i.exec(headers)?.[1];
    const content = body.slice(headerEnd + 4, next - 2); // drop the \r\n before the next delimiter
    if (name === 'file') file = content;
    else if (name) fields[name] = content.toString('utf8');
    pos = next;
  }
  return { fields, file };
}

module.exports = router;
module.exports.securityHeaders = securityHeaders;
