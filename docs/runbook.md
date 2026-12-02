# Runbook

Common tasks for keeping the SRCA app running. Fill these in as the infrastructure is built.

## Deploy a new version
TODO

## Check application health
TODO (Beanstalk console > Health; `/healthz` should return `ok`)

## Restore the database from a backup
TODO (test one restore before launch)

## Rotate the database password
TODO (Secrets Manager)

## Anthropic API key (the Coach)
The Coach calls Claude through the Anthropic API. The key is never in code or git.

- **Locally:** put `ANTHROPIC_API_KEY=...` in `.env` (git-ignored) and set `AI_DRIVER=anthropic`. Leave `AI_DRIVER=fake` to work offline.
- **On Beanstalk:**
  1. In Secrets Manager (same region as the environment), create a secret holding the key as plain text, e.g. `srca/anthropic-api-key`.
  2. Give the Beanstalk instance profile `secretsmanager:GetSecretValue` on that one secret ARN.
  3. Environment > Configuration > Updates, monitoring, and logging > Runtime environment variables > Add: Source **Secrets Manager**, name `ANTHROPIC_API_KEY`, value = the secret ARN. (Namespace `aws:elasticbeanstalk:application:environmentsecrets`; needs a platform version from 26 March 2025 or later.)
  4. Also set plain properties `AI_DRIVER=anthropic`, `ANTHROPIC_MODEL=claude-opus-5-5`, `AI_PRICE_INPUT_PER_MTOK=4.40`, `AI_PRICE_OUTPUT_PER_MTOK=22`.
- **Rotating the key:** create a new key at platform.claude.com, update the secret value, then **Restart app server(s)**. Beanstalk only reads secrets when an instance starts, so nothing changes until the restart. Delete the old key in the Claude Console after the restart.
- **Checking it works:** ask a Coach question on a phone and sync. In `ai_call_log`, `status = 'ok'` rows mean it works. A 401 error means a bad or missing key; 429 means rate limits; 5xx means an Anthropic outage. Questions stay queued and are retried on the next sync, so nothing is lost.
- **Turning the AI off:** set `AI_DRIVER=fake`, or remove the key. Agents still get the playbook cards offline.

