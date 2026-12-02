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


---

# Field app

Run every SQL below on RDS from the jump box (see the last section for how to connect). Replace values in `<angle brackets>`. Read queries (`SELECT`) are always safe; the `UPDATE`s change real data, so check the `SELECT` first.

## An agent says entries won't sync

1. **Is the phone signed out?** The app says "This phone was signed out by an admin" when its session was revoked or the user was paused. Check:
   ```sql
   SELECT s.session_id, s.device_label, s.created_at, s.expires_at, s.revoked_at, u.is_active
     FROM field_session s JOIN app_user u USING (user_id)
    WHERE u.email = '<agent email>' ORDER BY s.created_at DESC;
   ```
   Sessions last 30 days. If `expires_at` has passed or `revoked_at` is set, the agent signs in again with signal. Their unsent entries stay on the phone and send afterwards.
2. **Is the phone reaching us?** Recent syncs for that agent:
   ```sql
   SELECT l.started_at, l.finished_at, l.entries_received, l.entries_new, l.entries_duplicate, l.conflicts_created, l.photos_confirmed
     FROM sync_log l JOIN field_session s USING (session_id) JOIN app_user u USING (user_id)
    WHERE u.email = '<agent email>' ORDER BY l.started_at DESC LIMIT 20;
   ```
   No rows lately means the phone isn't connecting: ask the agent to open the app with signal and tap **Sync now** on Home. A row with no `finished_at` means a sync failed part-way. Check the Beanstalk logs (Logs > Request logs > Last 100 lines) around `started_at`. The phone retries by itself with growing waits, and entries are never lost or doubled (each has its own ID).
3. **A sync takes long but finishes:** it can take up to 15 seconds longer when the agent has Coach questions waiting (see "Coach answers not arriving").
4. **Entries arrived but staff can't find them:** they're in `/admin/review` (Pending), or in `/admin/conflicts` if they clashed with another copy.

## Photo upload failing

Photos upload separately from entries. On the phone a photo shows "waiting" until it's sent; with the agent's **Wi-Fi only** setting on, that's expected until they reach Wi-Fi. Find stuck photos:
```sql
SELECT ph.photo_id, ph.upload_status, ph.created_at, u.email
  FROM photo ph JOIN field_entry e USING (entry_id) JOIN app_user u ON u.user_id = e.recorded_by
 WHERE ph.upload_status <> 'uploaded' ORDER BY ph.created_at DESC LIMIT 50;
```
If photos from *every* phone are stuck, check in this order:
1. **CORS on the S3 bucket.** The phone POSTs straight to S3. The bucket's CORS must allow `POST` from the site's origin (`https://<our domain>`). A CORS error shows in the phone's browser console, not in our logs.
2. **CSP.** `routes/field.js` adds the bucket to the field app's `connect-src` only when `STORAGE_DRIVER=s3` and `S3_BUCKET` are both set on Beanstalk. Missing either means the browser blocks the upload (a "Content Security Policy" console error).
3. **IAM.** The Beanstalk instance role needs `s3:PutObject` and `s3:GetObject` on `arn:aws:s3:::<bucket>/photos/*`. Without them the server can't sign uploads or read photos back to process them (`AccessDenied` in the Beanstalk logs).
4. **sharp.** After upload, the server re-encodes each photo with `sharp` (strips metadata, makes the smaller copies). If the logs show `Could not load the "sharp" module`, the installed build doesn't match the server: redeploy so Beanstalk runs `npm install` on the instance, rather than shipping a `node_modules` built on a Mac.

A photo with `upload_status = 'failed'` was rejected by the server (too big or not a real image). The agent can remove it and take it again.

## Coach answers not arriving

Agents' questions are answered while their phone syncs. Anything not answered within 15 seconds, or while Anthropic is unreachable, waits for the next sync. Nothing is lost.

```sql
-- questions still waiting
SELECT question_id, asked_at, lang FROM coach_question WHERE answer_text IS NULL ORDER BY asked_at;
-- recent AI calls and errors
SELECT created_at, status, error_message, input_tokens, output_tokens, cost_usd
  FROM ai_call_log WHERE feature = 'coach_answer' ORDER BY created_at DESC LIMIT 20;
```
- No `ai_call_log` rows at all: `AI_DRIVER` isn't `anthropic` on Beanstalk (with `fake`, answers are canned and no call is made).
- `error` with 401: the key is missing or wrong (see "Anthropic API key" above). 429: rate limit, which clears by itself. 5xx or `timeout`: Anthropic is having trouble, so wait; questions retry on the next sync.
- Meanwhile agents still see the matching playbook cards on the phone, which work offline.

## Rotating the Anthropic key

See "Anthropic API key (the Coach)" above: new key in the Claude Console, update the `srca/anthropic-api-key` secret, **Restart app server(s)**, check `ai_call_log` shows `ok`, then delete the old key. Do it at once if the key may have leaked (for example, pasted into a chat or a file).

## Signing out a lost or stolen phone

There's no button for this yet. Find the phone's session, then revoke it:
```sql
SELECT s.session_id, s.device_label, s.created_at, s.expires_at
  FROM field_session s JOIN app_user u USING (user_id)
 WHERE u.email = '<agent email>' AND s.revoked_at IS NULL ORDER BY s.created_at DESC;

UPDATE field_session
   SET revoked_at = now(), revoked_by = (SELECT user_id FROM app_user WHERE email = '<your staff email>')
 WHERE session_id = '<session_id>' AND revoked_at IS NULL;
```
The phone's next request is refused and it shows "This phone was signed out by an admin". If you can't tell which session is the lost phone, revoke all of that agent's open sessions (drop the `session_id` condition and use `user_id`), and the agent signs in again on their other phone. To stop the person entirely, pause the account: `UPDATE app_user SET is_active = false WHERE email = '<agent email>';` (this ends every session of that user). Entries that hadn't synced are only on the lost phone and can't be recovered.

## Withdrawing consent or a photo

There's no button for this yet either. **One person, every photo of them:**
```sql
UPDATE consent_record
   SET withdrawn_at = now(), withdrawn_by = (SELECT user_id FROM app_user WHERE email = '<your staff email>'),
       withdrawn_reason = '<short reason>'
 WHERE consent_id = '<consent_id>' AND withdrawn_at IS NULL;
```
**One photo:** `UPDATE photo SET is_withdrawn = true, withdrawn_at = now(), withdrawn_by = <your user_id> WHERE photo_id = '<photo_id>';`
The public site stops showing it at once (the public views check both), and already-issued photo links expire within an hour. The review page then marks it "(withdrawn)".

## Approving a Pijin playbook card

Remove the draft marker from the card's Pijin title once an SRCA staff member has checked the text:
```sql
UPDATE playbook_card_text t
   SET title = regexp_replace(title, '\s*\(DRAFT, needs SRCA review\.\)$', '')
  FROM playbook_card c
 WHERE c.card_id = t.card_id AND c.card_code = '<e.g. PB-PRC-01>' AND t.lang = 'pis';
```
Phones show it without the DRAFT label after their next sync.

## Creating a field agent account

Not possible from `/admin/staff` yet: that page manages only Admin, Editor and Viewer accounts, and a field agent can't enrol an authenticator there. In production a field agent needs a password and an enrolled authenticator (the development-only `FIELD_STUB_PASSWORD` is ignored when `NODE_ENV=production`). This needs a change to the staff page (Heidi's); it's listed in `docs/field-app-handoff.md` under known issues.

## Run the admin auth migration and playbook cards on RDS

Both scripts are safe to run twice: the migration only adds what's missing, and the cards script skips cards that already exist, so it never overwrites a card staff have edited. **Never run `npm run db:init` on RDS**: it loads demo data.

1. Connect to the jump box (Frankie's set-up in `infra/`), and get the two files there, e.g. `git clone` the repo or copy `db/admin_auth_migration.sql` and `db/seed/playbook_cards.sql`.
2. Get the `srca_owner` password from Secrets Manager (the database owner secret, not the app's), and the RDS CA bundle (`global-bundle.pem`; never commit it).
3. Run, as `srca_owner`:
   ```bash
   export PGPASSWORD='<srca_owner password>'   # or use a ~/.pgpass file
   psql "host=<rds endpoint> port=5432 dbname=<db name> user=srca_owner sslmode=verify-full sslrootcert=global-bundle.pem" \
        -v ON_ERROR_STOP=1 -f db/admin_auth_migration.sql
   psql "host=<rds endpoint> port=5432 dbname=<db name> user=srca_owner sslmode=verify-full sslrootcert=global-bundle.pem" \
        -v ON_ERROR_STOP=1 -f db/seed/playbook_cards.sql
   unset PGPASSWORD
   ```
4. Check: `SELECT count(*) FROM playbook_card WHERE card_code LIKE 'PB-%';` returns 24, and `\d admin_auth_rate_limit` shows the table.

## MFA_ENCRYPTION_KEY

Staff authenticator secrets are stored encrypted with `MFA_ENCRYPTION_KEY`.
- It lives in Secrets Manager as **`srca/mfa-encryption-key`**, exposed to Beanstalk as an environment secret (same steps as the Anthropic key above). Never in `.env.example` or git.
- It must be exactly **64 hex characters** (32 bytes). Generate one with `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`. With a wrong length, staff sign-in shows "MFA encryption is not configured".
- **Changing or losing it means resetting every staff authenticator.** Existing secrets can't be decrypted with a different key, so no one can sign in with their code until an admin resets their MFA and they enrol again. Keep a backup of the value somewhere only admins can reach, and don't rotate it casually.
