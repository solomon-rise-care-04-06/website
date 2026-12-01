// Rebuilds the test database before each `npx vitest run` (plan §8).
//
// Order: base schema (Frankie) -> field app additions (Michael) -> test seed.
// This is the same order as `npm run db:init`, so a schema bug shows up here
// first instead of on Beanstalk.
//
// It uses pg from Node instead of the psql command line on purpose: psql
// stops and waits for a password if the URL doesn't include one, which hangs
// the test run. pg fails fast with a clear error instead.
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');

const DB_DIR = path.join(__dirname, '..', '..', 'db');
const FILES = [
  path.join(DB_DIR, 'schema.sql'),
  path.join(DB_DIR, 'field_app_schema_additions.sql'),
  path.join(__dirname, '..', 'fixtures', 'seed-test.sql'),
];

module.exports = async function setup() {
  const url = process.env.DATABASE_URL_TEST;
  if (!url) {
    console.log('[test-db] DATABASE_URL_TEST not set: database tests will be skipped.');
    return;
  }

  // Safety guard: this function DROPs the whole public schema. Refuse unless
  // the database name says "test", so a copy-pasted dev or RDS URL can never
  // be wiped by running the tests.
  const dbName = new URL(url).pathname.replace(/^\//, '');
  if (!/test/i.test(dbName)) {
    throw new Error(`[test-db] Refusing to reset "${dbName}": the test database name must contain "test".`);
  }

  const client = new Client({ connectionString: url, connectionTimeoutMillis: 5000 });
  await client.connect();
  try {
    await client.query('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;');
    for (const file of FILES) {
      if (!fs.existsSync(file)) continue;
      const sql = fs.readFileSync(file, 'utf8');
      try {
        // A query with no parameters may contain many statements (pg's
        // "simple query" mode), which is what a .sql file is.
        await client.query(sql);
      } catch (err) {
        throw new Error(`[test-db] ${path.basename(file)} failed: ${err.message}`);
      }
    }
  } finally {
    await client.end();
  }
};
