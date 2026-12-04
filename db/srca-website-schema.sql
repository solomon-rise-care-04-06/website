-- =====================================================================
-- db/srca-website-schema.sql: SRCA database (Solomon Rise & Care Association)
--
-- Generated from the "3rd Normal Form w IDs" tab of
-- INTEX_Database_Normalization_4-06.xlsx (55 tables, 3NF) and matches the
-- Lucid ERD "SRCA Database ERD". Primary keys, foreign keys and unique keys
-- come from the colour legend in that tab. Required columns, defaults and
-- allowed values are the team's decisions from the field app plan.
-- Tested on PostgreSQL 16.
--
-- Key rule: rows the PHONE creates offline (field_entry, photo, story,
-- consent_record, coach_question, field_session) use UUIDs made on the
-- phone, so a retried sync can never create a duplicate. Rows the server
-- creates use SERIAL ids.
--
-- Sections: 1 extensions · 2 tables (parents first) · 3 indexes ·
--           4 reference data · 5 public views · 6 contact status trigger
-- Sample data lives in db/seed.sql, not here.
-- =====================================================================

-- 1. Extensions
CREATE EXTENSION IF NOT EXISTS citext;    -- case-insensitive email matching

-- 2. Tables

-- Browser sessions for connect-pg-simple. Field device sessions use field_session.
CREATE TABLE public."session" (
    sid                    VARCHAR PRIMARY KEY,
    sess                   JSON NOT NULL,
    expire                 TIMESTAMP(6) NOT NULL
);

-- province: DESIGN: lookup table added so Project/Business/Staff Province can only hold valid provinces.
CREATE TABLE province (
    province_id            SMALLSERIAL PRIMARY KEY,
    name                   VARCHAR(50) NOT NULL UNIQUE
);

-- pillar: pillar_id replaces Pillar Name; name stays UNIQUE. description and goals feed the Our Work pages.
CREATE TABLE pillar (
    pillar_id              SMALLSERIAL PRIMARY KEY,
    name                   VARCHAR(50) NOT NULL UNIQUE,
    slug                   VARCHAR(50) NOT NULL UNIQUE,
    sort_order             SMALLINT NOT NULL DEFAULT 0,
    description            VARCHAR(300),
    goals                  TEXT
);

-- support_type: DESIGN: lookup table added so Type of Support can only hold the 5 valid values.
CREATE TABLE support_type (
    support_type_id        SMALLSERIAL PRIMARY KEY,
    name                   VARCHAR(30) NOT NULL UNIQUE
);

-- rubric_criterion: criterion_id replaces Rubric Criterion; name stays UNIQUE. One shared rubric for all university projects.
CREATE TABLE rubric_criterion (
    criterion_id           SMALLSERIAL PRIMARY KEY,
    name                   VARCHAR(60) NOT NULL UNIQUE,
    description            VARCHAR(300),
    max_points             SMALLINT NOT NULL CHECK (max_points > 0)
);

-- organization: org_id replaces Organization Name (names change and can repeat).
CREATE TABLE organization (
    org_id                 SERIAL PRIMARY KEY,
    name                   VARCHAR(150) NOT NULL,
    org_type               VARCHAR(16),
    website                VARCHAR(200),
    country_code           CHAR(2),
    is_public_partner      BOOLEAN NOT NULL DEFAULT false,
    created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ai_call_log: call_id replaces (Feature, Call At).
CREATE TABLE ai_call_log (
    call_id                BIGSERIAL PRIMARY KEY,
    feature                VARCHAR(16) NOT NULL CHECK (feature IN ('triage', 'draft_reply', 'entry_summary', 'supporter_email', 'weekly_digest', 'newsletter_draft', 'coach_answer', 'conflict_merge')),
    model_id               VARCHAR(80) NOT NULL,
    input_tokens           INT,
    output_tokens          INT,
    cost_usd               NUMERIC(8,5),
    status                 VARCHAR(8) NOT NULL CHECK (status IN ('ok', 'error', 'timeout')),
    error_message          VARCHAR(300),
    created_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- alert_rule: rule_id replaces Alert Rule; rule_key stays UNIQUE.
CREATE TABLE alert_rule (
    rule_id                SMALLSERIAL PRIMARY KEY,
    rule_key               VARCHAR(30) NOT NULL UNIQUE,
    severity               VARCHAR(6) NOT NULL CHECK (severity IN ('red', 'yellow')),
    description            VARCHAR(200)
);

-- content_block: block_id replaces (Page, Block); the pair stays UNIQUE.
CREATE TABLE content_block (
    block_id               SERIAL PRIMARY KEY,
    page_key               VARCHAR(60) NOT NULL,
    block_key              VARCHAR(60) NOT NULL,
    label                  VARCHAR(100) NOT NULL,
    max_length             INT,
    UNIQUE (page_key, block_key)
);

-- team_member: team_member_id replaces Name.
CREATE TABLE team_member (
    team_member_id         SERIAL PRIMARY KEY,
    full_name              VARCHAR(100) NOT NULL,
    title                  VARCHAR(100),
    bio                    VARCHAR(600),
    photo_s3_key           VARCHAR(300),
    is_board               BOOLEAN NOT NULL DEFAULT false,
    is_named_contact       BOOLEAN NOT NULL DEFAULT false,
    contact_for_type       VARCHAR(16),
    public_email           VARCHAR(255),
    sort_order             SMALLINT NOT NULL DEFAULT 0
);

-- exchange_rate: Natural key kept: one row per date is simple and stable.
CREATE TABLE exchange_rate (
    rate_date              DATE PRIMARY KEY,
    usd_per_sbd            NUMERIC(10,6) NOT NULL CHECK (usd_per_sbd > 0),
    source                 VARCHAR(60) NOT NULL,
    fetched_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- page_view_daily: Natural composite key kept: (date, path) is simple and stable.
CREATE TABLE page_view_daily (
    view_date              DATE,
    path                   VARCHAR(200),
    views                  INT NOT NULL DEFAULT 0 CHECK (views >= 0),
    PRIMARY KEY (view_date, path)
);

-- app_user: From STAFF. user_id replaces Staff Email as PK; email stays UNIQUE. Named app_user because user is reserved in PostgreSQL.
CREATE TABLE app_user (
    user_id                SERIAL PRIMARY KEY,
    email                  CITEXT NOT NULL UNIQUE,
    full_name              VARCHAR(100) NOT NULL,
    role                   VARCHAR(10) NOT NULL CHECK (role IN ('admin', 'editor', 'viewer', 'field')),
    password_hash          VARCHAR(100),
    mfa_secret_enc         TEXT,
    mfa_enabled            BOOLEAN NOT NULL DEFAULT false,
    province_id            SMALLINT REFERENCES province(province_id),
    is_active              BOOLEAN NOT NULL DEFAULT true,
    last_login_at          TIMESTAMPTZ,
    created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- project: project_id replaces Project Name; pillar_id and province_id replace text values.
CREATE TABLE project (
    project_id             SERIAL PRIMARY KEY,
    pillar_id              SMALLINT NOT NULL REFERENCES pillar(pillar_id),
    name                   VARCHAR(120) NOT NULL,
    slug                   VARCHAR(120) NOT NULL UNIQUE,
    summary                VARCHAR(300),
    province_id            SMALLINT REFERENCES province(province_id),
    latitude               NUMERIC(9,6) CHECK (latitude BETWEEN -90 AND 90),
    longitude              NUMERIC(9,6) CHECK (longitude BETWEEN -180 AND 180),
    start_date             DATE,
    status                 VARCHAR(12),
    is_public              BOOLEAN NOT NULL DEFAULT true,
    created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- university_project: uproject_id replaces Title.
CREATE TABLE university_project (
    uproject_id            SERIAL PRIMARY KEY,
    pillar_id              SMALLINT REFERENCES pillar(pillar_id),
    title                  VARCHAR(150) NOT NULL,
    problem_statement      TEXT NOT NULL,
    skills_needed          VARCHAR(300),
    funding_usd            NUMERIC(10,2),
    apply_by               DATE,
    -- open: taking applications; closed: not taking any; funded: a team was
    -- chosen and the work is under way (migration 004).
    status                 VARCHAR(12) NOT NULL DEFAULT 'open'
                           CONSTRAINT university_project_status_check CHECK (status IN ('open', 'closed', 'funded')),
    created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- audit_log: audit_id replaces the 4-part natural key. user_id has no
-- foreign key (migration 011): the log is append-only, so a deleted staff
-- account's rows keep its number, and its 'account_delete' row says who it was.
CREATE TABLE audit_log (
    audit_id               BIGSERIAL PRIMARY KEY,
    user_id                INT,
    action                 VARCHAR(20) NOT NULL,
    table_name             VARCHAR(50) NOT NULL,
    record_id              VARCHAR(50),
    details                JSONB,
    ip_address             INET,
    created_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- field_session: Session ID kept as PK (UUID made on the phone). The raw token stays on the phone; only its hash is stored (UNIQUE).
CREATE TABLE field_session (
    session_id             UUID PRIMARY KEY,
    device_id              UUID NOT NULL,
    user_id                INT NOT NULL REFERENCES app_user(user_id),
    device_label           VARCHAR(60),
    token_hash             CHAR(64) NOT NULL UNIQUE,   -- SHA-256 of the token; the raw token stays on the phone
    created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen_at           TIMESTAMPTZ,
    expires_at             TIMESTAMPTZ NOT NULL,
    revoked_at             TIMESTAMPTZ,
    revoked_by             INT REFERENCES app_user(user_id)
);

-- consent_record: Consent ID kept as PK (UUID made on the phone, offline), so a retried sync cannot duplicate a consent.
CREATE TABLE consent_record (
    consent_id             UUID PRIMARY KEY,   -- made on the phone
    person_name            VARCHAR(100) NOT NULL,
    is_minor               BOOLEAN NOT NULL DEFAULT false,
    guardian_name          VARCHAR(100),
    method                 VARCHAR(16) NOT NULL CHECK (method IN ('verbal', 'signed_paper', 'thumbprint')),
    allow_website          BOOLEAN NOT NULL DEFAULT false,
    allow_newsletter       BOOLEAN NOT NULL DEFAULT false,
    evidence_s3_key        VARCHAR(300),
    given_at               TIMESTAMPTZ NOT NULL,
    recorded_by            INT NOT NULL REFERENCES app_user(user_id),
    withdrawn_at           TIMESTAMPTZ,
    withdrawn_by           INT REFERENCES app_user(user_id),
    withdrawn_reason       VARCHAR(200),
    CONSTRAINT consent_minor_needs_guardian CHECK (NOT is_minor OR guardian_name IS NOT NULL)
);

-- contact: contact_id replaces Contact Email; email stays UNIQUE for repeat-submitter matching. DESIGN: status holds the current stage (the CRM filters on it); contact_status_history is the log. A trigger writes a history row on every status change, so the two can never disagree.
CREATE TABLE contact (
    contact_id             SERIAL PRIMARY KEY,
    email                  CITEXT NOT NULL UNIQUE,
    first_name             VARCHAR(60),
    last_name              VARCHAR(60),
    phone                  VARCHAR(30),
    org_id                 INT REFERENCES organization(org_id),
    role_title             VARCHAR(100),
    country_code           CHAR(2),
    state_region           VARCHAR(50),
    contact_type           VARCHAR(16),
    status                 VARCHAR(16) NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'contacted', 'in_conversation', 'partner_donor', 'closed')),
    owner_user_id          INT REFERENCES app_user(user_id),
    consent_to_contact     BOOLEAN NOT NULL DEFAULT false,
    consent_at             TIMESTAMPTZ,
    newsletter_opt_in      BOOLEAN NOT NULL DEFAULT false,
    unsubscribed_at        TIMESTAMPTZ,
    unsubscribe_token      UUID DEFAULT gen_random_uuid() UNIQUE,
    -- How they joined the newsletter list (migration 006): the inquiry
    -- form's checkbox, the /news signup box, or added by staff.
    newsletter_source      VARCHAR(16) CHECK (newsletter_source IN ('inquiry', 'signup', 'staff')),
    public_thanks_ok       BOOLEAN NOT NULL DEFAULT false,
    created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- alert: alert_id replaces the 4-part key.
CREATE TABLE alert (
    alert_id               SERIAL PRIMARY KEY,
    rule_id                SMALLINT NOT NULL REFERENCES alert_rule(rule_id),
    entity_type            VARCHAR(20) NOT NULL,
    entity_id              VARCHAR(50) NOT NULL,
    message                VARCHAR(300),
    created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
    resolved_at            TIMESTAMPTZ,
    resolved_by            INT REFERENCES app_user(user_id)
);

-- ai_digest: digest_id replaces Created At. Replaces daily_digest: weekly or on-demand summaries.
CREATE TABLE ai_digest (
    digest_id              SERIAL PRIMARY KEY,
    period_start           DATE NOT NULL,
    period_end             DATE NOT NULL,
    summary_text           TEXT NOT NULL,
    model_id               VARCHAR(80) NOT NULL,
    requested_by           INT REFERENCES app_user(user_id),
    created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ai_digest_period_order CHECK (period_end >= period_start)
);

-- newsletter: newsletter_id replaces Period Start.
CREATE TABLE newsletter (
    newsletter_id          SERIAL PRIMARY KEY,
    period_start           DATE NOT NULL,
    period_end             DATE NOT NULL,
    subject                VARCHAR(150),
    body_html              TEXT,
    status                 VARCHAR(10) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'sent')),
    ai_generated           BOOLEAN NOT NULL DEFAULT false,
    approved_by            INT REFERENCES app_user(user_id),
    approved_at            TIMESTAMPTZ,
    sent_at                TIMESTAMPTZ,
    created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
    -- The public /news page (db/migrations/001_newsletter_news_page.sql adds
    -- these to an existing database). slug comes from the period on approval.
    slug                   VARCHAR(120) UNIQUE,
    summary                VARCHAR(300),
    recipient_count        INT CHECK (recipient_count >= 0),
    web_published_at       TIMESTAMPTZ,
    web_hidden_at          TIMESTAMPTZ,
    web_hidden_by          INT REFERENCES app_user(user_id),
    web_hidden_reason      VARCHAR(200),
    CONSTRAINT newsletter_period_order CHECK (period_end >= period_start),
    CONSTRAINT newsletter_period_unique UNIQUE (period_start, period_end),
    -- Only an approved (or sent) issue with a slug and an approver can be on /news.
    CONSTRAINT newsletter_web_needs_approval CHECK (web_published_at IS NULL
        OR (status IN ('approved', 'sent') AND slug IS NOT NULL AND approved_by IS NOT NULL)),
    CONSTRAINT newsletter_hidden_needs_published CHECK (web_hidden_at IS NULL OR web_published_at IS NOT NULL),
    CONSTRAINT newsletter_hidden_together CHECK ((web_hidden_at IS NULL) = (web_hidden_by IS NULL))
);

-- content_version: version_id replaces (Page, Block, Created At).
CREATE TABLE content_version (
    version_id             SERIAL PRIMARY KEY,
    block_id               INT NOT NULL REFERENCES content_block(block_id) ON DELETE CASCADE,
    body                   TEXT NOT NULL,
    status                 VARCHAR(10) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
    created_by             INT NOT NULL REFERENCES app_user(user_id),
    created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
    published_by           INT REFERENCES app_user(user_id),
    published_at           TIMESTAMPTZ
);

-- governance_document: document_id replaces Title.
CREATE TABLE governance_document (
    document_id            SERIAL PRIMARY KEY,
    title                  VARCHAR(150) NOT NULL,
    doc_type               VARCHAR(16) NOT NULL,
    fiscal_year            SMALLINT,
    s3_key                 VARCHAR(300) NOT NULL,
    file_bytes             INT,
    is_public              BOOLEAN NOT NULL DEFAULT false,
    uploaded_by            INT REFERENCES app_user(user_id),
    published_at           TIMESTAMPTZ
);

-- playbook_card: card_id replaces Card Code as PK; card_code stays UNIQUE so staff and the coach can refer to cards by code. Text moved to playbook_card_text.
CREATE TABLE playbook_card (
    card_id                SERIAL PRIMARY KEY,
    card_code              VARCHAR(10) NOT NULL UNIQUE,
    topic                  VARCHAR(20) NOT NULL,
    sort_order             SMALLINT NOT NULL DEFAULT 0,
    version                INT NOT NULL DEFAULT 1,
    is_active              BOOLEAN NOT NULL DEFAULT true,
    updated_by             INT REFERENCES app_user(user_id),
    updated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- business: business_id replaces Business Name. DESIGN: project_id links each business to the SRCA project that started it (a project can start many businesses). self_sustain_target_sbd and target_date drive the "progress toward self-sustaining" bar.
CREATE TABLE business (
    business_id            SERIAL PRIMARY KEY,
    project_id             INT NOT NULL REFERENCES project(project_id),
    pillar_id              SMALLINT NOT NULL REFERENCES pillar(pillar_id),
    name                   VARCHAR(120) NOT NULL,
    slug                   VARCHAR(120) NOT NULL UNIQUE,
    what_it_does           VARCHAR(300),
    province_id            SMALLINT REFERENCES province(province_id),
    latitude               NUMERIC(9,6) CHECK (latitude BETWEEN -90 AND 90),
    longitude              NUMERIC(9,6) CHECK (longitude BETWEEN -180 AND 180),
    start_date             DATE,
    self_sustain_target_sbd NUMERIC(12,2) CHECK (self_sustain_target_sbd >= 0),   -- monthly revenue that covers all costs
    target_date            DATE,
    status                 VARCHAR(16),
    is_public              BOOLEAN NOT NULL DEFAULT true,
    created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- business_version: NEW. version_id replaces (Business, Created At). Draft, publish and version history for business profiles.
CREATE TABLE business_version (
    version_id             SERIAL PRIMARY KEY,
    business_id            INT NOT NULL REFERENCES business(business_id) ON DELETE CASCADE,
    what_it_does           VARCHAR(300),
    status                 VARCHAR(10) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
    created_by             INT NOT NULL REFERENCES app_user(user_id),
    created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
    published_by           INT REFERENCES app_user(user_id),
    published_at           TIMESTAMPTZ
);

-- sync_log: sync_id replaces (Session ID, Started At). Proof for the acceptance test: received / new / duplicates per sync.
CREATE TABLE sync_log (
    sync_id                BIGSERIAL PRIMARY KEY,
    session_id             UUID NOT NULL REFERENCES field_session(session_id),
    started_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
    finished_at            TIMESTAMPTZ,
    entries_received       INT NOT NULL DEFAULT 0,
    entries_new            INT NOT NULL DEFAULT 0,
    entries_duplicate      INT NOT NULL DEFAULT 0,
    entries_updated        INT NOT NULL DEFAULT 0,
    conflicts_created      INT NOT NULL DEFAULT 0,
    photos_confirmed       INT NOT NULL DEFAULT 0
);

-- project_supporter: Bridge table: project_id + contact_id replace (Project Name, Supporter Contact Email).
CREATE TABLE project_supporter (
    project_id             INT REFERENCES project(project_id),
    contact_id             INT REFERENCES contact(contact_id),
    relationship           VARCHAR(10) NOT NULL CHECK (relationship IN ('donor', 'funder', 'partner')),
    receives_updates       BOOLEAN NOT NULL DEFAULT true,
    since                  DATE,
    PRIMARY KEY (project_id, contact_id)
);

-- contact_status_history: history_id replaces (Contact Email, Changed At). Rows are written by a trigger on contact.status, never by hand.
CREATE TABLE contact_status_history (
    history_id             SERIAL PRIMARY KEY,
    contact_id             INT NOT NULL REFERENCES contact(contact_id) ON DELETE CASCADE,
    from_status            VARCHAR(16),
    to_status              VARCHAR(16) NOT NULL,
    changed_by             INT REFERENCES app_user(user_id),
    changed_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- contact_note: note_id replaces (Contact Email, Created At).
CREATE TABLE contact_note (
    note_id                SERIAL PRIMARY KEY,
    contact_id             INT NOT NULL REFERENCES contact(contact_id) ON DELETE CASCADE,
    author_id              INT NOT NULL REFERENCES app_user(user_id),
    body                   TEXT NOT NULL,
    created_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- inquiry: inquiry_id replaces (Contact Email, Submitted At).
CREATE TABLE inquiry (
    inquiry_id             SERIAL PRIMARY KEY,
    contact_id             INT NOT NULL REFERENCES contact(contact_id),
    inquiry_type           VARCHAR(16) NOT NULL CHECK (inquiry_type IN ('donor', 'funder', 'university', 'business', 'volunteer_mentor', 'other')),
    giving_range           VARCHAR(12),
    university_program     VARCHAR(150),
    message                TEXT NOT NULL,
    source_page            VARCHAR(200) NOT NULL,
    is_spam                BOOLEAN NOT NULL DEFAULT false,
    ip_hash                CHAR(64),
    submitted_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
    auto_reply_sent_at     TIMESTAMPTZ,
    first_response_at      TIMESTAMPTZ
);

-- Approval and the project or business created from a contact inquiry.
CREATE TABLE inquiry_work (
    inquiry_id             INT PRIMARY KEY REFERENCES inquiry(inquiry_id) ON DELETE CASCADE,
    approved_by            INT NOT NULL REFERENCES app_user(user_id),
    approved_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
    project_id             INT UNIQUE REFERENCES project(project_id),
    business_id            INT UNIQUE REFERENCES business(business_id),
    converted_by           INT REFERENCES app_user(user_id),
    converted_at           TIMESTAMPTZ,
    CONSTRAINT inquiry_work_conversion_check CHECK (
      (num_nonnulls(project_id, business_id, converted_by, converted_at) = 0)
      OR (num_nonnulls(project_id, business_id) = 1 AND converted_by IS NOT NULL AND converted_at IS NOT NULL)
    )
);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'srca_app') THEN
    GRANT SELECT, INSERT, UPDATE ON TABLE inquiry_work TO srca_app;
    GRANT SELECT, INSERT ON TABLE project, business TO srca_app;
    GRANT USAGE, SELECT ON SEQUENCE project_project_id_seq, business_business_id_seq TO srca_app;
  END IF;
END $$;

-- Deleting unused staff accounts (migration 011, lib/staff-delete.js).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'srca_app') THEN
    GRANT DELETE ON TABLE app_user, field_session TO srca_app;
  END IF;
END $$;

-- university_application: application_id replaces (Project, Team Lead); team lead becomes contact_id. Scores moved to application_score (one row per criterion per reviewer).
CREATE TABLE university_application (
    application_id         SERIAL PRIMARY KEY,
    uproject_id            INT NOT NULL REFERENCES university_project(uproject_id) ON DELETE CASCADE,
    contact_id             INT NOT NULL REFERENCES contact(contact_id),
    team_size              SMALLINT,
    proposal               TEXT,
    status                 VARCHAR(12) NOT NULL DEFAULT 'submitted'
                           CONSTRAINT university_application_status_check CHECK (status IN ('submitted', 'approved', 'rejected', 'withdrawn')),
    submitted_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
    -- The contact-form inquiry this application came in with (migration 004),
    -- so staff review it on /admin/inquiries/:id. One application per inquiry.
    inquiry_id             INT REFERENCES inquiry(inquiry_id) ON DELETE SET NULL
                           CONSTRAINT university_application_inquiry_unique UNIQUE,
    decided_by             INT REFERENCES app_user(user_id),
    decided_at             TIMESTAMPTZ,
    decision_note          VARCHAR(500)
);

-- application_score: NEW. score_id replaces the 4-part key; (application_id, criterion_id, reviewer_id) stays UNIQUE.
CREATE TABLE application_score (
    score_id               SERIAL PRIMARY KEY,
    application_id         INT NOT NULL REFERENCES university_application(application_id) ON DELETE CASCADE,
    criterion_id           SMALLINT NOT NULL REFERENCES rubric_criterion(criterion_id),
    reviewer_id            INT NOT NULL REFERENCES app_user(user_id),
    score                  NUMERIC(4,1) NOT NULL CHECK (score >= 0),   -- app also checks score <= rubric_criterion.max_points
    comment                VARCHAR(300),
    scored_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (application_id, criterion_id, reviewer_id)
);

-- milestone: NEW. milestone_id replaces (Application, Milestone Number); that pair stays UNIQUE. Funding is released per milestone after its progress report is approved.
CREATE TABLE milestone (
    milestone_id           SERIAL PRIMARY KEY,
    application_id         INT NOT NULL REFERENCES university_application(application_id) ON DELETE CASCADE,
    milestone_no           SMALLINT NOT NULL CHECK (milestone_no >= 1),
    title                  VARCHAR(120) NOT NULL,
    due_date               DATE,
    funding_usd            NUMERIC(10,2) NOT NULL DEFAULT 0 CHECK (funding_usd >= 0),
    -- open -> reported (team sent its progress report) -> approved (staff
    -- accepted it) -> released (money sent). Migration 004.
    status                 VARCHAR(10) NOT NULL DEFAULT 'open'
                           CONSTRAINT milestone_status_check CHECK (status IN ('open', 'reported', 'approved', 'released')),
    funds_released_at      TIMESTAMPTZ,
    released_by            INT REFERENCES app_user(user_id),
    progress_report        TEXT,
    report_submitted_at    TIMESTAMPTZ,
    report_approved_by     INT REFERENCES app_user(user_id),
    report_approved_at     TIMESTAMPTZ,
    UNIQUE (application_id, milestone_no)
);

-- The app's own role reads and changes the university board (/admin/projects,
-- lib/university.js; the public site's form adds applications). Skipped where
-- the role doesn't exist, e.g. a laptop. Same grants as migration 004.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'srca_app') THEN
    GRANT SELECT ON TABLE rubric_criterion TO srca_app;
    GRANT SELECT, INSERT, UPDATE ON TABLE university_project, university_application, application_score, milestone TO srca_app;
    GRANT USAGE, SELECT ON SEQUENCE university_project_uproject_id_seq, university_application_application_id_seq,
      application_score_score_id_seq, milestone_milestone_id_seq TO srca_app;
  END IF;
END $$;

-- fund_allocation: allocation_id replaces (Year, Category, Pillar); that combination stays UNIQUE.
CREATE TABLE fund_allocation (
    allocation_id          SERIAL PRIMARY KEY,
    fiscal_year            SMALLINT NOT NULL,
    category               VARCHAR(16) NOT NULL,
    pillar_id              SMALLINT REFERENCES pillar(pillar_id),
    amount_usd             NUMERIC(12,2) NOT NULL CHECK (amount_usd >= 0),
    source_document_id     INT REFERENCES governance_document(document_id),
    UNIQUE (fiscal_year, category, pillar_id)
);

-- playbook_card_text: Composite PK (card_id, lang): one row per card per language (en, pis).
CREATE TABLE playbook_card_text (
    card_id                INT REFERENCES playbook_card(card_id) ON DELETE CASCADE,
    lang                   VARCHAR(3) CHECK (lang IN ('en', 'pis')),
    title                  VARCHAR(100) NOT NULL,
    problem_signs          TEXT NOT NULL,
    what_to_say            TEXT NOT NULL,
    exercise               TEXT NOT NULL,
    PRIMARY KEY (card_id, lang)
);

-- field_entry: Entry ID kept as the PK (UUID made on the phone, so a retried sync cannot duplicate). Business metric columns moved to business_metric.
-- An entry is about a project OR a business, never both: a business entry's project comes from business.project_id, so storing it again would be a transitive dependency.
CREATE TABLE field_entry (
    entry_id               UUID PRIMARY KEY,   -- made on the phone, so a retried sync cannot duplicate
    project_id             INT REFERENCES project(project_id),
    business_id            INT REFERENCES business(business_id),
    session_id             UUID REFERENCES field_session(session_id),
    entry_type             VARCHAR(16) NOT NULL CHECK (entry_type IN ('visit', 'people_served', 'business_metrics', 'story')),
    entry_date             DATE NOT NULL,
    people_served          INT CHECK (people_served >= 0),
    latitude               NUMERIC(9,6) CHECK (latitude BETWEEN -90 AND 90),
    longitude              NUMERIC(9,6) CHECK (longitude BETWEEN -180 AND 180),
    location_source        VARCHAR(16) NOT NULL DEFAULT 'gps' CHECK (location_source IN ('gps', 'project_default')),
    gps_accuracy_m         NUMERIC(6,1),
    note                   TEXT,
    recorded_by            INT NOT NULL REFERENCES app_user(user_id),
    recorded_at            TIMESTAMPTZ NOT NULL,   -- phone time when saved
    synced_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
    review_status          VARCHAR(10) NOT NULL DEFAULT 'pending' CHECK (review_status IN ('pending', 'approved', 'rejected')),
    reviewed_by            INT REFERENCES app_user(user_id),
    reviewed_at            TIMESTAMPTZ,
    review_note            VARCHAR(300),
    feature_in_newsletter  BOOLEAN NOT NULL DEFAULT false,
    updated_by             INT REFERENCES app_user(user_id),
    version                INT NOT NULL DEFAULT 1 CHECK (version >= 1),
    payload_sha256         CHAR(64),   -- retry after a lost response = duplicate, not conflict
    updated_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT entry_project_or_business CHECK (num_nonnulls(project_id, business_id) = 1),
    CONSTRAINT entry_metrics_need_business CHECK (entry_type <> 'business_metrics' OR business_id IS NOT NULL)
);

-- coach_question: Question ID kept as PK (UUID made on the phone, so offline questions cannot duplicate).
CREATE TABLE coach_question (
    question_id            UUID PRIMARY KEY,   -- made on the phone
    asked_by               INT NOT NULL REFERENCES app_user(user_id),
    business_id            INT REFERENCES business(business_id),
    lang                   VARCHAR(3) NOT NULL DEFAULT 'en' CHECK (lang IN ('en', 'pis')),
    question_text          TEXT NOT NULL,
    answer_text            TEXT,
    helpful                BOOLEAN,
    asked_at               TIMESTAMPTZ NOT NULL,
    answered_at            TIMESTAMPTZ,
    seen_at                TIMESTAMPTZ
);

-- inquiry_pillar: Bridge table (multi-select).
CREATE TABLE inquiry_pillar (
    inquiry_id             INT REFERENCES inquiry(inquiry_id) ON DELETE CASCADE,
    pillar_id              SMALLINT REFERENCES pillar(pillar_id),
    PRIMARY KEY (inquiry_id, pillar_id)
);

-- inquiry_support_type: Bridge table (multi-select).
CREATE TABLE inquiry_support_type (
    inquiry_id             INT REFERENCES inquiry(inquiry_id) ON DELETE CASCADE,
    support_type_id        SMALLINT REFERENCES support_type(support_type_id),
    PRIMARY KEY (inquiry_id, support_type_id)
);

-- ai_triage: Shares inquiry's key: inquiry_id is both PK and FK (one triage per inquiry), so no extra ID is needed.
CREATE TABLE ai_triage (
    inquiry_id             INT PRIMARY KEY REFERENCES inquiry(inquiry_id) ON DELETE CASCADE,
    model_id               VARCHAR(80) NOT NULL,
    suggested_type         VARCHAR(16),
    suggested_pillar_id    SMALLINT REFERENCES pillar(pillar_id),
    suggested_value        VARCHAR(6) CHECK (suggested_value IN ('high', 'medium', 'low')),
    suggested_owner_id     INT REFERENCES app_user(user_id),
    spam_flag              BOOLEAN NOT NULL DEFAULT false,
    confidence             NUMERIC(3,2) CHECK (confidence BETWEEN 0 AND 1),
    draft_reply            TEXT,
    created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
    -- Migration 003 (CRM AI triage, lib/crm-ai.js):
    suggested_pillar_ids   SMALLINT[] NOT NULL DEFAULT '{}',
    status                 VARCHAR(8) NOT NULL DEFAULT 'ok' CONSTRAINT ai_triage_status_check CHECK (status IN ('ok', 'failed')),
    call_id                BIGINT REFERENCES ai_call_log(call_id) ON DELETE SET NULL,
    reason                 VARCHAR(300),
    decisions              JSONB NOT NULL DEFAULT '{}'
);

-- business_metric: DESIGN: subtype of field_entry (1:0..1). Only business_metrics entries have these columns, so splitting them out avoids mostly-empty columns.
CREATE TABLE business_metric (
    entry_id               UUID PRIMARY KEY REFERENCES field_entry(entry_id) ON DELETE CASCADE,
    reporting_month        DATE NOT NULL,
    employee_count         SMALLINT CHECK (employee_count >= 0),
    hours_worked           NUMERIC(7,1) CHECK (hours_worked >= 0),
    revenue_sbd            NUMERIC(12,2) CHECK (revenue_sbd >= 0),
    cogs_sbd               NUMERIC(12,2) CHECK (cogs_sbd >= 0),
    wages_sbd              NUMERIC(12,2) CHECK (wages_sbd >= 0),
    other_costs_sbd        NUMERIC(12,2) CHECK (other_costs_sbd >= 0),
    roadblocks             TEXT   -- internal only, never public
);

-- sync_conflict: conflict_id replaces (Entry ID, Detected At). conflict_type covers same_entry and same_business_month; other_entry_id is set only for the second.
CREATE TABLE sync_conflict (
    conflict_id            SERIAL PRIMARY KEY,
    conflict_type          VARCHAR(20) NOT NULL CHECK (conflict_type IN ('same_entry', 'same_business_month')),
    entry_id               UUID NOT NULL REFERENCES field_entry(entry_id),
    other_entry_id         UUID REFERENCES field_entry(entry_id),
    server_version         JSONB NOT NULL,
    incoming_version       JSONB NOT NULL,
    incoming_from          INT NOT NULL REFERENCES app_user(user_id),
    detected_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
    resolution             VARCHAR(16) CHECK (resolution IN ('kept_server', 'kept_incoming', 'merged')),
    resolved_by            INT REFERENCES app_user(user_id),
    resolved_at            TIMESTAMPTZ,
    CONSTRAINT conflict_other_entry_matches_type CHECK ((conflict_type = 'same_business_month') = (other_entry_id IS NOT NULL)),
    CONSTRAINT conflict_resolved_together CHECK ((resolved_at IS NULL) = (resolution IS NULL))
);

-- photo: Photo ID kept as PK (UUID made on the phone, so interrupted uploads can resume).
CREATE TABLE photo (
    photo_id               UUID PRIMARY KEY,   -- made on the phone
    entry_id               UUID NOT NULL REFERENCES field_entry(entry_id) ON DELETE CASCADE,
    s3_key                 VARCHAR(300) UNIQUE,
    thumb_s3_key           VARCHAR(300),
    width_px               SMALLINT,
    height_px              SMALLINT,
    sha256                 CHAR(64),
    has_people             BOOLEAN NOT NULL DEFAULT true,
    file_bytes             INT,
    alt_text               VARCHAR(250),
    upload_status          VARCHAR(10) NOT NULL DEFAULT 'pending' CHECK (upload_status IN ('pending', 'uploaded', 'failed')),
    is_withdrawn           BOOLEAN NOT NULL DEFAULT false,
    withdrawn_at           TIMESTAMPTZ,
    withdrawn_by           INT REFERENCES app_user(user_id),
    created_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- story: Story ID kept as PK (UUID made on the phone, or gen_random_uuid() in admin), so a retried sync cannot duplicate it.
CREATE TABLE story (
    story_id               UUID PRIMARY KEY,   -- made on the phone, or gen_random_uuid() in admin
    entry_id               UUID REFERENCES field_entry(entry_id),
    title                  VARCHAR(120) NOT NULL,
    body                   TEXT NOT NULL,
    language               VARCHAR(3) NOT NULL DEFAULT 'en' CHECK (language IN ('en', 'pis')),
    status                 VARCHAR(10) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'withdrawn')),
    published_by           INT REFERENCES app_user(user_id),
    published_at           TIMESTAMPTZ,
    created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- story_version: NEW. version_id replaces (Story, Created At). Draft, publish and version history for stories.
CREATE TABLE story_version (
    version_id             SERIAL PRIMARY KEY,
    story_id               UUID NOT NULL REFERENCES story(story_id) ON DELETE CASCADE,
    title                  VARCHAR(120) NOT NULL,
    body                   TEXT NOT NULL,
    status                 VARCHAR(10) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
    created_by             INT NOT NULL REFERENCES app_user(user_id),
    created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
    published_by           INT REFERENCES app_user(user_id),
    published_at           TIMESTAMPTZ
);

-- Drafts and publishing (lib/versions.js, migration 005): at most one open
-- draft and one published version per business, page text block and story;
-- older versions are 'archived' history. The database enforces it, so two
-- staff publishing at once can't leave two live versions.
CREATE UNIQUE INDEX business_version_one_draft     ON business_version (business_id) WHERE status = 'draft';
CREATE UNIQUE INDEX business_version_one_published ON business_version (business_id) WHERE status = 'published';
CREATE UNIQUE INDEX content_version_one_draft      ON content_version (block_id)     WHERE status = 'draft';
CREATE UNIQUE INDEX content_version_one_published  ON content_version (block_id)     WHERE status = 'published';
CREATE UNIQUE INDEX story_version_one_draft        ON story_version (story_id)       WHERE status = 'draft';
CREATE UNIQUE INDEX story_version_one_published    ON story_version (story_id)       WHERE status = 'published';

-- The app's own role edits drafts and publishes (/admin/content). No DELETE:
-- drafts are replaced or archived, never removed. Same grants as migration 005.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'srca_app') THEN
    GRANT SELECT ON TABLE content_block TO srca_app;
    GRANT SELECT, UPDATE ON TABLE business TO srca_app;
    GRANT SELECT, INSERT, UPDATE ON TABLE business_version, content_version, story_version TO srca_app;
    GRANT USAGE, SELECT ON SEQUENCE business_version_version_id_seq, content_version_version_id_seq,
      story_version_version_id_seq TO srca_app;
  END IF;
END $$;

-- email_log: email_id replaces the weak natural key.
CREATE TABLE email_log (
    email_id               SERIAL PRIMARY KEY,
    template               VARCHAR(16),
    to_address             CITEXT NOT NULL,
    contact_id             INT REFERENCES contact(contact_id),
    entry_id               UUID REFERENCES field_entry(entry_id),
    subject                VARCHAR(150),
    inquiry_id             INT REFERENCES inquiry(inquiry_id),
    newsletter_id          INT REFERENCES newsletter(newsletter_id),
    sent_by                INT REFERENCES app_user(user_id),
    body_text              TEXT,
    ses_message_id         VARCHAR(100),
    -- 'skipped' (migration 006): a newsletter recipient who unsubscribed
    -- after the issue was approved, before their email went out.
    status                 VARCHAR(10) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'sent', 'failed', 'bounced', 'skipped')),
    ai_drafted             BOOLEAN NOT NULL DEFAULT false,
    approved_by            INT REFERENCES app_user(user_id),
    approved_at            TIMESTAMPTZ,
    sent_at                TIMESTAMPTZ,
    opened_at              TIMESTAMPTZ
);

-- entry_ai: Shares field_entry's key (1:0..1). Written only after an entry is approved. call_id links the AI call that produced it.
CREATE TABLE entry_ai (
    entry_id               UUID PRIMARY KEY REFERENCES field_entry(entry_id) ON DELETE CASCADE,
    summary                VARCHAR(500) NOT NULL,
    newsletter_score       SMALLINT CHECK (newsletter_score BETWEEN 0 AND 100),
    model_id               VARCHAR(80) NOT NULL,
    call_id                BIGINT REFERENCES ai_call_log(call_id),
    created_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- newsletter_source: Bridge table.
CREATE TABLE newsletter_source (
    newsletter_id          INT REFERENCES newsletter(newsletter_id) ON DELETE CASCADE,
    entry_id               UUID REFERENCES field_entry(entry_id),
    PRIMARY KEY (newsletter_id, entry_id)
);

-- ai_job: job_id replaces (Type, Created At). Typed FKs (entry, question, newsletter) instead of one text entity_id, so the database enforces that the target exists. CHECK: at most one is set.
CREATE TABLE ai_job (
    job_id                 BIGSERIAL PRIMARY KEY,
    job_type               VARCHAR(20) NOT NULL CHECK (job_type IN ('entry_summary', 'supporter_email', 'weekly_digest', 'newsletter_draft', 'coach_answer')),
    entry_id               UUID REFERENCES field_entry(entry_id),
    question_id            UUID REFERENCES coach_question(question_id),
    newsletter_id          INT REFERENCES newsletter(newsletter_id),
    status                 VARCHAR(8) NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed')),
    attempts               SMALLINT NOT NULL DEFAULT 0,
    run_after              TIMESTAMPTZ NOT NULL DEFAULT now(),
    requested_by           INT REFERENCES app_user(user_id),
    created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
    started_at             TIMESTAMPTZ,
    finished_at            TIMESTAMPTZ,
    error                  VARCHAR(300),
    CONSTRAINT ai_job_one_target CHECK (num_nonnulls(entry_id, question_id, newsletter_id) <= 1),
    CONSTRAINT ai_job_target_matches_type CHECK (
        (job_type IN ('entry_summary', 'supporter_email') AND entry_id IS NOT NULL)
     OR (job_type = 'coach_answer'     AND question_id   IS NOT NULL)
     OR (job_type = 'newsletter_draft' AND newsletter_id IS NOT NULL)
     OR (job_type = 'weekly_digest' AND num_nonnulls(entry_id, question_id, newsletter_id) = 0))
);

-- coach_question_card: Bridge table (which cards an answer used).
CREATE TABLE coach_question_card (
    question_id            UUID REFERENCES coach_question(question_id) ON DELETE CASCADE,
    card_id                INT REFERENCES playbook_card(card_id),
    PRIMARY KEY (question_id, card_id)
);

-- ai_override: override_id replaces the 4-part key; now points to ai_triage through inquiry_id.
CREATE TABLE ai_override (
    override_id            SERIAL PRIMARY KEY,
    inquiry_id             INT NOT NULL REFERENCES ai_triage(inquiry_id) ON DELETE CASCADE,
    field_name             VARCHAR(20) NOT NULL,
    staff_value            VARCHAR(50),
    staff_id               INT NOT NULL REFERENCES app_user(user_id),
    created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
    ai_value               VARCHAR(50)            -- migration 003
);

-- staff_pillar_focus: which pillars each staff member looks after (migration
-- 003). Given to the AI triage for its owner suggestion.
CREATE TABLE staff_pillar_focus (
    user_id                INT NOT NULL REFERENCES app_user(user_id) ON DELETE CASCADE,
    pillar_id              SMALLINT NOT NULL REFERENCES pillar(pillar_id) ON DELETE CASCADE,
    PRIMARY KEY (user_id, pillar_id)
);

-- photo_consent: Bridge table; composite PK of two surrogate FKs.
CREATE TABLE photo_consent (
    photo_id               UUID REFERENCES photo(photo_id) ON DELETE CASCADE,
    consent_id             UUID REFERENCES consent_record(consent_id),
    PRIMARY KEY (photo_id, consent_id)
);

-- story_consent: Bridge table; composite PK of two surrogate FKs.
CREATE TABLE story_consent (
    story_id               UUID REFERENCES story(story_id) ON DELETE CASCADE,
    consent_id             UUID REFERENCES consent_record(consent_id),
    PRIMARY KEY (story_id, consent_id)
);

-- entry_ai_tag: Bridge table for the multi-valued tags (a TEXT[] array column would break 1NF).
CREATE TABLE entry_ai_tag (
    entry_id               UUID REFERENCES entry_ai(entry_id) ON DELETE CASCADE,
    tag                    VARCHAR(40),
    PRIMARY KEY (entry_id, tag)
);


-- =====================================================================
-- 3. Indexes (beyond the ones PRIMARY KEY and UNIQUE create)
CREATE INDEX "IDX_session_expire" ON public."session" (expire);
-- =====================================================================
-- Review queue: pending entries, oldest first.
CREATE INDEX field_entry_review_idx   ON field_entry (review_status, recorded_at);
CREATE INDEX field_entry_project_idx  ON field_entry (project_id);
CREATE INDEX field_entry_business_idx ON field_entry (business_id);
CREATE INDEX field_entry_author_idx   ON field_entry (recorded_by);
CREATE INDEX business_project_idx     ON business (project_id);
-- One business + reporting month lookup (same_business_month conflicts).
CREATE INDEX business_metric_month_idx ON business_metric (reporting_month);
CREATE INDEX photo_entry_idx  ON photo (entry_id);
CREATE INDEX photo_sha256_idx ON photo (sha256);                  -- duplicate-photo flag
CREATE INDEX field_session_user_idx ON field_session (user_id);
CREATE INDEX sync_conflict_open_idx ON sync_conflict (entry_id) WHERE resolved_at IS NULL;
CREATE INDEX alert_open_idx ON alert (entity_type, entity_id) WHERE resolved_at IS NULL;
CREATE INDEX entry_ai_tag_tag_idx ON entry_ai_tag (tag);
CREATE INDEX contact_status_idx ON contact (status);
CREATE INDEX inquiry_contact_idx ON inquiry (contact_id);
CREATE INDEX business_version_business_idx ON business_version (business_id);
CREATE INDEX story_version_story_idx ON story_version (story_id);
-- One email per subscriber per newsletter issue (migration 006), so a double
-- click or a retry can never send the same issue twice.
CREATE UNIQUE INDEX email_log_newsletter_once ON email_log (newsletter_id, contact_id) WHERE template = 'newsletter';
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'srca_app') THEN
    GRANT SELECT, INSERT, UPDATE ON TABLE contact, email_log TO srca_app;
    GRANT USAGE, SELECT ON SEQUENCE contact_contact_id_seq, email_log_email_id_seq TO srca_app;
  END IF;
END $$;

-- ai_job: only one OPEN job per target, so double-clicking Approve can't
-- queue the same job twice. Workers claim jobs with FOR UPDATE SKIP LOCKED.
CREATE UNIQUE INDEX ai_job_open_entry_idx ON ai_job (job_type, entry_id)
    WHERE status IN ('queued', 'running') AND entry_id IS NOT NULL;
CREATE UNIQUE INDEX ai_job_open_question_idx ON ai_job (question_id)
    WHERE status IN ('queued', 'running') AND question_id IS NOT NULL;
CREATE UNIQUE INDEX ai_job_open_newsletter_idx ON ai_job (newsletter_id)
    WHERE status IN ('queued', 'running') AND newsletter_id IS NOT NULL;
CREATE UNIQUE INDEX ai_job_open_digest_idx ON ai_job (job_type)
    WHERE status IN ('queued', 'running') AND job_type = 'weekly_digest';
CREATE INDEX ai_job_next_idx ON ai_job (run_after) WHERE status = 'queued';


-- =====================================================================
-- 4. Reference data: fixed lists from the brief, not sample data.
--    (Sample projects, people and entries go in db/seed.sql.)
-- =====================================================================
INSERT INTO pillar (name, slug, sort_order, description, goals) VALUES
  ('Education',    'education',    1, 'Help children read, learn and stay in school.',
                                      'Stock 3 school libraries and train 6 teacher-librarians by 2027.'),
  ('Basic Needs',  'basic-needs',  2, 'Clean water and safe shelter for families.',
                                      'Clean water for 1,000 people and repair 20 homes by 2027.'),
  ('Job Creation', 'job-creation', 3, 'Start small businesses and hire community members.',
                                      'Launch 5 businesses and create 40 local jobs by 2028.');

-- The nine provinces plus the Honiara capital territory.
INSERT INTO province (name) VALUES
  ('Central'), ('Choiseul'), ('Guadalcanal'), ('Honiara'), ('Isabel'),
  ('Makira-Ulawa'), ('Malaita'), ('Rennell and Bellona'), ('Temotu'), ('Western');

INSERT INTO support_type (name) VALUES
  ('funding'), ('student_projects'), ('mentoring'), ('expertise'), ('in_kind');

-- One shared rubric for every university application.
INSERT INTO rubric_criterion (name, description, max_points) VALUES
  ('Feasibility', 'Can the team deliver in one semester?',             10),
  ('Impact',      'How much will this help SRCA staff or communities?', 10),
  ('Team Skills', 'Does the team have the skills needed?',               5),
  ('Fit with SRCA''s pillars', 'Does it serve one of SRCA''s pillars and the people in it?', 5),
  ('Sustainability after handoff', 'Can SRCA staff keep it running after the students leave?', 5);

-- Review-queue and dashboard flags. Plain SQL rules, no AI, so they are
-- free and still work when the AI service is down.
INSERT INTO alert_rule (rule_key, severity, description) VALUES
  ('overdue_inquiry',       'red',    'Inquiry has no staff response after 5 business days'),
  ('photo_missing_consent', 'red',    'Photo marked as showing people has no consent attached'),
  ('minor_no_guardian',     'red',    'Consent for a minor has no guardian name'),
  ('unresolved_conflict',   'red',    'Sync conflict waiting for an admin to choose a version'),
  ('entry_gps_far',         'yellow', 'Entry GPS is more than 5 km from its project or business'),
  ('revenue_spike',         'yellow', 'Monthly revenue is over 3x the business''s previous month'),
  ('duplicate_photo',       'yellow', 'Same photo (SHA-256) already uploaded on another entry'),
  ('review_queue_stale',    'yellow', 'Entry pending review for more than 3 days'),
  ('field_staff_inactive',  'yellow', 'Field agent has no entry in 21 days');


-- =====================================================================
-- 5. Public views: the public site reads ONLY these, so it can only ever
--    show approved data, and every number carries its own as-of date.
-- =====================================================================

-- Headline results.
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

-- Impact map points. Uses the PROJECT or BUSINESS location, never the
-- entry's own GPS (a visit's GPS could be someone's home).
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

-- Photos the public site may show: approved entry, uploaded, not withdrawn,
-- and either no people in it, or every person's consent allows the website
-- and none has been withdrawn.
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

-- Newsletter issues on the public /news page: approved (or sent), put on the
-- web, and not hidden. body_html still holds {fig:N} / {story:<id>} /
-- {photo:<id>} placeholders; lib/newsletter.js fills them at render time,
-- re-checking consent, so a withdrawn consent drops that story or photo
-- from every past issue.
CREATE VIEW v_public_newsletters AS
SELECT newsletter_id, slug, subject, summary, period_start, period_end, web_published_at, body_html
FROM newsletter
WHERE status IN ('approved', 'sent')
  AND web_published_at IS NOT NULL
  AND web_hidden_at IS NULL;

-- Business profiles: progress toward self-sustaining, from the latest
-- approved month. progress_pct = latest monthly revenue / target.
CREATE VIEW v_business_progress AS
SELECT b.business_id, b.name, b.slug, b.project_id, p.name AS project_name,
       b.start_date, b.self_sustain_target_sbd, b.target_date,
       lm.employee_count, lm.revenue_sbd, lm.reporting_month AS as_of,
       ROUND(100 * lm.revenue_sbd / NULLIF(b.self_sustain_target_sbd, 0), 0) AS progress_pct
FROM business b
JOIN project p ON p.project_id = b.project_id
LEFT JOIN LATERAL (
    SELECT m.employee_count, m.revenue_sbd, m.reporting_month
    FROM field_entry e
    JOIN business_metric m ON m.entry_id = e.entry_id
    WHERE e.business_id = b.business_id AND e.review_status = 'approved'
    ORDER BY m.reporting_month DESC
    LIMIT 1
) lm ON true
WHERE b.is_public;

-- OKR views (/admin/okrs and the Goals strip on the staff Overview, read by
-- lib/okr.js). The same text as db/migrations/007_okr_views.sql, which adds
-- them to databases made before it; test/okr.test.js checks the two copies
-- match and that the '7 days' / '30 days' windows match OKR_TARGETS.
-- Each returns numerator, denominator, pct (NULL when the base is empty,
-- via NULLIF) and as_of.
-- Activation KR (target 80%): of active field staff whose account is at least
-- 7 days old, the share whose FIRST approved entry was recorded within 7 days
-- of their account being created. Staff created in the last 7 days are left
-- out: they haven't had their full 7 days yet, so counting them would pull
-- the number down for no reason.
CREATE OR REPLACE VIEW v_okr_activation AS
WITH base AS (
    SELECT u.user_id, u.created_at,
           (SELECT min(e.recorded_at) FROM field_entry e
             WHERE e.recorded_by = u.user_id AND e.review_status = 'approved') AS first_approved_at
    FROM app_user u
    WHERE u.role = 'field' AND u.is_active
      AND u.created_at <= now() - interval '7 days'
)
SELECT count(*) FILTER (WHERE first_approved_at < created_at + interval '7 days')::int AS numerator,
       count(*)::int AS denominator,
       round(100.0 * count(*) FILTER (WHERE first_approved_at < created_at + interval '7 days')
             / NULLIF(count(*), 0), 1) AS pct,
       now() AS as_of
FROM base;

-- Retention KR (target 75%): of active field staff whose first approved
-- entry is at least 30 days old (so they have had a full window to come
-- back), the share with an approved entry recorded in the last 30 days.
-- Staff with no approved entry at all are activation's problem, not
-- retention's, so they are not in this base.
CREATE OR REPLACE VIEW v_okr_retention AS
WITH per_agent AS (
    SELECT u.user_id, min(e.recorded_at) AS first_approved_at, max(e.recorded_at) AS last_approved_at
    FROM app_user u
    JOIN field_entry e ON e.recorded_by = u.user_id AND e.review_status = 'approved'
    WHERE u.role = 'field' AND u.is_active
    GROUP BY u.user_id
),
base AS (
    SELECT * FROM per_agent WHERE first_approved_at <= now() - interval '30 days'
)
SELECT count(*) FILTER (WHERE last_approved_at >= now() - interval '30 days')::int AS numerator,
       count(*)::int AS denominator,
       round(100.0 * count(*) FILTER (WHERE last_approved_at >= now() - interval '30 days')
             / NULLIF(count(*), 0), 1) AS pct,
       now() AS as_of
FROM base;

-- Results freshness (no target yet): of active projects and operating
-- businesses, the share with an approved entry recorded in the last 30
-- days. A place nobody has reported on for a month is a place whose numbers
-- on the public site are going stale. Public or not, every place counts:
-- staff need to know about all of them.
CREATE OR REPLACE VIEW v_okr_freshness AS
WITH places AS (
    SELECT EXISTS (SELECT 1 FROM field_entry e
                    WHERE e.project_id = p.project_id AND e.review_status = 'approved'
                      AND e.recorded_at >= now() - interval '30 days') AS fresh
    FROM project p WHERE p.status = 'active'
    UNION ALL
    SELECT EXISTS (SELECT 1 FROM field_entry e
                    WHERE e.business_id = b.business_id AND e.review_status = 'approved'
                      AND e.recorded_at >= now() - interval '30 days')
    FROM business b WHERE b.status = 'operating'
)
SELECT count(*) FILTER (WHERE fresh)::int AS numerator,
       count(*)::int AS denominator,
       round(100.0 * count(*) FILTER (WHERE fresh) / NULLIF(count(*), 0), 1) AS pct,
       now() AS as_of
FROM places;

-- The app's own role on RDS reads the views (a view runs with its owner's
-- rights, so srca_app needs nothing on the tables underneath). Skipped where
-- the role doesn't exist, e.g. a laptop. Same pattern as 004 and 005.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'srca_app') THEN
    GRANT SELECT ON TABLE v_okr_activation TO srca_app;
    GRANT SELECT ON TABLE v_okr_retention TO srca_app;
    GRANT SELECT ON TABLE v_okr_freshness TO srca_app;
  END IF;
END $$;


-- =====================================================================
-- 6. contact.status is the CURRENT stage (the CRM list filters on it);
--    contact_status_history is the LOG of every change (the OKR funnel
--    and the audit trail read it). The trigger writes the history row
--    automatically, so the two can never disagree.
--
--    The app says who made the change by running, in the same
--    transaction:   SET LOCAL app.user_id = '<user_id>';
--    (left unset for system changes, which records changed_by as NULL).
-- =====================================================================
CREATE OR REPLACE FUNCTION log_contact_status() RETURNS trigger AS $$
BEGIN
    IF TG_OP = 'INSERT' OR NEW.status IS DISTINCT FROM OLD.status THEN
        INSERT INTO contact_status_history (contact_id, from_status, to_status, changed_by, changed_at)
        VALUES (NEW.contact_id,
                CASE WHEN TG_OP = 'UPDATE' THEN OLD.status END,
                NEW.status,
                NULLIF(current_setting('app.user_id', true), '')::INT,
                now());
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER contact_status_log
    AFTER INSERT OR UPDATE OF status ON contact
    FOR EACH ROW EXECUTE FUNCTION log_contact_status();

-- =====================================================================
-- 7. Public site content (migration 010, the same statements): page text
--    blocks the donor-site pages mark with data-block, show/hide and photo
--    columns for team members, partner logos, and grants.
-- =====================================================================
-- 1. Page text blocks ----------------------------------------------------
INSERT INTO content_block (page_key, block_key, label, max_length) VALUES
  ('home', 'hero_title', 'Home: main heading', 80),
  ('home', 'mission', 'Home: mission statement', 300),
  ('about', 'history', 'About: our history (founders)', 1200),
  ('about', 'who_we_serve', 'About and Home: who we serve', 400),
  ('our_work', 'education_intro', 'Education: intro', 300),
  ('our_work', 'basic_needs_intro', 'Basic needs: intro', 300),
  ('our_work', 'job_creation_intro', 'Job creation: intro', 300),
  ('accountability', 'intro', 'Accountability: how funds are used', 400),
  ('get_involved', 'university_intro', 'Get involved: universities and student teams', 300),
  ('get_involved', 'business_intro', 'Get involved: businesses and community partners', 300),
  ('contact', 'intro', 'Contact: intro', 300),
  ('give', 'intro', 'Donate: intro', 400)
ON CONFLICT (page_key, block_key) DO NOTHING;

-- Older demo blocks: make sure the limits fit the page text.
UPDATE content_block SET max_length = 1200 WHERE page_key = 'about' AND block_key = 'history' AND max_length < 1200;
UPDATE content_block SET max_length = 300  WHERE page_key = 'home'  AND block_key = 'mission' AND max_length < 300;

-- Demo published text that differs from the page: align it to the page's
-- approved wording (exact old body only, like 009).
UPDATE content_version AS v SET body = 'To uplift families in the Solomon Islands by bridging the gap between need and opportunity, empowering lives of dignity, faith, and self-reliance.'
  FROM content_block AS c
 WHERE v.block_id = c.block_id AND c.page_key = 'home' AND c.block_key = 'mission' AND v.status = 'published'
   AND v.body = 'We work alongside Solomon Islanders on education, healthcare, small businesses and safe homes.';
UPDATE content_version AS v SET body = 'Your support helps families in the Solomon Islands with school fees and supplies, clean water, safer homes, food assistance, and opportunities to earn a living.'
  FROM content_block AS c
 WHERE v.block_id = c.block_id AND c.page_key = 'give' AND c.block_key = 'intro' AND v.status = 'published'
   AND v.body = 'Every gift goes to a named project. We report what it paid for, with photos, every quarter.';
UPDATE content_version AS v SET body = 'Corey and Janis Lindley have spent decades helping families build lives of dignity and self-reliance. While serving an 18-month mission for The Church of Jesus Christ of Latter-day Saints in the Solomon Islands, they saw needs in education, housing, and livelihoods. With support from Solomon Islanders, they founded Solomon Rise and Care Association in 2025 and continue to fund its work.'
  FROM content_block AS c
 WHERE v.block_id = c.block_id AND c.page_key = 'about' AND c.block_key = 'history' AND v.status = 'published'
   AND v.body IN ('Corey and Janis Lindley founded Solomon Rise and Care Association in 2025 with support from Solomon Islanders. While serving an 18-month mission for The Church of Jesus Christ of Latter-day Saints, they saw needs in education, housing, and livelihoods that the association was established to address.',
                  'Founded in 2025 by Daniel and Ruth Kelly while serving a mission in Honiara.');

-- 2. Columns ----------------------------------------------------------------
ALTER TABLE team_member ADD COLUMN IF NOT EXISTS is_visible BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE team_member ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE organization ADD COLUMN IF NOT EXISTS logo_s3_key VARCHAR(300);
ALTER TABLE governance_document ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

-- 3. Demo rows that look real --------------------------------------------
-- The founders' names are stated on the About page; the others become
-- clearly marked examples. All stay hidden until staff choose to show them.
UPDATE team_member SET full_name = 'Corey Lindley', title = 'Co-founder',
       bio = 'Co-founded Solomon Rise and Care Association in 2025 after serving an 18-month mission in the Solomon Islands.',
       photo_s3_key = NULL, is_board = false, is_named_contact = false, contact_for_type = NULL, public_email = NULL, is_visible = false
 WHERE full_name = 'Daniel Kelly' AND public_email = 'daniel@srca.org';
UPDATE team_member SET full_name = 'Janis Lindley', title = 'Co-founder',
       bio = 'Co-founded Solomon Rise and Care Association in 2025 after serving an 18-month mission in the Solomon Islands.',
       photo_s3_key = NULL, is_board = false, is_named_contact = false, contact_for_type = NULL, public_email = NULL, is_visible = false
 WHERE full_name = 'Ruth Kelly' AND public_email = 'ruth@srca.org';
UPDATE team_member SET full_name = 'Example board member', title = 'Example title',
       bio = 'Example entry. Replace it with a real person, or delete it.', photo_s3_key = NULL, is_visible = false
 WHERE full_name = 'Emily Hart' AND photo_s3_key = 'team/emily.jpg';
UPDATE team_member SET full_name = 'Example staff member', title = 'Example title',
       bio = 'Example entry. Replace it with a real person, or delete it.', photo_s3_key = NULL,
       is_named_contact = false, contact_for_type = NULL, public_email = NULL, is_visible = false
 WHERE full_name = 'Samuel Riogano' AND public_email = 'samuel@srca.org';
UPDATE organization SET is_public_partner = false
 WHERE (name, website) IN (('Pacific Hope Foundation', 'pacifichope.org'), ('Wasatch University', 'wasatch.edu'));
UPDATE governance_document SET is_public = false
 WHERE s3_key IN ('docs/annual-2025.pdf', 'docs/constitution.pdf', 'docs/trust-cert.pdf', 'docs/minutes-2026q2.pdf')
   AND file_bytes IN (2400000, 380000, 150000, 210000);

-- 4. The app's role on RDS (only where it exists; local databases skip it).
-- DELETE on team_member and governance_document: hidden, unreferenced rows
-- may be removed (lib/public-site.js checks that first).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'srca_app') THEN
    GRANT SELECT ON TABLE content_block TO srca_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE team_member, governance_document TO srca_app;
    GRANT SELECT, INSERT, UPDATE ON TABLE organization TO srca_app;
    GRANT USAGE, SELECT ON SEQUENCE team_member_team_member_id_seq, governance_document_document_id_seq,
      organization_org_id_seq TO srca_app;
  END IF;
END $$;
