-- Citizen Connect: core schema.
--
-- What the app stores today (the `Application` record in src/lib/types.ts and
-- the `Store` interface in src/lib/server/store/types.ts), as tables.
-- Plain PostgreSQL 15 or later: no extensions, nothing specific to Supabase.
-- Applied by Prisma Migrate (scripts/db-migrate.mjs), every migration once, in
-- order. The search path below is set for this migration only, so it must run
-- as one transaction: Prisma does that; with psql, pass -1.

CREATE SCHEMA IF NOT EXISTS citizen_connect;
SET LOCAL search_path = citizen_connect;

-- ---------------------------------------------------------------- workspaces

-- A workspace is the office of one elected representative: a minister, an MLA or
-- an MP, in a state or at the centre. It is the top of everything: every other
-- table carries workspace_id as the first column of its primary key, and an
-- office's venues, departments and categories are its own rows below.
CREATE TABLE workspaces (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Short name used in addresses and reports ("pilot").
  slug           text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
  name           text NOT NULL,
  office_type    text NOT NULL CHECK (office_type IN ('minister', 'mla', 'mp', 'other')),
  -- The government or house the office belongs to.
  level          text NOT NULL CHECK (level IN ('state', 'national')),
  -- ISO 3166-2:IN without the prefix ("MH"). NULL only for an office with no home state.
  state_code     text CHECK (state_code ~ '^[A-Z]{2}$'),
  constituency   text,
  office_holder  text,
  -- Days in reports and the AI allowance are this office's calendar days.
  timezone       text NOT NULL DEFAULT 'Asia/Kolkata' CHECK (now() AT TIME ZONE timezone IS NOT NULL),
  -- A suspended office keeps its data; the app refuses its sign-ins.
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  created_at     timestamptz NOT NULL DEFAULT now()
);

-- The workspace of the current transaction, set by the app with
--   SELECT set_config('app.workspace_id', '<uuid>', true);
-- NULL when not set, so the row-level security policies below match nothing.
CREATE FUNCTION current_workspace() RETURNS uuid
LANGUAGE sql STABLE
AS $$ SELECT nullif(current_setting('app.workspace_id', true), '')::uuid $$;

-- ---------------------------------------------------------------- an office's reference data

-- Where an office holds its sessions. The code is the first part of every
-- token issued there.
CREATE TABLE venues (
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  code        text NOT NULL CHECK (code ~ '^[A-Z]{2}$'),
  -- Names by language code: {"en": "...", "mr": "...", "hi": "..."}. English is required.
  labels      jsonb NOT NULL CHECK (jsonb_typeof(labels) = 'object' AND labels ? 'en'),
  active      boolean NOT NULL DEFAULT true,
  sort_order  integer NOT NULL DEFAULT 0,
  PRIMARY KEY (workspace_id, code)
);

-- The departments an office routes to, each with its response time in days.
CREATE TABLE departments (
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  code        text NOT NULL CHECK (code ~ '^[A-Z][A-Z0-9_]{1,15}$'),
  labels      jsonb NOT NULL CHECK (jsonb_typeof(labels) = 'object' AND labels ? 'en'),
  sla_days    integer NOT NULL CHECK (sla_days BETWEEN 1 AND 365),
  active      boolean NOT NULL DEFAULT true,
  sort_order  integer NOT NULL DEFAULT 0,
  PRIMARY KEY (workspace_id, code)
);

-- The subjects an office sorts grievances into.
CREATE TABLE categories (
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  code        text NOT NULL CHECK (code ~ '^[a-z][a-z0-9_]{1,39}$'),
  labels      jsonb NOT NULL CHECK (jsonb_typeof(labels) = 'object' AND labels ? 'en'),
  active      boolean NOT NULL DEFAULT true,
  sort_order  integer NOT NULL DEFAULT 0,
  PRIMARY KEY (workspace_id, code)
);

-- ---------------------------------------------------------------- grievances

-- One citizen grievance. Holds the scan's state, the confirmed record
-- (what staff verified), routing, deadline and closure. What each AI engine
-- read is in ai_readings; the history is in grievance_audit.
CREATE TABLE grievances (
  workspace_id     uuid NOT NULL REFERENCES workspaces (id),
  token            text NOT NULL CHECK (token ~ '^[A-Z]{2}-[0-9]{4}-[2-9A-HJKMNP-TV-Z]{5}$'),
  venue            text NOT NULL,
  -- Typed or handwritten. Set on test grievances (PRD §9 reports
  -- handwritten letters separately); NULL elsewhere.
  letter_type      text CHECK (letter_type IN ('typed', 'handwritten')),

  -- capture
  captured_at      timestamptz NOT NULL,
  captured_by      text,
  page_count       integer NOT NULL CHECK (page_count BETWEEN 0 AND 40),
  -- Page numbers (from 0) of the current scan that have arrived. Emptied by a rescan.
  pages_received   integer[] NOT NULL DEFAULT '{}',
  pages_version    integer NOT NULL DEFAULT 0 CHECK (pages_version >= 0),

  -- workflow
  status           text NOT NULL CHECK (status IN
                     ('captured', 'reading', 'read', 'read_failed', 'routed', 'acknowledged', 'in_progress', 'closed')),
  read_started_at  timestamptz,
  read_error       text,
  read_error_code  text CHECK (read_error_code IN ('daily_limit', 'daily_limit_total')),
  -- Partial AI output while status = 'reading'. Unfinished JSON by nature, cleared when the reading ends.
  reading_live     jsonb,

  -- the confirmed record: all NULL until staff verify (verified_at IS NOT NULL)
  verified_at              timestamptz,
  verified_by              text,
  applicant_name_original  text,
  applicant_name_roman     text,
  mobile                   text,
  address                  text,
  locality                 text,
  taluka                   text,
  district                 text,
  letter_date              date,
  subject                  text,
  -- Language of the letter: a language code ("mr", "hi", "en", "ta") or "other".
  language                 text CHECK (language ~ '^[a-z]{2,3}$' OR language = 'other'),
  summary_en               text,
  summary_local            text,
  category                 text,
  department               text,
  secondary_departments    text[] NOT NULL DEFAULT '{}',
  priority                 text CHECK (priority IN ('urgent', 'high', 'normal', 'low')),
  prior_follow_ups         text[] NOT NULL DEFAULT '{}',
  attachments              text[] NOT NULL DEFAULT '{}',
  signatories              text[] NOT NULL DEFAULT '{}',

  -- department follow-up and closure
  sla_due_at        timestamptz,
  closing_remark    text,
  resolved_at       timestamptz,
  resolved_by       text,
  resolved_on_spot  boolean NOT NULL DEFAULT false,
  reminders_sent    integer NOT NULL DEFAULT 0 CHECK (reminders_sent >= 0),
  last_reminder_at  timestamptz,

  -- archived: out of the queue and the counts, kept on record, can be restored
  archived_at     timestamptz,
  archived_by     text,
  archive_reason  text CHECK (archive_reason IN ('duplicate', 'test', 'mistake', 'other')),
  archive_note    text,

  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL,
  -- Bumped on every save; a save that names a stale version is refused.
  row_version  bigint NOT NULL DEFAULT 1,

  PRIMARY KEY (workspace_id, token),
  -- A grievance can only name its own office's venue, category and department.
  FOREIGN KEY (workspace_id, venue) REFERENCES venues (workspace_id, code),
  FOREIGN KEY (workspace_id, category) REFERENCES categories (workspace_id, code),
  FOREIGN KEY (workspace_id, department) REFERENCES departments (workspace_id, code),

  CONSTRAINT grievances_verified_all_or_nothing CHECK (
    (verified_at IS NULL
      AND num_nonnulls(verified_by, applicant_name_original, applicant_name_roman, mobile, address, locality, taluka,
                       district, letter_date, subject, language, summary_en, summary_local, category, department,
                       priority) = 0
      AND cardinality(secondary_departments) = 0 AND cardinality(prior_follow_ups) = 0
      AND cardinality(attachments) = 0 AND cardinality(signatories) = 0)
    OR
    (verified_at IS NOT NULL
      AND num_nonnulls(verified_by, language, summary_en, summary_local, category, department, priority) = 7)
  ),
  CONSTRAINT grievances_archive_all_or_nothing CHECK (
    (archived_at IS NULL AND num_nonnulls(archived_by, archive_reason, archive_note) = 0)
    OR (archived_at IS NOT NULL AND archived_by IS NOT NULL AND archive_reason IS NOT NULL)
  )
);

-- Store.list(): the newest grievances of one workspace.
CREATE INDEX grievances_newest ON grievances (workspace_id, captured_at DESC, token);

-- ---------------------------------------------------------------- pages

-- Where each page image lives in object storage. The image itself is never in
-- the database.
CREATE TABLE grievance_pages (
  workspace_id   uuid NOT NULL,
  token          text NOT NULL,
  page_index     integer NOT NULL CHECK (page_index BETWEEN 0 AND 39),
  storage_key    text NOT NULL,
  content_type   text NOT NULL,
  byte_size      integer NOT NULL CHECK (byte_size > 0),
  -- The scan this image belongs to (grievances.pages_version when it was uploaded).
  pages_version  integer NOT NULL,
  uploaded_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, token, page_index),
  UNIQUE (workspace_id, storage_key),
  FOREIGN KEY (workspace_id, token) REFERENCES grievances (workspace_id, token) ON DELETE CASCADE
);

-- ---------------------------------------------------------------- audit trail

-- Every status change and every edit to an AI-read field, in order. Append
-- only: the app role may insert and read, never update or delete (rows go only
-- when their grievance is deleted).
CREATE TABLE grievance_audit (
  workspace_id uuid NOT NULL,
  token       text NOT NULL,
  seq         integer NOT NULL CHECK (seq >= 1),
  at          timestamptz NOT NULL,
  actor       text NOT NULL,
  action      text NOT NULL,
  field       text,
  -- SQL NULL = the entry has no such key; JSON null = the key is there and is null.
  from_value  jsonb,
  to_value    jsonb,
  PRIMARY KEY (workspace_id, token, seq),
  FOREIGN KEY (workspace_id, token) REFERENCES grievances (workspace_id, token) ON DELETE CASCADE
);

-- Reports across grievances by kind of event (field edits, status changes).
CREATE INDEX grievance_audit_by_action ON grievance_audit (workspace_id, action, at);

-- ---------------------------------------------------------------- messages to the citizen

-- The record's `sms` list. The channel is WhatsApp now; rows saved before the
-- switch have no channel and were SMS.
CREATE TABLE grievance_messages (
  workspace_id uuid NOT NULL,
  token      text NOT NULL,
  seq        integer NOT NULL CHECK (seq >= 1),
  channel    text CHECK (channel IN ('whatsapp', 'sms')),
  recipient  text NOT NULL,
  language   text NOT NULL,
  body       text NOT NULL,
  provider   text NOT NULL,
  status     text NOT NULL CHECK (status IN ('sent', 'logged', 'failed', 'skipped')),
  detail     text,
  sent_at    timestamptz NOT NULL,
  PRIMARY KEY (workspace_id, token, seq),
  FOREIGN KEY (workspace_id, token) REFERENCES grievances (workspace_id, token) ON DELETE CASCADE
);

-- ---------------------------------------------------------------- permanent deletes

-- Marker left by a permanent delete, so a phone that still holds the scan
-- cannot upload it again.
CREATE TABLE removed_grievances (
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  token       text NOT NULL,
  removed_at  timestamptz NOT NULL DEFAULT now(),
  removed_by  text NOT NULL,
  PRIMARY KEY (workspace_id, token)
);

-- ---------------------------------------------------------------- staff AI allowance

-- Readings a person has started on a day (the staff daily cap). A counter of
-- its own, not a count of ai_readings rows: the slot is taken before the
-- reading starts, briefings take one too, and readings that are not a staff
-- member's (a second engine, a batch run) never touch it.
CREATE TABLE ai_read_allowance (
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  day        date NOT NULL,
  user_key   text NOT NULL,
  used       integer NOT NULL CHECK (used >= 0),
  PRIMARY KEY (workspace_id, day, user_key)
);

-- ---------------------------------------------------------------- AI readings

-- One row per reading of a grievance by one engine, failed readings
-- included. Today's `extraction` is the current reading at the lowest position.
CREATE TABLE ai_readings (
  workspace_id      uuid NOT NULL,
  id                bigint GENERATED ALWAYS AS IDENTITY,
  token             text NOT NULL,
  -- 1 = the reading staff verify; 2 and up = further engines shown beside it.
  reading_position  smallint NOT NULL DEFAULT 1 CHECK (reading_position >= 1),
  -- The scan that was read.
  pages_version     integer NOT NULL,
  -- The engine being reported on ("anthropic:claude-opus-5", "sarvam:option-a", "mock").
  engine            text NOT NULL,
  -- The two steps as the app names them today (extraction.engine).
  reader_id         text,
  reasoner_id       text,
  status            text NOT NULL CHECK (status IN ('running', 'succeeded', 'failed')),
  -- The reading the grievance shows at this position. At most one per position.
  is_current        boolean NOT NULL DEFAULT false,
  -- A test run or batch run, so its readings can be reported and deleted together.
  run_label         text,
  requested_by      text,
  started_at        timestamptz NOT NULL,
  finished_at       timestamptz,
  reader_ms         integer CHECK (reader_ms >= 0),
  reasoner_ms       integer CHECK (reasoner_ms >= 0),
  -- Automatic retries inside this reading (any step).
  retries           smallint NOT NULL DEFAULT 0 CHECK (retries >= 0),
  -- What the engine returned (ReaderOutput and ReasonerOutput), as returned.
  reader_output     jsonb,
  reasoner_output   jsonb,
  language          text GENERATED ALWAYS AS (reader_output ->> 'language') STORED,
  -- Failure details.
  error_stage       text,
  error_code        text,
  error_message     text,
  created_at        timestamptz NOT NULL DEFAULT now(),

  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, token) REFERENCES grievances (workspace_id, token) ON DELETE CASCADE,
  CONSTRAINT ai_readings_succeeded_is_complete CHECK (
    status <> 'succeeded' OR (reader_output IS NOT NULL AND reasoner_output IS NOT NULL AND finished_at IS NOT NULL)),
  CONSTRAINT ai_readings_failed_says_why CHECK (status <> 'failed' OR error_message IS NOT NULL),
  CONSTRAINT ai_readings_current_succeeded CHECK (NOT is_current OR status = 'succeeded')
);

CREATE UNIQUE INDEX ai_readings_one_current ON ai_readings (workspace_id, token, reading_position) WHERE is_current;
CREATE INDEX ai_readings_by_grievance ON ai_readings (workspace_id, token, reading_position, started_at);
CREATE INDEX ai_readings_by_run ON ai_readings (workspace_id, run_label) WHERE run_label IS NOT NULL;

-- ---------------------------------------------------------------- AI usage

-- What a reading used, for cost: one row per reading, step and model. A model
-- is what a price is quoted for, so counts stay with the model that is priced
-- (a parse step billed per page, a language model billed per token). Retried
-- calls add into the same row. No money here: the report multiplies these
-- counts by prices passed to it.
--
-- A usage row outlives its reading: deleting the reading (a test run, a
-- citizen's grievance) detaches the row instead of deleting it, so day-wise
-- totals stay complete. A detached row holds no citizen data.
CREATE TABLE ai_usage (
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  id           bigint GENERATED ALWAYS AS IDENTITY,
  purpose      text NOT NULL CHECK (purpose IN ('reading', 'briefing')),
  reading_id   bigint,
  occurred_at  timestamptz NOT NULL,
  engine       text NOT NULL,
  run_label    text,
  -- 'reader', 'reasoner', 'briefer': the step of the app that made the calls.
  stage        text NOT NULL,
  -- The priced model or service ("anthropic:claude-opus-5", "sarvam:document-parse").
  model        text NOT NULL,
  -- 'standard' or 'batch' as the provider reports it: the same model is billed
  -- differently through a batch API.
  tier         text NOT NULL DEFAULT 'standard',
  -- Billed calls added into this row (1, or more after retries).
  calls        integer NOT NULL DEFAULT 1 CHECK (calls >= 1),
  -- NULL = the provider does not bill or report this for the step.
  pages                     integer CHECK (pages >= 0),
  input_tokens              bigint CHECK (input_tokens >= 0),
  output_tokens             bigint CHECK (output_tokens >= 0),
  cache_read_input_tokens   bigint CHECK (cache_read_input_tokens >= 0),
  cache_write_input_tokens  bigint CHECK (cache_write_input_tokens >= 0),

  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, reading_id) REFERENCES ai_readings (workspace_id, id) ON DELETE SET NULL (reading_id),
  UNIQUE (workspace_id, reading_id, stage, model)
);

CREATE INDEX ai_usage_by_day ON ai_usage (workspace_id, occurred_at);

-- ---------------------------------------------------------------- access

-- The role the app connects as (through a login role that is a member of it;
-- no password is ever written in a migration). It is not the owner of the
-- tables and cannot bypass row-level security.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'citizen_connect_app') THEN
    CREATE ROLE citizen_connect_app NOLOGIN;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA citizen_connect TO citizen_connect_app;

-- The list of offices is not secret, and the app must find an office by its
-- slug before it can set the workspace. Read only.
GRANT SELECT ON workspaces TO citizen_connect_app;
-- An office's lists are changed by an administrator, not by the app's day-to-day role.
GRANT SELECT ON venues, departments, categories TO citizen_connect_app;
GRANT SELECT, INSERT, UPDATE, DELETE
  ON grievances, grievance_pages, removed_grievances, ai_read_allowance, ai_readings, ai_usage
  TO citizen_connect_app;
-- Append only.
GRANT SELECT, INSERT ON grievance_audit, grievance_messages TO citizen_connect_app;

-- Row-level security: a session sees and writes only the rows of the workspace it
-- set for the transaction. Applies to citizen_connect_app; the owner of the
-- tables (migrations, reports, deletion) is not restricted.
CREATE PROCEDURE enable_workspace_isolation(p_table regclass)
LANGUAGE plpgsql
AS $$
BEGIN
  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', p_table);
  EXECUTE format(
    'CREATE POLICY workspace_isolation ON %s USING (workspace_id = citizen_connect.current_workspace()) '
    'WITH CHECK (workspace_id = citizen_connect.current_workspace())', p_table);
END
$$;

CALL enable_workspace_isolation('venues');
CALL enable_workspace_isolation('departments');
CALL enable_workspace_isolation('categories');
CALL enable_workspace_isolation('grievances');
CALL enable_workspace_isolation('grievance_pages');
CALL enable_workspace_isolation('grievance_audit');
CALL enable_workspace_isolation('grievance_messages');
CALL enable_workspace_isolation('removed_grievances');
CALL enable_workspace_isolation('ai_read_allowance');
CALL enable_workspace_isolation('ai_readings');
CALL enable_workspace_isolation('ai_usage');
