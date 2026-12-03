// Playwright browser tests for the field app (plan §8). Run with:
//   npx playwright test
// Playwright starts the app itself (webServer below) and STOPS it when the
// run ends, so nothing is left running afterwards (Michael's Mac has little
// RAM). It uses the TEST database, which it rebuilds first.
require('dotenv').config();
const os = require('os');
const path = require('path');

const PORT = 8099;
// Test-only MFA key (64 hex), the same in this test process and the app
// under test: test/helpers/staff-login.js encrypts authenticator secrets
// with it and Heidi's /admin/mfa decrypts them. Set here, over anything in
// .env, so a real key can never be used (or needed) by the browser tests.
const MFA_ENCRYPTION_KEY = '0e2e'.repeat(16);
process.env.MFA_ENCRYPTION_KEY = MFA_ENCRYPTION_KEY;
const testDb = process.env.DATABASE_URL_TEST || '';

module.exports = {
  testDir: 'test/e2e',
  testIgnore: '**/field-agent-enrollment.spec.js',
  // Same reset as vitest: schema.sql + test seed, guarded to *test* DBs only.
  globalSetup: require.resolve('./test/setup/global-db.js'),
  timeout: 120_000,
  workers: 1,             // one browser at a time: less RAM, one shared DB
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${PORT}`,
    // The target phone (plan §6): ~360x800 CSS pixels, touch, Chrome.
    viewport: { width: 360, height: 800 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    // Honiara time, so "today" and date checks behave as they do in the field.
    timezoneId: 'Pacific/Guadalcanal',
    locale: 'en-AU',
    // Service workers are on by default in Chromium; we rely on them.
    serviceWorkers: 'allow',
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium-phone', use: { browserName: 'chromium' } }],
  webServer: {
    command: 'node app.js',
    url: `http://localhost:${PORT}/healthz`,
    reuseExistingServer: false,
    timeout: 30_000,
    env: {
      PORT: String(PORT),
      NODE_ENV: 'test',
      DATABASE_URL: testDb,
      STORAGE_DRIVER: 'local',
      UPLOAD_DIR: path.join(os.tmpdir(), 'srca-e2e-uploads'),
      AI_DRIVER: 'fake',
      ANTHROPIC_API_KEY: '', // a real key in .env never reaches a browser test
      FIELD_STUB_PASSWORD: 'test-only-password',
      // The suite signs in to /field more than 10 times from one IP
      // (routes/field-api.js). Production stays at 10 per 15 minutes.
      FIELD_LOGIN_RATE_LIMIT: '50',
      SESSION_SECRET: 'e2e-only-secret',
      MFA_ENCRYPTION_KEY,
    },
  },
};
