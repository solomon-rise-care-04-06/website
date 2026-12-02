const readline = require('node:readline/promises');
const { stdin, stdout } = require('node:process');
require('dotenv').config();
process.env.ADMIN_AUTH_CLI = 'true';
const { hashPassword } = require('../lib/auth');
const { loadDbSecret } = require('../lib/aws-db-secret');
let pool = null;
let query;

function readSecret(prompt) {
  if (!stdin.isTTY || typeof stdin.setRawMode !== 'function') {
    return Promise.reject(new Error('Run this command in an interactive terminal.'));
  }
  return new Promise((resolve, reject) => {
    let value = '';
    stdout.write(prompt);
    stdin.setRawMode(true);
    stdin.resume();

    const finish = (error) => {
      stdin.removeListener('data', onData);
      stdin.setRawMode(false);
      stdin.pause();
      stdout.write('\n');
      if (error) reject(error);
      else resolve(value);
    };

    const onData = (chunk) => {
      for (const character of chunk.toString('utf8')) {
        if (character === '\u0003') return finish(new Error('Cancelled.'));
        if (character === '\r' || character === '\n') return finish();
        if (character === '\u007f' || character === '\b') value = value.slice(0, -1);
        else if (character >= ' ') value += character;
      }
    };
    stdin.on('data', onData);
  });
}

async function main() {
  const secretCredentials = await loadDbSecret();
  const database = require('../db/pool');
  pool = secretCredentials ? database.initializePool(secretCredentials) : database.pool;
  query = database.query;
  if (!pool) throw new Error('Set DB_SECRET_ARN or DATABASE_URL before creating the first staff account.');
  const rl = readline.createInterface({ input: stdin, output: stdout });
  const email = (await rl.question('First admin email: ')).trim().toLowerCase();
  const fullName = (await rl.question('Full name: ')).trim();
  rl.close();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 255) throw new Error('Enter a valid email address.');
  if (!fullName || fullName.length > 100) throw new Error('Enter a name of 1 to 100 characters.');

  const password = await readSecret('Password (at least 12 characters): ');
  const confirmation = await readSecret('Confirm password: ');
  if (password.length < 12 || Buffer.byteLength(password, 'utf8') > 1024) throw new Error('Password must be at least 12 characters and no more than 1024 bytes.');
  if (password !== confirmation) throw new Error('The passwords did not match.');

  const admin = await query(
    `SELECT user_id FROM app_user
     WHERE role = 'admin' AND is_active = true AND password_hash LIKE 'scrypt$%'
     LIMIT 1`
  );
  if (admin.rowCount) throw new Error('An active admin account is already configured. Use Staff and access to manage accounts.');

  const existing = await query('SELECT user_id, password_hash FROM app_user WHERE lower(email) = $1 LIMIT 1', [email]);
  if (existing.rowCount && existing.rows[0].password_hash
    && existing.rows[0].password_hash.length >= 60
    && !existing.rows[0].password_hash.startsWith('$argon2id$')) {
    throw new Error('That email already has a configured account. Choose an unconfigured seed account or ask an admin to manage it.');
  }
  const passwordHash = await hashPassword(password);
  let firstAdminId;
  if (existing.rowCount) {
    const updated = await query(
      `UPDATE app_user
       SET full_name = $1, role = 'admin', password_hash = $2, is_active = true,
           mfa_enabled = false, mfa_secret_enc = NULL, mfa_last_used_step = NULL
       WHERE user_id = $3
       RETURNING user_id`,
      [fullName, passwordHash, existing.rows[0].user_id]
    );
    firstAdminId = updated.rows[0].user_id;
  } else {
    const inserted = await query(
      `INSERT INTO app_user (email, full_name, role, password_hash, is_active, mfa_enabled)
       VALUES ($1, $2, 'admin', $3, true, false)
       RETURNING user_id`,
      [email, fullName, passwordHash]
    );
    firstAdminId = inserted.rows[0]?.user_id;
  }
  await query(
    `INSERT INTO audit_log (user_id, action, table_name, record_id, details)
     VALUES ($1, 'bootstrap_admin', 'app_user', $1::text,
             jsonb_build_object('email', $2, 'role', 'admin'))`,
    [firstAdminId, email]
  );
  console.log(`Created first admin account for ${email}. Sign in to enroll an authenticator app.`);
}

main()
  .catch((error) => {
    console.error(`Could not create first admin: ${error.message}`);
    process.exitCode = 1;
  })
  .finally(async () => {
    if (pool) await pool.end();
  });
