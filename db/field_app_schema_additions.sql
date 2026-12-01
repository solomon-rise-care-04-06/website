-- =====================================================================
-- SRCA field app: database additions (Michael, Tue Dec 1 2026)
-- Run AFTER Frankie's base schema.sql. Tested on PostgreSQL 16.
--
-- Rule used throughout: rows the PHONE creates offline get a UUID made
-- on the phone, so a retried sync can never create a duplicate.
-- Rows the SERVER creates keep SERIAL ids.
--
-- Sections
--   A. Replace these table definitions in schema.sql (key types change)
--   B. New tables
--   C. Columns added to existing tables
--   D. Alert rules for the review queue (seed rows)
--   E. Views the public site and map read from
-- =====================================================================


-- =====================================================================
-- A. REPLACE these definitions in schema.sql
--    (consent and story are now created offline, so they need UUIDs)
-- =====================================================================

-- A1. consent_record: one row per person who gave consent.
--     Recorded on the phone with no signal, synced later (decision #7).
CREATE TABLE consent_record (
    consent_id        UUID PRIMARY KEY,                -- made on the phone
    person_name       VARCHAR(100) NOT NULL,
    is_minor          BOOLEAN      NOT NULL DEFAULT false,
    guardian_name     VARCHAR(100),
    method            VARCHAR(16)  NOT NULL
                      CHECK (method IN ('verbal', 'signed_paper', 'thumbprint')),
    allow_website     BOOLEAN      NOT NULL DEFAULT false,
    allow_newsletter  BOOLEAN      NOT NULL DEFAULT false,
    evidence_s3_key   VARCHAR(300),                    -- optional photo of a signed form; private bucket only
    given_at          TIMESTAMPTZ  NOT NULL,           -- phone time
    recorded_by       INT          NOT NULL REFERENCES app_user(user_id),
    withdrawn_at      TIMESTAMPTZ,
    withdrawn_by      INT          REFERENCES app_user(user_id),
    withdrawn_reason  VARCHAR(200),
    -- Brief: photos of children need a guardian's consent.
    CONSTRAINT consent_minor_needs_guardian
        CHECK (NOT is_minor OR guardian_name IS NOT NULL)
);

-- A2. story: written in the field (entry_id set) or by US staff (entry_id NULL).
CREATE TABLE story (
    story_id      UUID PRIMARY KEY,                    -- made on the phone, or gen_random_uuid() in admin
    entry_id      UUID REFERENCES field_entry(entry_id),
    title         VARCHAR(120) NOT NULL,
    body          TEXT         NOT NULL,
    language      VARCHAR(3)   NOT NULL DEFAULT 'en' CHECK (language IN ('en', 'pis')),
    status        VARCHAR(10)  NOT NULL DEFAULT 'draft'
                  CHECK (status IN ('draft', 'published', 'withdrawn')),
    published_by  INT REFERENCES app_user(user_id),
    published_at  TIMESTAMPTZ,
    created_at    TIMESTAMPTZ  NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ  NOT NULL DEFAULT now()
);

-- A3. Bridge tables now join UUIDs to UUIDs.
CREATE TABLE photo_consent (
    photo_id    UUID NOT NULL REFERENCES photo(photo_id) ON DELETE CASCADE,
    consent_id  UUID NOT NULL REFERENCES consent_record(consent_id),
    PRIMARY KEY (photo_id, consent_id)
);

CREATE TABLE story_consent (
    story_id    UUID NOT NULL REFERENCES story(story_id) ON DELETE CASCADE,
    consent_id  UUID NOT NULL REFERENCES consent_record(consent_id),
    PRIMARY KEY (story_id, consent_id)
);

-- A4. sync_conflict: now covers both conflict cases (decision #9).
--     same_entry          = agent edited offline while a reviewer edited the same entry
--     same_business_month = two agents sent metrics for one business and month
--     An admin resolves it; until then the entry can't be approved.
CREATE TABLE sync_conflict (
    conflict_id       SERIAL PRIMARY KEY,
    conflict_type     VARCHAR(20) NOT NULL
                      CHECK (conflict_type IN ('same_entry', 'same_business_month')),
    entry_id          UUID  NOT NULL REFERENCES field_entry(entry_id),
    other_entry_id    UUID  REFERENCES field_entry(entry_id),
    server_version    JSONB NOT NULL,                  -- full copy of what the server had
    incoming_version  JSONB NOT NULL,                  -- full copy of what the phone sent
    incoming_from     INT   NOT NULL REFERENCES app_user(user_id),
    detected_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    resolution        VARCHAR(16)
                      CHECK (resolution IN ('kept_server', 'kept_incoming', 'merged')),
    resolved_by       INT REFERENCES app_user(user_id),
    resolved_at       TIMESTAMPTZ,
    CONSTRAINT conflict_other_entry_matches_type
        CHECK ((conflict_type = 'same_business_month') = (other_entry_id IS NOT NULL)),
    CONSTRAINT conflict_resolved_together
        CHECK ((resolved_at IS NULL) = (resolution IS NULL))
);
CREATE INDEX sync_conflict_open_idx ON sync_conflict (entry_id) WHERE resolved_at IS NULL;

-- A5. playbook_card: text moves to playbook_card_text so every card can
--     toggle English <-> Pijin (decision #4). English is the default.
CREATE TABLE playbook_card (
    card_id        SERIAL PRIMARY KEY,
    topic          VARCHAR(20) NOT NULL,               -- pricing, records, cash, inventory, customers
    sort_order     SMALLINT    NOT NULL DEFAULT 0,
    version        INT         NOT NULL DEFAULT 1,     -- phone re-downloads cards whose version changed
    is_active      BOOLEAN     NOT NULL DEFAULT true,
    updated_by     INT REFERENCES app_user(user_id),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE playbook_card_text (
    card_id        INT        NOT NULL REFERENCES playbook_card(card_id) ON DELETE CASCADE,
    lang           VARCHAR(3) NOT NULL CHECK (lang IN ('en', 'pis')),
    title          VARCHAR(100) NOT NULL,
    problem_signs  TEXT NOT NULL,
    what_to_say    TEXT NOT NULL,
    exercise       TEXT NOT NULL,
    PRIMARY KEY (card_id, lang)
);

-- A6. ai_digest replaces daily_digest: summaries are WEEKLY, or on demand
--     when an admin clicks "Summarize now" (decision #13).
CREATE TABLE ai_digest (
    digest_id      SERIAL PRIMARY KEY,
    period_start   DATE NOT NULL,
    period_end     DATE NOT NULL,
    summary_text   TEXT NOT NULL,
    model_id       VARCHAR(80) NOT NULL,
    requested_by   INT REFERENCES app_user(user_id),   -- NULL = the weekly one
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (period_end >= period_start)
);


-- =====================================================================
-- B. NEW tables
-- =====================================================================

-- B1. field_session: a phone that stays signed in for 30 days and opens
--     offline with a PIN (decision #2). One row per person per phone, so
--     a shared phone has one row per agent (decision #1).
--     The PIN never leaves the phone, so it is not stored here.
CREATE TABLE field_session (
    session_id    UUID PRIMARY KEY,
    device_id     UUID        NOT NULL,                -- random id stored on the phone at install
    user_id       INT         NOT NULL REFERENCES app_user(user_id),
    device_label  VARCHAR(60),                         -- e.g. "Tecno Pop 5, Chrome"
    token_hash    CHAR(64)    NOT NULL UNIQUE,         -- SHA-256 of the token; raw token only on the phone
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen_at  TIMESTAMPTZ,
    expires_at    TIMESTAMPTZ NOT NULL,
    revoked_at    TIMESTAMPTZ,                         -- admin "sign out this phone" (lost phone)
    revoked_by    INT REFERENCES app_user(user_id)
);
CREATE INDEX field_session_user_idx ON field_session (user_id);

-- B2. sync_log: one row per sync. This is the proof for the acceptance
--     test: "10 received, 10 new, 0 duplicates".
CREATE TABLE sync_log (
    sync_id             BIGSERIAL PRIMARY KEY,
    session_id          UUID NOT NULL REFERENCES field_session(session_id),
    started_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    finished_at         TIMESTAMPTZ,
    entries_received    INT NOT NULL DEFAULT 0,
    entries_new         INT NOT NULL DEFAULT 0,
    entries_duplicate   INT NOT NULL DEFAULT 0,      -- already had it; skipped safely
    entries_updated     INT NOT NULL DEFAULT 0,
    conflicts_created   INT NOT NULL DEFAULT 0,
    photos_confirmed    INT NOT NULL DEFAULT 0
);

-- B3. entry_ai: the AI's summary of an entry. Written only AFTER an admin
--     approves the entry (decision #13). Gets text and numbers, never photos
--     or names.
CREATE TABLE entry_ai (
    entry_id          UUID PRIMARY KEY REFERENCES field_entry(entry_id) ON DELETE CASCADE,
    summary           VARCHAR(500) NOT NULL,
    tags              TEXT[] NOT NULL DEFAULT '{}',
    newsletter_score  SMALLINT CHECK (newsletter_score BETWEEN 0 AND 100),
    model_id          VARCHAR(80) NOT NULL,
    call_id           BIGINT REFERENCES ai_call_log(call_id),
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- B4. ai_job: AI work runs only when something asks for it (decision #13).
--     Triggers: an approval, an admin's button, a coach question, or the
--     first admin visit after a weekly or biweekly period ends. No cron.
--     Workers claim jobs with FOR UPDATE SKIP LOCKED, so two Beanstalk
--     servers never run the same job twice.
CREATE TABLE ai_job (
    job_id        BIGSERIAL PRIMARY KEY,
    job_type      VARCHAR(20) NOT NULL CHECK (job_type IN
                  ('entry_summary', 'supporter_email', 'weekly_digest',
                   'newsletter_draft', 'coach_answer')),
    entity_id     VARCHAR(50),                         -- entry UUID, question UUID, newsletter id...
    status        VARCHAR(8)  NOT NULL DEFAULT 'queued'
                  CHECK (status IN ('queued', 'running', 'done', 'failed')),
    attempts      SMALLINT    NOT NULL DEFAULT 0,
    run_after     TIMESTAMPTZ NOT NULL DEFAULT now(),  -- retry with a delay when Bedrock is down
    requested_by  INT REFERENCES app_user(user_id),    -- NULL = automatic
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    started_at    TIMESTAMPTZ,
    finished_at   TIMESTAMPTZ,
    error         VARCHAR(300)
);
-- Only one open job per thing, so double-clicking Approve can't queue it twice.
CREATE UNIQUE INDEX ai_job_one_open_idx ON ai_job (job_type, entity_id)
    WHERE status IN ('queued', 'running');
CREATE INDEX ai_job_next_idx ON ai_job (run_after) WHERE status = 'queued';

-- B5. project_supporter: which donors/partners fund which project, so an
--     approved entry can produce a draft update to THEM (decision #12a).
CREATE TABLE project_supporter (
    project_id        INT NOT NULL REFERENCES project(project_id),
    contact_id        INT NOT NULL REFERENCES contact(contact_id),
    relationship      VARCHAR(10) NOT NULL CHECK (relationship IN ('funder', 'partner')),
    receives_updates  BOOLEAN NOT NULL DEFAULT true,
    since             DATE,
    PRIMARY KEY (project_id, contact_id)
);


-- =====================================================================
-- C. COLUMNS added to existing tables
-- =====================================================================

-- C1. Field agents get their own role (also in the OKR spec).
--     Change the CHECK on app_user.role in schema.sql to:
--     CHECK (role IN ('admin', 'editor', 'viewer', 'field'))

-- C2. field_entry
ALTER TABLE field_entry
    ADD COLUMN session_id            UUID REFERENCES field_session(session_id), -- which phone + person sent it
    ADD COLUMN location_source       VARCHAR(16) NOT NULL DEFAULT 'gps'
                                     CHECK (location_source IN ('gps', 'project_default')), -- decision #8
    ADD COLUMN feature_in_newsletter BOOLEAN NOT NULL DEFAULT false,   -- reviewer's tick
    ADD COLUMN updated_by            INT REFERENCES app_user(user_id), -- last editor; version++ on every edit
    -- SHA-256 of the entry's content as the phone sent it. If a sync response
    -- is lost and the phone retries, the hash matches and the server answers
    -- "duplicate" instead of mistaking the retry for a conflict.
    ADD COLUMN payload_sha256        CHAR(64);
-- Notes for field_entry (no change needed, just confirm):
--   * version INT NOT NULL DEFAULT 1. The phone sends the version it last
--     saw; if the server's is higher, that's a same_entry conflict.
--   * people_served stays a single total (decision #6).
--   * entry_type values: 'visit', 'people_served', 'business_metrics', 'story'.
--   * Pillar is NOT stored on the entry: it comes from the project or
--     business (3NF). The form shows it filled in automatically.
CREATE INDEX field_entry_review_idx ON field_entry (review_status, recorded_at);

-- C3. photo
ALTER TABLE photo
    ADD COLUMN has_people  BOOLEAN  NOT NULL DEFAULT true,   -- "No people in photo" toggle skips consent
    ADD COLUMN height_px   SMALLINT,                         -- with width_px, stops page jumping on slow loads
    ADD COLUMN sha256      CHAR(64);                         -- duplicate-photo flag
CREATE INDEX photo_sha256_idx ON photo (sha256);
-- upload_status values: 'pending', 'uploaded', 'failed'. alt_text = the agent's one-line caption.

-- C4. coach_question
ALTER TABLE coach_question
    ADD COLUMN lang     VARCHAR(3) NOT NULL DEFAULT 'en' CHECK (lang IN ('en', 'pis')),
    ADD COLUMN seen_at  TIMESTAMPTZ;   -- NULL + answered = show the badge (decision #14)

-- C5. email_log now also holds AI-drafted supporter updates that wait for approval.
ALTER TABLE email_log
    ADD COLUMN subject      VARCHAR(150),
    ADD COLUMN contact_id   INT  REFERENCES contact(contact_id),
    ADD COLUMN entry_id     UUID REFERENCES field_entry(entry_id),  -- the entry the update is about
    ADD COLUMN ai_drafted   BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN approved_by  INT REFERENCES app_user(user_id),
    ADD COLUMN approved_at  TIMESTAMPTZ;
-- email_log.status must allow: 'draft', 'approved', 'sent', 'failed', 'bounced'.
-- Nothing with status 'draft' is ever sent.

-- C6. ai_call_log.feature must allow:
--     'triage', 'draft_reply', 'entry_summary', 'supporter_email',
--     'weekly_digest', 'newsletter_draft', 'coach_answer'


-- =====================================================================
-- D. ALERT RULES for the review queue. Plain SQL rules, no AI, so they
--    are free and still work when Bedrock is down.
-- =====================================================================
INSERT INTO alert_rule (rule_key, severity, description) VALUES
  ('photo_missing_consent', 'red',    'Photo marked as showing people has no consent attached'),
  ('minor_no_guardian',     'red',    'Consent for a minor has no guardian name'),
  ('unresolved_conflict',   'red',    'Sync conflict waiting for an admin to choose a version'),
  ('entry_gps_far',         'yellow', 'Entry GPS is more than 5 km from its project or business'),
  ('revenue_spike',         'yellow', 'Monthly revenue is over 3x the business''s previous month'),
  ('duplicate_photo',       'yellow', 'Same photo (SHA-256) already uploaded on another entry'),
  ('review_queue_stale',    'yellow', 'Entry pending review for more than 3 days'),
  ('field_staff_inactive',  'yellow', 'Field agent has no entry in 21 days')
ON CONFLICT (rule_key) DO NOTHING;


-- =====================================================================
-- E. VIEWS: the public site reads only these, so it can only ever show
--    approved data. Each number carries its own as-of date.
-- =====================================================================

-- E1. Headline results.
CREATE VIEW v_public_results AS
WITH approved AS (
    SELECT * FROM field_entry WHERE review_status = 'approved'
),
latest_metrics AS (           -- each business's most recent approved month
    SELECT DISTINCT ON (a.business_id)
           a.business_id, m.employee_count, m.reporting_month
    FROM approved a
    JOIN business_metric m ON m.entry_id = a.entry_id
    ORDER BY a.business_id, m.reporting_month DESC
)
SELECT 'people_served' AS metric,
       COALESCE(SUM(people_served), 0)::NUMERIC AS value,
       MAX(entry_date) AS as_of
FROM approved
UNION ALL
SELECT 'site_visits', COUNT(*), MAX(entry_date)
FROM approved WHERE entry_type = 'visit'
UNION ALL
SELECT 'people_employed', COALESCE(SUM(employee_count), 0), MAX(reporting_month)
FROM latest_metrics
UNION ALL
SELECT 'businesses_reporting', COUNT(*), MAX(reporting_month)
FROM latest_metrics;

-- E2. Impact map points. Uses the PROJECT or BUSINESS location, never the
--     entry's own GPS (a visit's GPS could be someone's home).
CREATE VIEW v_map_points AS
SELECT 'project' AS kind, p.project_id AS id, p.name, p.slug,
       p.latitude, p.longitude,
       COUNT(e.entry_id) AS approved_entries,
       MAX(e.entry_date) AS as_of
FROM project p
JOIN field_entry e ON e.project_id = p.project_id AND e.review_status = 'approved'
WHERE p.is_public
GROUP BY p.project_id
UNION ALL
SELECT 'business', b.business_id, b.name, b.slug,
       b.latitude, b.longitude,
       COUNT(e.entry_id), MAX(e.entry_date)
FROM business b
JOIN field_entry e ON e.business_id = b.business_id AND e.review_status = 'approved'
WHERE b.is_public
GROUP BY b.business_id;

-- E3. Photos the public site may show: approved entry, not withdrawn, and
--     either no people in it or every consent allows the website and none
--     has been withdrawn.
CREATE VIEW v_public_photos AS
SELECT ph.*
FROM photo ph
JOIN field_entry e ON e.entry_id = ph.entry_id AND e.review_status = 'approved'
WHERE ph.upload_status = 'uploaded'
  AND NOT ph.is_withdrawn
  AND (
        NOT ph.has_people
     OR (
            EXISTS (SELECT 1 FROM photo_consent pc WHERE pc.photo_id = ph.photo_id)
        AND NOT EXISTS (
            SELECT 1
            FROM photo_consent pc
            JOIN consent_record c ON c.consent_id = pc.consent_id
            WHERE pc.photo_id = ph.photo_id
              AND (NOT c.allow_website OR c.withdrawn_at IS NOT NULL)
        )
     )
  );
