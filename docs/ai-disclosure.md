# AI disclosure statement

How the team used AI tools to build this site, and what each person did themselves. The AI features *inside* the app (the Coach, inquiry triage and reply drafts, newsletter drafts, conflict merge suggestions) have their own disclosure sheets in [field-app-handoff.md](field-app-handoff.md#ai-disclosure-the-coach): what each one sends, what it never sends, cost and who approves its output.

Commit facts below come from `git log` on `main` on 3 December 2026. A commit's "co-authored by Claude" line only shows that Claude Code helped write *that* commit. Its absence says nothing either way, so this document doesn't infer anyone's AI use from it. Each teammate writes their own section.

## Michael Bertoldo (field app, staff review pages, CRM, newsletter, AI features)

**Commit facts:** 53 commits, 1–3 December 2026; 44 have a "Co-Authored-By: Claude" line. Areas: the field app (`public/field`), the staff pages for field review, conflicts, inquiries and newsletters (`views/admin`, `routes/admin-field.js`, `routes/admin-inquiries.js`), `lib/`, tests (`test/`, `test/e2e`), docs and screenshots.

**What AI tools were used for:** Claude Code (Claude Opus 5.5) wrote most of the code, tests and documentation in these commits from Michael's written specs: the offline field app and its sync, the review and conflict pages, the CRM pages, the newsletter builder, the AI feature prompts and their safety checks (the scrubber and the never-send list), database migrations, Playwright and accessibility tests, and the runbook and handoff docs. It also ran the tests, the axe accessibility scans and Lighthouse, and took the screenshots.

**What Michael did himself:** wrote the requirements and acceptance criteria for each piece of work; made the design decisions (offline-first sync, what the AI may and may not see, US-only inference, making MFA optional for field agents, with Heidi's approval, keeping the load balancer health check free of database checks); set the scope of every change, including which files belong to teammates and must not be edited; reviewed each pull request and merged it himself; ran the AWS work (deploys, database migrations on RDS, secrets); and decided when a result was good enough.

## Ashlynne Hawkins (public site and branding): DRAFT, Ashlynne to confirm

**Commit facts:** 19 commits (as "Ashlynne Hawkins" and "ash-hawk"), 1–3 December 2026. Areas: the public site (`donor-site/`: pages, photos, styles) and the branding files (`docs/INTEX-BRANDING/`).

**Ashlynne, please fill in:**
- What did you use AI tools for, if anything (code, page copy, design, images, docs)? Which tools?
- What did you do yourself (design decisions, writing, choosing photos, reviewing and testing)?
- How did you check anything an AI wrote?

## Frankie Cappello (public site data, inquiry form, infrastructure): DRAFT, Frankie to confirm

**Commit facts:** 10 commits on `main` as "Frankie Cappello" (GitHub user `fmciv`; both commit emails, his GitHub no-reply address and his business Gmail, are Frankie's), 2–3 December 2026; 3 have a "Co-Authored-By: Claude" line, and the rest are mostly pull-request merges. Areas: the public site's inquiry form, thank-you panel and browser titles (`donor-site/`), newsletter email through SES (#73), and the README stack and handoff docs. Owner of `infra/`.

**Frankie, please fill in:**
- What did you use AI tools for (code, AWS setup, docs)? Which tools?
- What did you do yourself (the AWS design, decisions, reviewing and testing)?
- How did you check anything an AI wrote?

## Heidi Barlow (staff sign-in, roles, staff and audit pages, admin shell): DRAFT, Heidi to confirm

**Commit facts:** 8 commits, 1–2 December 2026. Areas: the staff site's shell, sign-in and MFA, staff and audit pages (`views/admin`, `routes/admin.js`), permissions and middleware (`middleware/`), `public/css` and setup scripts (`scripts/`).

**Heidi, please fill in:**
- What did you use AI tools for, if anything (code, design, docs)? Which tools?
- What did you do yourself (the security design, roles, decisions, reviewing and testing)?
- How did you check anything an AI wrote?

## How the team checked AI-written code

- **Tests:** `npx vitest run` (unit and database tests against a separate test database) and Playwright browser tests that start and stop the app themselves. AI-written changes were merged only with the tests passing, and the results are recorded in each pull request.
- **Reading the code:** every change went through a pull request that a person reviewed before merging. Each person kept to the files they own, and changes to a teammate's files were called out in the pull request for that person.
- **Accessibility and performance:** axe scans of every page we built (WCAG 2.2 AA, 0 violations recorded in [docs/quality/axe.json](quality/axe.json)) and Lighthouse on the field app ([field-app-handoff.md](field-app-handoff.md#quality-checks)).
- **The AI features themselves:** the triage prompt was measured on 34 labelled test inquiries ([ai-accuracy.md](ai-accuracy.md)), and staff overrides of AI suggestions are logged so accuracy can be measured on real inquiries.
