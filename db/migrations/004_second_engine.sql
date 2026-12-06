-- Citizen Connect: a second AI engine read beside the first (the blind
-- comparison during acceptance testing).
--
-- Used only when two engines read the same application. The tables of
-- 001 to 003 already hold any number of readings per application; this file
-- adds what only a comparison needs:
--   reading_assignments       which engine is Reading 1 and Reading 2, fixed before testing
--   the Reading 2 verdicts    matched, also_acceptable, wrong
--   application_readings_doc  both readings for the screen, without engine names
--   the "comparable" flag     so an application where one engine failed is left
--                             out of the field comparison, while its failure still counts

SET search_path = citizen_connect;

-- ---------------------------------------------------------------- the shuffle

-- The plan for a run: which engine reads each application at which position.
-- Written once, before the run starts (the balanced shuffle), then only read.
CREATE TABLE reading_assignments (
  workspace_id      uuid NOT NULL,
  run_label         text NOT NULL,
  token             text NOT NULL,
  reading_position  smallint NOT NULL CHECK (reading_position >= 1),
  engine            text NOT NULL,
  PRIMARY KEY (workspace_id, run_label, token, reading_position),
  UNIQUE (workspace_id, run_label, token, engine),
  FOREIGN KEY (workspace_id, token) REFERENCES applications (workspace_id, token) ON DELETE CASCADE
);

-- ---------------------------------------------------------------- Reading 2 verdicts

-- Reading 2 is judged only where it differs from the confirmed values:
--   matched          equal to the confirmed value, nothing to judge
--   also_acceptable  different, and the reviewer accepts it
--   wrong            different, and the reviewer rejects it
ALTER TABLE reading_field_scores
  DROP CONSTRAINT reading_field_scores_outcome_check,
  ADD CONSTRAINT reading_field_scores_outcome_check
    CHECK (outcome IN ('accepted', 'edited', 'matched', 'also_acceptable', 'wrong')),
  -- 'review' = a person judged it; 'background' = compared automatically with
  -- the confirmed record because nobody reviewed the second tab. Reported apart.
  ADD COLUMN method text NOT NULL DEFAULT 'review' CHECK (method IN ('review', 'background'));

-- Score a reading that was shown beside the verified one.
--   p_judgements  { "<field>": "wrong" | "also_acceptable", ... } for every
--                 field that differs from the confirmed value. A differing
--                 field without a verdict is refused, which is the rule that
--                 verification is complete only when both tabs are done.
--                 NULL = background scoring: every difference counts as wrong.
-- The two summaries are not scored here: a second engine's wording always
-- differs, and the summary is judged by its "acceptable" mark instead.
CREATE FUNCTION record_secondary_review(p_workspace uuid, p_reading_id bigint, p_reviewer text,
                                        p_judgements jsonb DEFAULT NULL, p_at timestamptz DEFAULT now())
RETURNS integer
LANGUAGE plpgsql
SET search_path = citizen_connect, pg_temp
AS $$
DECLARE
  v_rows    integer;
  v_missing text;
  v_bad     text;
BEGIN
  SELECT string_agg(f.field, ', ' ORDER BY f.field) FILTER (WHERE NOT p_judgements ? f.field),
         string_agg(f.field, ', ' ORDER BY f.field)
           FILTER (WHERE p_judgements ? f.field AND p_judgements ->> f.field NOT IN ('wrong', 'also_acceptable'))
  INTO v_missing, v_bad
  FROM ai_readings r
  JOIN applications a ON a.workspace_id = r.workspace_id AND a.token = r.token
  CROSS JOIN LATERAL reading_field_values(r.reader_output, r.reasoner_output) f
  JOIN LATERAL confirmed_field_values(a) c ON c.field = f.field
  WHERE r.workspace_id = p_workspace AND r.id = p_reading_id AND f.value <> c.value AND p_judgements IS NOT NULL
    AND field_kind(f.field) <> 'generated';
  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'reading %: these fields differ from the confirmed values and have no verdict: %', p_reading_id, v_missing
      USING ERRCODE = '23514';
  END IF;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'reading %: a verdict must be "wrong" or "also_acceptable" (%)', p_reading_id, v_bad
      USING ERRCODE = '23514';
  END IF;

  INSERT INTO reading_field_scores AS s
    (workspace_id, reading_id, field, ai_value, confirmed_value, confidence, outcome, method, reviewed_by, reviewed_at)
  SELECT r.workspace_id, r.id, f.field, f.value, c.value, f.confidence,
         CASE WHEN f.value = c.value THEN 'matched'
              WHEN p_judgements IS NULL THEN 'wrong'
              ELSE p_judgements ->> f.field END,
         CASE WHEN p_judgements IS NULL THEN 'background' ELSE 'review' END,
         p_reviewer, p_at
  FROM ai_readings r
  JOIN applications a ON a.workspace_id = r.workspace_id AND a.token = r.token
  CROSS JOIN LATERAL reading_field_values(r.reader_output, r.reasoner_output) f
  JOIN LATERAL confirmed_field_values(a) c ON c.field = f.field
  WHERE r.workspace_id = p_workspace AND r.id = p_reading_id AND r.status = 'succeeded' AND a.verified_at IS NOT NULL
    AND field_kind(f.field) <> 'generated'
  ON CONFLICT (workspace_id, reading_id, field) DO UPDATE
    SET ai_value = EXCLUDED.ai_value, confirmed_value = EXCLUDED.confirmed_value, confidence = EXCLUDED.confidence,
        outcome = EXCLUDED.outcome, method = EXCLUDED.method, reviewed_by = EXCLUDED.reviewed_by,
        reviewed_at = EXCLUDED.reviewed_at;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows = 0 THEN
    RAISE EXCEPTION 'reading % cannot be scored: it did not succeed, or its application is not verified', p_reading_id
      USING ERRCODE = 'no_data_found';
  END IF;
  RETURN v_rows;
END
$$;

-- ---------------------------------------------------------------- both readings, blind

-- The readings of an application for the screen, one per position, in order.
-- By default it carries nothing that tells the engines apart: no engine or
-- model name, no timings, no error text. Only p_reveal = true adds them, and
-- only the report should ask for that.
CREATE FUNCTION application_readings_doc(p_workspace uuid, p_token text, p_reveal boolean DEFAULT false) RETURNS jsonb
LANGUAGE sql STABLE
SET search_path = citizen_connect, pg_temp
AS $$
  SELECT coalesce(jsonb_agg(
           jsonb_build_object(
             'position', l.reading_position,
             'status', l.status,
             'reader', CASE WHEN l.status = 'succeeded' THEN l.reader_output END,
             'reasoner', CASE WHEN l.status = 'succeeded' THEN l.reasoner_output END,
             'read_at', iso(l.finished_at))
           || CASE WHEN p_reveal THEN jsonb_build_object(
                'reading_id', l.id,
                'engine', l.engine,
                'engine_steps', jsonb_build_object('reader', l.reader_id, 'reasoner', l.reasoner_id),
                'timings_ms', jsonb_build_object('reader', l.reader_ms, 'reasoner', l.reasoner_ms),
                'retries', l.retries,
                'run_label', l.run_label,
                'error', CASE WHEN l.status = 'failed' THEN jsonb_build_object(
                  'stage', l.error_stage, 'code', l.error_code, 'message', l.error_message) END)
              ELSE '{}'::jsonb END
           ORDER BY l.reading_position), '[]'::jsonb)
  FROM applications a
  CROSS JOIN LATERAL (
    -- per position: the current reading, or else the latest attempt at the current pages
    SELECT DISTINCT ON (r.reading_position) r.*
    FROM ai_readings r
    WHERE r.workspace_id = a.workspace_id AND r.token = a.token AND r.pages_version = a.pages_version
    ORDER BY r.reading_position, r.is_current DESC, r.started_at DESC, r.id DESC
  ) l
  WHERE a.workspace_id = p_workspace AND a.token = p_token
$$;

-- ---------------------------------------------------------------- comparable applications

-- Adds two columns to the scores view:
--   method      'review' or 'background'
--   comparable  true when, in the same run, readings at two or more positions
--               of this application were scored the same way. An application
--               where one engine failed has one scored reading, so it is not
--               comparable; its failed reading still counts in ai_reading_outcomes.
CREATE OR REPLACE VIEW field_score_details WITH (security_invoker = true) AS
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
       letter_group(a.letter_type, a.language) AS letter_group,
       s.method,
       EXISTS (
         SELECT FROM ai_readings r2
         JOIN reading_field_scores s2 ON s2.workspace_id = r2.workspace_id AND s2.reading_id = r2.id
         WHERE r2.workspace_id = r.workspace_id AND r2.token = r.token
           AND r2.run_label IS NOT DISTINCT FROM r.run_label
           AND r2.reading_position <> r.reading_position
           AND s2.method = s.method
       ) AS comparable
FROM reading_field_scores s
JOIN ai_readings r ON r.workspace_id = s.workspace_id AND r.id = s.reading_id
JOIN applications a ON a.workspace_id = r.workspace_id AND a.token = r.token;

-- ---------------------------------------------------------------- access

GRANT SELECT, INSERT, UPDATE, DELETE ON reading_assignments TO citizen_connect_app;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA citizen_connect TO citizen_connect_app;
CALL enable_workspace_isolation('reading_assignments');
