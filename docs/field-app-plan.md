# SRCA Field App: Master Plan

Owner: Michael · Written Tue Dec 1 2026 · Everything due Thu Dec 3, 11:59 PM

Put this file in the repo at `docs/field-app-plan.md`. Put the SQL file at `db/field_app_schema_additions.sql`. Decisions are numbered (#1–#17) to match `claude/Field app decisions` in the project.

---

## 1. What we're building

The field app is an installable web app at `/field`. Field agents use it to record results where the work happens, with no signal, on a 2 GB Android Go phone (e.g. the Tecno Pop 5). Entries sync when the phone has signal again. They wait in an admin review queue, and only approved entries feed the public site.

```
Phone (offline)                     Server (Express on Beanstalk)          Public site
───────────────                     ─────────────────────────────          ───────────
form → IndexedDB queue  ──sync──▶   /field/api/sync  → field_entry         v_public_results
photos (compressed)     ──upload─▶  S3 (private)     → photo               v_map_points
coach question (queued) ──sync──▶   ai_job → Bedrock → coach_question      v_public_photos
                                          │
                                    /admin/review  → approve → ai_job (summary, supporter email)
                                    /admin/conflicts → admin picks a version
```

### Rubric → where it's met

| Brief requirement | How | Proven by |
|---|---|---|
| Installable PWA | manifest + service worker (already in the skeleton) | Install prompt on a phone |
| Record visits, people served, business metrics, photos with consent, GPS, note | 4 entry types, one form (§4) | Demo |
| Saves offline, auto-syncs | IndexedDB queue + sync engine (§3) | Acceptance test |
| Photos upload in the background and resume | Each photo is its own idempotent upload; the queue resumes at the next unsent one (§3.4) | Kill the network mid-upload in the demo |
| Conflicts: nothing lost silently, staff choose | Version numbers + `sync_conflict` + side-by-side screen (§3.3, §5) | Unit test + demo |
| Review before publishing | `review_status` + public views read only approved rows | Unit test |
| Results from data, with as-of dates | `v_public_results` | Demo: approve → number changes |
| 10 entries with photos in airplane mode, nothing lost or duplicated | UUIDs made on the phone + `sync_log` | Playwright test + real phone (§8) |
| Under 1 MB first load, readable in 5 s on slow 3G | Budgets in §6 | Lighthouse report |
| WCAG 2.2 AA | §6 checklist | Lighthouse + keyboard/TalkBack check |

---

## 2. Tech choices (and why, for the handoff)

- **Plain JavaScript, no framework, no build step (#17).** The field UI is a set of static files: `index.html`, CSS and ES modules. For Python people, it's like serving a static single-page app from Flask instead of rendering Jinja templates. Pages that work offline **can't be server-rendered**: the service worker has to cache them ahead of time. So `/field` uses static files, while `/` and `/admin` keep EJS.
- **`idb`** (about 1 KB) wraps IndexedDB, the phone's built-in database. Copy its ESM build into `public/field/vendor/idb.js` so no bundler is needed.
- **Hash routing** (`#/home`, `#/new`, `#/entry/:id`, `#/coach`, `#/me`). There's one HTML file, so the cache stays simple.
- **System fonts in the field app.** Downloading a web font costs data. The public site can use the brand fonts.
- **Brand colors as CSS variables** (`--forest`, `--sage`, `--sky`, `--gold`, …) taken from the mockup, so Ash and Priya can swap the final palette in one file.
- **Server additions:** `@aws-sdk/client-s3`, `@aws-sdk/s3-presigned-post`, `@aws-sdk/client-bedrock-runtime`, `sharp` (already planned for thumbnails), and `zod` to check incoming sync payloads.
- **Swappable drivers** so the whole thing runs on a laptop with no AWS:
  - `STORAGE_DRIVER=local|s3`: local writes photos to `./uploads/`
  - `AI_DRIVER=fake|bedrock`: fake returns fixed, predictable text, for tests and for when Bedrock is down

### Proposed file layout (adapt to the existing skeleton; extend it, don't replace it)

```
routes/
  field.js            serves the shell (exists)
  field-api.js        /field/api/*: login, bootstrap, sync, photos, coach
  admin-field.js      /admin/review, /admin/conflicts, /admin/field-staff, /admin/playbook, /admin/supporter-drafts
lib/
  field-auth.js       field_session tokens, requireFieldUser middleware
  sync.js             server-side merge rules (§3.3); pure functions + one transaction per entry
  storage.js          local | s3 driver; presigned upload, confirm, thumbnail
  ai.js               fake | bedrock driver; every call logged to ai_call_log
  jobs.js             ai_job queue: enqueue, claim (SKIP LOCKED), run, retry
  scrub.js            removes names, phone numbers, emails before AI
  results.js          small helpers over the v_public_* views for the public-site pages
public/field/
  index.html  styles.css  manifest.webmanifest  sw.js  icons/
  js/ app.js router.js db.js sync-engine.js photo.js gps.js consent.js
      forms.js coach.js pin.js i18n.js ui.js
  vendor/idb.js
  i18n/en.json  i18n/pis.json   (UI stays English #4; pis.json only for playbook labels)
tests/
  sync.test.js  photos.test.js  views.test.js  jobs.test.js  scrub.test.js  field-auth.test.js
  e2e/acceptance.spec.js   (Playwright)
  fixtures/photo-4mb.jpg  fixtures/photo-portrait-exif.jpg
```

---

## 3. Offline storage and sync

### 3.1 What lives on the phone (IndexedDB, database `srca-field`)

| Store | Key | Holds |
|---|---|---|
| `meta` | key | `device_id` (random UUID made at install), settings (Wi-Fi-only photos, playbook language), `last_bootstrap_at` |
| `users` | user_id | name, role, `token` (field_session bearer token), `pin_hash` + `pin_salt`, failed PIN count |
| `ref` | kind | projects, businesses (with lat/lng and pillar), playbook cards with both languages |
| `entries` | entry_id | `user_id`, payload, `base_version`, `sync_state` (`local`, `sent`, `conflict`, `locked`), `server_status` (pending, approved, rejected + note) |
| `consents` | consent_id | person, method, minor/guardian, allow flags, `user_id`, `synced` |
| `photos` | photo_id | `entry_id`, compressed `blob`, `thumb` blob, width/height/sha256, `upload_state` (`waiting`, `uploading`, `done`, `failed`), attempts |
| `questions` | question_id | coach question, `answer`, `seen` |

- **Shared phones (#1):** every row carries `user_id`. The app only shows and syncs the signed-in agent's rows. Switching users keeps the other agent's queue intact, and it syncs next time they sign in.
- **Storage:** on first run, call `navigator.storage.persist()`. Once a photo is confirmed uploaded, delete its full-size blob and keep the small thumbnail. The Me screen shows storage used.

### 3.2 Sign-in, PIN and tokens (#2)

1. **First sign-in (needs signal):** `POST /field/api/login` with email, password and 6-digit authenticator code. This reuses the same password + TOTP check as /admin, so agree with Heidi which file `verifyPasswordAndTotp()` lives in (`lib/auth.js`). The `role` must be `field` (or admin/editor, for testing). The server creates a `field_session` row: a random 32-byte token, its SHA-256 stored as `token_hash`, expiring in 30 days. It returns the raw token once.
2. **The phone stores the token in IndexedDB** and sends `Authorization: Bearer <token>` on every API call. We use a header instead of a cookie because a shared phone needs one token per agent (#1). The risk is that page scripts can read the token, so the field app gets a strict Content-Security-Policy: no third-party scripts and no inline scripts.
3. **Set a 4-digit PIN.** It's stored as a PBKDF2 hash (WebCrypto, 100,000 iterations, random salt) and **never sent to the server**. The app locks after 15 minutes idle. After 5 wrong PINs it signs out locally, but keeps that agent's unsynced queue so it can sync after they sign in again.
4. **Revoking a lost phone:** an admin sets `revoked_at`. The next API call returns 401, and the app shows "This phone was signed out by an admin." Be honest in the threat model: data that hasn't synced yet stays on a lost phone, unencrypted, until the app is opened again. The PIN gates the UI. It doesn't encrypt anything.

### 3.3 Sync protocol

**Triggers:** the `online` event, the app opening, a Background Sync `sync` event in the service worker (supported by Chrome on Android), every 60 s while the app is open and the queue isn't empty, and the "Sync now" button. A Web Lock (`navigator.locks.request('srca-sync')`) makes sure only one sync runs at a time, whether the page or the service worker started it.

**Order of a sync run:**
1. `GET /field/api/bootstrap?since=<ts>` downloads changed projects, businesses and playbook cards, plus **status changes to this agent's own entries** (approved, rejected with note, conflict resolved, new server version) and answered coach questions.
2. `POST /field/api/sync` sends a batch of at most 25 entries, plus the consents they reference and any queued coach questions.
3. Photo uploads for entries the server accepted (§3.4).

**Payload (validated with zod):**
```json
{
  "device_id": "uuid",
  "consents":  [{ "consent_id": "uuid", "person_name": "...", "method": "verbal", "is_minor": false, "guardian_name": null,
                  "allow_website": true, "allow_newsletter": false, "given_at": "ISO" }],
  "entries":   [{ "entry_id": "uuid", "base_version": 0, "entry_type": "business_metrics", "project_id": 3, "business_id": 7,
                  "entry_date": "2026-11-28", "people_served": null, "latitude": -9.43, "longitude": 159.95,
                  "gps_accuracy_m": 12, "location_source": "gps", "note": "...", "recorded_at": "ISO",
                  "metrics": { "reporting_month": "2026-11-01", "employee_count": 6, "hours_worked": 240,
                               "revenue_sbd": 5200, "cogs_sbd": 2100, "wages_sbd": 1500, "other_costs_sbd": 300, "roadblocks": "..." },
                  "story": null,
                  "photos": [{ "photo_id": "uuid", "has_people": true, "alt_text": "...", "consent_ids": ["uuid"],
                               "width_px": 1600, "height_px": 1200, "file_bytes": 312000, "sha256": "..." }] }],
  "questions": [{ "question_id": "uuid", "question_text": "...", "lang": "en", "business_id": 7, "asked_at": "ISO" }]
}
```
`base_version` is 0 for a brand-new entry. For an edit it's the server version the phone last saw. Each entry also carries `payload_sha256`: SHA-256 of the entry's content as JSON with sorted keys, leaving out `base_version`. The server recomputes it the same way and stores it.

**Server rules (`lib/sync.js`), one transaction per entry. Every outcome is returned per entry:**

| Situation | Server does | Returns |
|---|---|---|
| `entry_id` not in DB | Insert entry, metrics/story, photo rows (`upload_status='pending'`), photo_consent links. `version=1`, `review_status='pending'` | `accepted` + version |
| Exists, same author, `payload_sha256` matches (a retry after a lost response; check this **before** the version rules) | Nothing | `duplicate` (counts in `sync_log.entries_duplicate`) |
| Exists, `review_status='approved'` | Nothing; approved entries are locked (#10) | `locked` + server copy |
| Exists, `version == base_version`, pending or rejected | Update, `version+1`, `review_status='pending'` (a resubmit after rejection) | `updated` + version |
| Exists, `version > base_version` (a reviewer edited it meanwhile) | Store incoming as `sync_conflict` type `same_entry` (both full JSON copies); **don't overwrite** | `conflict` |
| New or updated `business_metrics` and another non-rejected entry has the same `business_id` + `reporting_month` | Save this entry normally, then add `sync_conflict` type `same_business_month` pointing at the other entry | `accepted` + `conflict` flag |
| Another user's entry | Reject | `forbidden` |

- Consents are inserted with `ON CONFLICT (consent_id) DO NOTHING`. The field app never edits a consent; only an admin can withdraw one.
- Coach questions: insert with `ON CONFLICT DO NOTHING` and enqueue a `coach_answer` job.
- Every call writes one `sync_log` row with all of its counts.
- After any insert or update, run the cheap SQL alert rules for that entry (`entry_gps_far`, `revenue_spike`, `duplicate_photo`, `photo_missing_consent`). **No AI at sync time (#13).**

### 3.4 Photos

**On the phone (`photo.js`), one photo at a time, because RAM is 2 GB:**
1. `<input type="file" accept="image/*" capture="environment">` opens the camera directly. Also allow choosing from the gallery.
2. `createImageBitmap(file, { imageOrientation: 'from-image' })` → draw on a canvas with the long edge at **1600 px** → `toBlob('image/jpeg', 0.75)`. If the result is over 500 KB, re-encode at 0.6. Re-encoding through a canvas **drops all EXIF data**, including GPS (correction #4 from planning).
3. Make a 320 px thumbnail the same way, for the on-phone list.
4. Compute SHA-256 with `crypto.subtle.digest`. Call `bitmap.close()` and release object URLs right away.
5. At most 5 photos per entry. Target size is about 250–400 KB each, since the brief wants good-quality photos.

**Upload (`sync-engine.js`):**
1. `POST /field/api/photos/:photo_id/upload-url` → the server checks the photo belongs to this agent's entry, then returns an **S3 presigned POST** for key `photos/original/<photo_id>.jpg` with `content-length-range` up to 1.5 MB and `Content-Type: image/jpeg`. The local driver returns a URL on our own server instead.
2. The browser uploads straight to S3.
3. `POST /field/api/photos/:photo_id/confirm` → the server checks the object exists (HeadObject), re-encodes it through `sharp` (strips anything left over and rejects non-images), writes `photos/thumb/<id>.jpg` and `photos/web/<id>.jpg` (1024 px), and sets `upload_status='uploaded'`. Confirming twice is harmless.
4. **Resume after an interruption:** a photo stuck in `uploading` falls back to `waiting` and retries with backoff (10 s, 30 s, 2 min, 10 min, then every 30 min). The same key gets overwritten, so a retry never duplicates. (S3 multipart parts must be at least 5 MB, so splitting a photo of this size into chunks doesn't help. Write this sentence in the README.)
5. **Wi-Fi-only setting (#11, off by default):** when it's on, photos only upload when `navigator.connection.type === 'wifi'`. If the type is unknown, treat it as mobile data and wait. Entry text always syncs on any connection. The home banner says "4 photos waiting for Wi-Fi."
6. **Public display:** the bucket stays private. `GET /media/:photo_id/:size` checks `v_public_photos`, then redirects to a presigned GET that lasts 1 hour. When consent is withdrawn, the photo disappears at once.
7. S3 needs a CORS rule allowing POST from our domain (Frankie, §10).

---

## 4. Screens (360 px wide first; bottom tab bar: Home · New · Coach · Me)

Everything follows the walkthrough mockup and its colors. All tap targets are at least 48 px. The sync state shows as text plus an icon, never color alone.

1. **Sign in** (online only): email, password, 6-digit code → **Set PIN**. Has a link to the privacy policy; the policy page is cached so it opens offline.
2. **Unlock**: PIN pad with the agent's name, plus a "Not you? Switch user" link.
3. **Home**
   - Sync banner (in an `aria-live` region): "All synced ✓", "3 entries and 7 photos waiting · No signal," "4 photos waiting for Wi-Fi," or "1 entry needs your attention." The "Sync now" button sits next to it.
   - A big **New entry** button.
   - **Recent entries** list, each with a status pill: *On this phone* · *Sent* · *Approved, now on the map* · *Needs fixing* (shows the reviewer's note) · *Reviewer is checking a conflict*.
   - A Coach badge when an answer has arrived (#14).
4. **New entry** (one scrolling form; the type buttons at the top change the fields #5):
   - **Place:** a searchable list of projects and businesses from `ref`. The pillar shows as read-only text, filled in automatically from the place.
   - **Date:** today by default.
   - **Location chip:** GPS starts when the form opens, using `enableHighAccuracy: true`, a 30 s timeout and up to 5 minutes' cached position. It shows "Location ✓ ±12 m," and after 30 s falls back to "Using project location (approximate)" (#8). A Retry button is next to it.
   - **Fields by type:**
     - *Visit:* people present (optional), what happened (note)
     - *People served:* total (required) (#6)
     - *Business metrics:* reporting month, employees, hours, revenue, COGS, wages, other costs (all in SBD), and roadblocks, labelled "internal only, never public"
     - *Story:* title, story text, language (en/pis)
   - **Photos (0–5).** After each one: "Are there people in this photo?" Answering **No** sets `has_people=false`. Answering **Yes** opens "Who is in it?", where the agent picks people from the consents already given this visit or adds a person (#7):
     - name
     - method: verbal / signed paper / thumbprint
     - "Under 18?" → guardian name, required
     - "OK to show on website?" and "OK to use in newsletter?" toggles
     - a short consent script the agent reads aloud (English, with a Pijin toggle)

     Each photo also gets a one-line caption, which becomes its alt text.
   - **Story consent:** if the story names people, the same consent picker appears.
   - **Note** (optional).
   - **Save**: validates on the phone, saves to IndexedDB and shows "Saved on this phone." Two buttons follow: **Add another here** (keeps the place, date and location) and **Done**.
5. **Entry detail**: read-only once approved. Editable while it's on the phone, sent or rejected. A rejected entry shows the note and a **Fix and resubmit** button.
6. **Coach** (#14)
   - **Playbook:** cards grouped by topic, with offline keyword search and an EN/PIS toggle (default EN, #4). Each card shows signs of the problem, what to say, an exercise and key phrases.
   - **Ask a question:** an optional "About which business?" picker. Before sending, the app warns "Don't include names or phone numbers"; the server scrubs them again anyway. Offline, it shows matching cards right away and says "Question saved, you'll get an answer after the next sync."
   - **Answers** list with thumbs up and down, which writes to `coach_question.helpful`.
7. **Me**: name; the Wi-Fi-only photos toggle; playbook language; storage used; last sync time; "Data used this month" (estimated from bytes sent); Switch user; Sign out (warns if anything is unsynced).

**Validation** happens on the phone and again on the server. Numbers can't be negative. Revenue gets a sanity cap with a "Are you sure?" prompt above 1,000,000 SBD. The date can't be in the future. Error messages are tied to their fields with `aria-describedby`.

---

## 5. Admin side (Michael builds; Heidi links it into the admin nav, #15)

Every route uses Heidi's `requireRole([...])` middleware. Until hers lands, use a stub with the same signature that reads `req.session.user = { user_id, role }`, and agree on that shape with her today. Every action in this section writes an `audit_log` row.

| Page | Who | What |
|---|---|---|
| `/admin/review` | editor, admin (viewer: read only) | Queue of pending entries, oldest first. Shows alert flags (red/yellow chips), the place, the agent, recorded vs synced time, and a GPS-vs-project distance. **Detail:** metrics, note, story, photos with their consents (missing consent shown in red), and an edit form that bumps `version` and sets `updated_by`. Actions: **Approve** (with a "Feature in newsletter" tick), **Reject** (note required). Approve is disabled while the entry has an open conflict. |
| `/admin/conflicts` | editor, admin | List of open conflicts. **Detail:** a two-column table (server copy vs incoming, or entry A vs entry B for `same_business_month`) with a radio button per field where they differ, plus Keep-all-left and Keep-all-right shortcuts. Saving writes the merged version (`version+1`) and sets `resolution`, `resolved_by` and `resolved_at`. For `same_business_month`, the losing entry is rejected with the note "Replaced during conflict resolution." |
| `/admin/field-staff` | admin | Agents, their phones (`field_session`), last sync, last entry date (the 21-day inactive flag), recent `sync_log` rows. A **Sign out this phone** button. |
| `/admin/playbook` | editor, admin | Create, edit and deactivate cards, with English and Pijin side by side. Saving bumps `version` so phones re-download it. |
| `/admin/supporter-drafts` | editor, admin | AI-drafted supporter updates (`email_log.status='draft'`). Edit, then **Approve and send** (through Heidi's SES helper) or **Discard**. Each figure links to its source entry. |
| `/admin/digest` | all staff | Latest weekly summary, a **Summarize now** button and the list of past digests. |

**On Approve**, in one transaction: set `review_status='approved'`, `reviewed_by` and `reviewed_at` → enqueue `entry_summary` → if the project has supporters with `receives_updates`, enqueue `supporter_email`. The public numbers change immediately, because the views read live data.

---

## 6. Performance, accessibility and the phone budget

**Target device:** a Tecno Pop 5 class phone (Android 11 Go, 2 GB RAM, 720×1600 screen, Chrome). Test in Chrome DevTools at 360×800 with the "Slow 3G" network preset and 4× CPU slowdown.

| Budget | Limit |
|---|---|
| Field app shell (HTML + CSS + JS + icons + manifest), first load, gzip | **≤ 150 KB** |
| Bootstrap data (projects, businesses, 30 cards in 2 languages) | ≤ 100 KB |
| First load total | well under 1 MB |
| Main content readable on Slow 3G | < 5 s (Lighthouse) |
| Each photo | about 250–400 KB, max 500 KB |
| JS memory | no photo blobs held in memory between saves |

**Service worker:** precache the shell with a version string, serving it cache-first. The API is network-only, because data lives in IndexedDB, not the cache. Bumping `CACHE_VERSION` clears old caches and shows an "Update ready, tap to reload" toast.

**Accessibility checklist (WCAG 2.2 AA):**
- every input has a visible `<label>`
- text contrast at least 4.5:1, and 3:1 for UI parts
- focus is always visible and never hidden behind the bottom bar (2.4.11)
- targets at least 24 px, and we use 48 px (2.5.8)
- no drag-only actions
- no timeouts that lose data
- the PIN lock keeps the form intact
- `lang` attribute switches to `pis` on Pijin cards
- photo alt text comes from the caption
- tested with TalkBack on the phone and keyboard-only on desktop

---

## 7. AI (only when triggered, #13)

**Driver:** `lib/ai.js` calls Bedrock through the Converse API. Model ID and region come from env vars (`BEDROCK_MODEL_ID`, `BEDROCK_REGION`); use a Claude Haiku model that the account has access to in Sydney (ap-southeast-2) or through a cross-region profile. Frankie requests model access. Every call writes `ai_call_log` with tokens, cost (from a per-token price in config), status and error.

**Job runner (`lib/jobs.js`): no cron.**
- `enqueue(type, entityId, requestedBy)` → `INSERT ... ON CONFLICT (job_type, entity_id) WHERE status IN ('queued','running') DO NOTHING`
- `kick()` runs `setImmediate` after a response is sent. It claims up to 3 jobs with `UPDATE ai_job SET status='running' ... WHERE job_id IN (SELECT job_id FROM ai_job WHERE status='queued' AND run_after<=now() ORDER BY job_id FOR UPDATE SKIP LOCKED LIMIT 3) RETURNING *`.
- On failure: `attempts+1`, `run_after = now() + 1 / 5 / 30 min`. After 3 failures → `failed` and the fallback runs.
- `kick()` also runs once on server start, to pick up leftovers.
- **Lazy periods:** a small middleware on `/admin` GET checks whether last week (Mon–Sun) has no `ai_digest`, and enqueues `weekly_digest` if so. Same for the biweekly `newsletter_draft`. If nobody logs in, nothing runs.

| Job | Triggered by | Sent to AI | Never sent | Output | If Bedrock is down |
|---|---|---|---|---|---|
| `entry_summary` | Approve | project name, pillar, entry type, metrics, scrubbed note, photo count | names, consents, photos, GPS | `entry_ai` (summary, tags, newsletter score) | No summary; reviewer sees "Summary unavailable" |
| `supporter_email` | Approve + project has supporters | entry summary, period totals for the project, entry id for citations | supporter details (the template adds name and greeting after) | one `email_log` draft per supporter | Plain template email with the numbers, for staff to edit |
| `weekly_digest` | First admin visit after the week ends, or "Summarize now" | counts from approved entries, open alerts, the review backlog | any personal data | `ai_digest` | List of the rule-based alerts, no prose |
| `newsletter_draft` | Biweekly lazy check or button | totals plus `{story:<id>}` placeholders for ticked entries | names, photos | newsletter draft + `newsletter_source` rows (Heidi's queue UI) | Template version |
| `coach_answer` | A question arrives in a sync | scrubbed question, text of matching cards, optional business numbers (no name) | business name, people's names | `coach_question.answer_text` + `coach_question_card` | Answer = "Couldn't reach the coach, here are the matching cards" |

**`lib/scrub.js`:** replaces the names of everyone in this entry's consents with `[person]`, plus phone numbers (`\+?677`, 7-digit local numbers, general digit runs), email addresses, and capitalized two-word runs that match a name from `consent_record`. Unit-test it with realistic Solomon Islands names.

**Prompts** live in `lib/prompts/*.txt` so staff can read them, and each asks for short, plain English.
- Entry summary: under 60 words.
- Coach answer: under 120 words, cites the card titles used, ends with **one** next action.
- Supporter email: every number is followed by a `[source: entry <short id>]` marker, and the admin view turns those markers into links.

**AI service sheet rows (Michael fills in for the handoff):** service = Amazon Bedrock (Claude Haiku). Then, per job: data received, rough calls per month (assume 12 agents × 40 entries ≈ 500 approvals and about 100 coach questions), cost from the `ai_call_log` token totals at current Bedrock prices, and the fallback above.

---

## 8. Testing

Run tests with **`npx vitest run`**, never plain `vitest` (watch mode never exits). If `package.json` has `"test": "vitest"`, change it to `"test": "vitest run"` and add `"test:watch": "vitest"`. Tests use a separate database (`DATABASE_URL_TEST`), `STORAGE_DRIVER=local` and `AI_DRIVER=fake`.

**Unit and integration tests (vitest + supertest):**
- **sync:**
  - a new batch inserts 10
  - sending the same batch again → 0 new, 10 duplicates
  - an edit with the right `base_version` updates
  - a stale `base_version` → conflict saved with both copies, and the original is unchanged
  - an approved entry → locked
  - another agent's entry → forbidden
  - same business + month → `same_business_month` conflict
- **photos:** upload-url refuses another agent's photo; confirming twice is harmless; a non-image is rejected; the output has no EXIF (check with sharp metadata).
- **views:** a pending entry doesn't count in `v_public_results`; a photo with people but no consent, a withdrawn consent, or `allow_website=false` is hidden from `v_public_photos`; the map uses the project location.
- **jobs:** two `claim()` calls running at once never get the same job; a failure retries, then falls back; double approve → one job.
- **field-auth:** a revoked or expired token → 401; the wrong role can't sign in.
- **scrub:** names and phone numbers are removed.

**Acceptance test (Playwright, `tests/e2e/acceptance.spec.js`):**
1. Start the app (the Playwright `webServer` config starts and **stops** it). Seed one field agent and sign in on a 360×800 mobile viewport.
2. `context.setOffline(true)`.
3. Create 10 entries (a mix of types), each with 1–2 photos from `tests/fixtures/`. Check that the home banner says "10 entries waiting."
4. `context.setOffline(false)` and wait until the banner says "All synced."
5. Query the DB: exactly 10 `field_entry` rows for this agent; every `photo` row is `uploaded`; the newest `sync_log` shows `entries_duplicate=0`.
6. Force a second sync and check there are still exactly 10.
7. Open `/admin/review` as an editor and check all 10 are listed.

**Real-phone test (the demo version):** an Android phone, Chrome, installed PWA, airplane mode → 10 entries with photos → turn airplane mode off → watch them arrive in `/admin/review` on the laptop. Do this once on Wednesday and once on Thursday, and screen-record it as a backup for the demo.

**Never leave dev servers, watchers or Playwright running** (Michael's Mac has limited RAM).

---

## 9. Plan by phase (merge each phase through a feature branch and a PR; IS 404 needs at least one merged PR)

| Phase | When | Done when |
|---|---|---|
| **0. Setup** | Tue late morning | Schema additions are in `schema.sql` (with Frankie); storage and AI drivers with local/fake modes; test DB; fixtures; `npx vitest run` passes |
| **1. Record offline** | Tue afternoon | Sign in + PIN; bootstrap data cached; all 4 entry types with photos, consent and GPS fallback save to IndexedDB; works in airplane mode |
| **2. Sync** | Tue night | `/field/api/sync`, photo upload and confirm, sync engine with all triggers, `sync_log`. **The Playwright acceptance test passes.** |
| **3. Review → public** | Wed morning | `/admin/review` approve/reject/edit; agents see status changes; `v_public_*` views wired to the home results and the map (with whoever owns `/`) |
| **4. Conflicts + staff** | Wed afternoon | Both conflict types caught and resolved in `/admin/conflicts`; resubmit after rejection; `/admin/field-staff` with phone sign-out; first real-phone test |
| **5. AI + coach** | Thu morning | Job runner; entry summary; supporter drafts page; weekly digest; offline playbook with EN/PIS; coach Q&A |
| **6. Polish + handoff** | Thu afternoon | Lighthouse (performance + accessibility) on `/field`; TalkBack check; deployed on Beanstalk over HTTPS (service workers and GPS need HTTPS); docs (§10); second real-phone test + screen recording |

**If we fall behind, cut in this order:** weekly digest → supporter email drafts → coach AI answers (keep the offline playbook) → entry summaries. Never cut the acceptance test, consent or conflicts.

---

## 10. What Michael hands over

- **README, field app section:** how sync works (§3), the drivers and env vars, how to run the tests, the "why chunking doesn't help" note, and how to bump the service worker cache version.
- **Admin guide pages:** approve or reject an entry, resolve a conflict, sign out a lost phone, edit a playbook card, approve a supporter email.
- **Runbook entries:**
  - an agent says entries won't sync (check `sync_log`, the token, revocation)
  - a photo is stuck on "waiting" (Wi-Fi-only setting, S3 CORS)
  - Bedrock is down (fallbacks, `ai_job` failed rows, retry button)
  - rotating the Bedrock and S3 permissions
- **Threat model rows:**
  - lost or stolen phone
  - stolen token (30-day expiry, revoke, hashed storage)
  - replayed sync (UUIDs make it harmless)
  - malicious upload (size limit, sharp re-encode)
  - EXIF location leak (stripped on the phone and the server)
  - personal data sent to AI (scrubber + never-send list)
  - XSS reading tokens (strict CSP)
- **Cost rows:** S3 (a few hundred MB per month of photos, which is cents), Bedrock (from `ai_call_log`), and data transfer (small).
- **For Frankie:**
  - S3 bucket (private, block public access, CORS POST from our domain, lifecycle rule moving originals to cheaper storage after 90 days)
  - Beanstalk instance role limited to `s3:PutObject` and `s3:GetObject` on `photos/*`, `bedrock:InvokeModel` on the one model, and `ses:SendEmail` from the SRCA identity
  - env vars `S3_BUCKET`, `STORAGE_DRIVER`, `AI_DRIVER`, `BEDROCK_MODEL_ID`, `BEDROCK_REGION`
- **AI disclosure note:** what Claude Code wrote, and what Michael checked, tested and decided.
- **Honest known issues to present:**
  - Pijin card text is a draft that needs review by an SRCA staff member
  - unsynced data on a lost phone isn't encrypted
  - Background Sync only runs while Chrome is allowed to run in the background, so sync can still need the app to be opened
