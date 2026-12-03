# Handoff: the whole SRCA site

This covers the whole system: the public site, the staff site (`/admin`), the field app (`/field`), email, the AI features, and the AWS setup. The field app has its own, more detailed notes in [field-app-handoff.md](field-app-handoff.md): its threat model, the AI disclosure sheets for each AI feature, known issues and quality checks. They're linked here, not copied. Day-to-day tasks are in the [runbook](runbook.md).

## Why SRCA can trust this

Every public number and every published story comes from field records that a staff member reviewed and approved, and a story or photo comes down as soon as the person in it withdraws consent. Staff sign in with a password and an authenticator code, each person sees only what their role allows, and every change is written to an audit log that staff can't edit. The AI only suggests: it never sees names, emails, phone numbers, photos or anything about the people SRCA serves, and nothing it writes goes out until a person approves it. The data lives in SRCA's own AWS account in Sydney, with daily backups and a tested way to restore them.

## Threat model

| Asset | Threat | What we did | What's left |
|---|---|---|---|
| Public contact form and inbox | Spam and bots | 5 inquiries per hour per IP address (`donor-site/app.js`, `inquiryLimiter`); a hidden `website` field that people never fill in but bots do (the submission is silently dropped); cross-site posts refused (`Sec-Fetch-Site`); the AI flags spam (100% on the [test set](ai-accuracy.md)) and spam is hidden from the list by default. | No CAPTCHA. If spam gets through anyway, add one, or a short time-to-submit check. |
| Every page | Cross-site scripting (XSS) | Pages escape everything they print (EJS `<%= %>` and `escapeHtml` on the public site); a Content Security Policy on every page (`helmet` in `app.js`), stricter on `/field`; newsletter HTML is cleaned to a short list of safe tags when it's saved. | Tighten the site-wide policy once the map no longer needs its exceptions (comment in `app.js`). |
| Staff actions | Cross-site request forgery (CSRF) | Every staff form carries a per-session token (`middleware/csrf.js`) and must come from our own site (`lib/same-origin.js`); the session cookie is `SameSite=Lax`, `HttpOnly` and, in production, `Secure`. | — |
| Staff accounts | Account takeover | Admins, editors and viewers always need an authenticator code (TOTP, secrets encrypted with `MFA_ENCRYPTION_KEY`); 10 failed sign-ins or codes per 15 minutes per IP address (`routes/admin.js`), counted in Postgres so it holds across both servers; field agents are also locked after 10 failures in 15 minutes per account (`lib/auth.js`). Sessions end after 8 hours. | Staff accounts have the per-IP limit but no per-account lockout. Authenticator codes are optional for field agents (the [field threat model](field-app-handoff.md#threat-model-field-app-and-its-two-admin-pages) explains why and what makes up for it). |
| Contacts, inquiries, field data | A staff member misusing their access | Roles: admin, editor, viewer (read-only) and field agent (`middleware/permissions.js`); only admins can export contacts to CSV, and every export is recorded with its filters and row count; every change writes an `audit_log` row (who, what, when, from which IP), which admins can read at `/admin/audit` and no one can edit in the app. | Someone should read the audit log regularly, for example monthly, looking for exports and unusual deletions. |
| The database | Exposure on the internet | RDS sits in private subnets with no public address (IS 404 setup); connections use TLS and check the server's certificate (`verify-full`, the RDS CA bundle); the app signs in as `srca_app`, not as the owner `postgres`. | Single-AZ: if that data centre fails, the site is down until a restore (see Data loss). An unused `srca_inquiry_writer` role exists: either have the public form use it, or drop it. |
| Passwords and keys | Leaked secrets | The database password, the Anthropic key and the session and MFA keys live in AWS Secrets Manager or Beanstalk settings, never in git; `.env` is git-ignored; the [runbook](runbook.md#rotate-the-database-password) says how to change each one. | Keys haven't been rotated yet. Rotate after the handover, so former students' copies stop working. |
| Inquiry text sent to the AI | Personal data leaving SRCA | Names, emails and phone numbers are replaced before anything is sent (`lib/scrub.js`); the never-send list means nothing about beneficiaries, no photos and no business names; inference stays in the US (`inference_geo: "us"`); a person approves every suggestion and every draft. Details per feature: [field-app-handoff.md](field-app-handoff.md#ai-disclosure-the-coach). | The scrubber can miss a name it doesn't know (for example, a nickname inside the message). Staff should still not paste sensitive details into inquiry replies. |
| Field phones | A lost or stolen phone | PIN lock, a 30-day device session, and **Sign out this phone** on `/admin/field-devices`. Full details: [field threat model](field-app-handoff.md#threat-model-field-app-and-its-two-admin-pages) and [runbook](runbook.md#signing-out-a-lost-or-stolen-phone). | Entries not yet synced stay on the lost phone. |
| Photos and stories of people | Consent withdrawn | Every photo of a person links to that person's consent record (a guardian's for anyone under 18); staff can withdraw consent or remove a photo, and the public site and newsletter stop showing it at once ([runbook](runbook.md#withdrawing-consent-or-a-photo)). | Copies people already downloaded or emails already sent can't be recalled. |
| SRCA's email domain | Spoofed email in SRCA's name | All email goes out through Amazon SES from SRCA's own domain (`INQUIRY_FROM_EMAIL`; newsletters optionally from `NEWSLETTER_FROM_EMAIL` = notifications@solomonrisecare.com). The SES account has production access; the domain is verified with Easy DKIM; Namecheap has SPF and DMARC records (`p=none` for now). The app's IAM policy only lets it send from the two addresses it uses (`ses:FromAddress`). SES's account-level suppression list stops sends to addresses that bounced or complained. | No custom MAIL FROM domain (it would need an MX record that Namecheap's email forwarding doesn't allow), so DMARC passes on DKIM alone. Move DMARC to `p=quarantine` after a few weeks of clean reports. |
| All data | Data loss | RDS automatic backups with point-in-time restore; photos in S3; the [restore steps](runbook.md#restore-the-database-from-a-backup) end with a line recording the last tested restore. | A restore must be tested before launch and then twice a year, and the "Restore tested on" line filled in. |

## Build vs buy

We compared three ways to run each part: build it into our app, configure an existing tool, or buy a product. Prices are list prices in US dollars, checked on **3 December 2026**. Several vendors changed prices this year, so check the linked page before deciding.

### CRM (contacts and inquiries)

| Option | Cost | Maintainability | Fit for SRCA |
|---|---|---|---|
| **Built into our app** (`/admin/inquiries`) | $0 extra; runs on the AWS we already pay for | Needs someone who can read Node.js for changes. Documented in this repo, with tests | Inquiries sit next to field data, consent and approval; AI triage and audit logging built in; contacts never leave SRCA's AWS account |
| HubSpot (free CRM) | $0 for up to 2 users; paid Starter from about $7–20 per seat a month ([hubspot.com/pricing](https://www.hubspot.com/pricing/suite)) | Vendor-maintained; easy for non-technical staff | Good general CRM, but no link to field data or consent; another place for contact data |
| Salesforce Nonprofit Cloud | 10 free licenses through Power of Us; then $70+ per user a month ([salesforce.com/nonprofit/pricing](https://www.salesforce.com/nonprofit/pricing/)) | Powerful but needs a trained admin; setup is often a paid project | Far more than SRCA needs today |
| Little Green Light / Bloomerang | LGL from $45 a month (up to 2,500 records) ([Capterra](https://www.capterra.com/p/123954/Little-Green-Light/pricing/)); Bloomerang from $125 a month billed yearly ([bloomerang.com/pricing](https://bloomerang.com/pricing/small/)) | Vendor-maintained; made for small nonprofits | Strong on donor giving history, which SRCA doesn't track yet |

**Recommendation: keep the CRM in our app.** Inquiries are tied to field data, approval and consent, which no off-the-shelf CRM knows about, and it costs nothing extra. If SRCA later needs donor giving history (gifts, pledges, receipts), add Little Green Light for that alone.

### Site management (editing public pages)

| Option | Cost | Maintainability | Fit for SRCA |
|---|---|---|---|
| **Built into our app** (drafts, publishing and version history for page text and business profiles) | $0 extra | Small, tested module; page layout changes still need a developer | Public figures and stories come straight from approved field data with consent checks, which a site builder can't do |
| WordPress.com | About $8–25 a month billed yearly; plugins need Business ([G2](https://www.g2.com/products/wordpress-com/pricing)) | Easy editing; plugins need updates | Would need custom work to show field data, or copying numbers by hand |
| Webflow | CMS plan $25 a month billed yearly from May 2026 ([Webflow help](https://help.webflow.com/hc/en-us/articles/51059955082387)) | Designer-friendly; vendor-hosted | Same gap as WordPress |
| Squarespace | About $19–99 a month billed yearly ([Website Builder Expert](https://www.websitebuilderexpert.com/website-builders/squarespace/squarespace-pricing/)) | Easiest to edit | Same gap; least flexible |

**Recommendation: keep site management in our app.** The public site's main job is to show approved results and stories with consent, and that is tied to our database. A site builder would mean copying figures by hand and losing the consent link.

### Email

| Option | Cost | Maintainability | Fit for SRCA |
|---|---|---|---|
| **Amazon SES** (what we use) | $0.10 per 1,000 emails pay-as-you-go ([aws.amazon.com/ses/pricing](https://aws.amazon.com/ses/pricing/)); pennies a month at SRCA's volume | Set up in SRCA's AWS account, with production access and DNS records | Sends receipts, staff alerts, replies and the newsletter from our app; data stays in AWS |
| SendGrid | Essentials from $19.95 a month ([twilio.com](https://www.twilio.com/en-us/pricing/email-api)) | Another account and API key to look after | Works, but no advantage over SES for us |
| Mailchimp | Essentials about $13 a month, 15% off for nonprofits ([mailchimp.com/pricing](https://mailchimp.com/pricing/)) | Friendly editor and list management | Good for a big marketing list; the newsletter would have to be copied over, and contacts would live in a second place |

**Recommendation: Amazon SES.** It's the cheapest, it's already in SRCA's AWS account, and our app already writes the emails. Revisit Mailchimp only if the newsletter list grows to thousands and SRCA wants designed email campaigns.

## Running costs

SRCA hasn't set a budget yet.

| Service | Monthly cost | Notes |
|---|---|---|
| AWS: Elastic Beanstalk servers, load balancer, RDS `db.t4g.micro` (Single-AZ), Secrets Manager, networking | **$70–$105** before credits | From the IS 404 cost estimate. The assumptions behind the range (instance sizes, hours, data transfer) are in that PDF; copy them here when it's added to `docs/`. |
| Amazon S3 (photos) | under $1 | A few hundred MB of photos a month is cents. |
| Amazon SES (email) | under $1 | $0.10 per 1,000 emails. |
| Anthropic (AI features) | about **$3–$7** | Coach $1–3, triage about $0.50, reply drafts, newsletter drafts and merge suggestions under $1 each, at the volumes in [field-app-handoff.md](field-app-handoff.md). The [accuracy test](ai-accuracy.md) cost $0.0053 for 34 inquiries on Claude Haiku. Actual spend is in `ai_call_log.cost_usd`. |
| Namecheap domain (`solomonrisecare.com`) | about $1.50 | About $15–18.50 a year to renew a .com ([Namecheap renewal prices](https://www.namecheap.com/domains-pricing-renew/)). |
| **Total** | **about $75–$115 a month** | Before any AWS credits. |

**Proposed budget: $125 a month ($1,500 a year).** That covers the top of the range with a little room. Set an AWS Budgets alert at $100, and a monthly spending limit on the Anthropic account.

### Accounts SRCA must own

SRCA must own every account and the domain, so nothing depends on a student's login after the handover.

| Account | Who moves it to SRCA |
|---|---|
| AWS account (Beanstalk, RDS, S3, SES, Secrets Manager) | Frankie (infrastructure owner) |
| Anthropic account and API key | Michael |
| Namecheap: the `solomonrisecare.com` domain | Whoever registered it (to confirm) |
| GitHub organization `solomon-rise-care-04-06` (the code) | The team: add an SRCA admin as an owner |
| Staff admin accounts in the app | Heidi: create SRCA's first admin and remove student accounts |

After each move, change the passwords and keys (see the [runbook](runbook.md)).

## Related documents
- [AI disclosure statement](ai-disclosure.md): how the team used AI to build this.
- [AI triage accuracy](ai-accuracy.md).
- [Field app handoff](field-app-handoff.md): field threat model, AI feature sheets, known issues, quality checks.
- [Runbook](runbook.md) and the [staff guide](admin-guide-field.md).
