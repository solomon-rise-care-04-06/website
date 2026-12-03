require('dotenv').config();
process.env.ADMIN_AUTH_CLI = 'true';

const fs = require('node:fs');
const path = require('node:path');
const { loadDbSecret } = require('../lib/aws-db-secret');

const sqlFiles = ['srca-website-schema.sql', 'seed.sql', 'seed/playbook_cards.sql', 'admin_auth_migration.sql'];
let pool = null;

async function main() {
  const secretCredentials = await loadDbSecret();
  const database = require('../db/pool');
  pool = secretCredentials ? database.initializePool(secretCredentials) : database.pool;
  if (!pool) throw new Error('Set DB_SECRET_ARN or DATABASE_URL before initializing the database.');
  for (const file of sqlFiles) {
    const sql = fs.readFileSync(path.join(__dirname, '..', 'db', file), 'utf8');
    await pool.query(sql);
    console.log(`Applied db/${file}`);
  }
}

main()
  .catch((error) => {
    console.error(`Database initialization failed: ${error.message}`);
    process.exitCode = 1;
  })
  .finally(async () => {
    if (pool) await pool.end();
  });
