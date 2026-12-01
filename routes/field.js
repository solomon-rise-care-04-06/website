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
const express = require('express');
const { createStorage, verifyLocalPhotoUrl } = require('../lib/storage');

const router = express.Router();

// Why stricter than the site-wide CSP: the phone keeps its bearer token in
// IndexedDB, where any script on the page could read it (plan §3.2). So:
// no inline scripts, no third-party scripts, no inline <style>. The only
// network destinations are our own origin and (Phase 2) the S3 bucket the
// phone uploads photos to. blob: is for photo previews made on the phone.
function securityHeaders(req, res, next) {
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

module.exports = router;
module.exports.securityHeaders = securityHeaders;
