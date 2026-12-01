// One shared Postgres connection pool for the whole app.
//
// On Beanstalk the DB credentials come from environment properties whose values
// are pulled from AWS Secrets Manager (IS 404 requirement), so nothing secret is
// ever committed. Locally, put DATABASE_URL in your .env file.
const { Pool } = require('pg');

function buildConfig() {
  if (process.env.DATABASE_URL) {
    return { connectionString: process.env.DATABASE_URL };
  }
  if (process.env.RDS_HOSTNAME) {
    return {
      host: process.env.RDS_HOSTNAME,
      port: Number(process.env.RDS_PORT || 5432),
      database: process.env.RDS_DB_NAME,
      user: process.env.RDS_USERNAME,
      password: process.env.RDS_PASSWORD,
      // RDS requires TLS; the RDS CA bundle can be pinned here later.
      ssl: { rejectUnauthorized: false },
    };
  }
  return null;
}

const config = buildConfig();

// pool is null when no database is configured, so the app (and tests) can still
// start. Routes that need data should check for it and show a friendly message.
const pool = config ? new Pool({ ...config, max: 10 }) : null;

// Always use parameterized queries ($1, $2...) through this helper so user input
// never gets pasted into SQL.
async function query(text, params) {
  if (!pool) throw new Error('No database configured. Set DATABASE_URL in .env');
  return pool.query(text, params);
}

module.exports = { pool, query };
