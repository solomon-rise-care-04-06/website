// Test settings (plan §8). Run with `npx vitest run` or `npm test`; never plain
// `vitest`, which starts watch mode and never exits.
import { defineConfig, configDefaults } from 'vitest/config';
import dotenv from 'dotenv';
import os from 'os';
import path from 'path';

// Read DATABASE_URL_TEST from .env if it's there. Nothing else from .env is
// passed to the tests (see env below).
dotenv.config();
const testDb = process.env.DATABASE_URL_TEST || '';

export default defineConfig({
  test: {
    // Playwright specs live in test/e2e and run with `npx playwright test`,
    // not vitest (Phase 2).
    exclude: [...configDefaults.exclude, 'test/e2e/**'],
    // The client modules (public/field/js) are browser ES modules; Node runs
    // the pure ones (validate.js, pin.js) as-is.

    // Drivers are forced to their offline modes so a test can never touch S3
    // or spend money on the Anthropic API, even if your .env says otherwise.
    // ANTHROPIC_API_KEY is emptied too: dotenv never overrides a variable
    // that's already set, so a real key in .env can't reach a test.
    //
    // DATABASE_URL is overwritten with the TEST database (or emptied). app.js
    // loads .env with dotenv, but dotenv never overrides a variable that's
    // already set, so this is what stops a test from wiping your dev data.
    env: {
      NODE_ENV: 'test',
      STORAGE_DRIVER: 'local',
      // Photos written by route tests go to the OS temp folder, never ./uploads.
      UPLOAD_DIR: path.join(os.tmpdir(), 'srca-field-vitest-uploads'),
      AI_DRIVER: 'fake',
      AI_FAKE_FAIL: '',
      ANTHROPIC_API_KEY: '',
      // Same for the other AI settings, so a developer's .env (another model,
      // other prices) can't change what the driver tests expect.
      ANTHROPIC_MODEL: '',
      ANTHROPIC_INFERENCE_GEO: '',
      ANTHROPIC_EFFORT: '',
      AI_PRICE_INPUT_PER_MTOK: '',
      AI_PRICE_OUTPUT_PER_MTOK: '',
      // Turns on the verifyPasswordAndTotp stub (lib/auth.js) for tests only.
      FIELD_STUB_PASSWORD: 'test-only-password',
      // Fixed so test/helpers/staff-session.js can sign session cookies the
      // app will accept (the /admin/review tests).
      SESSION_SECRET: 'vitest-only-session-secret',
      DATABASE_URL: testDb,
      DATABASE_URL_TEST: testDb,
      // Newsletter emails: no one-second pause between sends in tests, and the
      // default sender address (a developer's .env can't change either).
      NEWSLETTER_SEND_INTERVAL_MS: '0',
      NEWSLETTER_FROM_EMAIL: '',
      // Sending on for the tests (a stub sender, never SES); one test turns
      // it off to check the default.
      NEWSLETTER_SEND_ENABLED: 'true',
    },

    // Rebuilds the test database once per run (skipped if DATABASE_URL_TEST
    // isn't set).
    globalSetup: ['test/setup/global-db.js'],

    // One test file at a time: the DB tests share a single database, and
    // parallel workers would also each load sharp, which costs RAM this Mac
    // doesn't have.
    fileParallelism: false,
  },
});
