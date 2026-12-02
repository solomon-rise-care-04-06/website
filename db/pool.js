// One shared Postgres connection pool for the whole app.
//
// The shared pool can use a DATABASE_URL, individual DB_*/RDS_* settings, or a
// credential object loaded from Secrets Manager before the app starts.
const { Pool } = require('pg');
const fs = require('node:fs');
const path = require('node:path');

let pool = null;

function buildTlsConfig() {
  if ((process.env.DB_SSLMODE || 'verify-full').toLowerCase() === 'disable') return false;

  const tls = { rejectUnauthorized: true };
  const caPath = process.env.DB_SSLROOTCERT;
  if (caPath) tls.ca = fs.readFileSync(path.resolve(caPath));
  return tls;
}

function buildRdsConfig(credentials = null) {
  const host = credentials?.host || process.env.DB_HOST || process.env.RDS_HOSTNAME;
  const port = credentials?.port || process.env.DB_PORT || process.env.RDS_PORT || 5432;
  const database = credentials?.database || process.env.DB_NAME || process.env.RDS_DB_NAME;
  const user = credentials?.user || process.env.DB_USER || process.env.RDS_USERNAME;
  const password = credentials?.password || process.env.DB_PASSWORD || process.env.RDS_PASSWORD;

  if (!host || !database || !user || !password) return null;
  return {
    host,
    port: Number(port),
    database,
    user,
    password,
    ssl: buildTlsConfig(),
  };
}

function buildConfig() {
  if (process.env.DATABASE_URL) {
    return { connectionString: process.env.DATABASE_URL };
  }
  return buildRdsConfig();
}

// The local admin preview only renders the dashboard shell. Skipping Postgres
// in this explicit non-production mode keeps stale local credentials from
// preventing the preview session from starting.
const isLocalAdminPreview =
  process.env.ENABLE_LOCAL_ADMIN_PREVIEW === 'true'
  && process.env.NODE_ENV !== 'production'
  && process.env.ADMIN_AUTH_CLI !== 'true';

function initializePool(credentials = null) {
  if (isLocalAdminPreview) return null;
  if (pool) return pool;

  const config = credentials ? buildRdsConfig(credentials) : buildConfig();
  // If a secret ARN is configured, startup must fetch it before creating the
  // pool; never silently fall back to stale local connection settings.
  if (process.env.DB_SECRET_ARN && !credentials) return null;
  pool = config ? new Pool({ ...config, max: 10 }) : null;
  return pool;
}

// Local tests and legacy DATABASE_URL/RDS_* setups remain synchronous. The
// npm start/dev entrypoint initializes the pool after loading a secret ARN.
if (!process.env.DB_SECRET_ARN) initializePool();

// Always use parameterized queries ($1, $2...) through this helper so user input
// never gets pasted into SQL.
async function query(text, params) {
  if (!pool) throw new Error('No database configured. Set DB_SECRET_ARN or DATABASE_URL in .env.');
  return pool.query(text, params);
}

module.exports = {
  get pool() { return pool; },
  initializePool,
  query,
};
