const { GetSecretValueCommand, SecretsManagerClient } = require('@aws-sdk/client-secrets-manager');

function regionFromArn(secretArn) {
  const match = /^arn:[^:]+:secretsmanager:([^:]+):/.exec(secretArn);
  return match ? match[1] : '';
}

function parseSecretPayload(response) {
  let secretText = response.SecretString;
  if (!secretText && response.SecretBinary) {
    secretText = Buffer.from(response.SecretBinary).toString('utf8');
  }
  if (!secretText) throw new Error('The database secret has no SecretString or SecretBinary value.');

  try {
    return JSON.parse(secretText);
  } catch {
    throw new Error('The database secret must contain a JSON object with the RDS connection fields.');
  }
}

// Returns credentials without logging or persisting the secret value. AWS SDK
// default credentials support AWS_PROFILE locally and IAM roles on AWS.
async function loadDbSecret() {
  const secretArn = (process.env.DB_SECRET_ARN || '').trim();
  if (!secretArn) return null;

  const region = process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || regionFromArn(secretArn);
  if (!region) throw new Error('Set AWS_REGION or use a full Secrets Manager ARN that includes its Region.');

  const client = new SecretsManagerClient({ region });
  let response;
  try {
    response = await client.send(new GetSecretValueCommand({ SecretId: secretArn }));
  } finally {
    client.destroy();
  }

  const secret = parseSecretPayload(response);
  // RDS-managed credential secrets can omit the endpoint and port. In that
  // case, read connection details from the app environment.
  const host = secret.host || secret.hostname || process.env.DB_HOST || process.env.RDS_HOSTNAME;
  const user = secret.username || secret.user;
  const password = secret.password;
  const database = secret.dbname || secret.database || process.env.DB_NAME || process.env.RDS_DB_NAME;
  const port = Number(secret.port || process.env.DB_PORT || process.env.RDS_PORT || 5432);

  if (typeof host !== 'string' || !host.trim()) {
    throw new Error('Set DB_HOST or include host in the database secret.');
  }
  if (typeof user !== 'string' || !user) throw new Error('The database secret is missing its username field.');
  if (typeof password !== 'string' || !password) throw new Error('The database secret is missing its password field.');
  if (typeof database !== 'string' || !database) throw new Error('The database secret needs a dbname field or DB_NAME in the environment.');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('The database secret has an invalid port field.');

  return { host: host.trim(), port, database, user, password };
}

module.exports = { loadDbSecret };
