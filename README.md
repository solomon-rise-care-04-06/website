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
cp .env.example .env        # then fill in DATABASE_URL and SESSION_SECRET
npm install
npm run db:init             # creates and seeds the tables (needs psql + DATABASE_URL)
npm run dev                 # http://localhost:8080
npm test                    # runs once and exits
```

The app starts without a database (sessions fall back to memory), so you can work on pages before Postgres is set up.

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
- **Never commit secrets.** `.env` is git-ignored. On AWS, credentials live in Secrets Manager and reach the app as Beanstalk environment properties.
- **Comment the why**, not just the what. It's graded (IS 403) and it's what SRCA needs at handoff.
- **Mind the 1 MB budget** on any page used in the Solomon Islands.

## Deploy

Beanstalk (Node.js platform) runs `npm start` and sends traffic to port 8080. The load balancer handles HTTPS; `middleware/requireHttps.js` redirects HTTP to HTTPS using the `X-Forwarded-Proto` header. See `docs/runbook.md` for deploy and troubleshooting steps.
