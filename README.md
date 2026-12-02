# Solomon Rise & Care: website, admin and field app

One Node/Express app that serves three audiences from one deploy on AWS Elastic Beanstalk, backed by one PostgreSQL database on RDS.

| Path | Who uses it | Owner (backup) |
|---|---|---|
| `/` | Donors, funders, partners, universities | Whole team |
| `/admin` | SRCA staff (login + MFA, CRM, review queue, dashboard) | Heidi (Frankie) |
| `/field` | Field staff in the Solomon Islands (offline PWA + AI mentor chat) | Michael (Ash) |
| `db/`, `infra/`, AWS | Database and infrastructure | Frankie (Heidi) |

## Branding

Find the logo files, visual guides, and website CSS in the [SR&C branding hub](docs/INTEX-BRANDING/README.md).

## Run it locally

```bash
cp .env.example .env        # then fill in DB_SECRET_ARN, AWS_REGION and SESSION_SECRET
npm install
npm run db:init             # creates and seeds the tables (needs database access)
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

## Project layout

```
app.js              Express setup, security headers, sessions, route mounting
routes/             public.js, admin.js, field.js
middleware/         requireHttps.js, requireLogin.js
views/              EJS templates, one folder per audience
public/             static files; public/field/ holds the PWA (service worker, manifest)
db/                 pool.js, schema.sql, seed.sql (IS 402)
infra/              CloudFormation VPC template (IS 404 extra credit)
.ebextensions/      Beanstalk config (health check path)
docs/               admin guide, runbook, AI disclosure, handoff notes
```

## How we work

- **Branches and PRs only.** Branch off `main` (`feature/crm-statuses`), open a pull request, get one teammate's review, then merge. Text the group chat when you push.
- **Schema changes go through Frankie** so the ERD, the 3NF workbook and `db/schema.sql` stay in sync.
- **Never commit secrets.** `.env` is git-ignored. On AWS, the app retrieves DB credentials from Secrets Manager using its IAM role.
- **Comment the why**, not just the what. It's graded (IS 403) and it's what SRCA needs at handoff.
- **Mind the 1 MB budget** on any page used in the Solomon Islands.

## Deploy

Beanstalk (Node.js platform) runs `npm start` and sends traffic to port 8080. The load balancer handles HTTPS; `middleware/requireHttps.js` redirects HTTP to HTTPS using the `X-Forwarded-Proto` header. See `docs/runbook.md` for deploy and troubleshooting steps.
