require('dotenv').config();

const { loadDbSecret } = require('../lib/aws-db-secret');
const database = require('../db/pool');

async function start() {
  const localPreview = process.env.ENABLE_LOCAL_ADMIN_PREVIEW === 'true'
    && process.env.NODE_ENV !== 'production';
  if (!localPreview) {
    const credentials = await loadDbSecret();
    if (credentials) database.initializePool(credentials);
  }

  const app = require('../app');
  const port = process.env.PORT || 8080;
  app.listen(port, () => console.log(`SRCA app listening on port ${port}`));
}

start().catch((error) => {
  const reason = error.name || error.code || 'startup error';
  console.error(`SRCA app could not start (${reason}). Check DB_SECRET_ARN, AWS credentials, Region, and secret permissions.`);
  process.exitCode = 1;
});
