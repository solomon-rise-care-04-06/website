import { readFileSync } from 'node:fs';
import pg from 'pg';

const { DATABASE_URL, RDS_HOSTNAME, RDS_PORT, RDS_DB_NAME, RDS_USERNAME, RDS_PASSWORD, RDS_CA_FILE } = process.env;

export const impactConnection = DATABASE_URL ? { connectionString: DATABASE_URL } : RDS_HOSTNAME ? {
  host: RDS_HOSTNAME,
  port: Number(RDS_PORT || 5432),
  database: RDS_DB_NAME,
  user: RDS_USERNAME,
  password: RDS_PASSWORD,
} : null;

export function createPool(connection, feature, options = {}) {
  if (!connection) return null;
  const { host, connectionString } = connection;
  const hostname = host || (connectionString && new URL(connectionString).hostname);
  const regionalCA = hostname?.endsWith('.ap-southeast-2.rds.amazonaws.com')
    ? new URL('./ap-southeast-2-bundle.pem', import.meta.url)
    : null;
  const caFile = RDS_CA_FILE || regionalCA;
  const pool = new pg.Pool({
    ...connection,
    connectionTimeoutMillis: 3000,
    statement_timeout: 4000,
    ...(caFile ? { ssl: { ca: readFileSync(caFile, 'utf8'), rejectUnauthorized: true } }
      : host ? { ssl: true } : {}),
    ...options,
  });
  pool.on('error', error => console.error(`Idle ${feature} database connection failed:`, error.code || error.name));
  return pool;
}
