# SRCA Field App: Master Plan

Owner: Michael · Written Tue Dec 1 2026 · Everything due Thu Dec 3, 11:59 PM

Put this file in the repo at `docs/field-app-plan.md`. The database is one file, `db/srca-website-schema.sql`. It matches the "3rd Normal Form w IDs" tab of `INTEX_Database_Normalization_4-06.xlsx` and the Lucid ERD; it holds all 55 tables, reference data, the public views (`v_public_results`, `v_map_points`, `v_public_photos`, `v_business_progress`) and the contact-status trigger. Sample data is in `db/seed.sql`. Decisions are numbered (#1–#17) to match `claude/Field app decisions` in the project.

---

## 0. Scope: what Michael builds, and what he doesn't

**Michael builds:**
- the field app at `/field`: offline recording, photos with consent, GPS, the sync engine and the Coach (offline playbook + Q&A)
- the field API at `/field/api/*`: sign-in, bootstrap, sync, photo upload
- two admin pages that share the sync logic: **`/admin/review`** and **`/admin/conflicts`**. Heidi links them into her navigation (#15)
- the field app's tests, plus its section of the README, admin guide, runbook and threat model

**Teammates build (don't touch their code):**
- **Heidi (`/admin`):** login/MFA, roles, CRM, dashboard, the email helper (SES), and the AI features that run after an entry is approved: entry summaries, supporter email drafts, the weekly digest and the newsletter. Also a field-staff page for signing out lost phones, and a playbook card editor.
- **Frankie (`db/`, `infra/`):** reviews `db/srca-website-schema.sql`, writes `db/seed.sql` (sample data), deploys the database to RDS; S3 bucket, IAM permissions, the Anthropic API key in Secrets Manager, env vars.
- **Everyone (`/`):** the public pages. They read the `v_public_results`, `v_map_points` and `v_public_photos` views (in `srca-website-schema.sql`, section 5) and serve photos through `/media`.

**How the two halves connect (the contracts):**

| Handed over | From Michael | Used by |
|---|---|---|
| Rows in `field_entry`, `photo`, `consent_record`, `story`, `business_metric` | sync API | public views, dashboard, newsletter |
| `review_status='approved'` + `reviewed_at` | review queue | public views (live, no extra step) |
| `ai_job` rows (`entry_summary`, `supporter_email`) inserted in the same transaction as Approve | review queue | Heidi's AI job runner |
| `field_entry.feature_in_newsletter` | review queue | Heidi's newsletter draft |
| `alert` rows for entry-level rules | sync API | Heidi's dashboard |
| `field_session.revoked_at` | (Heidi's page sets it) | field API returns 401 |
| `playbook_card` + `playbook_card_text` | (Heidi's editor, or seed SQL) | phone downloads cards on sync |

---

## 1. What we're building

The field app is an installable web app at `/field`. Field agents use it to record results where the work happens, with no signal, on a 2 GB Android Go phone (e.g. the Tecno Pop 5). Entries sync when the phone has signal again and wait in the review queue. Only approved entries reach the public site.

```
Phone (offline)                     Server (Express)                         Teammates' parts
───────────────                     ────────────────                         ────────────────
form → IndexedDB queue  ──sync──▶   /field/api/sync   → field_entry …        public site reads v_public_* views
photos (compressed)     ──upload─▶  S3 (private)      → photo
coach question (queued) ──sync──▶   Anthropic API (inline) → coach_question
                                    /admin/review     → approve ─────────▶   ai_job rows → Heidi's AI runner
                                    /admin/conflicts  → admin picks a version
```

### Rubric → where it's met

| Brief requirement | How | Proven by |
|---|---|---|
| Installable PWA | manifest + service worker (already in the skeleton) | Install prompt on a phone |
| Record visits, people served, business metrics, photos with consent, GPS, note | 4 entry types, one form (§4) | Demo |
| Saves offline, auto-syncs | IndexedDB queue + sync engine (§3) | Acceptance test |
| Photos upload in the background and resume | Each photo is its own idempotent upload; the queue resumes at the next unsent one (§3.4) | Kill the network mid-upload in the demo |
| Conflicts: nothing lost silently, staff choose | Version numbers + `sync_conflict` + side-by-side screen (§3.3, §5) | Unit test + demo |
| Review before publishing | `/admin/review`; the public views read only approved rows | Unit test |
| Results from data, with as-of dates | `v_public_results` (in Michael's SQL; teammates show it) | Demo: approve → number changes |
| 10 entries with photos in airplane mode, nothing lost or duplicated | UUIDs made on the phone + `sync_log` | Playwright test + real phone (§8) |
| Under 1 MB first load, readable in 5 s on slow 3G | Budgets in §6 | Lighthouse report |
| WCAG 2.2 AA | §6 checklist | Lighthouse + keyboard/TalkBack check |

---

## 2. Tech choices (and why, for the handoff)

- **Plain JavaScript, no framework, no build step (#17).** The field UI is a set of static files: `index.html`, CSS and ES modules. For Python people, it's like serving a static single-page app from Flask instead of rendering Jinja templates. Pages that work offline **can't be server-rendered**: the service worker has to cache them ahead of time. So `/field` uses static files. The two admin pages use EJS like the rest of `/admin`.
- **`idb`** (about 1 KB) wraps IndexedDB, the phone's built-in database. Copy its ESM build into `public/field/vendor/idb.js` so no bundler is needed.
- **Hash routing** (`#/home`, `#/new`, `#/entry/:id`, `#/coach`, `#/me`). There's one HTML file, so the cache stays simple.
- **One small web font in the field app.** Only `/fonts/NunitoSans-300-350.woff2` (31 KB, weights 300–350, `font-display: swap`), declared in `field.css` and precached by the service worker so it downloads once. Not preloaded: on Slow 3G that took bandwidth from the code that draws the first screen (Lighthouse, Phase 6). Never the 113 KB weight-250 `.ttf`; `fonts.css` isn't loaded in the field app.
- **Brand colors as CSS variables**, from `Brand-decisions.md`:
  - `--hunter: #215B33` for buttons, links and headings
  - `--navy: #102A43` for body text and button hover
  - `--cream: #FBFAF2` for the background
  - `--white: #FFFFFF`
  - `--sage: #6A9773` only for large text or decoration (3.19:1 on cream)
  - `--jasmine: #FFD374` as an accent, always with navy text
  - `--blue: #7AA9E2` as an occasional accent

  Buttons are white text on hunter green, turning navy on hover or focus. The brand font is Nunito Sans; the field app loads only its 31 KB woff2 (weights 300–350), so the logo text shows at 300 instead of the site's 250. The logo, a compact icon version, goes in the manifest icons.
- **Shared stylesheet (Ash).** Ash owns the team's shared CSS so tables, buttons, forms and cards look the same everywhere. Agreed split:
  - `public/css/tokens.css`: CSS variables only (the colors above plus `--space-1…6`, `--radius`, `--focus-ring`), with no `@font-face`
  - `public/css/components.css`: shared components built only from those variables
  - `fonts.css`: Nunito Sans, loaded by the public site and admin only (the field app declares just the woff2 in `field.css`)

  The field app loads `tokens.css` and `components.css` plus its own `public/field/field.css` (48 px targets, bottom tab bar, phone layout), and the service worker precaches all three. The two admin pages use Ash's files unchanged. Until her files land, a temporary `tokens.css` with these variable names lets the field app be built; no colors or spacing are hard-coded anywhere.
- **Server additions:** `@aws-sdk/client-s3`, `@aws-sdk/s3-presigned-post`, `@anthropic-ai/sdk`, `sharp`, and `zod` to check incoming sync payloads.
- **Swappable drivers** so the whole thing runs on a laptop with no AWS:
  - `STORAGE_DRIVER=local|s3`: local writes photos to `./uploads/`
  - `AI_DRIVER=fake|anthropic`: fake returns fixed, predictable text, for tests and for when the Anthropic API is down
  - If a teammate needs AI for inquiry triage, reuse `lib/ai.js` instead of making a second wrapper.

### Proposed file layout (adapt to the existing skeleton; extend it, don't replace it)

```
routes/
  field.js            serves the shell (exists)
  field-api.js        /field/api/*: login, bootstrap, sync, photos, coach
  admin-field.js      /admin/review and /admin/conflicts only
views/admin/
  review-list.ejs  review-detail.ejs  conflicts-list.ejs  conflict-detail.ejs
lib/
  field-auth.js       field_session tokens, requireFieldUser middleware
  sync.js             server-side merge rules (§3.3); pure functions + one transaction per entry
  storage.js          local | s3 driver; presigned upload, confirm, thumbnail
  ai.js               fake | anthropic driver (Coach only); every call logged to ai_call_log
  coach.js            card matching, prompt, answer
  scrub.js            removes names, phone numbers, emails before AI
  alerts.js           the 4 entry-level alert rules run at sync
public/field/
  index.html  styles.css  manifest.webmanifest  sw.js  icons/
  js/ app.js router.js db.js sync-engine.js photo.js gps.js consent.js
      forms.js coach.js pin.js ui.js
  vendor/idb.js
db/seed/
  playbook_cards.sql  (EN + draft PIS text from Michael's bot curriculum)
tests/
  sync.test.js  photos.test.js  views.test.js  coach.test.js  scrub.test.js  field-auth.test.js  review.test.js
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

1. **First sign-in (needs signal):** `POST /field/api/login` with email, password and 6-digit authenticator code. Call Heidi's password + TOTP check (agree on the function name and file today, e.g. `verifyPasswordAndTotp()` in `lib/auth.js`). Until hers exists, stub it with the same signature. The `role` must be `field` (or admin/editor, for testing). The server creates a `field_session` row: a random 32-byte token, its SHA-256 stored as `token_hash`, expiring in 30 days. It returns the raw token once.
2. **The phone stores the token in IndexedDB** and sends `Authorization: Bearer <token>` on every API call. We use a header instead of a cookie because a shared phone needs one token per agent (#1). The risk is that page scripts can read the token, so the field app gets a strict Content-Security-Policy: no third-party scripts and no inline scripts.
3. **Set a 4-digit PIN.** It's stored as a PBKDF2 hash (WebCrypto, 100,000 iterations, random salt) and **never sent to the server**. The app locks after 15 minutes idle. After 5 wrong PINs it signs out locally, but keeps that agent's unsynced queue so it can sync after they sign in again.
4. **Revoked phone:** when `field_session.revoked_at` is set (from Heidi's page), the next API call returns 401 and the app shows "This phone was signed out by an admin." Be honest in the threat model: data that hasn't synced yet stays on a lost phone, unencrypted, until the app is opened again. The PIN gates the UI. It doesn't encrypt anything.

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
  "entries":   [{ "entry_id": "uuid", "base_version": 0, "payload_sha256": "...", "entry_type": "business_metrics",
                  "project_id": null, "business_id": 7,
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
`base_version` is 0 for a brand-new entry. For an edit it's the server version the phone last saw. `payload_sha256` is the SHA-256 of the entry's content as JSON with sorted keys, leaving out `base_version`. The server recomputes it the same way and stores it.

**Server rules (`lib/sync.js`), one transaction per entry, checked in this order. Every outcome is returned per entry:**

| Situation | Server does | Returns |
|---|---|---|
| Another user's entry | Reject | `forbidden` |
| `entry_id` not in DB | Insert entry, metrics/story, photo rows (`upload_status='pending'`), photo_consent links. `version=1`, `review_status='pending'` | `accepted` + version |
| Exists and `payload_sha256` matches (a retry after a lost response) | Nothing | `duplicate` (counts in `sync_log.entries_duplicate`) |
| Exists, `review_status='approved'` | Nothing; approved entries are locked (#10) | `locked` + server copy |
| Exists, `version == base_version`, pending or rejected | Update, `version+1`, `review_status='pending'` (a resubmit after rejection) | `updated` + version |
| Exists, `version > base_version` (a reviewer edited it meanwhile) | Store incoming as `sync_conflict` type `same_entry` (both full JSON copies); **don't overwrite** | `conflict` |
| New or updated `business_metrics`, and another non-rejected entry has the same `business_id` + `reporting_month` | Save this entry normally, then add `sync_conflict` type `same_business_month` pointing at the other entry | `accepted` + `conflict` flag |

- An entry is about a project **or** a business, never both (`entry_project_or_business` CHECK in the final schema). The phone sends exactly one of `project_id` / `business_id`; zod rejects a payload with both or neither, and `business_metrics` must have `business_id` (`entry_metrics_need_business`). A business entry's project and pillar are read through `business.project_id` (`LEFT JOIN business b … COALESCE(e.project_id, b.project_id)`), never stored on the entry.
- Consents are inserted with `ON CONFLICT (consent_id) DO NOTHING`. The field app never edits a consent; only an admin can withdraw one.
- Coach questions: insert with `ON CONFLICT DO NOTHING`; answering is covered in §7.
- Every call writes one `sync_log` row with all of its counts.
- After any insert or update, `lib/alerts.js` runs the four entry-level rules (`entry_gps_far`, `revenue_spike`, `duplicate_photo`, `photo_missing_consent`) and writes `alert` rows. These are plain SQL. **No AI at sync time (#13).**

### 3.4 Photos

**On the phone (`photo.js`), one photo at a time, because RAM is 2 GB:**
1. `<input type="file" accept="image/*" capture="environment">` opens the camera directly. Also allow choosing from the gallery.
2. `createImageBitmap(file, { imageOrientation: 'from-image' })` → draw on a canvas with the long edge at **1600 px** → `toBlob('image/jpeg', 0.75)`. If the result is over 500 KB, re-encode at 0.6. Re-encoding through a canvas **drops all EXIF data**, including GPS.
3. Make a 320 px thumbnail the same way, for the on-phone list.
4. Compute SHA-256 with `crypto.subtle.digest`. Call `bitmap.close()` and release object URLs right away.
5. At most 5 photos per entry. Target size is about 250–400 KB each, since SRCA wants good-quality photos.

**Upload (`sync-engine.js`):**
1. `POST /field/api/photos/:photo_id/upload-url` → the server checks the photo belongs to this agent's entry, then returns an **S3 presigned POST** for key `photos/original/<photo_id>.jpg` with `content-length-range` up to 1.5 MB and `Content-Type: image/jpeg`. The local driver returns a URL on our own server instead.
2. The browser uploads straight to S3.
3. `POST /field/api/photos/:photo_id/confirm` → the server checks the object exists (HeadObject), re-encodes it through `sharp` (strips anything left over and rejects non-images), writes `photos/thumb/<id>.jpg` and `photos/web/<id>.jpg` (1024 px), and sets `upload_status='uploaded'`. Confirming twice is harmless.
4. **Resume after an interruption:** a photo stuck in `uploading` falls back to `waiting` and retries with backoff (10 s, 30 s, 2 min, 10 min, then every 30 min). The same key gets overwritten, so a retry never duplicates. (S3 multipart parts must be at least 5 MB, so splitting a photo of this size into chunks doesn't help. Write this sentence in the README.)
5. **Wi-Fi-only setting (#11, off by default):** when it's on, photos only upload when `navigator.connection.type === 'wifi'`. If the type is unknown, treat it as mobile data and wait. Entry text always syncs on any connection. The home banner says "4 photos waiting for Wi-Fi."
6. The bucket stays private. `storage.js` exports `getPhotoUrl(photoId, size)`, which returns a 1-hour presigned GET. The review queue uses it. Whoever builds the public pages uses it behind a `/media` route that checks `v_public_photos` first.

---

## 4. Screens (360 px wide first; bottom tab bar: Home · New · Coach · Me)

Everything follows the walkthrough mockup and its colors. All tap targets are at least 48 px. The sync state has a written label.

1. **Sign in** (online only): email, password, 6-digit code → **Set PIN**. Has a link to the privacy policy (the public team writes the page; the service worker caches it so it opens offline).
2. **Unlock**: PIN pad with the agent's name, plus a "Not you? Switch user" link.
3. **Home**
   - Sync banner (in an `aria-live` region): "All synced", "3 entries and 7 photos waiting · No signal," "4 photos waiting for Wi-Fi," or "1 entry needs your attention." The "Sync now" button sits next to it.
   - A big **New entry** button.
   - **Recent entries** list, each with a status pill: *On this phone* · *Sent* · *Approved, now on the map* · *Needs fixing* (shows the reviewer's note) · *Reviewer is checking a conflict*.
   - A Coach badge when an answer has arrived (#14).
4. **New entry** (one scrolling form; the type buttons at the top change the fields #5):
   - **Place:** one searchable list of projects and businesses from `ref`. Picking a business sets only `business_id` (its project shows as read-only text from `business.project_id`); picking a project sets only `project_id`. The pillar shows as read-only text, filled in automatically from the place.
   - **Date:** today by default.
   - **Location chip:** GPS starts when the form opens, using `enableHighAccuracy: true`, a 30 s timeout and up to 5 minutes' cached position. It shows "Location ±12 m," and after 30 s falls back to "Using project location (approximate)", which is the business's own location for a business entry (#8). A Retry button is next to it.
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
   - **Answers** list with Helpful and Not helpful buttons, which write to `coach_question.helpful`.
7. **Me**: name; the Wi-Fi-only photos toggle; playbook language; storage used; last sync time; "Data used this month" (estimated from bytes sent); Switch user; Sign out (warns if anything is unsynced).

**Validation** happens on the phone and again on the server. Numbers can't be negative. Revenue gets a sanity cap with a "Are you sure?" prompt above 1,000,000 SBD. The date can't be in the future. Error messages are tied to their fields with `aria-describedby`.

---

## 5. The two admin pages (Michael builds; Heidi links them into her nav, #15)

Use Heidi's existing `requireLogin` and role check. Her session shape is `req.session.user = { id, role, mfaPassed }`, and we use it as-is: `id` is `app_user.user_id`, and the admin pages require `mfaPassed === true`. Every action here writes an `audit_log` row. These pages run on US desktops, so the 1 MB field budget doesn't apply, but keep them accessible.

| Page | Who | What |
|---|---|---|
| `/admin/review` | editor, admin (viewer: read only) | Queue of pending entries, oldest first. Shows alert flags (red/yellow chips), the place, the agent, recorded vs synced time, and a GPS-vs-project distance. **Detail:** metrics, note, story, photos (from `getPhotoUrl`) with their consents (missing consent shown in red), and an edit form that bumps `version` and sets `updated_by`. Actions: **Approve** (with a "Feature in newsletter" tick), **Reject** (note required). Approve is disabled while the entry has an open conflict. |
| `/admin/conflicts` | editor, admin | List of open conflicts. **Detail:** a two-column table (server copy vs incoming, or entry A vs entry B for `same_business_month`) with a radio button per field where they differ, plus Keep-all-left and Keep-all-right shortcuts. Saving writes the merged version (`version+1`) and sets `resolution`, `resolved_by` and `resolved_at`. For `same_business_month`, the losing entry is rejected with the note "Replaced during conflict resolution." |

**On Approve**, in one transaction:
1. set `review_status='approved'`, `reviewed_by`, `reviewed_at` and `feature_in_newsletter`
2. insert `ai_job` rows with `entry_id` set: `entry_summary`, and, if the project has supporters with `receives_updates`, `supporter_email`. Use `ON CONFLICT (job_type, entry_id) WHERE status IN ('queued','running') AND entry_id IS NOT NULL DO NOTHING`, so a double click adds nothing. (`ai_job` uses typed foreign keys `entry_id` / `question_id` / `newsletter_id`, not a text `entity_id`.)
3. write the `audit_log` row

Step 2 is the whole contract with Heidi's AI features: Michael's code only adds the rows, and her runner processes them. The public numbers change right away because the views read live data.

---

## 6. Performance, accessibility and the phone budget

**Target device:** a Tecno Pop 5 class phone (Android 11 Go, 2 GB RAM, 720×1600 screen, Chrome). Test in Chrome DevTools at 360×800 with the "Slow 3G" network preset and 4× CPU slowdown.

| Budget | Limit |
|---|---|
| Field app shell (HTML + CSS + JS + icons + manifest), first load, gzip | **≤ 150 KB** |
| Web font: `NunitoSans-300-350.woff2`, precached once, counted in first load | 31 KB |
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

## 7. AI in the field app: the Coach only

**Driver:** `lib/ai.js` calls Claude directly through the Anthropic API (`@anthropic-ai/sdk`), not through AWS. Model: `ANTHROPIC_MODEL`, default `claude-opus-5-5`, effort `low`. Every request sets `inference_geo: "us"`, so inference runs only in the United States (billed at 1.1x the standard price; see the cost table below). The key is `ANTHROPIC_API_KEY`: in `.env` locally (git-ignored); on Beanstalk, an environment secret that Beanstalk reads from AWS Secrets Manager when an instance starts (see `docs/runbook.md`). It is never in code or git. Every call writes `ai_call_log` with feature `coach_answer`, tokens, cost (from a per-token price in config), status and error. If the model declines a question, the Coach saves a fixed "talk to your SRCA supervisor" answer instead of retrying it forever.

**When it runs: only when a question arrives (#13), with no background job.**
1. After `/field/api/sync` has saved the entries, it answers the new questions in that same request, with a 15-second total cap.
2. Questions not answered in time, or while the Anthropic API was down (or the key missing), stay unanswered and are retried on the agent's next sync.
3. The answer reaches the phone through the next `bootstrap` call, and the badge appears.

| Sent to AI (Anthropic, US) | Never sent | Output | If the API is down |
|---|---|---|---|
| scrubbed question, text of the 3 best-matching cards, optional business numbers (revenue, COGS, hours) with no business name | business name, people's names, phone numbers, photos, GPS | `coach_question.answer_text` + `coach_question_card` rows | Retry next sync; meanwhile the phone already shows the matching cards |

- **`lib/coach.js`:** picks cards by keyword overlap with the question (good enough for about 30 cards). The prompt lives in `lib/prompts/coach.txt` so staff can read it. The answer is under 120 words, cites the card titles used, ends with **one** next action, and is written in the question's language.
- **`lib/scrub.js`:** replaces names from `consent_record` that this agent recorded, phone numbers (`+677`, 7-digit local numbers, longer digit runs) and email addresses with placeholders. Unit-test it with realistic Solomon Islands names.
- The answer goes only to the field agent, who is SRCA staff, so the "a human approves before it reaches anyone outside SRCA" rule doesn't apply. The agent coaches in their own words.
- **Playbook content:** seed about 20–30 cards from Michael's bot curriculum (Apache 2.0: keep the LICENSE and add a NOTICE file). Pijin text is a draft and is labelled that way until an SRCA staff member checks it.

**AI service sheet row (Michael fills in for the handoff):** service = Anthropic API (Claude Opus 5.5), Anthropic PBC, United States; every request sets `inference_geo: "us"`, so inference runs only in the United States, at 1.1x the standard token price. Feature = Field Agent Coach. Data received: the table above (a scrubbed question, playbook card text, and optionally one business's monthly revenue, COGS and hours, with no business name). Data is sent from our server over HTTPS; the phone never talks to Anthropic. Volume: about 100 questions a month. Fallback: playbook search only, and the question waits for the next sync.

**Cost table (estimate; check against `ai_call_log` after a month of real use):**

| Item | Value |
|---|---|
| Model | Claude Opus 5.5 (`claude-opus-5-5`), effort `low` |
| Inference location | `inference_geo: "us"`: United States only |
| Standard price | $4 per million input tokens, $20 per million output tokens |
| Price with `inference_geo: "us"` (1.1x) | **$4.40** input, **$22** output per million tokens (set as `AI_PRICE_INPUT_PER_MTOK` / `AI_PRICE_OUTPUT_PER_MTOK`) |
| Tokens per question | about 800 input (measured from the real prompt); about 300–1,200 output including thinking (estimate) |
| Cost per question | about $0.01–$0.03 |
| Monthly, at 100 questions | about $1–$3 |

The 1.1x is the price of keeping inference in the US, which is what the AI disclosure promises; dropping it (`ANTHROPIC_INFERENCE_GEO=global`) would save 10% but the disclosure would then be wrong. Setting `ANTHROPIC_MODEL=claude-haiku-5-5` would cost a small fraction of the above; that's a quality-versus-cost choice for SRCA, not made here. Keep the two price variables matched to the model in use so `ai_call_log.cost_usd` is right.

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
- **review:** approve sets the status and adds the `ai_job` rows once, even if clicked twice; approve is blocked while a conflict is open; reject needs a note; a viewer can't approve; resolving a conflict bumps the version and writes `audit_log`.
- **views** (Michael wrote them, so he tests them): a pending entry doesn't count in `v_public_results`; a photo with people but no consent, a withdrawn consent, or `allow_website=false` is hidden from `v_public_photos`; the map uses the project location.
- **coach:** a question is answered with the fake driver; an API failure leaves it unanswered and it's retried next sync; the 15 s cap holds; a refusal gets the fixed supervisor answer.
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
| **0. Setup** | Tue late morning | Test DB built from `db/srca-website-schema.sql` + a small test seed; storage and AI drivers with local/fake modes; `ai_call_log` writes; fixtures; `npx vitest run` passes with the DB tests running |
| **1. Record offline** | Tue afternoon | Sign in + PIN; bootstrap data cached; all 4 entry types with photos, consent and GPS fallback save to IndexedDB; works in airplane mode |
| **2. Sync** | Tue night | `/field/api/sync`, photo upload and confirm, sync engine with all triggers, `sync_log`, entry alerts. **The Playwright acceptance test passes** (step 7 can check the DB until Phase 3). |
| **3. Review queue** | Wed morning | `/admin/review` approve/reject/edit with the `ai_job` contract; agents see status changes on the phone; acceptance step 7 passes |
| **4. Conflicts** | Wed afternoon | Both conflict types caught at sync and resolved in `/admin/conflicts`; resubmit after rejection; first real-phone test |
| **5. Coach** | Thu morning | Seeded playbook cards; offline playbook with the EN/PIS toggle and search; queued questions answered on sync; badge |
| **6. Polish + handoff** | Thu afternoon | Lighthouse (performance + accessibility) on `/field`; TalkBack check; works on the Beanstalk HTTPS URL (service workers and GPS need HTTPS); docs (§10); second real-phone test + screen recording |

**If we fall behind, cut in this order:** coach AI answers (keep the offline playbook) → the GPS-distance chip and alert chips in the review queue → per-field merge in conflicts (keep "keep left / keep right"). Never cut the acceptance test, consent or conflicts.

---

## 10. What Michael hands over

- **README, field app section:** how sync works (§3), the drivers and env vars, how to run the tests, the "why chunking doesn't help" note, how to bump the service worker cache version, and the contracts table in §0.
- **Admin guide pages:** approve or reject a field entry (this is part of the sign-off test), resolve a conflict.
- **Runbook entries:**
  - an agent says entries won't sync (check `sync_log`, the token, revocation)
  - a photo is stuck on "waiting" (Wi-Fi-only setting, S3 CORS)
  - the Coach isn't answering (`ai_call_log` errors: 401 = key, 429 = rate limit, 5xx = Anthropic outage)
- **Threat model rows:**
  - lost or stolen phone
  - stolen token (30-day expiry, revoke, hashed storage)
  - replayed sync (UUIDs and the payload hash make it harmless)
  - malicious upload (size limit, sharp re-encode)
  - EXIF location leak (stripped on the phone and the server)
  - personal data sent to AI (scrubber + never-send list)
  - XSS reading tokens (strict CSP)
  - CSRF on the `/admin/review` and `/admin/conflicts` forms: every POST needs Heidi's CSRF token (`_csrf`, `middleware/csrf.js`) **and** an `Origin` (or `Referer`) on our own host (`lib/same-origin.js`); the session cookie is `SameSite=Lax`. These pages send `Referrer-Policy: same-origin`, because under helmet's default `no-referrer` browsers send `Origin: null` on form POSTs and the Origin check would refuse every real one. (Done in Phase 6; the full threat model is in `docs/field-app-handoff.md`.)
  - a reviewer and a phone editing the same entry: the edit form carries `version`, the UPDATE matches it, and the phone's stale edit becomes a `same_entry` conflict instead of overwriting the reviewer
- **Cost rows:** S3 for photos (a few hundred MB a month, which is cents) and the Anthropic API for the Coach (`inference_geo: "us"` at 1.1x: $4.40 / $22 per million tokens, about $1–$3 a month at 100 questions; actuals from `ai_call_log`).
- **Requests to Frankie:**
  - S3 bucket: private, block public access, CORS allowing POST from our domain, lifecycle rule moving originals to cheaper storage after 90 days
  - Beanstalk instance role: `s3:PutObject` and `s3:GetObject` on `photos/*`, and `secretsmanager:GetSecretValue` on the one Anthropic key secret
  - env vars `S3_BUCKET`, `STORAGE_DRIVER`, `AI_DRIVER=anthropic`, `ANTHROPIC_MODEL`, and the environment secret `ANTHROPIC_API_KEY` (Secrets Manager ARN)
- **AI disclosure note:** what Claude Code wrote, and what Michael checked, tested and decided.
- **Honest known issues to present:**
  - Pijin card text is a draft that needs review by an SRCA staff member
  - unsynced data on a lost phone isn't encrypted
  - a sync with waiting Coach questions can take up to about 15 seconds longer, because questions are answered inside the sync request (capped at 15 s; anything not answered waits for the next sync)
  - the scrubber reads a 7-digit number typed without commas (e.g. 1500000) as a phone number and removes it from the question; the AI still gets the business's real numbers from the database
  - Background Sync only runs while Chrome is allowed to run in the background, so sync can still need the app to be opened
