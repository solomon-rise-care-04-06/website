// GET /healthz/db: is the database answering? For people (the runbook's curl
// checks) and monitoring, never for the load balancer.
//
// Why a separate URL: the ALB health check uses /healthz
// (.ebextensions/01-health.config), which deliberately skips the database.
// If the ALB checked the database too, one RDS restart or restore would mark
// every instance unhealthy at once and Beanstalk could start replacing
// servers that are fine. Reading /healthz and /healthz/db together tells you
// which side is down (docs/runbook.md, "Check application health").
//
// The check is `SELECT 1` with a 2-second limit. The answer is cached for
// 10 seconds, and a check already running is shared, so repeated requests
// (or a hung database) can never pile up connections. The response says only
// "ok" or "down": no error text, host names or timings leave the server.

const TIMEOUT_MS = 2000;
const CACHE_MS = 10_000;

// getPool returns the pg Pool (or null when the app has no database).
// Injected so tests can pass a fake pool and a fake clock.
function createDbHealth({ getPool, timeoutMs = TIMEOUT_MS, cacheMs = CACHE_MS, now = Date.now } = {}) {
  let last = null;      // { ok, at }
  let running = null;   // the check in progress, shared by every caller

  async function check() {
    const pool = getPool();
    if (!pool) return false;
    let timer;
    // The timer covers waiting for a free connection as well as the query;
    // query_timeout also tells pg to give up on its side.
    const timedOut = new Promise((resolve) => { timer = setTimeout(() => resolve(false), timeoutMs); });
    const answered = Promise.resolve()
      .then(() => pool.query({ text: 'SELECT 1', query_timeout: timeoutMs }))
      .then(() => true, () => false);
    try {
      return await Promise.race([answered, timedOut]);
    } finally {
      clearTimeout(timer);
    }
  }

  return function isDbUp() {
    if (last && now() - last.at < cacheMs) return Promise.resolve(last.ok);
    running ??= check()
      .then((ok) => { last = { ok, at: now() }; return ok; })
      .finally(() => { running = null; });
    return running;
  };
}

// Express handler. Never cached by a browser or proxy: a stale "ok" would hide
// an outage.
function dbHealthHandler(isDbUp) {
  return async (_req, res) => {
    const ok = await isDbUp();
    res.set('Cache-Control', 'no-store').status(ok ? 200 : 503).json({ db: ok ? 'ok' : 'down' });
  };
}

module.exports = { createDbHealth, dbHealthHandler, TIMEOUT_MS, CACHE_MS };
