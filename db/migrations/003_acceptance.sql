-- Citizen Connect: acceptance logging and reporting (PRD §9).
--
-- What the acceptance test report is built from, with one AI engine or more:
--   reading_field_scores   per field, did the reviewer accept or edit the AI value
--   reading_marks          "acceptable / not acceptable" on the case brief and the recommendation
--   briefings              each Minister's briefing, with its usage and its mark
-- and the views the report queries in db/reports/ read from.
--
-- Nothing in this file is needed to run the app as it works today; it is
-- needed before the acceptance test.

SET search_path = citizen_connect;

-- ---------------------------------------------------------------- briefings

-- A Minister's briefing: an AI call that belongs to no single application.
-- Stored so it can be marked acceptable or not, and so its usage is counted.
CREATE TABLE briefings (
  workspace_id       uuid NOT NULL REFERENCES workspaces (id),
  id                 bigint GENERATED ALWAYS AS IDENTITY,
  -- One press of "Generate briefing". With two engines, two rows share it.
  request_id         uuid NOT NULL DEFAULT gen_random_uuid(),
  briefing_position  smallint NOT NULL DEFAULT 1 CHECK (briefing_position >= 1),
  engine             text NOT NULL,
  briefer_id         text,
  status             text NOT NULL CHECK (status IN ('succeeded', 'failed')),
  run_label          text,
  requested_by       text,
  started_at         timestamptz NOT NULL,
  finished_at        timestamptz,
  duration_ms        integer CHECK (duration_ms >= 0),
  retries            smallint NOT NULL DEFAULT 0 CHECK (retries >= 0),
  text_en            text,
  text_mr            text,
  error_code         text,
  error_message      text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  UNIQUE (workspace_id, request_id, briefing_position),
  CONSTRAINT briefings_succeeded_is_complete CHECK (status <> 'succeeded' OR (text_en IS NOT NULL AND text_mr IS NOT NULL)),
  CONSTRAINT briefings_failed_says_why CHECK (status <> 'failed' OR error_message IS NOT NULL)
);

CREATE INDEX briefings_by_run ON briefings (workspace_id, run_label) WHERE run_label IS NOT NULL;

-- A briefing's usage goes in the same table as a reading's, so the day-wise
-- total covers every AI call.
ALTER TABLE ai_usage
  ADD COLUMN briefing_id bigint,
  ADD FOREIGN KEY (workspace_id, briefing_id) REFERENCES briefings (workspace_id, id) ON DELETE SET NULL (briefing_id),
  ADD UNIQUE (workspace_id, briefing_id, stage, model),
  ADD CONSTRAINT ai_usage_one_source CHECK (reading_id IS NULL OR briefing_id IS NULL);

-- Record one briefing with its usage.
-- p_briefing:
--   { "request_id": "<uuid>", "position": 1, "engine": "...", "briefer_id": "...", "status": "succeeded" | "failed",
--     "run_label": null, "requested_by": "...", "started_at": "...", "finished_at": "...", "duration_ms": 0,
--     "retries": 0, "en": "...", "mr": "...", "error": { "code": "...", "message": "..." },
--     "usage": [ { "stage": "briefer", "model": "...", "input_tokens": 0, "output_tokens": 0 } ] }
CREATE FUNCTION record_briefing(p_workspace uuid, p_briefing jsonb) RETURNS bigint
LANGUAGE plpgsql
SET search_path = citizen_connect, pg_temp
AS $$
DECLARE
  v_id bigint;
BEGIN
  INSERT INTO briefings (workspace_id, request_id, briefing_position, engine, briefer_id, status, run_label, requested_by,
                         started_at, finished_at, duration_ms, retries, text_en, text_mr, error_code, error_message)
  VALUES (p_workspace, coalesce((p_briefing ->> 'request_id')::uuid, gen_random_uuid()),
          coalesce((p_briefing ->> 'position')::smallint, 1), p_briefing ->> 'engine', p_briefing ->> 'briefer_id',
          p_briefing ->> 'status', p_briefing ->> 'run_label', p_briefing ->> 'requested_by',
          (p_briefing ->> 'started_at')::timestamptz, (p_briefing ->> 'finished_at')::timestamptz,
          (p_briefing ->> 'duration_ms')::integer, coalesce((p_briefing ->> 'retries')::smallint, 0),
          p_briefing ->> 'en', p_briefing ->> 'mr', p_briefing #>> '{error,code}', p_briefing #>> '{error,message}')
  RETURNING id INTO v_id;

  INSERT INTO ai_usage (workspace_id, purpose, briefing_id, occurred_at, engine, run_label, stage, model, tier, calls, pages,
                        input_tokens, output_tokens, cache_read_input_tokens, cache_write_input_tokens)
  SELECT p_workspace, 'briefing', v_id, (p_briefing ->> 'started_at')::timestamptz, p_briefing ->> 'engine',
         p_briefing ->> 'run_label', u ->> 'stage', u ->> 'model', coalesce(u ->> 'tier', 'standard'),
         coalesce((u ->> 'calls')::integer, 1), (u ->> 'pages')::integer, (u ->> 'input_tokens')::bigint,
         (u ->> 'output_tokens')::bigint, (u ->> 'cache_read_input_tokens')::bigint,
         (u ->> 'cache_write_input_tokens')::bigint
  FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_briefing -> 'usage') = 'array' THEN p_briefing -> 'usage'
                                 ELSE '[]'::jsonb END) AS u;
  RETURN v_id;
END
$$;

-- ---------------------------------------------------------------- field scores

-- One row per reading and field of the intake form: what the engine said, what
-- the reviewer confirmed, and the verdict. Accuracy is always computed from
-- these rows by a query; no percentage is stored anywhere.
CREATE TABLE reading_field_scores (
  workspace_id     uuid NOT NULL,
  reading_id       bigint NOT NULL,
  field            text NOT NULL,
  ai_value         jsonb NOT NULL,
  confirmed_value  jsonb NOT NULL,
  -- The engine's own confidence in the value (high, medium, low), where it gives one.
  confidence       text CHECK (confidence IN ('high', 'medium', 'low')),
  outcome          text NOT NULL,
  reviewed_by      text NOT NULL,
  reviewed_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, reading_id, field),
  FOREIGN KEY (workspace_id, reading_id) REFERENCES ai_readings (workspace_id, id) ON DELETE CASCADE,
  -- accepted = confirmed as read; edited = the reviewer changed it.
  CONSTRAINT reading_field_scores_outcome_check CHECK (outcome IN ('accepted', 'edited'))
);

-- "Acceptable / not acceptable" on a reading's case brief (summary) and on its
-- department recommendation.
CREATE TABLE reading_marks (
  workspace_id uuid NOT NULL,
  reading_id   bigint NOT NULL,
  item         text NOT NULL CHECK (item IN ('summary', 'recommendation')),
  acceptable   boolean NOT NULL,
  note         text,
  reviewed_by  text NOT NULL,
  reviewed_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, reading_id, item),
  FOREIGN KEY (workspace_id, reading_id) REFERENCES ai_readings (workspace_id, id) ON DELETE CASCADE
);

CREATE TABLE briefing_marks (
  workspace_id uuid NOT NULL,
  briefing_id  bigint NOT NULL,
  acceptable   boolean NOT NULL,
  note         text,
  reviewed_by  text NOT NULL,
  reviewed_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, briefing_id),
  FOREIGN KEY (workspace_id, briefing_id) REFERENCES briefings (workspace_id, id) ON DELETE CASCADE
);

-- The intake form's fields as one engine read them: the same nineteen fields,
-- from the same places, as FIELD_SOURCES in src/lib/server/pipeline.ts.
CREATE FUNCTION reading_field_values(p_reader jsonb, p_reasoner jsonb)
RETURNS TABLE (field text, value jsonb, confidence text)
LANGUAGE sql IMMUTABLE
AS $$
  SELECT v.field, coalesce(v.value, v.empty), v.confidence
  FROM (VALUES
    ('applicant_name_original', p_reader #> '{fields,applicant_name_original}', 'null'::jsonb, p_reader #>> '{confidence,applicant_name}'),
    ('applicant_name_roman',    p_reader #> '{fields,applicant_name_roman}',    'null'::jsonb, p_reader #>> '{confidence,applicant_name}'),
    ('mobile',                  p_reader #> '{fields,mobile}',                  'null'::jsonb, p_reader #>> '{confidence,mobile}'),
    ('address',                 p_reader #> '{fields,address}',                 'null'::jsonb, p_reader #>> '{confidence,address}'),
    ('locality',                p_reader #> '{fields,locality}',                'null'::jsonb, p_reader #>> '{confidence,locality}'),
    ('taluka',                  p_reader #> '{fields,taluka}',                  'null'::jsonb, p_reader #>> '{confidence,taluka}'),
    ('district',                p_reader #> '{fields,district}',                'null'::jsonb, p_reader #>> '{confidence,district}'),
    ('letter_date',             p_reader #> '{fields,letter_date}',             'null'::jsonb, p_reader #>> '{confidence,letter_date}'),
    ('subject',                 p_reader #> '{fields,subject}',                 'null'::jsonb, p_reader #>> '{confidence,subject}'),
    ('language',                p_reader -> 'language',                         'null'::jsonb, NULL),
    ('summary_en',              p_reasoner -> 'summary_en',                     'null'::jsonb, NULL),
    ('summary_local',           p_reasoner -> 'summary_local',                  'null'::jsonb, NULL),
    ('category',                p_reasoner -> 'category',                       'null'::jsonb, p_reasoner #>> '{confidence,category}'),
    ('department',              p_reasoner -> 'department',                     'null'::jsonb, p_reasoner #>> '{confidence,department}'),
    ('secondary_departments',   p_reasoner -> 'secondary_departments',          '[]'::jsonb,   NULL),
    ('priority',                p_reasoner -> 'priority',                       'null'::jsonb, NULL),
    ('prior_follow_ups',        p_reader #> '{fields,prior_follow_ups}',        '[]'::jsonb,   NULL),
    ('attachments',             p_reader #> '{fields,attachments}',             '[]'::jsonb,   NULL),
    ('signatories',             p_reader #> '{fields,signatories}',             '[]'::jsonb,   NULL)
  ) AS v (field, value, empty, confidence)
$$;

-- The same nineteen fields as staff confirmed them.
CREATE FUNCTION confirmed_field_values(a applications)
RETURNS TABLE (field text, value jsonb)
LANGUAGE sql IMMUTABLE
AS $$
  SELECT v.field, coalesce(v.value, 'null'::jsonb)
  FROM (VALUES
    ('applicant_name_original', to_jsonb(a.applicant_name_original)),
    ('applicant_name_roman',    to_jsonb(a.applicant_name_roman)),
    ('mobile',                  to_jsonb(a.mobile)),
    ('address',                 to_jsonb(a.address)),
    ('locality',                to_jsonb(a.locality)),
    ('taluka',                  to_jsonb(a.taluka)),
    ('district',                to_jsonb(a.district)),
    ('letter_date',             to_jsonb(to_char(a.letter_date, 'YYYY-MM-DD'))),
    ('subject',                 to_jsonb(a.subject)),
    ('language',                to_jsonb(a.language)),
    ('summary_en',              to_jsonb(a.summary_en)),
    ('summary_local',           to_jsonb(a.summary_local)),
    ('category',                to_jsonb(a.category)),
    ('department',              to_jsonb(a.department)),
    ('secondary_departments',   to_jsonb(a.secondary_departments)),
    ('priority',                to_jsonb(a.priority)),
    ('prior_follow_ups',        to_jsonb(a.prior_follow_ups)),
    ('attachments',             to_jsonb(a.attachments)),
    ('signatories',             to_jsonb(a.signatories))
  ) AS v (field, value)
$$;

-- How a field is reported: exact values are the headline; free text and lists
-- are reported beside them; the two summaries are judged by their mark.
CREATE FUNCTION field_kind(p_field text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$
  SELECT CASE
    WHEN p_field IN ('mobile', 'letter_date', 'language', 'category', 'department', 'priority') THEN 'exact'
    WHEN p_field IN ('summary_en', 'summary_local') THEN 'generated'
    WHEN p_field IN ('secondary_departments', 'prior_follow_ups', 'attachments', 'signatories') THEN 'list'
    ELSE 'text'
  END
$$;

-- Score the reading staff verified, at the moment they verify: every field is
-- 'accepted' if the confirmed value equals what the engine read, else 'edited'.
-- Call it in the same transaction as the save that verifies the application
-- (a later transfer changes the department on the record). Returns the number
-- of fields scored. Scoring again replaces the earlier scores.
CREATE FUNCTION record_primary_review(p_workspace uuid, p_reading_id bigint, p_reviewer text, p_at timestamptz DEFAULT now())
RETURNS integer
LANGUAGE plpgsql
SET search_path = citizen_connect, pg_temp
AS $$
DECLARE
  v_rows integer;
BEGIN
  INSERT INTO reading_field_scores AS s
    (workspace_id, reading_id, field, ai_value, confirmed_value, confidence, outcome, reviewed_by, reviewed_at)
  SELECT r.workspace_id, r.id, f.field, f.value, c.value, f.confidence,
         CASE WHEN f.value = c.value THEN 'accepted' ELSE 'edited' END, p_reviewer, p_at
  FROM ai_readings r
  JOIN applications a ON a.workspace_id = r.workspace_id AND a.token = r.token
  CROSS JOIN LATERAL reading_field_values(r.reader_output, r.reasoner_output) f
  JOIN LATERAL confirmed_field_values(a) c ON c.field = f.field
  WHERE r.workspace_id = p_workspace AND r.id = p_reading_id AND r.status = 'succeeded' AND a.verified_at IS NOT NULL
  ON CONFLICT (workspace_id, reading_id, field) DO UPDATE
    SET ai_value = EXCLUDED.ai_value, confirmed_value = EXCLUDED.confirmed_value, confidence = EXCLUDED.confidence,
        outcome = EXCLUDED.outcome, reviewed_by = EXCLUDED.reviewed_by, reviewed_at = EXCLUDED.reviewed_at;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows = 0 THEN
    RAISE EXCEPTION 'reading % cannot be scored: it did not succeed, or its application is not verified', p_reading_id
      USING ERRCODE = 'no_data_found';
  END IF;
  RETURN v_rows;
END
$$;

-- ---------------------------------------------------------------- report views

-- The group PRD §9 reports by: 'handwritten', or 'typed_<language>'
-- ('typed_mr', 'typed_en'), or 'unlabelled' when the letter type was not set.
CREATE FUNCTION letter_group(p_letter_type text, p_language text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$
  SELECT CASE
    WHEN p_letter_type = 'handwritten' THEN 'handwritten'
    WHEN p_letter_type = 'typed' THEN 'typed_' || coalesce(p_language, 'unknown')
    ELSE 'unlabelled'
  END
$$;

-- Every score with what the report groups by.
CREATE VIEW field_score_details WITH (security_invoker = true) AS
SELECT s.workspace_id,
       r.token,
       s.reading_id,
       r.reading_position,
       r.engine,
       r.run_label,
       s.field,
       field_kind(s.field) AS field_kind,
       s.ai_value,
       s.confirmed_value,
       s.confidence,
       s.outcome,
       s.outcome IN ('accepted', 'matched', 'also_acceptable') AS correct,
       s.reviewed_by,
       s.reviewed_at,
       a.letter_type,
       a.language,
       letter_group(a.letter_type, a.language) AS letter_group
FROM reading_field_scores s
JOIN ai_readings r ON r.workspace_id = s.workspace_id AND r.id = s.reading_id
JOIN applications a ON a.workspace_id = r.workspace_id AND a.token = r.token;

-- Every acceptable mark, readings and briefings together.
CREATE VIEW acceptance_mark_details WITH (security_invoker = true) AS
SELECT m.workspace_id, m.item, r.engine, r.run_label, r.reading_position AS position, r.token,
       a.language, letter_group(a.letter_type, a.language) AS letter_group,
       m.acceptable, m.reviewed_by, m.reviewed_at
FROM reading_marks m
JOIN ai_readings r ON r.workspace_id = m.workspace_id AND r.id = m.reading_id
JOIN applications a ON a.workspace_id = r.workspace_id AND a.token = r.token
UNION ALL
SELECT m.workspace_id, 'briefing', b.engine, b.run_label, b.briefing_position, NULL,
       NULL, NULL,
       m.acceptable, m.reviewed_by, m.reviewed_at
FROM briefing_marks m
JOIN briefings b ON b.workspace_id = m.workspace_id AND b.id = m.briefing_id;

-- Readings finished per engine and run: how many failed, how long they took.
CREATE VIEW ai_reading_outcomes WITH (security_invoker = true) AS
SELECT workspace_id, run_label, engine,
       count(*) AS readings,
       count(*) FILTER (WHERE status = 'succeeded') AS succeeded,
       count(*) FILTER (WHERE status = 'failed') AS failed,
       round(100.0 * count(*) FILTER (WHERE status = 'failed') / count(*), 1) AS failed_pct,
       sum(retries) AS retries,
       round(avg((reader_ms + reasoner_ms) / 1000.0) FILTER (WHERE status = 'succeeded'), 1) AS avg_seconds
FROM ai_readings
WHERE status IN ('succeeded', 'failed')
GROUP BY workspace_id, run_label, engine;

-- Usage per office day, engine and priced model. Days are the workspace's own
-- calendar days (India time for the pilot). Counts only: multiply by prices in
-- the report query.
CREATE VIEW ai_usage_daily WITH (security_invoker = true) AS
SELECT u.workspace_id,
       (u.occurred_at AT TIME ZONE t.timezone)::date AS day,
       u.engine, u.purpose, u.stage, u.model, u.tier, u.run_label,
       sum(u.calls) AS calls,
       sum(u.pages) AS pages,
       sum(u.input_tokens) AS input_tokens,
       sum(u.output_tokens) AS output_tokens,
       sum(u.cache_read_input_tokens) AS cache_read_input_tokens,
       sum(u.cache_write_input_tokens) AS cache_write_input_tokens
FROM ai_usage u
JOIN workspaces t ON t.id = u.workspace_id
GROUP BY u.workspace_id, (u.occurred_at AT TIME ZONE t.timezone)::date, u.engine, u.purpose, u.stage, u.model, u.tier, u.run_label;

-- ---------------------------------------------------------------- access

GRANT SELECT, INSERT, UPDATE, DELETE ON briefings, reading_field_scores, reading_marks, briefing_marks TO citizen_connect_app;
GRANT SELECT ON field_score_details, acceptance_mark_details, ai_reading_outcomes, ai_usage_daily TO citizen_connect_app;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA citizen_connect TO citizen_connect_app;

CALL enable_workspace_isolation('briefings');
CALL enable_workspace_isolation('reading_field_scores');
CALL enable_workspace_isolation('reading_marks');
CALL enable_workspace_isolation('briefing_marks');
