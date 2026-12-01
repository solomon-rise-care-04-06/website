// Field app (offline-first PWA) and AI mentor chat. Owner: Michael (backup: Ash).
//
// The shell page is tiny and cached by the service worker, so it opens with no
// signal. Entries are saved in the phone's IndexedDB with a UUID created on the
// phone, then POSTed to /field/api/entries when a connection returns. Because the
// ID comes from the phone, a retried sync updates the same row instead of
// creating a duplicate (the acceptance test: 10 entries in airplane mode, nothing
// lost or duplicated).
const express = require('express');

const router = express.Router();

router.get('/', (req, res) => res.render('field/app', { title: 'SRCA Field' }));

// TODO: field login (staff session), POST /api/entries (upsert by entry_id,
// conflict detection by version), photo upload to S3 with resume,
// GET/POST /api/chat (lesson progress from Postgres -> prompt -> Bedrock).

module.exports = router;
