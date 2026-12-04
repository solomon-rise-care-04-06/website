# Field app handoff: threat model, AI disclosure, known issues, quality checks

Owner: Michael (backup: Ash). The design and the reasons behind it are in [field-app-plan.md](field-app-plan.md); day-to-day fixes are in the [runbook](runbook.md); the staff how-to is [admin-guide-field.md](admin-guide-field.md).

## Threat model (field app and staff pages available to field agents)

| Threat | What protects against it | What's left (be honest) |
|---|---|---|
| **Stolen or lost phone** | The app needs a 4-number PIN after 15 minutes idle; 5 wrong PINs sign the agent out on that phone. The PIN is stored only as a PBKDF2 hash (100,000 rounds), never sent anywhere. The sign-in token lasts **30 days**; the server stores only its SHA-256 hash. An admin can **revoke** the phone's session (or an Admin chooses **Disable** for the agent on `/admin/staff`); its next request gets 401 and the app says it was signed out. | Entries not yet synced stay on the phone **unencrypted** in IndexedDB. The PIN gates the screens; it doesn't encrypt the data. Revoking can't wipe the phone. Staff revoke from **Field phones** (`/admin/field-devices`), audited. |
| **Shared phone** (two agents, one phone) | Each agent has their own token and PIN. Switching user shows only that agent's data. An **unsaved entry form is never shown to another agent**: if a different agent unlocks, the half-typed form is dropped, and leaving a form with changes asks first ("Leave without saving?"). Background Sync sends only the last agent's queue. | Both agents' unsynced entries sit in the same browser storage until they sync. |
| **Field agent accounts** (#26) | An Admin creates them on `/admin/staff` with role Field agent and a temporary password. The agent may enrol an authenticator at `/admin/login` (recommended, see the next row), then signs in on `/field` with password (+ a fresh code if enrolled); a code can't be used twice (`mfa_last_used_step`), so the setup code can't be replayed. Field agents also get a restricted staff session for site content: they can read history, save drafts, and restore an older version as a draft, but cannot publish, review field entries, or administer staff. **Reset MFA** and **Disable** on `/admin/staff` work for them. | The temporary password isn't forced to change after first sign-in. **Reset MFA** doesn't sign out existing phones (use **Sign out this phone** as well). |
| **Field agents: authenticator optional** (decision, Dec 2026) | **Why:** for most agents the authenticator app would sit on the **same phone** as the field app, so a thief with the unlocked phone has both; the second factor adds little there, and enrolment by typing a 32-letter key on a phone was the main reason agents got stuck. The field role can only submit entries that staff then review and can prepare site-content drafts, but it can't approve field entries, publish public content, read other agents' data or administer staff. **Compensating controls:** the 4-number **PIN** (15 minutes idle, 5 wrong PINs sign out); the **30-day device session**, hashed on the server and revocable per phone (**Sign out this phone**) or all at once (**Disable**); **rate limits** (10 sign-ins per IP per 15 minutes) plus a per-account **lockout** after 10 sign-in attempts in 15 minutes that didn't succeed (also on `/admin/login`). Every attempt writes a `field_login_try` audit row before its password is checked, a failure also writes `field_login_fail`, the lockout writes one `field_lockout`, and a successful sign-in writes `field_login`, which starts the count again. The audit log is **append-only** (the app's database role can't change or delete its rows), so nothing is ever removed to reset the count; the **audit log** for every sign-in, skip (`mfa_skip`) and enrolment (`mfa_enroll`). **No downgrade:** once an agent enrols, the code is always required. **Admin, editor and viewer: unchanged, the code is always required and there's no skip.** | A field agent without an authenticator can be signed in as by anyone who learns their password (phishing, a shared note), until the account is disabled or the phone signed out; what they could do includes preparing public-content drafts. Staff can see who hasn't enrolled (**Not set up (optional)** on `/admin/staff`). |
| **Deliberate lockout of a field agent** (accepted risk) | The lockout counts attempts per account since its last successful sign-in, so it stops password guessing from any number of IPs; each attempt is recorded under a per-account lock before its password is checked, so a burst can't get more than 10 guesses through. | Someone who knows an agent's email can lock them out for 15 minutes by failing on purpose (and repeat it). **Accepted:** it expires on its own, and an admin can see it in the audit log (`field_login_fail` rows with the source IP, and `field_lockout`). |
| **Stolen token** | 30-day expiry, revocable, hashed on the server, sent only over HTTPS in an `Authorization` header (not a cookie, so no CSRF on the field API). Strict CSP (`script-src 'self'`, no inline scripts) makes it hard for injected script to read it. | A token copied off an unlocked phone works until it expires or is revoked. |
| **CSRF on staff pages** (`/admin/review`, `/admin/conflicts`) | Every POST needs **both** Heidi's CSRF token (hidden `_csrf` field, `requireCsrf`, compared in constant time) **and** an `Origin` (or `Referer`) on our own host (`lib/same-origin.js`). Session cookie is `SameSite=Lax`. These pages send `Referrer-Policy: same-origin` so real browsers send a usable `Origin`. Tests: forged, tokenless and wrong-token POSTs are refused (vitest and a real-browser test). | None known. |
| **Staff session misuse** | Heidi's login (password + authenticator code, rate-limited, replay-protected). Her `requireLogin` re-reads the user on every request, so disabling someone or changing their role takes effect on their next click. | |
| **Photo uploads to S3** | The bucket is **private** (block public access). The phone gets a **presigned POST** valid for 15 minutes, for one key, JPEG only, with `content-length-range` capping it at 1.5 MB; S3 enforces both. Photos are read back only through 1-hour presigned GET links, issued only for photos that may be shown. The server then **re-encodes** each upload with sharp, so a file that isn't a real image is rejected. | A presigned POST stolen within its 15 minutes can upload one JPEG to that one key. |
| **Location leak in photo metadata** | EXIF (including GPS) is stripped twice: on the phone (drawing through a canvas drops it) and on the server (sharp never keeps metadata). Tested with a real EXIF photo. | The entry itself keeps the GPS point on purpose; it's shown only to staff. |
| **Personal data sent to AI** | The Coach sends only what's in the AI table below. Before sending, `lib/scrub.js` replaces names from this agent's consent records, phone numbers and email addresses. The business name is never sent. Calls go from our server; the phone never talks to Anthropic. | The scrubber catches known names and number patterns, not every possible identifier typed in free text. |
| **Newsletter and `/news`** | Every newsletter POST needs Admin or Editor, Heidi's CSRF token and a same-origin `Origin`; each change writes `audit_log`. Only approved issues are public, through `v_public_newsletters`; database constraints refuse a public issue without approval, slug and approver. HTML is sanitized with an allowlist on save **and** on render (no scripts, no images except our own `{photo:}` placeholders, links https or relative only). Stories and photos are re-checked against consent every time a page is shown. | Staff can still write something unwise in the text; approval is the control. |
| **Replayed or duplicated sync** | Every entry, photo and consent has an ID made on the phone, plus a payload hash; re-sending is harmless (counted as duplicate). Stale edits become conflicts for staff instead of overwriting. | |

## AI disclosure: the Coach

| | |
|---|---|
| **Service** | Anthropic API (Claude, model `claude-haiku-5-5` in production, set by `ANTHROPIC_MODEL`; the code falls back to `claude-opus-5-5` only if it is unset), Anthropic PBC, United States |
| **Where inference runs** | **United States only**: every request sets `inference_geo: "us"`, which costs **1.1x** the standard price ($4.40 input / $22 output per million tokens instead of $4 / $20) |
| **What's sent** | The agent's question after scrubbing (names, phone numbers, emails replaced), the text of the 3 best-matching playbook cards, and optionally one business's monthly revenue, cost of goods and hours, **without the business name** |
| **Never sent** | Business names, people's names, phone numbers, photos, GPS locations, consent records, anything about the people served |
| **Monthly cost estimate** | About $0.01-$0.03 per question; about **$1-$3 a month** at 100 questions. Actual cost per call is logged in `ai_call_log.cost_usd`. |
| **When the API is down** | Nothing breaks. The phone already shows the matching playbook cards (offline). The question stays queued and is retried on the agent's next sync; the answer arrives with a later sync. Setting `AI_DRIVER=fake` turns the AI off entirely. |
| **Who gets the answers** | Only the field agent who asked, who is SRCA staff. Answers never go to the businesses or the public directly: the agent decides what, if anything, to pass on, in their own words. |
| **Pijin** | Answers come in the question's language. Pijin card texts are drafts until SRCA staff approve them. |

## AI disclosure: the newsletter draft

| | |
|---|---|
| **Service** | Same as the Coach: Anthropic API, model `claude-haiku-5-5` (`ANTHROPIC_MODEL`), `inference_geo: "us"` (United States only), through `lib/ai.js`. Each call is logged in `ai_call_log` with `feature = 'newsletter_draft'`. |
| **When it runs** | Only when an Admin or Editor chooses **New draft** on `/admin/newsletters`. One call per draft. |
| **What's sent** | The period; SRCA's pillar names; the names of the projects and businesses with approved entries in the period (which are marked to highlight); each figure as a placeholder (`{fig:3}`) with its label and value, all computed by SQL; each story as a placeholder (`{story:<id>}`) with only its project and pillar. The text also goes through `lib/scrub.js` (names from the period's consent records, phone numbers, emails). `buildNewsletterPrompt()` is a pure function and a test checks exactly what it produces. |
| **Never sent** | Story titles or bodies, people's names, photos or photo ids, GPS locations, consent records, notes, agents' names, anything about the people served. |
| **What comes back, and the checks** | Prose only. Numbers can't come from the AI: a reply containing any digit outside a figure placeholder is thrown away and the template is used. The HTML is sanitized (allowlist), unknown placeholders are dropped, and every figure, story and photo is filled by our code. Nothing reaches the public until an Admin or Editor approves it. |
| **Monthly cost estimate** | About 1,000 tokens in and up to 2,000 out per draft: about **$0.05 a draft**, so **well under $1 a month** at a few drafts. Actual cost per call is in `ai_call_log.cost_usd`. |
| **When the API is down or slow** | Nothing breaks. After 15 seconds (or any failure, refusal or unusable reply) the draft is built from the plain template with the same figures and `ai_generated = false`; the page says so. `AI_DRIVER=fake` turns the AI off entirely. |

## AI disclosure: conflict merge suggestion (`conflict_merge`)

| | |
|---|---|
| **Service** | Same as the Coach: Anthropic API through `lib/ai.js` (`AI_DRIVER`, `ANTHROPIC_MODEL` = `claude-haiku-5-5` in production), US-only inference (`inference_geo: "us"`, 1.1x price) |
| **When it runs** | Only when an admin or editor presses **Suggest a merge** on an open conflict in `/admin/conflicts`. One call per press. Viewers can't; the server refuses them (403), and every POST needs Heidi's CSRF token and a same-origin request. |
| **What's sent** | The entry type; "Agent A" / "Agent B" (never names); when each copy was recorded and synced; which copy is on the server; the app's own hints (which is newer, a reviewer edit, how far apart the locations are, empty versus filled); and for each **differing** field only, its label and the two values. Notes, story titles and roadblocks go through `lib/scrub.js` first (the two agents' names, names from their consent records, business names, phone numbers, emails). `buildConflictPrompt()` in `lib/conflicts.js` is a pure function; `test/conflicts-ai.test.js` checks its exact output. |
| **Never sent** | Story text (only "story text differs, A is N words, B is M words"), GPS coordinates, photos or photo IDs, consent records, people's names, place and business names |
| **What comes back** | JSON: a 2-3 sentence summary and a pick (A or B) per differing field, or a report to keep for a business-month pair. It's validated; picks for fields that don't differ are ignored, and a reply that isn't valid JSON is treated as no suggestion. |
| **Stored?** | No. The suggestion is shown on that one page and never saved. Nothing is resolved until staff press **Resolve**. Each call writes one `ai_call_log` row (tokens, cost, status), like the Coach. |
| **Cost estimate** | About $0.01-$0.03 per suggestion (under 1,000 input tokens). At 20 suggestions a month, under $1. |
| **When the API is down** | 10-second limit. If the API is down, slow, refuses, or replies with something unusable, the page says "No suggestion available. Choose manually." and still shows the hints; resolving works as usual. `AI_DRIVER=fake` gives a fixed suggestion with no API call. |

## AI disclosure: inquiry triage (`triage`)

| | |
|---|---|
| **Service** | Same as the Coach: Anthropic API through `lib/ai.js` (`AI_DRIVER`, `ANTHROPIC_MODEL` = `claude-haiku-5-5` in production), US-only inference (`inference_geo: "us"`, 1.1x price). Each call is one `ai_call_log` row with `feature = 'triage'`, tokens and cost; `ai_triage.call_id` points to it. |
| **When it runs** | Once for every new inquiry, **after** the contact form's response has been sent (it never slows or breaks the form), and again when an Admin or Editor presses **Run triage** on the inquiry's page. Viewers can't (403); every POST needs Heidi's CSRF token and a same-origin request. |
| **What's sent** | The message after `lib/scrub.js` (the submitter's own first and last name, email addresses and phone numbers replaced with `[name]`, `[email]`, `[phone]`); the inquiry type chosen on the form; the organization name, the person's role, and their region (state and country). Also the three pillars, and each active staff member as `Staff <id>: role <role>; pillar focus: <pillars>`. `buildTriagePrompt()` in `lib/crm-ai.js` is a pure function; `test/crm-ai.test.js` checks its output. |
| **Never sent** | The submitter's name, email address or phone number; staff names or emails; giving range, consent, newsletter or any other contact details; notes; anything about the people SRCA serves. |
| **What comes back** | JSON: type, pillars, likely value (low, medium, high), spam yes or no, a suggested owner (one of the staff ids, or none), confidence and a one-line reason. Anything that isn't valid JSON with allowed values is treated as no answer. Nothing changes on the inquiry until staff press **Accept** or **Change** for a field; each change is an `ai_override` row (field, AI value, staff value, who, when). |
| **Accuracy** | `docs/ai-accuracy.md`, from `node scripts/triage-accuracy.js --real` over 34 labelled test inquiries (`test/fixtures/inquiries-30.json`). The list page shows the live override rate (how often staff change a suggestion, last 90 days). |
| **Monthly cost estimate** | About 700 tokens in and 150 out per inquiry. On `claude-haiku-5-5` that is about **$0.00016 an inquiry** (measured in [ai-accuracy.md](ai-accuracy.md)): about **$0.01 a month** at 50 inquiries, plus a little for reruns. Actual cost per call is in `ai_call_log.cost_usd`. |
| **When the API is down or slow** | 15-second limit. If the API is down, slow, refuses, or replies with something unusable, the inquiry is saved as normal and stays **untriaged**; its page says "Untriaged: the AI was unavailable", and **Run triage** tries again. A rerun that fails keeps the earlier suggestions. `AI_DRIVER=fake` turns the AI off (a keyword-rule stand-in). |

## AI disclosure: inquiry reply draft (`draft_reply`)

| | |
|---|---|
| **Service** | Same as triage: Anthropic API through `lib/ai.js`, US-only inference, one `ai_call_log` row per call (`feature = 'draft_reply'`). |
| **When it runs** | Only when an Admin or Editor presses **Draft a reply** on an inquiry. One call per press. |
| **What's sent** | The same as triage, without the staff list: the scrubbed message, inquiry type, organization, role and region, plus a short description of SRCA taken from the public site (its three pillars, who it serves, its values). The instructions forbid inventing facts, figures, amounts, dates, names or promises, and tell it to say "the team will follow up" instead. `buildReplyPrompt()` is a pure function; a test checks it. |
| **Never sent** | The submitter's name, email or phone; staff names; notes; anything about the people SRCA serves. The "Hello <first name>," line and the sign-off with the staff member's name are added by our code after the AI answers. |
| **What comes back, and the checks** | Plain text, put into the reply box as a draft (`email_log`, template `reply`, `ai_drafted = true`, status `draft`). **Nothing is ever sent automatically**: it goes out only when staff press **Send** (through the same SES sender as the inquiry receipt), or staff use **Copy** and send it themselves. Numbers in the draft that aren't in the person's message are listed in a warning to check. Sending sets the inquiry's first response time. |
| **Monthly cost estimate** | About 600 tokens in and 250 out per draft: about **$0.01 a draft**, well **under $1 a month** at 50 drafts. |
| **When the API is down or slow** | 15-second limit. The page says "The AI is unavailable right now, so no draft was written"; staff can write the reply themselves in the same box and send it. |

## Known issues

- **Real-phone test pending.** Everything is tested in Chrome's phone emulation (360x740, touch, offline, slow network). It hasn't yet been run on a real low-end Android phone in the Solomon Islands.
- **Background Sync untested on a real phone.** The app registers it, but no automated test can fire it, and it hasn't been checked on Android, where Chrome runs it only when allowed to run in the background. Until it is, assume agents need to open the app to sync.
- **Sync can take up to 15 seconds longer** when the agent has Coach questions waiting, because they're answered inside the sync (capped at 15 s; the rest wait for the next sync).
- **7-digit amounts typed without commas are scrubbed as phone numbers** (e.g. "1500000" in a question), also when a full stop or comma follows ("1500000."). With commas ("1,500,000") or decimals ("1500000.50") they're kept. The AI still gets the business's real numbers from the database, so only the question text loses it. (Since the punctuation fix, a phone number at the end of a sentence, "Call 749 1234.", is removed too; before, it got through.)
- **Pijin cards are drafts** until an SRCA staff member checks each one and the DRAFT marker is removed (runbook).
- **Cards v2: Pijin is all draft again.** The 30 cards' Pijin texts (rewritten for the numbered layout) and the five "Find the right card" questions are drafts until SRCA staff check them. Cards staff had already approved or edited keep their old text (and show as plain text, not numbered steps) until someone updates them by hand.
- **Cards v2: no local examples yet.** Every card's "Local example" is a placeholder the phone hides. They need real stories from SRCA visits.
- **Cards v2: an old app shows the new text with its labels.** A phone still on service worker v16 shows "You'll see: …", "Say: …" as plain lines until it takes the update ("Update ready"). Deploy the app before running `playbook_cards_v2.sql` (runbook).
- **"Record the commitment" doesn't remember which card was used**, other than in the note's words ("Card PB-REC-01. Commitment: …"). See "Next phase".
- **Admins can't yet see Coach questions or ratings.** They're in the database (`coach_question`, `helpful`), with no staff page yet.
- **Playbook card text can't be edited in the app.** Staff can approve a card's Pijin text (`/admin/playbook`), but corrections are still SQL (runbook). Signing out a phone, withdrawing consent and removing a photo now have buttons (Phase 6b).
- **First load on DevTools "Slow 3G" shows the sign-in screen at about 9 s**, over the 5 s target (see below). On Lighthouse's standard mobile profile it's 1.8 s. After the first visit the app opens from the phone's cache. Re-measured with cards v2 (same profile, 3 runs): main content at **9.1 s** median (9.1, 9.1, 9.0), performance 60, against 9.0 s and 61 in Phase 6. That's the same within run-to-run noise: the card screens load only when Coach is opened, so the first screen didn't change.
- **Sync data with cards v2** (measured on the test database, brotli as Chrome negotiates it, headers included):
  - **First sync after `playbook_cards_v2.sql` runs: 16.7 KB** as sent (15.8 KB body, 58.5 KB uncompressed), carrying all 30 cards in English and Pijin. Each phone downloads this once.
  - **A normal sync with no card changes: 1.1 KB** as sent (a 191-byte body plus headers; too small to compress). A sync with nothing to send is that one request.
  - For comparison, signing in on a new phone is 17.1 KB with v2 cards, against 8.2 KB with the v1 cards.
- **Unsynced data on a lost phone isn't encrypted** (threat model above).
- **The merge suggestion is lost on refresh.** It isn't stored, so reloading the page after **Suggest a merge** asks the browser to send the form again (another AI call). **Use suggestion** keeps the choices in the page address instead.
- **The scrubber in the merge suggestion only knows names it has been told about** (the two agents, their consent records, businesses). A name of someone else typed into a note would still be sent. Same limit as the Coach (threat model above).
- **Old conflicts with partial snapshots** show "Not recorded in this copy" for the fields they lack. The seed's two conflicts are now full snapshots.
- **Newsletter email sending isn't enabled yet.** Issues go on the public `/news` page only. Sending by email needs SES production access (SES starts in a sandbox that can only send to verified addresses); there's no "Send email" control until then, and `newsletter.recipient_count` / `sent_at` stay empty.
- **A hidden newsletter issue can't be shown again from the admin page** (runbook, "Newsletter issues", has the SQL), and an approved issue can't be edited: hide it and make a new one for a different period.
- **Triage only knows names it has been told about.** The scrubber removes the submitter's own name, emails and phone numbers. If they name someone else in the message (a child, a colleague), that name still reaches the AI. Same limit as the Coach.
- **Likely value is the AI's weakest field** (see `docs/ai-accuracy.md`). It has no column of its own: staff decisions on it are kept with the triage, not on the inquiry.
- **Contacts aren't told when staff use Copy.** A reply sent from someone's own email after **Copy** isn't logged; choose **Mark responded** afterwards.
- **Owner emails link to `ADMIN_BASE_URL`**, or to the address the page was opened on if it isn't set. Set it in production so links always point at the public domain.
- **Pillar focus is set on `/admin/inquiries`** (admins), not on Heidi's staff page, which we don't own.

## Next phase: coaching log

Cards v2 deliberately adds no data: "Record the commitment" only pre-fills a visit note the agent can edit. The next step is a real coaching log, so SRCA can see whether coaching works:

- **Commitment as data.** A visit can record the card code, the commitment and the "next visit, check" as their own fields (a `coaching_commitment` row linked to the entry and the card), not only words in the note.
- **Follow-up results.** On the next visit to the same business, the phone shows the open commitment first (card PB-VIS-04) and the agent records the result: done, partly, not done, with a short note. That closes the commitment.
- **Adoption rate per card.** A staff page per card: times used, commitments made, share followed up, and share done at follow-up, by topic and by agent. That shows which cards work, which need rewriting, and which agents need support.

It needs a schema change (new table, migration on RDS), sync support for the new rows, and a staff page. The existing notes ("Card <code>. Commitment: …") can be read back into the new table once it exists.

## Quality checks

### Lighthouse on `/field/` (first visit, mobile)

Lighthouse 12.8, headless Chromium, run against the app on the test database. Reports: `docs/quality/lighthouse-field-*.json`.

| Profile | Performance | Accessibility | Best practices | Main content shown (LCP) | First paint | Page weight |
|---|---|---|---|---|---|---|
| DevTools **Slow 3G** (2 s latency, 400 kbps, 4x CPU slowdown), as in plan §6 | 61 | 100 | 100 | **9.0 s** | 4.6 s | 101 KiB |
| Lighthouse default mobile (simulated Slow 4G, 4x CPU) | 99 | 100 | 100 | 1.8 s | 1.7 s | 103 KiB |
| **Repeat visit**, DevTools Slow 3G, service worker installed (Phase 6b) | 100 | 100 | 100 | **0.2 s** | 0.2 s | 0 KiB over the network |
| DevTools **Slow 3G**, as above, with **cards v2** (PR #42; median of 3 runs: 9.1, 9.1, 9.0 s) | 60 | 100 | 100 | **9.1 s** | 4.7 s (median) | 103 KiB |

Slow 3G, step by step (Phase 6): 15.0 s and 238 KiB at the start; gzip for `/field` and `/css` plus `modulepreload` brought it to 11.1 s and 129 KiB; loading the entry form and Coach code only when opened, and not preloading the font, brought it to 9.0 s and 101 KiB. The rest is round trips: on this profile every request waits 2 s, so even the HTML plus one parallel round of code takes about 4-5 s before anything is drawn. Getting under 5 s would mean putting the first screen in the HTML itself, which would flash the wrong screen at agents who are already signed in; not done.

**Repeat visit:** the first visit above installs the service worker; the second Lighthouse run uses the same browser profile with storage kept (`--disable-storage-reset`). To be sure it was the worker and not the browser's HTTP cache (static files have a 1-day cache), the profile's HTTP cache was deleted before that run, keeping only the worker's storage: all 20 requests were answered without touching the network, and the main content showed at 0.2 s. Report: `docs/quality/lighthouse-field-slow3g-repeat.json`. So an agent waits about 9 s on Slow 3G once, the first time; every later open is instant, with or without signal.

**First load under 1 MB:** yes, 251 KB (56 requests; 238 KB before cards v2 added `card-format.js` and `diagnose.js`) measured by `test/e2e/screenshots.spec.js`, which also counts everything the service worker downloads for offline use.

### axe (WCAG 2.0/2.1/2.2 A and AA)

`test/e2e/a11y.spec.js` scans 15 pages: the field app's sign in, home, new entry, Coach, sync status and PIN screens at 360x740, and, at desktop size, `/admin/review` (list, an entry, an entry with people and consent), `/admin/conflicts` (list and a conflict), and the Phase 6b pages: the Withdraw consent and Remove photo confirmation pages, `/admin/field-devices` and `/admin/playbook`. The latest report is `docs/quality/axe.json` (a run writes `test-results/axe.json` unless `A11Y_OUT` says otherwise).

- Field screens: **0 violations** on all 6.
- Admin pages: 1 serious violation on the first 4 (Phase 6), in our shared header: the logo link's accessible name ("Solomon Rise and Care staff dashboard") didn't contain its visible text ("Solomon Rise & Care Staff workspace") (WCAG 2.5.3, Label in Name). Fixed in `views/admin/field/head.ejs` (since removed: every admin page now uses Heidi's shell); now **0** on all 9 admin pages.
- Contact inquiries (crm-core): the list (all, filtered, empty), a record as an editor and as a viewer, and the list and record at 390 px; since crm-ai also a record with AI triage and a reply draft: **0**. A full run now scans 32 pages, all at 0.
- Optional MFA for field agents (field-mfa-optional): the field **Me** tab with the authenticator note, and, at phone width, `/admin/login`, **Set up an authenticator (recommended)** and **You’re set up** after **Skip for now**: **0**. A full run now scans 36 pages.
- Coach cards v2: Coach home with no signal (English and Pijin), a "Find the right card" question and its no-match screen, a v2 card, an old free-text card, and the visit form pre-filled by **Record the commitment**, at 360x740: **0**. A full run now scans 43 pages.
- Teammates' files: nothing found.
