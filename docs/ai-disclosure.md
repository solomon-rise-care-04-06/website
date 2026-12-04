# AI disclosure statement

This covers two things: how the team used AI tools to **build** the site, and the AI features **inside** the product. The submitted two-page version is [INTEX-Team-4-06-AI-Disclosure.pdf](INTEX-Team-4-06-AI-Disclosure.pdf). The field-only features (the Coach and the conflict merge suggestion) have full sheets in [field-app-handoff.md](field-app-handoff.md#ai-disclosure-the-coach).

Commit facts come from `git log` on `main` on 3 December 2026. A "Co-Authored-By: Claude" line shows that Claude Code helped write *that* commit. A commit without one doesn't show either way whether AI was used, so this document doesn't infer anyone's AI use from its absence.

## Building the site

Our team used AI throughout INTEX: to write and test code, set up AWS, design the brand and donor site, and draft plans, documents and slides. AI also runs four features inside the app. In every case a team member set the requirements, made the design decisions, and reviewed and approved the result.

### Tools we used

| Tool | Used by | What for |
|---|---|---|
| Claude Code (Claude Opus 5.5) | Michael, Frankie | Writing, debugging and testing the field app, staff site and newsletter email; drafting technical documents |
| Claude (chat and shared project) | Michael, Frankie | Planning, team briefs, the sprint backlog draft, diagrams and written answers |
| OpenAI Codex | Ashlynne, Heidi | Donor website code and CSS, page copy, logo variants, brand guide, slides, speaker notes and Trello cards; admin portal code and debugging |
| OpenAI ChatGPT | Frankie | AWS, domain and email setup, SQL troubleshooting, Scrum artifacts |
| Claude Haiku 5.5 (Anthropic API) | The app itself | Inquiry triage and replies, newsletter drafts, the field Coach, conflict-merge suggestions |

### What AI helped build

- **Field app and staff site (Michael, Heidi).** Claude Code wrote most of the code and tests for the offline field app, sync and conflict handling, the review queue, CRM pages and newsletter builder. Heidi used Codex on the admin portal (dashboard, field-agent accounts, MFA enrollment with QR codes, content drafts and version history) and to track down bugs.
- **Donor website and brand (Ashlynne).** Ashlynne drew the wireframe and set the palette, type and button styles. Codex generated much of the site code, CSS and copy from those decisions, and helped produce the logo variants and brand guide.
- **Cloud, domain and email (Frankie).** ChatGPT walked through IAM, VPC, private RDS access, Secrets Manager and Beanstalk, and, with Frankie's authorization, configured Namecheap DNS, the HTTPS certificate and Amazon SES. Claude Code built the newsletter email feature and the AWS handoff document.
- **Database (Frankie, Michael).** AI helped combine and troubleshoot the SQL script, correct the ERD, update the normalization workbook and write database migrations.
- **Planning, documents and presentation (everyone).** AI drafted the backlog, Trello cards, plans, the runbook, handoff and admin guides, slides and speaker notes, which we then edited.

### What we did ourselves

- Wrote the requirements and acceptance criteria, and decided when each piece was good enough.
- Made the design decisions: offline-first sync, what the AI may see, optional MFA for field agents, the brand and site layout.
- Signed in to every account ourselves and approved each AWS, DNS and email change.
- Reviewed and merged every pull request, and ran the deployment, database migrations and secrets.
- Planned the presentation and chose what to demo.

## Each person's work

### Michael Bertoldo (field app, staff review pages, CRM, newsletter, AI features)

**Commit facts:** 71 commits (not counting merges), 1 to 3 December 2026. 66 of them have a "Co-Authored-By: Claude" line. Areas: the field app (`public/field`), the staff pages for field review, conflicts, inquiries and newsletters (`views/admin`, `routes/admin-field.js`, `routes/admin-inquiries.js`), `lib/`, tests, docs and screenshots.

**What AI tools were used for:** Claude Code wrote most of the code, tests and documentation in these commits from Michael's written specs: the offline field app and its sync, the review and conflict pages, the CRM pages, the newsletter builder, the AI feature prompts and their safety checks (the scrubber and the never-send list), database migrations, Playwright and accessibility tests, and the runbook and handoff docs. It also ran the tests, axe and Lighthouse, and took the screenshots.

**What Michael did himself:** wrote the requirements and acceptance criteria for each piece of work. He made the design decisions:
- offline-first sync;
- what the AI may and may not see, and US-only inference;
- optional MFA for field agents (approved by Heidi);
- keeping database checks out of the load balancer health check.

He also set the scope of every change, including which files belong to teammates, reviewed and merged each pull request, ran the AWS work (deploys, RDS migrations, secrets) and decided when a result was good enough.

### Ashlynne Hawkins (public site and branding)

**Commit facts:** 38 commits (not counting merges) as "Ashlynne Hawkins" and "ash-hawk", 1 to 3 December 2026. None has a "Co-Authored-By: Claude" line. Areas: the public site (`donor-site/pages`, `donor-site/public`: pages, photos, styles), the branding hub (`docs/INTEX-BRANDING/`), shared CSS (`public/css`) and the admin page styling (`views/admin`).

**What AI tools were used for:** OpenAI Codex generated much of the public site's code, CSS and page copy from Ashlynne's design decisions, and helped produce the logo variants, brand guide, slides, speaker notes and Trello cards. She did not use Claude or regular ChatGPT chat.

**What Ashlynne did herself:** drew the wireframe; set the palette, type and button styles; chose the photos and layout; and reviewed what Codex produced before committing it.

### Frankie Cappello (public site data, inquiry form, infrastructure)

**Commit facts:** 9 commits (not counting merges) as "Frankie Cappello" and his GitHub account `fmciv`, 1 to 3 December 2026. 6 of them have a "Co-Authored-By: Claude" line. Areas: the public inquiry form, its thank-you panel and browser titles (`donor-site/inquiry-form.js`, `donor-site/db`, `donor-site/pages`), newsletter email through SES (#73), and the README stack and handoff docs. Owner of `infra/`.

**What AI tools were used for:** in those 6 commits, Claude Code helped write the inquiry form changes, the SES newsletter email and the docs. Outside the repo, ChatGPT walked Frankie through IAM, VPC, private RDS access, Secrets Manager and Beanstalk, and, with his authorization, configured Namecheap DNS, the HTTPS certificate and Amazon SES. It also helped with SQL troubleshooting and Scrum artifacts. Claude (chat) helped with planning, the IS 404 handoff, the AI disclosure and the database script.

**What Frankie did himself:** the inquiry form's fields and conditional rules; signing in to and approving every AWS, DNS and email change; testing the live setup (HTTPS redirect, Beanstalk health, database queries, test emails); and 9 pull request merges. The commits in `infra/` and `docs/is404/` were made by Michael and by Claude Code, not by Frankie.

### Heidi Barlow (staff sign-in, roles, staff and audit pages, admin shell)

**Commit facts:** 7 commits (not counting merges), 1 to 3 December 2026. None has a "Co-Authored-By: Claude" line. Areas: the staff site's shell, sign-in and MFA, staff and audit pages (`views/admin`, `routes/admin.js`), sign-in and permission code (`lib/auth.js`, `middleware/`), six database migrations (`db/migrations/001` to `004`, `007`, `009`), `public/css` and setup scripts.

**What AI tools were used for:** OpenAI Codex helped write and debug the admin portal: the dashboard, field-agent accounts, MFA enrollment with QR codes, content drafts and version history. She did not use Claude.

**What Heidi did herself:** designed staff access: the admin, editor and viewer roles and what each may do (`middleware/permissions.js`), staff sign-in with MFA, CSRF protection, the audit log page and the admin shell; approved optional MFA for field agents; and reviewed what Codex produced before committing it.

### Commits made directly by Claude Code

Two commits on `main` have "Claude" as the author: `f711ee8` (IS 404 CloudFormation template and infrastructure docs) and `50dc5fd` (a fix to this document). Both went through a reviewed pull request like every other change.

### How the team checked AI-written code

- **Tests:** `npx vitest run` (unit and database tests against a separate test database) and Playwright browser tests. AI-written changes were merged only with the tests passing, and each pull request records the results.
- **Review:** every change went through a pull request that a person reviewed before merging. Each person kept to the files they own, and changes to a teammate's files were called out for that person.
- **Live checks:** we tested the live setup ourselves: the HTTPS redirect, Beanstalk health, database queries, and newsletter email through SES (SPF, DKIM and DMARC all pass in Gmail).
- **Accessibility and performance:** axe scans (WCAG 2.2 AA, results in [quality/axe.json](quality/axe.json)) and Lighthouse on the field app ([field-app-handoff.md](field-app-handoff.md#quality-checks)).

## AI features in the product

Two more AI features, the field **Coach** and **conflict-merge suggestions**, are covered in [field-app-handoff.md](field-app-handoff.md#ai-disclosure-the-coach). The three below all run on the **Anthropic API** through `lib/ai.js`, with US-only inference. Production uses **`claude-haiku-5-5`**, set by `ANTHROPIC_MODEL`. The `claude-opus-5-5` default in the code is only a fallback for when the variable isn't set. Every call is logged in `ai_call_log` with its tokens and cost.

| Feature | What's sent | When the API is down |
|---|---|---|
| **Inquiry triage** (type, pillars, likely value, spam, suggested owner) | The inquiry message after `lib/scrub.js` replaces the submitter's name, emails and phone numbers, plus the inquiry type, organization, role, region, the pillar list and staff ids with their roles. | 15-second limit. The inquiry saves normally and stays **untriaged**. Staff can press Run triage later, or set the fields by hand. |
| **Reply drafts** | The same scrubbed message and inquiry details, plus a short description of SRCA from the public site. Our code adds the greeting and staff sign-off afterwards. | The page says no draft was written, and staff write the reply in the same box. |
| **Newsletter drafts** | The period, pillar names, project and business names, and each figure as a placeholder with its label and value (computed by SQL). Stories go in only as placeholders with their project and pillar. | The draft is built from the **plain template** with the same figures and marked `ai_generated = false`. |

**Never sent to the AI:** beneficiaries' names or details, story text, photos, GPS locations, consent records, staff notes, or the submitter's contact details. One known limit: the scrubber removes names it knows (the submitter, consent records, businesses). A third person named in a free-text message would still reach the AI.

### Monthly cost

Prices: $0.10 per million input tokens and $0.50 per million output tokens (`AI_PRICE_INPUT_PER_MTOK`, `AI_PRICE_OUTPUT_PER_MTOK`). These reproduce the accuracy run exactly: 24,689 × $0.10/M + 5,647 × $0.50/M = $0.0053 for 34 calls.

| Feature | Cost per call | Monthly volume | Monthly cost |
|---|---|---|---|
| Triage | $0.0053 ÷ 34 = **$0.00016** (measured) | 50 inquiries + 10 reruns = 60 | 60 × $0.00016 = **$0.0094** |
| Reply draft | 600 in × $0.10/M + 250 out × $0.50/M = **$0.00019** | 50 drafts | 50 × $0.00019 = **$0.0093** |
| Newsletter draft | 1,000 in × $0.10/M + 2,000 out × $0.50/M = **$0.0011** | 2 issues + 2 redrafts = 4 | 4 × $0.0011 = **$0.0044** |
| **Total** | | | **about $0.02 a month** |

The token counts for replies and newsletters are estimates from [field-app-handoff.md](field-app-handoff.md). The triage figure is measured. Actual cost per call is in `ai_call_log.cost_usd`.

### Accuracy

Triage was tested on 34 labelled, invented inquiries with `claude-haiku-5-5` on 3 December 2026. All four scored fields were right for **30 of 34 (88%)**.

| Field | Right | Accuracy |
|---|---|---|
| Type | 33 of 34 | 97% |
| Pillars | 34 of 34 | 100% |
| Likely value | 31 of 34 | 91% |
| Spam | 34 of 34 | 100% |

Owner suggestions weren't scored. Every miss, and how to re-run the test, are in [ai-accuracy.md](ai-accuracy.md).

### Human approval

Staff review every AI output before anything leaves SRCA:

- **Triage** changes nothing until staff press Accept or Change on each field. Every change is logged in `ai_override`.
- **Reply drafts** are never sent automatically. They go out only when a staff member presses Send, or copies the draft and sends it themselves.
- **Newsletters** reach `/news` only after an Admin or Editor approves the issue. Email goes out only when `NEWSLETTER_SEND_ENABLED` is `true`; with it off, approved issues queue and nothing is sent.
