// Save the staff session NOW and wait for it. Owner: Michael.
//
// IS 403 (cookies): a helper for the cookie-backed staff session. The cookie
// carries only the session ID, so one-time "flash" messages live in the
// session row; this makes sure that row is written before the browser moves on.
//
// Why: express-session saves a changed session when the response ends, but
// it writes the page body to the browser before that save finishes. So a
// quick second request (a fast click, or a redirect that's followed at once)
// can load the session before the first save lands, and then the late save
// overwrites the second request's changes. We saw exactly that: a "Saved"
// message set by a POST was wiped by the previous page's late save
// (test/e2e/projects.spec.js, about 1 run in 10).
//
// Use it after setting a flash message, just before the redirect, and after
// reading (removing) a flash, just before rendering the page.
function saveSession(req) {
  return new Promise((resolve, reject) => {
    if (!req.session) return resolve();
    req.session.save((err) => (err ? reject(err) : resolve()));
  });
}

module.exports = { saveSession };
