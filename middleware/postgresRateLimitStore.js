const { query } = require('../db/pool');

// Shared across app instances so login/MFA limits remain effective behind the
// load balancer. The key is already normalized by express-rate-limit.
class PostgresRateLimitStore {
  constructor(namespace) {
    this.namespace = namespace;
    this.windowMs = 15 * 60 * 1000;
    this.operations = 0;
  }

  init(options) {
    this.windowMs = options.windowMs;
  }

  async increment(key) {
    const bucketKey = `${this.namespace}:${key}`;
    const result = await query(
      `INSERT INTO admin_auth_rate_limit (bucket_key, hit_count, reset_at)
       VALUES ($1, 1, now() + ($2 * interval '1 millisecond'))
       ON CONFLICT (bucket_key) DO UPDATE SET
         hit_count = CASE
           WHEN admin_auth_rate_limit.reset_at <= now() THEN 1
           ELSE admin_auth_rate_limit.hit_count + 1
         END,
         reset_at = CASE
           WHEN admin_auth_rate_limit.reset_at <= now() THEN now() + ($2 * interval '1 millisecond')
           ELSE admin_auth_rate_limit.reset_at
         END
       RETURNING hit_count, reset_at`,
      [bucketKey, this.windowMs]
    );
    this.operations += 1;
    if (this.operations % 250 === 0) {
      await query('DELETE FROM admin_auth_rate_limit WHERE reset_at < now()');
    }
    return { totalHits: Number(result.rows[0].hit_count), resetTime: result.rows[0].reset_at };
  }

  async decrement(key) {
    await query(
      `UPDATE admin_auth_rate_limit SET hit_count = GREATEST(hit_count - 1, 0)
       WHERE bucket_key = $1`,
      [`${this.namespace}:${key}`]
    );
  }

  async resetKey(key) {
    await query('DELETE FROM admin_auth_rate_limit WHERE bucket_key = $1', [`${this.namespace}:${key}`]);
  }

  async resetAll() {
    await query('DELETE FROM admin_auth_rate_limit WHERE bucket_key LIKE $1', [`${this.namespace}:%`]);
  }
}

module.exports = PostgresRateLimitStore;
