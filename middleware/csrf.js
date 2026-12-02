const { randomBytes, timingSafeEqual } = require('node:crypto');

function csrfToken(req) {
  if (!req.session.csrfToken) req.session.csrfToken = randomBytes(32).toString('base64url');
  return req.session.csrfToken;
}

function requireCsrf(req, res, next) {
  const expected = req.session?.csrfToken;
  const supplied = req.body?._csrf;
  if (typeof expected !== 'string' || typeof supplied !== 'string') {
    return res.status(403).send('This form has expired. Reload the page and try again.');
  }
  const expectedBytes = Buffer.from(expected);
  const suppliedBytes = Buffer.from(supplied);
  if (expectedBytes.length !== suppliedBytes.length || !timingSafeEqual(expectedBytes, suppliedBytes)) {
    return res.status(403).send('This form has expired. Reload the page and try again.');
  }
  next();
}

module.exports = { csrfToken, requireCsrf };
