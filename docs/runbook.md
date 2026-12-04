# Runbook

Common tasks for keeping the SRCA app running. AWS details: environment `Srca-prod`, application `srca`, region `ap-southeast-2`, database `srca-db-4-06`, site `https://www.solomonrisecare.com`.

## Deploy a new version

Environment **`Srca-prod`**, application **`srca`**, region **`ap-southeast-2`** (Sydney). The site is `https://www.solomonrisecare.com`.

**Before you deploy**
1. The change is merged to `main`, and `npx vitest run` passes on your machine.
2. If the pull request lists a database migration, apply it first (the migration sections below), unless its PR says otherwise. New code that reads a new column fails without it.
3. Pick a quiet time. A deploy replaces the app on each server in turn, so the site stays up, but anyone mid-way through a form may have to resend it.

**Deploy with the EB CLI** (from the repo root, on `main`, with `.elasticbeanstalk/config.yml` pointing at `srca` / `Srca-prod`):

```sh
git checkout main && git pull
eb deploy Srca-prod --label "$(git rev-parse --short HEAD)" --message "what changed"
```

**Or in the console:** make a zip with `git archive -o srca-$(git rev-parse --short HEAD).zip HEAD` (it leaves out `.env`, `node_modules` and anything git ignores), then Elastic Beanstalk → Environments → `Srca-prod` → **Upload and deploy**. Use the short commit id as the version label.

**After the deploy**
1. Events shows "Environment update completed successfully" and Health goes back to **Ok** (green).
2. Run the three `curl` checks in "Check application health" below.
3. Open the public home page, sign in at `/admin/login`, and open the page the change was about.

**If it goes wrong:** Elastic Beanstalk → Applications → `srca` → **Application versions** → tick the previous version → **Deploy** to `Srca-prod`. A migration is not undone by this, so new columns stay; the older code ignores them.

## Check application health

**In the Beanstalk console** (`Srca-prod`):
- **Health:** each server's status and the share of requests that failed (4xx and 5xx). Ok is green; Warning or Degraded means some requests are failing or a server isn't answering its health check.
- **Events:** deploys, restarts, servers added or replaced, and health changes, newest first. Start here after anything unexpected.
- **Logs:** **Request logs → Last 100 lines** for a quick look, **Full logs** for everything. The app's own messages are in `web.stdout.log`; nginx's (the proxy in front of the app) are in `nginx/error.log`.

**From any terminal:**

```sh
curl -sI http://www.solomonrisecare.com/ | head -3      # expect 301, Location: https://www.solomonrisecare.com/
curl -s  https://www.solomonrisecare.com/healthz         # expect: ok
curl -s  https://www.solomonrisecare.com/healthz/db      # expect: {"db":"ok"}
```

`/healthz` is what the load balancer checks: it only asks "is the app running?" and never touches the database, so a database problem can't make the load balancer take every server out at once. `/healthz/db` runs `SELECT 1` with a 2-second limit (cached for 10 seconds). Only people and monitoring use it, and it only answers over HTTPS. Read them together:

| `/healthz` | `/healthz/db` | What it means | Where to look |
|---|---|---|---|
| `ok` | `{"db":"ok"}` | All fine | — |
| `ok` | `{"db":"down"}` (503) | The app runs but can't reach the database | RDS console: is `srca-db-4-06` **Available**? Events for a restart or maintenance. Then the `srca/db-app` secret (was the password just changed?) and the database security group |
| no answer, 502 or 503 | anything | The app itself isn't answering | Beanstalk Health, Events and `web.stdout.log` |

**What the load balancer's errors mean:**
- **502 Bad Gateway:** the load balancer reached a server, but the app didn't answer properly. Usually the Node process crashed or is still starting, so nginx had nothing to pass the request to. Look in `web.stdout.log` for the crash, and in Events for a deploy that just happened.
- **503 Service Unavailable** with the load balancer's own plain page: no server is passing the health check, or none is running. Look at Health and Events (servers being replaced, a failed deploy).
- A **503 from our app** is different: it has our own text, such as `{"db":"down"}` or "temporarily unavailable" on a public page. Those mean the database didn't answer; see the table above.

## Restore the database from a backup

The database is **`srca-db-4-06`** (PostgreSQL 18.3, `db.t4g.micro`, Single-AZ, `ap-southeast-2`). RDS keeps automatic backups for the retention period set on the instance: **7 days** (raised from 1 on December 3, 2026; RDS → `srca-db-4-06` → **Maintenance & backups**), and can restore to any second in that window. A restore always makes a **new** instance; it never overwrites the old one. Run the commands from `srca-rds-shell`.

**1. Restore to a new instance.** Use a time just before the problem (UTC), or `--use-latest-restorable-time` for a test:

```sh
aws rds restore-db-instance-to-point-in-time --region ap-southeast-2 \
  --source-db-instance-identifier srca-db-4-06 \
  --target-db-instance-identifier srca-db-restore-test \
  --restore-time 2026-12-03T01:00:00Z \
  --db-instance-class db.t4g.micro --no-multi-az --no-publicly-accessible \
  --db-subnet-group-name <same subnet group as srca-db-4-06> \
  --vpc-security-group-ids <same security group as srca-db-4-06>
aws rds wait db-instance-available --region ap-southeast-2 --db-instance-identifier srca-db-restore-test
```

Copy the subnet group and security group from `srca-db-4-06` → **Connectivity & security**, so the app and `srca-rds-shell` can reach the copy and nothing else can. It takes about 10–20 minutes.

**2. Check the row counts** on both instances (same query, two hosts) and compare. For a restore to an earlier time, the copy should have the same or slightly fewer rows:

```sql
SELECT 'app_user' AS t, count(*) FROM app_user UNION ALL
SELECT 'contact', count(*) FROM contact UNION ALL
SELECT 'inquiry', count(*) FROM inquiry UNION ALL
SELECT 'field_entry', count(*) FROM field_entry UNION ALL
SELECT 'photo', count(*) FROM photo UNION ALL
SELECT 'consent_record', count(*) FROM consent_record UNION ALL
SELECT 'story', count(*) FROM story UNION ALL
SELECT 'business', count(*) FROM business UNION ALL
SELECT 'newsletter', count(*) FROM newsletter UNION ALL
SELECT 'email_log', count(*) FROM email_log UNION ALL
SELECT 'audit_log', count(*) FROM audit_log
ORDER BY 1;
```

```sh
psql "host=<endpoint> port=5432 dbname=srca user=postgres sslmode=verify-full sslrootcert=global-bundle.pem" -f counts.sql
```

Also open one recent inquiry and one recent field entry on the copy to see that the data looks right.

**3. Then do one of these:**
- **The whole database is lost or broken: switch the app to the copy.** In Secrets Manager, edit `srca/db-app` and change `host` to the copy's endpoint. If `RDS_HOSTNAME` is set as an environment property on `Srca-prod`, change it there too. Then **Restart app server(s)** (see "Rotate the database password" for why a restart is needed) and run the health checks. The copy is now production: rename it in RDS, or keep it and delete the old instance only once you're sure.
- **Only some rows were lost or changed: copy them back.** Export just those tables from the copy and load them into `srca-db-4-06`, e.g. `pg_dump --data-only --table=<table>` from the copy into a file, check it, then `psql -f` into production inside a transaction. Ask the developer team first, because foreign keys decide the order.

**4. Delete the test instance** when you're done (a restore test, or after copying rows back), or it keeps costing money:

```sh
aws rds delete-db-instance --region ap-southeast-2 --db-instance-identifier srca-db-restore-test --skip-final-snapshot
```

Restore tested on: **2026-12-04** by **Frankie Cappello** (restored to **2026-12-04 06:16 UTC**, row counts matched: **yes, all 7 tables**)

| Table | `srca-db-4-06` | `srca-db-restore-test` |
|---|---|---|
| app_user | 28 | 28 |
| audit_log | 56 | 56 |
| contact | 12 | 12 |
| email_log | 25 | 25 |
| field_entry | 43 | 43 |
| inquiry | 13 | 13 |
| newsletter | 3 | 3 |

Spot check on the copy: all 3 newsletter issues show `sent`, including issue 2, emailed at 06:04 UTC, 12 minutes before the restore point. The test instance was deleted afterward; production stayed `available` throughout.

## Prepare the staff session table

Fresh databases get `public.session` from `db/srca-website-schema.sql`. Before deploying to an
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

The app signs in to the database as `srca_app`. Its password lives in the Secrets Manager secret **`srca/db-app`** (region `ap-southeast-2`). Both halves of the app read it when they start:
- the staff app and field API: `npm start` (`scripts/start-app.js`) fetches `srca/db-app` itself, through `DB_SECRET_ARN`;
- the public site: `RDS_USERNAME` and `RDS_PASSWORD`, which Beanstalk fills from the same secret.

Neither notices a new password until the app restarts. **Restart app server(s)** covers both: it restarts the Node process (so `npm start` fetches the secret again), and AWS's docs say a restart, or an environment update, makes Beanstalk fetch secret values again ([Fetching secrets to Elastic Beanstalk environment variables](https://docs.aws.amazon.com/elasticbeanstalk/latest/dg/AWSHowTo.secrets.env-vars.html), checked 3 Dec 2026). Beanstalk only does that if the instance role has **`secretsmanager:DescribeSecret`** as well as `GetSecretValue` on the secret. Check the role (IAM → the Beanstalk instance profile) before you start. If it's missing, use an environment update instead (Configuration → any setting → **Apply**, or a redeploy of the current version), which re-launches the app with fresh values.

Between steps 3 and 4 the database already has the new password but the app still has the old one. Connections already open keep working, but new ones fail, so do steps 3 and 4 back to back, at a quiet time.

1. **Make a new password** (letters and numbers only, so it needs no escaping anywhere): `openssl rand -base64 48 | tr -dc 'A-Za-z0-9' | cut -c1-32`.
2. **Update the secret.** Secrets Manager → `srca/db-app` → **Retrieve secret value → Edit** → change `password` only → **Save**. The old value is kept automatically as the `AWSPREVIOUS` version.
3. **Change it in the database.** From `srca-rds-shell`, sign in as `postgres` and run `\password srca_app`, entering the same value twice. (`\password` doesn't put the password in your shell history or the server log, unlike `ALTER ROLE srca_app PASSWORD '…'`.)
4. **Restart the app.** Elastic Beanstalk → `Srca-prod` → **Actions → Restart app server(s)**, or:
   ```sh
   aws elasticbeanstalk restart-app-server --region ap-southeast-2 --environment-name Srca-prod
   ```
5. **Check that it worked.** Wait for Events to show the restart finished, then:
   - `curl -s https://www.solomonrisecare.com/healthz/db` returns `{"db":"ok"}` (HTTP 200);
   - a staff member signs in at `https://www.solomonrisecare.com/admin/login` and the dashboard loads.

   If `/healthz/db` says `down`, look in `web.stdout.log` for `password authentication failed`.

**Roll back** (if the checks fail and you can't see why):
1. Secrets Manager → `srca/db-app` → **Versions**: note the `AWSPREVIOUS` version id, then make it current again:
   ```sh
   aws secretsmanager update-secret-version-stage --region ap-southeast-2 --secret-id srca/db-app \
     --version-stage AWSCURRENT --move-to-version-id <AWSPREVIOUS id> --remove-from-version-id <current id>
   ```
2. In `srca-rds-shell` as `postgres`, `\password srca_app` with the **old** value (read it from that version in Secrets Manager).
3. **Restart app server(s)** again and repeat the checks in step 5.

Never paste the password into a chat, ticket or file. If it may have leaked, rotate it again at once.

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

Run every SQL below on RDS from `srca-rds-shell`, as `postgres` (see the RDS sections below for how to connect). Replace values in `<angle brackets>`. Read queries (`SELECT`) are always safe; the `UPDATE`s change real data, so check the `SELECT` first.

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
3. **IAM.** The Beanstalk instance role needs `s3:PutObject`, `s3:GetObject` and `s3:DeleteObject` (for removed photos) on `arn:aws:s3:::<bucket>/photos/*`. Without them the server can't sign uploads or read photos back to process them (`AccessDenied` in the Beanstalk logs). Since migration 010 the same three actions are also needed on `<bucket>/site/*` (team photos and partner logos) and `<bucket>/docs/*` (governance PDFs); the public site reads those files through the app (`/site-media/...`, `/documents/:id`), so the bucket stays private.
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
2. **First sign-in at `/admin/login`** uses the email and temporary password. On **Set up an authenticator (recommended)**, scan the QR code and enter the code from the app. **QR code not working?** reveals the manual setup key. Field agents can choose **Skip for now**, which records `mfa_skip`. Either path opens the restricted **Site content** page. They can read history and save or restore drafts, but can't publish or open other staff pages. An agent who skipped signs in to `/field` with their password alone. An agent who enrolled also needs the code. A field account locked after 10 failed sign-ins in 15 minutes unlocks after the window (`field_lockout` in `audit_log`).
3. **Sign in at `/field`:** same email and password, and the **next** code. `mfa_last_used_step` blocks reusing the enrolment code, so `/field/api/login` answers 401 for it.

Audit rows: `mfa_enroll` at setup, `mfa_verify` on each later staff-site sign-in by a field agent.

**Problems:**
- *"That code was not accepted" / 401 on the phone right after setup:* they reused the setup code, or the phone's clock is off. Wait for a new code; check the phone's time is set automatically.
- *Lost or replaced authenticator:* `/admin/staff` → **Reset MFA** (sets `mfa_enabled = false` and clears the secret, audit `mfa_reset`), then the agent enrols again from step 2. Reset MFA does **not** revoke field sessions: for a lost phone also use **Sign out this phone** on `/admin/field-devices`.
- *Agent leaves:* **Disable** on `/admin/staff` (`is_active = false`, audit `status_change`). Every field session is refused at once (401 `revoked`).
- `FIELD_STUB_PASSWORD` is never the way in production: the app ignores it unless `NODE_ENV` is `development` or `test`.

## Run the admin auth migration and playbook cards on RDS

Both scripts are safe to run twice: the migration only adds what's missing, and the cards script skips cards that already exist, so it never overwrites a card staff have edited. **Never run `npm run db:init` on RDS**: it loads demo data.

1. Open `srca-rds-shell` (the shell that reaches RDS), and get the two files there, e.g. `git clone` the repo or copy `db/admin_auth_migration.sql` and `db/seed/playbook_cards.sql`.
2. Get the `postgres` password from Secrets Manager (the database owner login, not the app's), and the RDS CA bundle (`global-bundle.pem`; never commit it).
3. Run, as `postgres`:
   ```bash
   export PGPASSWORD='<postgres password>'   # or use a ~/.pgpass file
   psql "host=<rds endpoint> port=5432 dbname=<db name> user=postgres sslmode=verify-full sslrootcert=global-bundle.pem" \
        -v ON_ERROR_STOP=1 -f db/admin_auth_migration.sql
   psql "host=<rds endpoint> port=5432 dbname=<db name> user=postgres sslmode=verify-full sslrootcert=global-bundle.pem" \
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

`db/migrations/001_newsletter_news_page.sql` adds seven columns to `newsletter` (`slug`, `summary`, `recipient_count`, `web_published_at`, `web_hidden_at`, `web_hidden_by`, `web_hidden_reason`), four constraints, and the `v_public_newsletters` view. It's one transaction: if anything fails, nothing changes. **Run it once.** A second run stops at the first `ADD COLUMN` ("already exists") and changes nothing. `npm run db:init` never runs it (fresh databases get the same from `db/srca-website-schema.sql`), and **never run `npm run db:init` on RDS**.

1. In `srca-rds-shell` (as above), get the file: `git pull` in the repo clone, or copy `db/migrations/001_newsletter_news_page.sql` there.
2. Get the `postgres` password from Secrets Manager and `global-bundle.pem` (never commit it).
3. Check first that no two existing newsletter rows share a period (the migration makes the period unique). This must return no rows:
   ```bash
   export PGPASSWORD='<postgres password>'
   psql "host=<rds endpoint> port=5432 dbname=<db name> user=postgres sslmode=verify-full sslrootcert=global-bundle.pem" \
        -c "SELECT period_start, period_end, count(*) FROM newsletter GROUP BY 1, 2 HAVING count(*) > 1;"
   ```
   If it returns rows, stop and ask Michael (one of each pair has to be removed or have its dates changed).
4. Run the migration, as `postgres`:
   ```bash
   psql "host=<rds endpoint> port=5432 dbname=<db name> user=postgres sslmode=verify-full sslrootcert=global-bundle.pem" \
        -v ON_ERROR_STOP=1 -f db/migrations/001_newsletter_news_page.sql
   unset PGPASSWORD
   ```
   Expected output ends with `CREATE VIEW` and `COMMIT`.
5. Check: `\d newsletter` lists `web_published_at` and the constraint `newsletter_period_unique`, and `SELECT count(*) FROM v_public_newsletters;` returns 0.
6. If the app connects with its own database role rather than `postgres`, give it read access to the view: `GRANT SELECT ON v_public_newsletters TO <app role>;` (it already has the `newsletter` table).
7. Now deploy the code. Then open `/news` (it shows "Newsletter issues will appear here as they’re published.") and `/admin/newsletters` signed in.

## Newsletter issues

Staff make, check, publish and hide issues on **Newsletter** (`/admin/newsletters`); steps in `docs/admin-guide-field.md` §8. Each create, approve-and-publish, hide and delete writes an `audit_log` row (`newsletter_create`, `newsletter_publish`, `newsletter_hide`, `newsletter_delete`, `table_name = 'newsletter'`).

- **The draft came from the template, not the AI.** The AI was down, slower than 15 seconds, or wrote a number itself (not allowed: every number must come from the database). The `newsletter_create` audit row's `details.fallback_reason` says which; `ai_call_log` (`feature = 'newsletter_draft'`) has the call. Nothing to fix: the template has the same figures. If it keeps happening, check the Anthropic key (above).
- **Showing a hidden issue again.** There's no button. Only if a staff member asks for it:
  ```sql
  UPDATE newsletter SET web_hidden_at = NULL, web_hidden_by = NULL, web_hidden_reason = NULL WHERE slug = '<slug>';
  ```
- **A story or photo disappeared from a published issue.** Expected when someone's consent was withdrawn or the photo was removed: the page re-checks consent every time it's shown.
- **Sending is off unless `NEWSLETTER_SEND_ENABLED=true`.** It's off by default on every server, so approving an issue (in a demo, say) can't email anyone by accident: the rows are still queued as `approved`, and the issue page says sending is switched off. To go live, set `NEWSLETTER_SEND_ENABLED` = `true` in Beanstalk's environment properties (Beanstalk restarts the app), then press **Resume sending** on each issue whose emails should go out. Setting it to anything else stops sending before the next email, even partway through an issue. Check what's queued before switching on:
  ```sql
  SELECT n.slug, count(*) FROM email_log l JOIN newsletter n USING (newsletter_id)
   WHERE l.template = 'newsletter' AND l.status = 'approved' GROUP BY 1;
  ```
  To drop queued emails for an issue instead of sending them: `UPDATE email_log SET status = 'skipped' WHERE newsletter_id = <id> AND template = 'newsletter' AND status = 'approved';`
- **Email sending.** Approving an issue writes one `email_log` row per opted-in contact (`template = 'newsletter'`, `status = 'approved'`), in the same transaction as publishing, then sends them in the background, about one per second (`NEWSLETTER_SEND_INTERVAL_MS`). Each row ends as `sent`, `failed` (SES refused it; the error is in `error_message`), or `skipped` (the person unsubscribed before their turn). The issue page shows the counts, and **Retry failed** (or **Resume sending**, when nothing failed) sends the failed and still-waiting ones. A unique index means nobody can get the same issue twice, even after a double click, a retry or two servers sending at once. Hiding an issue stops any emails still waiting. Sent emails can't be recalled. Check progress:
  ```sql
  SELECT status, count(*) FROM email_log WHERE template = 'newsletter' AND newsletter_id = <id> GROUP BY 1;
  ```
  If rows sit at `approved` after a deploy or restart (the sender stopped mid-run), an Editor presses **Resume sending** on the issue. It's safe to press while a send is running: each row is locked while it sends. Each press writes a `newsletter_retry` audit row.
- **Subscribers** are contacts with `newsletter_opt_in = true` and no `unsubscribed_at`, listed on **Communications → Newsletter subscribers** (`/admin/newsletters/subscribers`). `contact.newsletter_source` records how they joined. `signup` is the form on News, `staff` is a staff addition, and `inquiry` represents a previous Contact option. Every email has an unsubscribe link and a one-click `List-Unsubscribe` header. Both lead to `/news/unsubscribe/<token>`. Staff additions respect existing opt-outs.

## Apply migration 002 (AI conflict merge suggestion) on RDS

Run this **before** deploying the version with **Suggest a merge**. Until it runs, every suggestion still works, but its `ai_call_log` row is refused by the old CHECK, so its cost isn't recorded (the app logs `[ai] could not write ai_call_log`). The migration adds `'conflict_merge'` to the CHECK on `ai_call_log.feature`. It runs in one transaction, so a failure changes nothing, and running it twice is harmless. **Never run `npm run db:init` on RDS**; it doesn't run migrations anyway.

1. In `srca-rds-shell`, get `db/migrations/002_ai_conflict_merge.sql` (e.g. `git pull` in the repo there), the `postgres` password from Secrets Manager and `global-bundle.pem` (never commit it).
2. Run, as `postgres`:
   ```bash
   export PGPASSWORD='<postgres password>'
   psql "host=<rds endpoint> port=5432 dbname=<db name> user=postgres sslmode=verify-full sslrootcert=global-bundle.pem" \
        -v ON_ERROR_STOP=1 -f db/migrations/002_ai_conflict_merge.sql
   unset PGPASSWORD
   ```
   It prints `BEGIN`, `ALTER TABLE`, `ALTER TABLE`, `COMMIT`.
3. Check: `SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'ai_call_log_feature_check';` includes `conflict_merge`.
4. Deploy. After the first suggestion: `SELECT status, cost_usd FROM ai_call_log WHERE feature = 'conflict_merge' ORDER BY call_id DESC LIMIT 5;`

## Apply migration 003 (CRM AI triage and replies) on RDS

Run this **before** deploying the version with **Run triage** and **Draft a reply**: the new code reads the new columns, so inquiry pages would fail without it. It adds five columns to `ai_triage` (`suggested_pillar_ids`, `status`, `call_id`, `reason`, `decisions`), `ai_value` to `ai_override`, and the `staff_pillar_focus` table, and grants `srca_app` access to that table if the role exists. One transaction: a failure changes nothing. Running it twice is harmless (`IF NOT EXISTS`). **Never run `npm run db:init` on RDS.**

1. In `srca-rds-shell`, get `db/migrations/003_crm_ai.sql`, the `postgres` password from Secrets Manager and `global-bundle.pem` (never commit it).
2. Run, as `postgres`:
   ```bash
   export PGPASSWORD='<postgres password>'
   psql "host=<rds endpoint> port=5432 dbname=<db name> user=postgres sslmode=verify-full sslrootcert=global-bundle.pem" \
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

## Apply migration 004 (university project board) on RDS

Run this **before** deploying the version with **Uni projects** in the staff menu: the new pages read the new columns. It changes the university tables only:
- old status words become the new ones (`university_project` `in_progress` → `funded`, `milestone` `paid` → `released`), then CHECKs allow only project `open | closed | funded`, application `submitted | approved | rejected | withdrawn`, milestone `open | reported | approved | released`;
- `university_application` gets `inquiry_id` (the contact-form inquiry it came with; nullable, one application per inquiry) and `decided_by`, `decided_at`, `decision_note`; `milestone` gets `report_approved_at`;
- two rubric criteria are added (Fit with SRCA's pillars, Sustainability after handoff; 5 points each);
- `srca_app` gets `SELECT, INSERT, UPDATE` on the four university tables, `SELECT` on `rubric_criterion` and their sequences, if the role exists.

Nothing is deleted. One transaction: a failure changes nothing. If it stops on a CHECK, some row has a status word other than the two above: look at it with `SELECT uproject_id, status FROM university_project;` (or `milestone`), fix it by hand, and run the file again. Running it twice is harmless. **Never run `npm run db:init` on RDS.**

1. In `srca-rds-shell`, get `db/migrations/004_university_board.sql`, the `postgres` password from Secrets Manager and `global-bundle.pem` (never commit it).
2. Run, as `postgres`:
   ```bash
   export PGPASSWORD='<postgres password>'
   psql "host=<rds endpoint> port=5432 dbname=<db name> user=postgres sslmode=verify-full sslrootcert=global-bundle.pem" \
        -v ON_ERROR_STOP=1 -f db/migrations/004_university_board.sql
   unset PGPASSWORD
   ```
   It prints `BEGIN`, two `UPDATE`, several `ALTER TABLE`, `INSERT 0 2`, `DO`, `COMMIT`.
3. Check: `\d university_application` lists `inquiry_id`, and `SELECT name, max_points FROM rubric_criterion;` shows five criteria.
4. Deploy, then open **Uni projects** in the staff menu. Any applications already in the database have no inquiry linked, so they show on their project with "(no inquiry linked)"; new ones come in through the public form once Ash adds it ([docs/university-board-for-ash.md](university-board-for-ash.md)).

## Apply migration 005 (site content: drafts and publishing) on RDS

Run this **before** deploying the version with **Site content** in the staff menu. It can run before or after 004. It changes the three version tables only:
- if any business, page text block or story has more than one draft, or more than one published version, the newest is kept and the others are set to `archived` (nothing is deleted, so the history stays);
- unique indexes then allow at most **one draft and one published version** per item, so two staff publishing at the same moment can't leave two live versions;
- `srca_app` gets `SELECT` on `content_block`, `SELECT, UPDATE` on `business`, `SELECT, INSERT, UPDATE` on `business_version`, `content_version` and `story_version`, and their sequences, if the role exists.

One transaction: a failure changes nothing. Running it twice is harmless. **Never run `npm run db:init` on RDS.**

1. In `srca-rds-shell`, get `db/migrations/005_site_versions.sql`, the `postgres` password from Secrets Manager and `global-bundle.pem` (never commit it).
2. Run, as `postgres`:
   ```bash
   export PGPASSWORD='<postgres password>'
   psql "host=<rds endpoint> port=5432 dbname=<db name> user=postgres sslmode=verify-full sslrootcert=global-bundle.pem" \
        -v ON_ERROR_STOP=1 -f db/migrations/005_site_versions.sql
   unset PGPASSWORD
   ```
   It prints `BEGIN`, six `UPDATE` (usually `UPDATE 0`), six `CREATE INDEX`, `DO`, `COMMIT`.
3. Check: `\di *_one_*` lists six indexes.
4. Deploy, then open **Site content** in the staff menu.

## Apply migration 006 (newsletter email) on RDS

Run this **before** deploying the version that emails the newsletter. The new code saves inquiries with `contact.newsletter_source`, so **the inquiry form fails until this migration runs**. It:
- adds the unique index `email_log_newsletter_once`, so a contact can get each issue only once;
- adds `contact.newsletter_source` (`inquiry`, `signup` or `staff`; existing contacts stay empty);
- adds `'skipped'` to the allowed `email_log.status` values;
- gives `srca_app` `SELECT, INSERT, UPDATE` on `contact` and `email_log`, and their sequences, if the role exists.

One transaction: a failure changes nothing. Running it twice is harmless. **Never run `npm run db:init` on RDS.**

1. In `srca-rds-shell`, get `db/migrations/006_newsletter_email.sql`, the `postgres` password from Secrets Manager and `global-bundle.pem` (never commit it).
2. Check that no contact already has two newsletter rows for one issue (it shouldn't, because nothing sent newsletters before). This must return no rows:
   ```bash
   export PGPASSWORD='<postgres password>'
   psql "host=<rds endpoint> port=5432 dbname=<db name> user=postgres sslmode=verify-full sslrootcert=global-bundle.pem" \
        -c "SELECT newsletter_id, contact_id, count(*) FROM email_log WHERE template = 'newsletter' GROUP BY 1, 2 HAVING count(*) > 1;"
   ```
3. Run, as `postgres`:
   ```bash
   psql "host=<rds endpoint> port=5432 dbname=<db name> user=postgres sslmode=verify-full sslrootcert=global-bundle.pem" \
        -v ON_ERROR_STOP=1 -f db/migrations/006_newsletter_email.sql
   unset PGPASSWORD
   ```
   It prints `BEGIN`, `CREATE INDEX`, several `ALTER TABLE`, `DO`, `COMMIT`.
4. Check: `\d contact` lists `newsletter_source`, and `\di email_log_newsletter_once` exists.
5. On Beanstalk (Srca-prod → Configuration → Updates, monitoring, and logging → Environment properties), leave **`NEWSLETTER_SEND_ENABLED`** unset until SRCA is ready to send real email (see "Newsletter issues"). Optionally set **`NEWSLETTER_FROM_EMAIL`** = `notifications@solomonrisecare.com`. The app's IAM policy already allows that sender (`ses:FromAddress`). Without it, newsletters come from `INQUIRY_FROM_EMAIL`. Links in the email use **`ADMIN_BASE_URL`** (set in migration 003's steps).
6. Deploy. To test email for real, set `NEWSLETTER_SEND_ENABLED=true` only while the subscriber list holds nothing but addresses the team owns. Sign up on `/news` with a test address you own, publish a test issue (then **Resume sending** if it was queued while off), and in Gmail open the email → **⋮ → Show original**: SPF, DKIM and DMARC should all say `PASS`. Unsubscribe from the link and check the person shows as unsubscribed on **Communications → Newsletter subscribers**.

## Apply migration 007 (Goals page), the demo data and the placeholder newsletter on RDS

Run this **before** deploying the version with **Goals** in the staff menu: the Goals page and the Overview's Goals strip read the new views. (If they're missing, the Overview just hides its Goals strip; the Goals page shows "Could not load".)

**004 and 005 must already have run** (sections above). **006 (newsletter email, above) is already applied on RDS**, and 007 doesn't depend on it anyway: 006 changes only `contact` and `email_log`, and 007 reads only `app_user`, `field_entry`, `project` and `business`. 007 only adds three read-only views, `v_okr_activation`, `v_okr_retention` and `v_okr_freshness`, and gives `srca_app` `SELECT` on them if the role exists. Nothing in any table changes. One transaction; running it twice is harmless. **Never run `npm run db:init` on RDS.**

Steps 2 and 3 load **demo data** and make a **draft** newsletter from it, for the hand-off demo. Skip them on a database with real field data you don't want mixed with demo rows. The demo rows are easy to find: staff emails end in `@demo.srca.invalid`, entry IDs start with `de300000-`, and every note starts with "Demo".

1. In `srca-rds-shell`, get the repo (`git pull`), the `postgres` password from Secrets Manager and `global-bundle.pem` (never commit it). Then run the migration as `postgres`:
   ```bash
   export PGPASSWORD='<postgres password>'
   psql "host=<rds endpoint> port=5432 dbname=<db name> user=postgres sslmode=verify-full sslrootcert=global-bundle.pem" \
        -v ON_ERROR_STOP=1 -f db/migrations/007_okr_views.sql
   ```
   It prints `BEGIN`, three `CREATE VIEW`, `DO`, `COMMIT`. Check: `SELECT * FROM v_okr_activation;` returns one row.
2. Load the demo data, as `postgres`, in one transaction (`-1`; the file has no BEGIN/COMMIT of its own so that tests can roll it back):
   ```bash
   psql "host=<rds endpoint> port=5432 dbname=<db name> user=postgres sslmode=verify-full sslrootcert=global-bundle.pem" \
        -v ON_ERROR_STOP=1 -1 -f db/seed/demo_okr_and_newsletter.sql
   unset PGPASSWORD
   ```
   It needs db/seed.sql's data (businesses 1-3, project `gizo-shelter-repair`, an active editor) and stops with a clear message if they're missing. It adds 12 demo field staff, their visits, October 2026 numbers for the three businesses (entered 16-29 November 2026), and sets **Gizo Coconut Oil to public** (SRCA to confirm). Safe to run again: the second run adds nothing.
3. Make the draft newsletter through the normal pipeline, with the app's database settings (the same environment the app uses on Beanstalk, or `DATABASE_URL` pointing at RDS):
   ```bash
   node scripts/create-demo-newsletter.js
   ```
   It prints `Created draft newsletter id <n>: "Three SRCA businesses: November update"`. It uses the built-in template, so there's no AI call and no cost (`--real` uses the live AI instead). Run again, it says the issue already exists and exits 0. It does **not** publish: a staff member opens **Newsletter**, checks the draft and publishes it, which is also the hand-off test of "publish an update".
4. Deploy, then open **Goals** in the staff menu. On the day the demo data is loaded, activation is about 60% (9 of 15) and retention about 64% (7 of 11), counting db/seed.sql's three field agents. The numbers drift as days pass, because they're "last 30 days" measures.

## Apply migration 008 (inquiry approvals and Open projects) on RDS

Run `db/migrations/008_inquiry_work.sql` as the database owner to enable approval and creation from contact inquiries. Use `psql` with `ON_ERROR_STOP=1` through the same RDS shell as migration 006. The directory and existing CRM screens work before the migration, with the new approval controls hidden. The migration creates the inquiry approval and conversion table and grants the app role permission to insert projects and businesses. It runs in one transaction and can be rerun. Existing inquiries stay unapproved.

## Apply migration 009 (corrected demo page copy) on RDS

Run this after migrations 005 through 008. It updates only the three original published demo text values, and only if they still match the old seeded wording. Staff edits are preserved. In `srca-rds-shell`, get `db/migrations/009_public_content_copy.sql` and the `postgres` password from Secrets Manager, then run:

```bash
export PGPASSWORD='<postgres password>'
psql "host=<rds endpoint> port=5432 dbname=<db name> user=postgres sslmode=verify-full sslrootcert=global-bundle.pem" \
     -v ON_ERROR_STOP=1 -f db/migrations/009_public_content_copy.sql
unset PGPASSWORD
```

It is safe to run more than once. It prints `BEGIN`, three `UPDATE` statements, and `COMMIT`.

## Apply migration 011 (delete unused staff accounts) on RDS

Needed before **Delete selected accounts…** on the Staff page works on RDS. It removes the foreign key from `audit_log.user_id` to `app_user` and grants the app role `DELETE` on `app_user` and `field_session`. Old audit rows are not changed: the log stays append-only (the app role keeps only `SELECT` and `INSERT` on it), and each delete adds an `account_delete` row with the account's email, name and role. Every other table that points at `app_user` keeps its foreign key, so accounts with recorded work can't be deleted; disable those instead. In `srca-rds-shell`, get `db/migrations/011_staff_delete.sql` and the `postgres` password from Secrets Manager, then run:

```bash
export PGPASSWORD='<postgres password>'
psql "host=<rds endpoint> port=5432 dbname=<db name> user=postgres sslmode=verify-full sslrootcert=global-bundle.pem" \
     -v ON_ERROR_STOP=1 -f db/migrations/011_staff_delete.sql
unset PGPASSWORD
```

It is safe to run more than once. It prints `BEGIN`, `ALTER TABLE`, `DO` and `COMMIT`. Until it runs on RDS, the confirm and Delete steps show "Staff accounts could not be checked/deleted" and nothing is changed (the app role isn't allowed to delete accounts yet); the rest of the Staff page works as before.

## MFA_ENCRYPTION_KEY

Staff authenticator secrets are stored encrypted with `MFA_ENCRYPTION_KEY`.
- It lives in Secrets Manager as **`srca/mfa-encryption-key`**, exposed to Beanstalk as an environment secret (same steps as the Anthropic key above). Never in `.env.example` or git.
- It must be exactly **64 hex characters** (32 bytes). Generate one with `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`. With a wrong length, staff sign-in shows "MFA encryption is not configured".
- **Changing or losing it means resetting every staff authenticator.** Existing secrets can't be decrypted with a different key, so no one can sign in with their code until an admin resets their MFA and they enrol again. Keep a backup of the value somewhere only admins can reach, and don't rotate it casually.
