const fs = require('node:fs');
const path = require('node:path');
require('dotenv').config();
process.env.ADMIN_AUTH_CLI = 'true';
const { loadDbSecret } = require('../lib/aws-db-secret');
let pool = null;

async function main() {
  const secretCredentials = await loadDbSecret();
  const database = require('../db/pool');
  pool = secretCredentials ? database.initializePool(secretCredentials) : database.pool;
  if (!pool) throw new Error('Set DB_SECRET_ARN or DATABASE_URL before running the admin auth migration.');
  const sql = fs.readFileSync(path.join(__dirname, '..', 'db', 'admin_auth_migration.sql'), 'utf8');
  await pool.query(sql);
  console.log('Admin authentication columns are ready.');
}

main()
  .catch((error) => {
    console.error(`Admin auth migration failed: ${error.message}`);
    process.exitCode = 1;
  })
  .finally(async () => {
    if (pool) await pool.end();
  });
