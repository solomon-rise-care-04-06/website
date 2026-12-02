const { randomBytes } = require('node:crypto');
const config = require('./playwright.config');

module.exports = {
  ...config,
  testIgnore: [],
  testMatch: '**/field-agent-enrollment.spec.js',
  projects: [{
    name: 'chromium-admin',
    use: {
      browserName: 'chromium',
      viewport: { width: 1280, height: 900 },
      deviceScaleFactor: 1,
      isMobile: false,
      hasTouch: false,
    },
  }],
  webServer: {
    ...config.webServer,
    env: {
      ...config.webServer.env,
      DB_SECRET_ARN: '',
      ENABLE_LOCAL_ADMIN_PREVIEW: 'false',
      FIELD_STUB_PASSWORD: '',
      MFA_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
    },
  },
};
