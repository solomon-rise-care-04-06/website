// Public files staff uploaded for the public site. Owner: Michael.
//   GET /site-media/team/:file       a shown team member's photo
//   GET /site-media/partners/:file   a shown partner's logo
//   GET /documents/:id               a public governance document (PDF)
// Only files whose row is currently shown are served; anything else is 404,
// so hiding a person or document takes their file off the site at once.
// Files live in the same private storage as everything else (S3 or
// ./uploads) and pass through here, so the bucket stays private.
//
// Images get a stored key that changes on every upload, so they can be
// cached for a day. Documents: nosniff plus a sandbox CSP, so a browser
// only ever treats them as a document (no scripts, no same-origin access).
const express = require('express');
const { createStorage } = require('../lib/storage');
const site = require('../lib/public-site');

const router = express.Router();
let storage;
const store = () => (storage ??= createStorage());
const FILE = /^[1-9]\d{0,9}-[0-9a-f]{12}\.(jpg|webp)$/;

router.get('/site-media/:kind(team|partners)/:file', async (req, res, next) => {
  try {
    if (!FILE.test(req.params.file)) return res.sendStatus(404);
    const key = `site/${req.params.kind}/${req.params.file}`;
    const shown = await site.publicFile(key);
    if (!shown) return res.sendStatus(404);
    const data = await store().getObject(key);
    if (!data) return res.sendStatus(404);
    res.set({ 'Content-Type': shown.type, 'Cache-Control': 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff' });
    return res.send(data);
  } catch (error) { return next(error); }
});

router.get('/documents/:id', async (req, res, next) => {
  try {
    const doc = await site.publicDocument(req.params.id);
    if (!doc) return res.sendStatus(404);
    const data = await store().getObject(doc.s3_key);
    if (!data) return res.sendStatus(404);
    const name = `${String(doc.title).replace(/[^\w .-]+/g, '').trim().slice(0, 80) || 'document'}.pdf`;
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="${name}"`,
      'Content-Security-Policy': "sandbox; default-src 'none'",
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'public, max-age=3600',
    });
    return res.send(data);
  } catch (error) { return next(error); }
});

module.exports = router;
