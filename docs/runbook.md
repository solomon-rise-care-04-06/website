# Runbook

Common tasks for keeping the SRCA app running. Fill these in as the infrastructure is built.

## Deploy a new version
TODO

## Check application health
TODO (Beanstalk console > Health; `/healthz` should return `ok`)

## Restore the database from a backup
TODO (test one restore before launch)

## Prepare the staff session table

Fresh databases get `public.session` from `db/schema.sql`. Before deploying to an
existing database or a restored backup, connect to `srca` as the database owner
and run the SQL below. Apply the grant on fresh databases too, if `srca_app` has
been created as a separate login. The app reads and writes sessions without
creating tables at runtime.

```sql
BEGIN;
CREATE TABLE IF NOT EXISTS public."session" (
    sid varchar PRIMARY KEY,
    sess json NOT NULL,
    expire timestamp(6) NOT NULL
);
CREATE INDEX IF NOT EXISTS "IDX_session_expire" ON public."session" (expire);
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public."session" TO srca_app;
COMMIT;
```

If an older release already failed to create the table, restart the Beanstalk
app servers after applying the SQL. Verify by signing in, loading the
authenticator screen or staff dashboard, and opening the public homepage in
the same browser session.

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

1. **Is the phone signed out?** The app says "This phone was signed out by an admin" when its session was revoked or the user was disabled on `/admin/staff`. Check:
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
3. **IAM.** The Beanstalk instance role needs `s3:PutObject`, `s3:GetObject` and `s3:DeleteObject` (for removed photos) on `arn:aws:s3:::<bucket>/photos/*`. Without them the server can't sign uploads or read photos back to process them (`AccessDenied` in the Beanstalk logs).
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

Staff (Admin or Editor) do this themselves now: **Field phones** (`/admin/field-devices`) → **Sign out this phone**. It sets `field_session.revoked_at` / `revoked_by` and writes an `audit_log` row (`device_signed_out`). The phone's next request gets 401 `revoked` and the app goes to the sign-in screen. Steps for staff are in `docs/admin-guide-field.md` §6.

Check who signed out what:
```sql
SELECT a.created_at, u.email AS by_staff, a.details FROM audit_log a JOIN app_user u USING (user_id)
 WHERE a.action = 'device_signed_out' ORDER BY a.created_at DESC LIMIT 20;
```
The page lists only phones that can still sync (not revoked, not expired, agent active). To stop the person entirely, choose **Disable** for them on `/admin/staff`. Entries that hadn't synced are only on the lost phone and can't be recovered.

## Withdrawing consent or a photo

Staff do this on the entry page: **Withdraw consent** (per person) or **Remove photo** (per photo), each with a confirmation page (`docs/admin-guide-field.md` §4). What it does, in one transaction with an `audit_log` row (`consent_withdrawn` / `photo_removed`):
- `consent_record.withdrawn_at/withdrawn_by/withdrawn_reason` set; every photo linked to that consent gets `is_withdrawn = true`; every story linked to it gets `status = 'withdrawn'`.
- `v_public_photos` drops them at once (it checks both flags).
- **After** the commit, the photo files (`photos/original|web|thumb/<id>.jpg`) are deleted from S3. The instance role needs **`s3:DeleteObject`** on `photos/*` as well as Put/Get.

### Withdrawn photo files still in storage

If S3 refused the delete, staff see "couldn't be deleted from storage yet". The photo is already hidden and the review page no longer issues links to it, so this is clean-up, not an emergency. Check the IAM role has `s3:DeleteObject`, then delete the leftovers:
```sql
-- withdrawn photos (the audit row says when)
SELECT photo_id, withdrawn_at FROM photo WHERE is_withdrawn ORDER BY withdrawn_at DESC;
```
```bash
for size in original web thumb; do aws s3 rm "s3://<bucket>/photos/$size/<photo_id>.jpg"; done
```
Deleting a key that's already gone is harmless.

## Approving a Pijin playbook card

Staff with `playbook:edit` (Admin, Editor) do this on **Playbook Pijin text** (`/admin/playbook`) → **Approve Pijin text**. It strips the "(DRAFT, needs SRCA review.)" marker from the `pis` title, bumps `playbook_card.updated_at` and `version` (phones only fetch cards whose `updated_at` moved), sets `updated_by`, and writes an `audit_log` row (`pis_card_approved`). There's still no editor for the card text itself: corrections are SQL updates to `playbook_card_text`, followed by `UPDATE playbook_card SET updated_at = now(), version = version + 1, updated_by = <your user_id> WHERE card_code = '<code>';` so phones pick them up. **Always set `updated_by`:** `db/seed/playbook_cards_v2.sql` only rewrites cards where it is NULL, so that's what keeps a correction from being overwritten if the file runs again.

**Card text layout (cards v2).** Each text column starts its lines with fixed English labels, in both languages, and the phone lays the card out by them (`public/field/js/card-format.js`): `problem_signs` = `You'll see:` then `Ask first:` and one question per line; `what_to_say` = `Say:`, `Check:`, optional `Local example:`; `exercise` = `Needs: a, b, c`, `Do it together now:` and numbered steps, `They commit to:`, `Next visit, check:`, `Next card: <code>`. Keep the labels when correcting text. A `Local example:` left as `[add one from a real SRCA visit]` (or empty, `TBC`, `-`) is hidden on the phone. A card without the labels still shows, as plain text. The text of record is `db/seed/playbook-cards-v2.js`; after changing it, run `node db/seed/build-playbook-sql.js` and commit the two SQL files it writes.

## Creating a field agent account

Admins do this themselves on `/admin/staff` (since #26); steps for staff are in `docs/admin-guide-field.md` §7. In short:

1. **Create:** `/admin/staff` → Create staff account → Role **Field agent**, temporary password (12+ characters).
2. **First sign-in at `/admin/login`:** email + temporary password → **Set up an authenticator (recommended)** (setup key typed into the app by hand) → code, or **Skip for now** (field agents only; audited as `mfa_skip`) → "You’re set up." An agent who skipped signs in to `/field` with the password alone; one who enrolled always needs the code. A field account locked after 10 failed sign-ins in 15 minutes unlocks by itself after the window (`field_lockout` in `audit_log`). Field agents get no admin session: `completeLogin` shows `admin/field-ready` instead, and any `/admin` page sends them back to the login page.
3. **Sign in at `/field`:** same email and password, and the **next** code. `mfa_last_used_step` blocks reusing the enrolment code, so `/field/api/login` answers 401 for it.

Audit rows: `mfa_enroll` at setup, `mfa_verify` on each later staff-site sign-in by a field agent.

**Problems:**
- *"That code was not accepted" / 401 on the phone right after setup:* they reused the setup code, or the phone's clock is off. Wait for a new code; check the phone's time is set automatically.
- *Lost or replaced authenticator:* `/admin/staff` → **Reset MFA** (sets `mfa_enabled = false` and clears the secret, audit `mfa_reset`), then the agent enrols again from step 2. Reset MFA does **not** revoke field sessions: for a lost phone also use **Sign out this phone** on `/admin/field-devices`.
- *Agent leaves:* **Disable** on `/admin/staff` (`is_active = false`, audit `status_change`). Every field session is refused at once (401 `revoked`).
- `FIELD_STUB_PASSWORD` is never the way in production: the app ignores it unless `NODE_ENV` is `development` or `test`.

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
4. Check: `SELECT count(*) FROM playbook_card WHERE card_code LIKE 'PB-%';` returns 30 (24 before cards v2; a database that already has the 24 gets the v2 text from the next section instead), and `\d admin_auth_rate_limit` shows the table.

## Coach cards v2 on RDS (`db/seed/playbook_cards_v2.sql`)

Rewrites the 24 existing cards into the numbered-step layout and adds six new ones (`PB-VIS-01`..`04` visit flow, `PB-GRP-01`..`02` group sessions). No schema change.

What it does, in one transaction:
- adds the six new cards (and any of the 24 that are missing), skipping codes that exist;
- rewrites English and Pijin text **only** on `PB-` cards with `updated_by IS NULL`. A card a staff member edited or approved (approving sets `updated_by`) is never touched, and the two old demo cards (`PRICE-01`, `CASH-02`) aren't in the file;
- bumps `version` and `updated_at` on each card whose text changed, so phones download it on their next sync.

**Safe to run twice:** the second run finds nothing different and changes nothing (tested in `test/playbook-cards-v2-sql.test.js`). **Order:** deploy the app first (service worker `srca-field-v17`), then run this. The old app shows v2 text with its labels as plain lines (readable, not pretty); the new app shows old text as before.

1. Open `srca-rds-shell` and get the file there: `git pull` in the repo clone (or copy `db/seed/playbook_cards_v2.sql`).
2. Run it as the owner login, `postgres` (its password from Secrets Manager; `global-bundle.pem` for TLS, never committed):
   ```bash
   export PGPASSWORD='<postgres password>'   # or use a ~/.pgpass file
   psql "host=<rds endpoint> port=5432 dbname=<db name> user=postgres sslmode=verify-full sslrootcert=global-bundle.pem" \
        -v ON_ERROR_STOP=1 -f db/seed/playbook_cards_v2.sql
   unset PGPASSWORD
   ```
   It ends with `COMMIT`. Any error stops it and nothing changes.
3. Check, in the same `psql` connection string with `-c`:
   ```sql
   SELECT count(*) FROM playbook_card WHERE card_code LIKE 'PB-%';                -- 30
   SELECT card_code, version, updated_by FROM playbook_card
    WHERE card_code LIKE 'PB-%' AND updated_by IS NOT NULL;                       -- staff-edited cards: left as they were
   SELECT count(*) FROM playbook_card_text t JOIN playbook_card c USING (card_id)
    WHERE c.card_code LIKE 'PB-%' AND t.exercise LIKE 'Needs:%';                  -- 60 minus 2 per staff-edited card
   ```
4. On a phone: sync, open Coach, open a card: it shows four numbered steps. A staff-edited card still shows its old text, as plain text.

There's no undo script. The v1 text of every card is in `test/fixtures/playbook_cards_v1.sql` if one needs restoring by hand (an `UPDATE` as in "Approving a Pijin playbook card" above, with `updated_by` set).

## Apply migration 001 (newsletter and the /news page) on RDS

**Do this BEFORE deploying the code that has the newsletter** (PR "Newsletter / donor update -> public /news"). That code reads columns and a view that only this migration creates; deployed first, `/admin/newsletters` and `/news` return errors until the migration runs. The migration only adds things, so the code already running keeps working after it.

`db/migrations/001_newsletter_news_page.sql` adds seven columns to `newsletter` (`slug`, `summary`, `recipient_count`, `web_published_at`, `web_hidden_at`, `web_hidden_by`, `web_hidden_reason`), four constraints, and the `v_public_newsletters` view. It's one transaction: if anything fails, nothing changes. **Run it once.** A second run stops at the first `ADD COLUMN` ("already exists") and changes nothing. `npm run db:init` never runs it (fresh databases get the same from `db/schema.sql`), and **never run `npm run db:init` on RDS**.

1. On the jump box (as above), get the file: `git pull` in the repo clone, or copy `db/migrations/001_newsletter_news_page.sql` there.
2. Get the `srca_owner` password from Secrets Manager and `global-bundle.pem` (never commit it).
3. Check first that no two existing newsletter rows share a period (the migration makes the period unique). This must return no rows:
   ```bash
   export PGPASSWORD='<srca_owner password>'
   psql "host=<rds endpoint> port=5432 dbname=<db name> user=srca_owner sslmode=verify-full sslrootcert=global-bundle.pem" \
        -c "SELECT period_start, period_end, count(*) FROM newsletter GROUP BY 1, 2 HAVING count(*) > 1;"
   ```
   If it returns rows, stop and ask Michael (one of each pair has to be removed or have its dates changed).
4. Run the migration, as `srca_owner`:
   ```bash
   psql "host=<rds endpoint> port=5432 dbname=<db name> user=srca_owner sslmode=verify-full sslrootcert=global-bundle.pem" \
        -v ON_ERROR_STOP=1 -f db/migrations/001_newsletter_news_page.sql
   unset PGPASSWORD
   ```
   Expected output ends with `CREATE VIEW` and `COMMIT`.
5. Check: `\d newsletter` lists `web_published_at` and the constraint `newsletter_period_unique`, and `SELECT count(*) FROM v_public_newsletters;` returns 0.
6. If the app connects with its own database role rather than `srca_owner`, give it read access to the view: `GRANT SELECT ON v_public_newsletters TO <app role>;` (it already has the `newsletter` table).
7. Now deploy the code. Then open `/news` (it shows "Newsletter issues will appear here as they’re published.") and `/admin/newsletters` signed in.

## Newsletter issues

Staff make, check, publish and hide issues on **Newsletter** (`/admin/newsletters`); steps in `docs/admin-guide-field.md` §8. Each create, approve-and-publish, hide and delete writes an `audit_log` row (`newsletter_create`, `newsletter_publish`, `newsletter_hide`, `newsletter_delete`, `table_name = 'newsletter'`).

- **The draft came from the template, not the AI.** The AI was down, slower than 15 seconds, or wrote a number itself (not allowed: every number must come from the database). The `newsletter_create` audit row's `details.fallback_reason` says which; `ai_call_log` (`feature = 'newsletter_draft'`) has the call. Nothing to fix: the template has the same figures. If it keeps happening, check the Anthropic key (above).
- **Showing a hidden issue again.** There's no button. Only if a staff member asks for it:
  ```sql
  UPDATE newsletter SET web_hidden_at = NULL, web_hidden_by = NULL, web_hidden_reason = NULL WHERE slug = '<slug>';
  ```
- **A story or photo disappeared from a published issue.** Expected when someone's consent was withdrawn or the photo was removed: the page re-checks consent every time it's shown.
- **Email sending** isn't built yet; it waits for SES production access (handoff, Known issues).

## Apply migration 002 (AI conflict merge suggestion) on RDS

Run this **before** deploying the version with **Suggest a merge**. Until it runs, every suggestion still works, but its `ai_call_log` row is refused by the old CHECK, so its cost isn't recorded (the app logs `[ai] could not write ai_call_log`). The migration adds `'conflict_merge'` to the CHECK on `ai_call_log.feature`. It runs in one transaction, so a failure changes nothing, and running it twice is harmless. **Never run `npm run db:init` on RDS**; it doesn't run migrations anyway.

1. On the jump box, get `db/migrations/002_ai_conflict_merge.sql` (e.g. `git pull` in the repo there), the `srca_owner` password from Secrets Manager and `global-bundle.pem` (never commit it).
2. Run, as `srca_owner`:
   ```bash
   export PGPASSWORD='<srca_owner password>'
   psql "host=<rds endpoint> port=5432 dbname=<db name> user=srca_owner sslmode=verify-full sslrootcert=global-bundle.pem" \
        -v ON_ERROR_STOP=1 -f db/migrations/002_ai_conflict_merge.sql
   unset PGPASSWORD
   ```
   It prints `BEGIN`, `ALTER TABLE`, `ALTER TABLE`, `COMMIT`.
3. Check: `SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'ai_call_log_feature_check';` includes `conflict_merge`.
4. Deploy. After the first suggestion: `SELECT status, cost_usd FROM ai_call_log WHERE feature = 'conflict_merge' ORDER BY call_id DESC LIMIT 5;`

## Apply migration 003 (CRM AI triage and replies) on RDS

Run this **before** deploying the version with **Run triage** and **Draft a reply**: the new code reads the new columns, so inquiry pages would fail without it. It adds five columns to `ai_triage` (`suggested_pillar_ids`, `status`, `call_id`, `reason`, `decisions`), `ai_value` to `ai_override`, and the `staff_pillar_focus` table, and grants `srca_app` access to that table if the role exists. One transaction: a failure changes nothing. Running it twice is harmless (`IF NOT EXISTS`). **Never run `npm run db:init` on RDS.**

1. On the jump box, get `db/migrations/003_crm_ai.sql`, the `srca_owner` password from Secrets Manager and `global-bundle.pem` (never commit it).
2. Run, as `srca_owner`:
   ```bash
   export PGPASSWORD='<srca_owner password>'
   psql "host=<rds endpoint> port=5432 dbname=<db name> user=srca_owner sslmode=verify-full sslrootcert=global-bundle.pem" \
        -v ON_ERROR_STOP=1 -f db/migrations/003_crm_ai.sql
   unset PGPASSWORD
   ```
   It prints `BEGIN`, several `ALTER TABLE`, `CREATE TABLE`, `DO`, `COMMIT`.
3. Check: `\d ai_triage` lists `decisions jsonb`, and `\d staff_pillar_focus` exists.
4. Set the new environment setting on Beanstalk: **`ADMIN_BASE_URL`** = the public address, e.g. `https://solomonrisecare.com` (no trailing slash). Owner-assignment emails link to `<ADMIN_BASE_URL>/admin/inquiries/<id>`. Without it they use the address the saving page was opened on.
5. Deploy. Nothing else is new: emails use the inquiry form's existing `INQUIRY_FROM_EMAIL`, `INQUIRY_REPLY_TO_EMAIL` and `AWS_REGION`, and the AI uses the existing `AI_DRIVER` / `ANTHROPIC_*` settings.
6. After the first new inquiry: `SELECT status, suggested_type, suggested_value FROM ai_triage ORDER BY created_at DESC LIMIT 5;` and `SELECT status, cost_usd FROM ai_call_log WHERE feature IN ('triage', 'draft_reply') ORDER BY call_id DESC LIMIT 5;`
7. An admin sets **Pillar focus for AI triage** at the bottom of `/admin/inquiries`, so owner suggestions have something to go on.

**Triage isn't happening** (inquiries stay "Untriaged"): check `ai_call_log` for `feature = 'triage'` with `status` `error` or `timeout` and follow "Coach answers not arriving" (same key and service). Staff can press **Run triage** once it's fixed.

**SES sandbox:** until SES has production access it only sends to verified addresses, so replies to the public fail (the page says so and keeps the text). Owner emails to verified staff addresses work.

## MFA_ENCRYPTION_KEY

Staff authenticator secrets are stored encrypted with `MFA_ENCRYPTION_KEY`.
- It lives in Secrets Manager as **`srca/mfa-encryption-key`**, exposed to Beanstalk as an environment secret (same steps as the Anthropic key above). Never in `.env.example` or git.
- It must be exactly **64 hex characters** (32 bytes). Generate one with `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`. With a wrong length, staff sign-in shows "MFA encryption is not configured".
- **Changing or losing it means resetting every staff authenticator.** Existing secrets can't be decrypted with a different key, so no one can sign in with their code until an admin resets their MFA and they enrol again. Keep a backup of the value somewhere only admins can reach, and don't rotate it casually.
