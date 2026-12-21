# Solomon Rise & Care: website, admin and field app

One Node/Express app that serves three audiences from one deploy on AWS Elastic Beanstalk, backed by one PostgreSQL database on RDS.

| Path | Who uses it | Owner (backup) |
|---|---|---|
| `/` | Donors, funders, partners, universities | Whole team |
| `/admin` | SRCA staff (login + MFA, CRM, review queue, dashboard) | Heidi |
| `/field` | Field staff in the Solomon Islands (offline PWA + AI mentor chat) | Michael (Ash) |
| `db/`, `infra/`, AWS | Database and infrastructure | Frankie (Michael) |

## Use the live app

Visit the [public website](https://www.solomonrisecare.com) to explore projects, read impact stories, or submit an inquiry. Authorized users can open the [staff portal](https://www.solomonrisecare.com/admin) or the [field app](https://www.solomonrisecare.com/field).

## Live environment

| What | Where |
|---|---|
| Public site | https://www.solomonrisecare.com (HTTP redirects to HTTPS) |
| Staff portal / field app | `/admin` · `/field` |
| Hosting | Elastic Beanstalk application `srca`, environment `Srca-prod`, Region `ap-southeast-2` (Sydney) |
| Database | RDS PostgreSQL `srca-db-4-06`, private subnets only, automated backups kept 7 days |
| Email | Amazon SES, domain `solomonrisecare.com` verified (SPF, DKIM and DMARC pass), sends from `notifications@solomonrisecare.com` |
| Health checks | `/healthz` (app is up; used by the load balancer) · `/healthz/db` (database answers) |

The [IS 404 handoff](docs/is404/) has the network diagram, security groups and the full Beanstalk configuration.

### Hosting after the semester (December 2026)

The table above is the **original INTEX architecture**, and it is still the reference design (see the [IS 404 handoff](docs/is404/)). After grading, the AWS course credits ran low, so on 20 December 2026 the live site moved to cheaper hosting. **The application code did not change**; only where it runs did.

| What | Original (INTEX) | Now |
|---|---|---|
| App | Elastic Beanstalk `Srca-prod` behind an ALB | [Render](https://render.com) web service `srca` (Singapore), deployed from `main`; settings in [`render.yaml`](render.yaml) |
| Database | RDS PostgreSQL 18, private subnets | [Neon](https://neon.tech) Postgres 18 (`ap-southeast-1`), TLS required; restored from a `pg_dump` of RDS with every row count matching |
| Secrets | AWS Secrets Manager | Render environment variables (same values, so sessions and staff MFA keep working) |
| Photos | S3 `srca-media-257851647898` | **Unchanged** (S3) |
| Email | SES | **Unchanged** (SES, SPF/DKIM/DMARC) |
| AWS access | Beanstalk instance role | IAM user `srca-render`, limited to the photo bucket and sending from `notifications@` and `inquiries@` |
| Domain | Namecheap → Beanstalk | Namecheap → Render (`www` CNAME to `srca.onrender.com`, root A record to Render) |

Notes for whoever runs it next:
- **Render's free plan sleeps after about 15 minutes idle**, so the first visit can take up to a minute. The Starter plan ($7/month) keeps it awake.
- Newsletter email is **off** (`NEWSLETTER_SEND_ENABLED=false`); set it to `true` in Render when SRCA is ready to send.
- To go back to the original architecture, redeploy with the [VPC template](infra/srca-vpc.yaml), the [runbook](docs/runbook.md) and the Beanstalk settings in [`docs/is404/`](docs/is404/), then move the data back from Neon with `pg_dump`/`pg_restore`.

## Tech stack

| Layer | Technology | How SRCA uses it |
|---|---|---|
| Application | Node.js 20+, Express, EJS, JavaScript, HTML and CSS | One deployment serves the donor site, staff workflows and field app. Leaflet powers the public impact map. |
| Offline fieldwork | Progressive Web App, service worker, IndexedDB (`idb`) | Staff can record a visit without connectivity and sync it when they reconnect. |
| Data and files | PostgreSQL on Amazon RDS, `pg`, Amazon S3 | PostgreSQL stores inquiries, visits and review decisions. Field photos upload to private object storage using short-lived presigned requests. |
| Hosting and access | AWS Elastic Beanstalk, Application Load Balancer, ACM, VPC, Secrets Manager | The load balancer serves the custom domain over HTTPS. The app connects to private RDS and uses its IAM role to read database credentials. |
| Communications and AI | Amazon SES, Anthropic SDK | SES delivers inquiry notifications and approved newsletters. Claude Haiku 5.5 suggests inquiry triage and reply drafts, drafts newsletters, answers the field Coach when connected, and suggests sync-conflict merges. Staff approve every AI suggestion. |
| Maps | Leaflet, OpenStreetMap and EOX Sentinel-2 tiles | The public impact map. Public pages send no referrer, so the OSM tile layer sets its own `referrerPolicy` (OSM blocks tile requests without one). |
| Verification | Vitest, Supertest, Playwright, axe-core | Unit and API tests exercise application behavior. Browser and accessibility checks cover user-facing workflows. |

## Data flow and handoff

An inquiry submitted on the public site becomes a CRM record in PostgreSQL. Staff can review it in the admin portal, and SES handles email notifications. A field visit follows a different path: the phone saves it locally, syncs it to the server, and staff review the submitted entry before its results appear publicly.

| Reader task | Where to start |
|---|---|
| Understand the data model and recreate the network | [Database schema](db/srca-website-schema.sql) · [CloudFormation VPC template](infra/) · [IS 404 deliverables](docs/is404/) |
| Publish a content update, approve a field entry, or export the CRM | [Content publishing guide](docs/admin-guide-content.md) · [Staff guide](docs/admin-guide-field.md) · [Staff sign-off checklist](docs/staff-sign-off.md) |
| Assess costs, account ownership, security, and build-versus-buy decisions | [Customer handoff](docs/handoff.md) |
| Deploy, check health, restore a backup, or troubleshoot field sync | [Operations runbook](docs/runbook.md) |
| Review known limitations, AI usage, and triage accuracy | [Quality and known issues](docs/field-app-handoff.md) · [AI disclosure](docs/ai-disclosure.md) · [Accuracy evaluation](docs/ai-accuracy.md) |

The [INTEX project brief](https://intex.schuetzler.net/projects/intex-f26) calls for a staff member to publish an update, approve a field entry, and export the CRM without developer help. The [staff sign-off checklist](docs/staff-sign-off.md) walks an SRCA staff member through all three, with a place to record that each passed. The handoff set is the staff guides above (the admin guide), this README (the technical guide) and the [runbook](docs/runbook.md).

## Branding

Find the logo files, visual guides, and website CSS in the [SR&C branding hub](docs/INTEX-BRANDING/README.md).

## Run it locally

```bash
cp .env.example .env        # then fill in DB_SECRET_ARN, AWS_REGION and SESSION_SECRET
npm install
npm run db:init             # LOCAL database only: creates the tables and loads DEMO data. Never against RDS (see below)
npm run dev                 # http://localhost:8080
npm test                    # runs once and exits
```

The app starts without a database (sessions fall back to memory), so you can work on pages before Postgres is set up.

### Connect to the private RDS database

Set `DB_SECRET_ARN` to the ARN of the Secrets Manager JSON secret and
`AWS_REGION` to the secret's Region. The app loads the secret before creating
the Postgres pool. It reads `username` and `password` from the secret. If the
secret includes `host`, `port`, and `dbname`, those are used too. RDS-managed
credential secrets can omit the endpoint and port, so set `DB_HOST`, `DB_PORT`,
and `DB_NAME` in `.env` from the RDS connection details. `DB_SSLROOTCERT`
should point to the downloaded RDS CA bundle; TLS certificate verification is
enabled by default.

For local development, configure an AWS CLI profile that can read this one
secret, sign in if it uses AWS IAM Identity Center with
`aws sso login --profile <profile-name>`, and set `AWS_PROFILE` in `.env`.
The local computer must also have a network path to the private VPC, such as
the team's VPN or an approved Systems Manager tunnel. The secret grants
permission to retrieve credentials; it does not provide network access to RDS.

On AWS, use an instance or application role with `secretsmanager:GetSecretValue`
permission scoped to this secret. Allow the app's security group to reach the
RDS security group on PostgreSQL port 5432. Don't place the secret value in
`.env.example` or source control.

### Admin authentication and roles

Admin sign-in requires a staff account, a password, and a time-based code from
an authenticator app. Set `MFA_ENCRYPTION_KEY` in `.env` to a fresh 32-byte
hexadecimal key (64 hex characters) before the first staff member enrolls MFA.
Generate one with:

```powershell
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

After the database is initialized, create the first admin interactively with
`npm run admin:create-first-user`. The password prompt is hidden. That account
will enroll its authenticator app at first sign-in. Admins can then create staff
accounts under **Staff and access**; share initial passwords privately.

Server-side permissions define three roles: **Admin** manages staff, roles,
account status, and audit records; **Editor** is authorized for review and
content workflows but cannot manage staff or access audit/export functions;
**Viewer** can read staff-facing information but cannot make changes. Newly
created staff must enroll MFA before they can use the admin site. Role and
active status are rechecked on each admin request, so access changes take
effect immediately. Field review is available at `/admin/review`; content
workflows can use the same permission checks as those pages are added.

The additive `db/admin_auth_migration.sql` extends the existing `app_user`
password hash column for scrypt hashes, adds MFA replay protection, and creates
a shared rate-limit table. It reuses the existing MFA fields and `audit_log`.
`npm run db:init` runs it after the base schema and demo seed; for an existing
database, run `npm run db:migrate:admin-auth`. The Node-based database scripts
load `.env`, so they work from PowerShell as well as Unix shells. Keep
`MFA_ENCRYPTION_KEY` and `SESSION_SECRET` in the deployment secret store, never
in source control. Back up the MFA encryption key: losing it prevents enrolled
staff from verifying their authenticator codes.

## Field app (`/field`)

An offline-first phone app for SRCA field agents in the Solomon Islands: record visits, people served, business numbers and stories with photos and consent, with no signal; sync later. A small Coach answers business questions from playbook cards and, when the phone syncs, from Claude. Staff review what arrives at `/admin/review` and `/admin/conflicts`.

Docs:
- [Handoff: the whole site](docs/handoff.md): why SRCA can trust it, threat model, build vs buy, running costs and the accounts SRCA must own
- [Staff sign-off checklist](docs/staff-sign-off.md): publish an update, approve a field entry and export the CRM with no developer help, and record the result
- [IS 404 infrastructure handoff](docs/is404/): the AWS network, Beanstalk configuration, architecture diagram and CloudFormation template
- [AI disclosure statement](docs/ai-disclosure.md): how each team member used AI tools to build this, and the AI features in the product (the submitted PDF is linked from it)
- [Staff guide: reviewing field entries](docs/admin-guide-field.md) (for SRCA staff)
- [Staff guide: university projects](docs/admin-guide-projects.md) (for SRCA staff): scoring, approving and paying university applications
- [Runbook](docs/runbook.md): sync stuck, photo uploads, Coach, keys, lost phones, RDS scripts
- [University board: what Ash adds to the public site](docs/university-board-for-ash.md) (section 5: staff-edited page text)
- [Staff guide: site content](docs/admin-guide-content.md) (for SRCA staff): drafting and publishing business profiles and page text
- [Threat model, AI disclosure, known issues and quality checks](docs/field-app-handoff.md)
- [AI triage accuracy](docs/ai-accuracy.md): how often the AI's inquiry suggestions were right on 34 test inquiries, every miss, and what staff should watch for
- [Design plan](docs/field-app-plan.md): how sync, photos and the Coach work, and why

### Run it locally

1. Postgres running locally, with two databases: one for development and one for tests whose name contains `test` (the test setup refuses any other name, because it wipes the database).
2. In `.env` (git-ignored; copy `.env.example`):
   - `DATABASE_URL=postgres://.../srca_dev` and `DATABASE_URL_TEST=postgres://.../srca_field_test`
   - `SESSION_SECRET=` any long random string
   - `FIELD_STUB_PASSWORD=` a made-up password (see below)
3. `npm install`, then `npm run db:init` against the **local** database only, then `npm run dev` and open http://localhost:8080/field/.
4. Sign in on the phone screen with any field user's email and the stub password. If the app asks for an authenticator code, enter `000000`.
5. Tests: `npx vitest run` (unit and API, about 10 s) and `npx playwright test` (browser, about 20 s). Both use the test database, which they rebuild, and start and stop their own server.

### Settings for the field app

| Variable | What it does |
|---|---|
| `AI_DRIVER` | `fake` (default: canned answers, no network, used by every test) or `anthropic` (real Coach answers) |
| `ANTHROPIC_API_KEY` | The Anthropic key, needed only with `AI_DRIVER=anthropic`. Locally in `.env`; on Beanstalk an environment secret from Secrets Manager. Never in code or git. |
| `ANTHROPIC_MODEL` | Production uses `claude-haiku-5-5`; the code falls back to `claude-opus-5-5` if it isn't set. Keep `AI_PRICE_INPUT_PER_MTOK` / `AI_PRICE_OUTPUT_PER_MTOK` matched to it so logged costs are right. |
| `STORAGE_DRIVER` | `local` (photos on disk under `UPLOAD_DIR`, for development and tests) or `s3` |
| `S3_BUCKET`, `AWS_REGION` | The private photo bucket and its Region, with `STORAGE_DRIVER=s3`. The phone uploads straight to S3 with a short-lived presigned POST. |
| `MFA_ENCRYPTION_KEY` | 64 hex characters. Encrypts staff authenticator secrets (Heidi's login). On AWS it lives in Secrets Manager as `srca/mfa-encryption-key`. Changing or losing it means resetting every staff authenticator. |
| `FIELD_STUB_PASSWORD` | **Development and tests only.** Lets any field user sign in with this password (and code `000000` where a code is required). The app ignores it unless `NODE_ENV` is `development` or `test`, so it can't work in production. |

### Newsletter email settings

| Variable | What it does |
|---|---|
| `NEWSLETTER_SEND_ENABLED` | The master switch. Email goes out only when this is exactly `true`. Otherwise approving an issue still publishes it to `/news` and queues one email per subscriber, but sends nothing. Turning it on does **not** send the queue: an Admin or Editor presses **Resume sending** on the issue. |
| `NEWSLETTER_FROM_EMAIL` | The sender, `notifications@solomonrisecare.com`. The app's IAM policy only allows SES to send from this address. |
| `INQUIRY_REPLY_TO_EMAIL` | Reply-To on newsletters and inquiry replies, so answers reach a person. |

A subscriber gets each issue at most once, and only if they were subscribed when it was approved. A sent email can't be recalled. Set these in Beanstalk → `Srca-prod` → Configuration → Environment properties, or with `aws elasticbeanstalk update-environment` (see the [runbook](docs/runbook.md#newsletter-issues)).

### Requirement changes

- **Dec 2026: MFA is recommended, not required, for field agents.** Admins, editors and viewers still always need an authenticator code. A field agent may choose **Skip for now** at first sign-in and then signs in to `/field` with their password alone; once they set one up, the code is always required. Approved by Heidi. Why, and the compensating controls (PIN, 30-day device session, device sign-out, rate limit and a 10-failures-in-15-minutes lockout, audit log): the threat model row "Field agents: authenticator optional" in [docs/field-app-handoff.md](docs/field-app-handoff.md).

### Never run `npm run db:init` against RDS

`db:init` applies `db/srca-website-schema.sql` and Frankie's **demo** data (`db/seed.sql`). On the production database that would clash with or overwrite real records. For existing RDS databases, apply the migrations required by the release in the order documented in the [runbook](docs/runbook.md).

### Updating the phone app

The service worker keeps the app on the phone. After changing any file under `public/field/` (or `tokens.css` / `components.css`, which it also caches), bump `CACHE_VERSION` in `public/field/sw.js`. Phones then show "Update ready, tap to reload".

## Project layout

```
app.js              Express setup, security headers (helmet, CSP), sessions, route mounting, /healthz
routes/             public.js, field.js, field-api.js, site-media.js, admin*.js (one file per staff area:
                    content, field review, inquiries, newsletter, OKRs, places, projects, public site)
lib/                business logic: auth, sync, review, conflicts, CRM, newsletter (+ email), AI calls
                    (ai.js, coach.js, crm-ai.js, prompts/), scrub.js (removes names before AI), storage
middleware/         requireHttps, requireLogin, permissions (roles), csrf, Postgres rate-limit store
views/              EJS templates, one folder per audience
public/             static files; public/field/ holds the PWA (service worker, manifest)
donor-site/         the public donor pages, impact map and inquiry form
db/                 pool.js, srca-website-schema.sql, seed.sql (IS 402 demo data), migrations/001-011
infra/              CloudFormation VPC template (IS 404 extra credit)
test/               Vitest unit/API tests; test/e2e/ holds the Playwright browser tests
.ebextensions/      Beanstalk config (health check path)
docs/               staff guides, runbook, handoff, AI disclosure, IS 404 deliverables, quality/ (axe, Lighthouse, screenshots)
```

## How we work

- **Branches and PRs only.** Branch off `main` (`feature/crm-statuses`), open a pull request, get one teammate's review, then merge. Text the group chat when you push.
- **Schema changes go through Frankie** so the ERD, the 3NF workbook and `db/srca-website-schema.sql` stay in sync.
- **Never commit secrets.** `.env` is git-ignored. On AWS, the app retrieves DB credentials from Secrets Manager using its IAM role.
- **Comment the why**, not just the what. It's graded (IS 403) and it's what SRCA needs at handoff.
- **Mind the 1 MB budget** on any page used in the Solomon Islands.

## Deploy

Beanstalk (Node.js platform) runs `npm start` and sends traffic to port 8080. The load balancer handles HTTPS; `middleware/requireHttps.js` redirects HTTP to HTTPS using the `X-Forwarded-Proto` header.

```sh
git checkout main && git pull
npx vitest run                      # must pass
eb deploy Srca-prod --label "$(git rev-parse --short HEAD)"
curl -s https://www.solomonrisecare.com/healthz/db   # expect 200
```

Apply any database migration the release needs **before** deploying (runbook order). If a deploy goes wrong, redeploy the previous application version from the console. Full steps, health checks and rollback: [runbook](docs/runbook.md#deploy-a-new-version).

## Backups and restore

RDS keeps automated backups for 7 days. A restore creates a **new** database from a point in time; the app is then pointed at it. Step-by-step: [Restore the database from a backup](docs/runbook.md#restore-the-database-from-a-backup).

## Accessibility and quality

Every page we built was scanned with axe against WCAG 2.2 AA ([results](docs/quality/axe.json)), and the field app was checked with Lighthouse on a slow 3G profile ([field-app-handoff.md](docs/field-app-handoff.md#quality-checks)). Screenshots at 360 px and 1280 px are in [docs/quality](docs/quality/).
