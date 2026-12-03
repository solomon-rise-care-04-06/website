# SR&C donor site

This folder contains the public donor website. The repository-root app serves
these same pages alongside the staff and field apps on Elastic Beanstalk.

Run these commands from the repository root to preview changes locally:

```sh
cd donor-site
npm ci
npm run dev
```

Open [the local preview](http://localhost:3000/home). The map needs a configured
database to display locations. Local edits are reviewed in a GitHub pull request.
To release a reviewed version to `Srca-prod`, create the deployment ZIP from
the repository root. Include the root and workspace package metadata and let
Beanstalk install dependencies. Leave out `node_modules` and local environment
files.

## Public impact data

Run the preview with `npm install` and `npm start`. For local development, put
`DATABASE_URL` in `.env`. On Elastic Beanstalk the connection can use the
existing `RDS_HOSTNAME`, `RDS_PORT`, `RDS_DB_NAME`, `RDS_USERNAME`, and
`RDS_PASSWORD` settings. For RDS TLS, set `RDS_CA_FILE` to the AWS RDS CA
bundle and omit URL SSL options that would override it. A private database
must be reached from the VPC or an existing secure tunnel.

Impact page requests use read-only access. The donor site reads employment figures
from `v_public_results` and totals approved project field entries on the
Education and Basic Needs pages. The existing reported figures are kept
where the schema does not store that exact measure, including completed
water, sanitation, and hygiene stations.

The map reads published projects and businesses from their existing tables.
Public projects and businesses with coordinates get their own pins on page
refresh. Businesses with a saved province can also appear on the map. Public
records without a mapped location remain in the location list.

Job Creation uses `business` and `v_business_progress` to show public
operating businesses and metrics from their latest approved report. Grant the
donor site's read-only login access to the queried columns in both.

The Accountability chart defaults to labeled example figures. Use
`ACCOUNTABILITY_ALLOCATIONS=preview` to preview seeded database figures with the
example label. After verifying the real report and fiscal-year totals, set the
mode to `published` in Beanstalk. The chart then uses the latest published public
report with allocations. The read-only login needs access to the queried
columns in `fund_allocation`, `governance_document`, and `pillar`. The labeled
example remains available if the report has no data or the database query fails.

## Giving

The `/give` page links to the inquiry form with **Giving** selected. Once
SR&C confirms an official hosted checkout URL for donations to the
association, set that HTTPS URL as `DONATION_CHECKOUT_URL` in the app
environment. This adds the checkout link to the Donate page. The giving
inquiry remains available.

## Contact inquiries

Set `INQUIRY_DATABASE_URL` to a write-enabled PostgreSQL login. The donor app
and staff app must use the same inquiry database. For an entirely local setup,
`DATABASE_URL` can serve both purposes if it points to a write-enabled local
database initialized with the existing schema. Local previews record simulated
receipts in `email_log`. They send no external email.

In Beanstalk, set `INQUIRY_DATABASE_URL` from Secrets Manager and configure
`INQUIRY_PROXY_HOPS` for the actual proxy chain, so the submission limit counts
visitors by IP. The inquiry login needs access to the existing `contact`,
`organization`, `inquiry`, junction and `email_log` tables and their sequences.
It also needs read access to `pillar` and `support_type`, and insert and
sequence access for the contact history trigger.

For real receipts, configure `AWS_REGION`, `INQUIRY_FROM_EMAIL` and optionally
`INQUIRY_REPLY_TO_EMAIL`. Set `INQUIRY_STAFF_EMAIL` (production:
`staff@solomonrisecare.com`, which forwards to the team) to also email staff a
notification for each new inquiry; its Reply-To is the submitter, so staff can
answer from their inbox. Both emails are logged in `email_log` (`auto_reply`
and `owner_alert`). The Beanstalk instance role needs `ses:SendEmail`
permission for the verified sender. SES must have production access in that
region to send receipts to visitors. If sending fails, the inquiry remains in
the staff inbox and the email failure is recorded.

In the team's staff app, open **Contact inquiries** from the dashboard. New
submissions appear under **New**. Staff with edit access can record a response
after sending it. This uses the staff app's existing login and permissions.

See [DESIGN-GUIDE.md](DESIGN-GUIDE.md) for shared website design rules.
