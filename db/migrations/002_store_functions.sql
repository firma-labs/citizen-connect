-- Citizen Connect: the SQL behind the `Store` interface.
--
-- The app reads and writes an application as one JSON document (the
-- `Application` type). These functions are the only place that knows how that
-- document maps onto the tables, so the app's store, the import of existing
-- JSON records and the tests all use the same mapping.
--
--   application_doc               Store.get, Store.list
--   create_application_if_absent  Store.createIfAbsent, and the import
--   save_application              Store.update
--   remove_application            Store.remove
--   take_ai_read                  Store.takeAiRead
--   record_ai_reading             a reading with its usage and failure details
--                                 (more than the document can carry)

SET search_path = citizen_connect;

-- ---------------------------------------------------------------- helpers

-- A timestamp as JavaScript's Date.toISOString() writes it.
CREATE FUNCTION iso(p timestamptz) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT to_char(p AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') $$;

-- A JSON array of strings as text[], in order. Anything else gives an empty array.
CREATE FUNCTION jsonb_text_array(p jsonb) RETURNS text[]
LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$
  SELECT coalesce(array_agg(e ORDER BY n), '{}')
  FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(p) = 'array' THEN p ELSE '[]'::jsonb END)
       WITH ORDINALITY AS t (e, n)
$$;

-- ---------------------------------------------------------------- read

-- The application as the `Application` document, or NULL if there is none.
-- Optional keys are always present in their empty form (pages_version 0,
-- archived null, and so on).
CREATE FUNCTION application_doc(p_workspace uuid, p_token text) RETURNS jsonb
LANGUAGE sql STABLE
SET search_path = citizen_connect, pg_temp
AS $$
  SELECT jsonb_build_object(
    'token', a.token,
    'venue', a.venue,
    'captured_at', iso(a.captured_at),
    'captured_by', a.captured_by,
    'page_count', a.page_count,
    'pages_received', to_jsonb(a.pages_received),
    'pages_version', a.pages_version,
    'status', a.status,
    'read_started_at', iso(a.read_started_at),
    'read_error', a.read_error,
    'read_error_code', a.read_error_code,
    'extraction', (
      SELECT jsonb_build_object(
        'reader', r.reader_output,
        'reasoner', r.reasoner_output,
        'engine', jsonb_build_object('reader', r.reader_id, 'reasoner', r.reasoner_id),
        'timings_ms', jsonb_build_object('reader', r.reader_ms, 'reasoner', r.reasoner_ms),
        'read_at', iso(r.finished_at))
      FROM ai_readings r
      WHERE r.workspace_id = a.workspace_id AND r.token = a.token AND r.is_current
      ORDER BY r.reading_position
      LIMIT 1),
    'reading_live', a.reading_live,
    'verified', CASE WHEN a.verified_at IS NULL THEN NULL ELSE jsonb_build_object(
      'applicant_name_original', a.applicant_name_original,
      'applicant_name_roman', a.applicant_name_roman,
      'mobile', a.mobile,
      'address', a.address,
      'locality', a.locality,
      'taluka', a.taluka,
      'district', a.district,
      'letter_date', to_char(a.letter_date, 'YYYY-MM-DD'),
      'subject', a.subject,
      'language', a.language,
      'summary_en', a.summary_en,
      'summary_local', a.summary_local,
      'category', a.category,
      'department', a.department,
      'secondary_departments', to_jsonb(a.secondary_departments),
      'priority', a.priority,
      'prior_follow_ups', to_jsonb(a.prior_follow_ups),
      'attachments', to_jsonb(a.attachments),
      'signatories', to_jsonb(a.signatories)) END,
    'verified_at', iso(a.verified_at),
    'verified_by', a.verified_by,
    'sla_due_at', iso(a.sla_due_at),
    'closing_remark', a.closing_remark,
    'resolved_at', iso(a.resolved_at),
    'resolved_by', a.resolved_by,
    'resolved_on_spot', a.resolved_on_spot,
    'reminders_sent', a.reminders_sent,
    'last_reminder_at', iso(a.last_reminder_at),
    'sms', coalesce((
      SELECT jsonb_agg(
               jsonb_build_object('to', m.recipient, 'language', m.language, 'body', m.body,
                                  'provider', m.provider, 'status', m.status, 'at', iso(m.sent_at))
               || CASE WHEN m.channel IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('channel', m.channel) END
               || CASE WHEN m.detail IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('detail', m.detail) END
               ORDER BY m.seq)
      FROM application_messages m WHERE m.workspace_id = a.workspace_id AND m.token = a.token), '[]'::jsonb),
    'audit', coalesce((
      SELECT jsonb_agg(
               jsonb_build_object('at', iso(e.at), 'by', e.actor, 'action', e.action)
               || CASE WHEN e.field IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('field', e.field) END
               || CASE WHEN e.from_value IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('from', e.from_value) END
               || CASE WHEN e.to_value IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('to', e.to_value) END
               ORDER BY e.seq)
      FROM application_audit e WHERE e.workspace_id = a.workspace_id AND e.token = a.token), '[]'::jsonb),
    'archived', CASE WHEN a.archived_at IS NULL THEN NULL ELSE jsonb_build_object(
      'at', iso(a.archived_at), 'by', a.archived_by, 'reason', a.archive_reason, 'note', a.archive_note) END,
    'updated_at', iso(a.updated_at))
  FROM applications a
  WHERE a.workspace_id = p_workspace AND a.token = p_token
$$;

-- ---------------------------------------------------------------- write

-- Writes a whole `Application` document onto a row that already exists and is
-- locked by the caller. Internal: called by save_application and
-- create_application_if_absent.
CREATE FUNCTION write_application(p_workspace uuid, p_doc jsonb) RETURNS void
LANGUAGE plpgsql
SET search_path = citizen_connect, pg_temp
AS $$
DECLARE
  v_token     text  := p_doc ->> 'token';
  v           jsonb := p_doc -> 'verified';
  arch        jsonb := p_doc -> 'archived';
  x           jsonb := p_doc -> 'extraction';
  v_verified  boolean := jsonb_typeof(p_doc -> 'verified') = 'object';
  n_have      integer;
  n_doc       integer;
  cur_read_at timestamptz;
  x_read_at   timestamptz;
BEGIN
  UPDATE applications SET
    venue            = p_doc ->> 'venue',
    captured_at      = (p_doc ->> 'captured_at')::timestamptz,
    captured_by      = p_doc ->> 'captured_by',
    page_count       = (p_doc ->> 'page_count')::integer,
    pages_received   = jsonb_text_array(p_doc -> 'pages_received')::integer[],
    pages_version    = coalesce((p_doc ->> 'pages_version')::integer, 0),
    status           = p_doc ->> 'status',
    read_started_at  = (p_doc ->> 'read_started_at')::timestamptz,
    read_error       = p_doc ->> 'read_error',
    read_error_code  = p_doc ->> 'read_error_code',
    reading_live     = nullif(p_doc -> 'reading_live', 'null'::jsonb),
    verified_at      = (p_doc ->> 'verified_at')::timestamptz,
    verified_by      = p_doc ->> 'verified_by',
    applicant_name_original = v ->> 'applicant_name_original',
    applicant_name_roman    = v ->> 'applicant_name_roman',
    mobile           = v ->> 'mobile',
    address          = v ->> 'address',
    locality         = v ->> 'locality',
    taluka           = v ->> 'taluka',
    district         = v ->> 'district',
    letter_date      = (v ->> 'letter_date')::date,
    subject          = v ->> 'subject',
    language         = v ->> 'language',
    summary_en       = v ->> 'summary_en',
    summary_local    = v ->> 'summary_local',
    category         = v ->> 'category',
    department       = v ->> 'department',
    secondary_departments = jsonb_text_array(v -> 'secondary_departments'),
    priority         = v ->> 'priority',
    prior_follow_ups = jsonb_text_array(v -> 'prior_follow_ups'),
    attachments      = jsonb_text_array(v -> 'attachments'),
    signatories      = jsonb_text_array(v -> 'signatories'),
    sla_due_at       = (p_doc ->> 'sla_due_at')::timestamptz,
    closing_remark   = p_doc ->> 'closing_remark',
    resolved_at      = (p_doc ->> 'resolved_at')::timestamptz,
    resolved_by      = p_doc ->> 'resolved_by',
    resolved_on_spot = coalesce((p_doc ->> 'resolved_on_spot')::boolean, false),
    reminders_sent   = coalesce((p_doc ->> 'reminders_sent')::integer, 0),
    last_reminder_at = (p_doc ->> 'last_reminder_at')::timestamptz,
    archived_at      = (arch ->> 'at')::timestamptz,
    archived_by      = arch ->> 'by',
    archive_reason   = arch ->> 'reason',
    archive_note     = arch ->> 'note',
    updated_at       = coalesce((p_doc ->> 'updated_at')::timestamptz, date_trunc('milliseconds', now())),
    row_version      = row_version + 1
  WHERE workspace_id = p_workspace AND token = v_token;

  IF v_verified AND (p_doc ->> 'verified_at') IS NULL THEN
    RAISE EXCEPTION 'application %: verified details without verified_at', v_token USING ERRCODE = '23514';
  END IF;

  -- Audit trail: append what is new. It can never get shorter.
  SELECT count(*) INTO n_have FROM application_audit WHERE workspace_id = p_workspace AND token = v_token;
  n_doc := CASE WHEN jsonb_typeof(p_doc -> 'audit') = 'array' THEN jsonb_array_length(p_doc -> 'audit') ELSE 0 END;
  IF n_doc < n_have THEN
    RAISE EXCEPTION 'application %: the audit trail is append-only (% entries stored, % given)', v_token, n_have, n_doc
      USING ERRCODE = '23514';
  END IF;
  INSERT INTO application_audit (workspace_id, token, seq, at, actor, action, field, from_value, to_value)
  SELECT p_workspace, v_token, n, (e ->> 'at')::timestamptz, e ->> 'by', e ->> 'action', e ->> 'field',
         CASE WHEN e ? 'from' THEN e -> 'from' END,
         CASE WHEN e ? 'to' THEN e -> 'to' END
  FROM jsonb_array_elements(CASE WHEN n_doc > 0 THEN p_doc -> 'audit' ELSE '[]'::jsonb END) WITH ORDINALITY AS t (e, n)
  WHERE n > n_have;

  -- Messages to the citizen: the same rule.
  SELECT count(*) INTO n_have FROM application_messages WHERE workspace_id = p_workspace AND token = v_token;
  n_doc := CASE WHEN jsonb_typeof(p_doc -> 'sms') = 'array' THEN jsonb_array_length(p_doc -> 'sms') ELSE 0 END;
  IF n_doc < n_have THEN
    RAISE EXCEPTION 'application %: the message log is append-only (% stored, % given)', v_token, n_have, n_doc
      USING ERRCODE = '23514';
  END IF;
  INSERT INTO application_messages (workspace_id, token, seq, channel, recipient, language, body, provider, status, detail, sent_at)
  SELECT p_workspace, v_token, n, m ->> 'channel', m ->> 'to', m ->> 'language', m ->> 'body', m ->> 'provider',
         m ->> 'status', m ->> 'detail', (m ->> 'at')::timestamptz
  FROM jsonb_array_elements(CASE WHEN n_doc > 0 THEN p_doc -> 'sms' ELSE '[]'::jsonb END) WITH ORDINALITY AS t (m, n)
  WHERE n > n_have;

  -- `extraction` is the current reading at the lowest position (position 1,
  -- unless that engine failed and another engine's reading stands alone).
  SELECT finished_at INTO cur_read_at
  FROM ai_readings
  WHERE workspace_id = p_workspace AND token = v_token AND is_current
  ORDER BY reading_position
  LIMIT 1;

  IF jsonb_typeof(x) IS DISTINCT FROM 'object' THEN
    -- No extraction (new application, or a rescan): nothing read from earlier pages is current any more.
    UPDATE ai_readings SET is_current = false
    WHERE workspace_id = p_workspace AND token = v_token AND is_current;
  ELSE
    x_read_at := (x ->> 'read_at')::timestamptz;
    IF cur_read_at IS DISTINCT FROM x_read_at THEN
      -- A reading the tables have not seen: keep the old one as history, add this one as current.
      UPDATE ai_readings SET is_current = false
      WHERE workspace_id = p_workspace AND token = v_token AND reading_position = 1 AND is_current;
      INSERT INTO ai_readings (workspace_id, token, reading_position, pages_version, engine, reader_id, reasoner_id, status,
                               is_current, started_at, finished_at, reader_ms, reasoner_ms, reader_output, reasoner_output)
      VALUES (p_workspace, v_token, 1, coalesce((p_doc ->> 'pages_version')::integer, 0),
              CASE WHEN x #>> '{engine,reader}' = x #>> '{engine,reasoner}' THEN x #>> '{engine,reader}'
                   ELSE concat_ws(' + ', x #>> '{engine,reader}', x #>> '{engine,reasoner}') END,
              x #>> '{engine,reader}', x #>> '{engine,reasoner}', 'succeeded', true,
              x_read_at - make_interval(secs => (coalesce((x #>> '{timings_ms,reader}')::numeric, 0)
                                               + coalesce((x #>> '{timings_ms,reasoner}')::numeric, 0)) / 1000.0),
              x_read_at, (x #>> '{timings_ms,reader}')::integer, (x #>> '{timings_ms,reasoner}')::integer,
              x -> 'reader', x -> 'reasoner');
    END IF;
  END IF;
END
$$;

-- Store.createIfAbsent: insert the application unless the token exists, and
-- return what is stored either way. Safe to call twice at the same moment: the
-- primary key lets exactly one insert through.
CREATE FUNCTION create_application_if_absent(p_workspace uuid, p_doc jsonb) RETURNS jsonb
LANGUAGE plpgsql
SET search_path = citizen_connect, pg_temp
AS $$
DECLARE
  v_inserted integer;
BEGIN
  INSERT INTO applications (workspace_id, token, venue, captured_at, page_count, status, updated_at, row_version)
  VALUES (p_workspace, p_doc ->> 'token', p_doc ->> 'venue', (p_doc ->> 'captured_at')::timestamptz,
          (p_doc ->> 'page_count')::integer, p_doc ->> 'status',
          coalesce((p_doc ->> 'updated_at')::timestamptz, now()), 0)
  ON CONFLICT (workspace_id, token) DO NOTHING;
  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  IF v_inserted = 1 THEN
    PERFORM write_application(p_workspace, p_doc);
  END IF;
  RETURN application_doc(p_workspace, p_doc ->> 'token');
END
$$;

-- Store.update, second half: save the document the app changed.
--   p_expected_version  the row_version read with the document. If the row has
--                       moved on since, nothing is written and NULL comes back:
--                       read again and re-apply the change.
--                       NULL = save regardless (the caller holds the row lock).
-- Returns the new row_version. Raises no_data_found if the application is gone.
CREATE FUNCTION save_application(p_workspace uuid, p_doc jsonb, p_expected_version bigint DEFAULT NULL) RETURNS bigint
LANGUAGE plpgsql
SET search_path = citizen_connect, pg_temp
AS $$
DECLARE
  v_version bigint;
BEGIN
  SELECT row_version INTO v_version
  FROM applications
  WHERE workspace_id = p_workspace AND token = p_doc ->> 'token'
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'application % not found', p_doc ->> 'token' USING ERRCODE = 'no_data_found';
  END IF;
  IF p_expected_version IS NOT NULL AND v_version <> p_expected_version THEN
    RETURN NULL;
  END IF;
  PERFORM write_application(p_workspace, p_doc);
  RETURN v_version + 1;
END
$$;

-- Store.remove: leave the marker, delete the application and everything under
-- it, and hand back the storage keys of its page images so the caller can
-- delete them from object storage.
CREATE FUNCTION remove_application(p_workspace uuid, p_token text, p_by text) RETURNS SETOF text
LANGUAGE plpgsql
SET search_path = citizen_connect, pg_temp
AS $$
BEGIN
  INSERT INTO removed_applications (workspace_id, token, removed_by)
  VALUES (p_workspace, p_token, p_by)
  ON CONFLICT (workspace_id, token) DO NOTHING;
  RETURN QUERY
    DELETE FROM application_pages WHERE workspace_id = p_workspace AND token = p_token RETURNING storage_key;
  DELETE FROM applications WHERE workspace_id = p_workspace AND token = p_token;
END
$$;

-- ---------------------------------------------------------------- staff AI allowance

-- Store.takeAiRead: take one reading for p_user on p_day, unless the overall
-- limit (0 = none) or the person's limit is reached. One caller at a time per
-- workspace and day, so two requests can never both take the last slot.
CREATE FUNCTION take_ai_read(p_workspace uuid, p_day date, p_user text, p_user_limit integer, p_total_limit integer)
RETURNS TABLE (ok boolean, reason text, used integer)
LANGUAGE plpgsql
SET search_path = citizen_connect, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_total integer;
  v_used  integer;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('citizen_connect.ai_read_allowance:' || p_workspace || ':' || p_day, 0));

  SELECT coalesce(sum(a.used), 0), coalesce(sum(a.used) FILTER (WHERE a.user_key = p_user), 0)
  INTO v_total, v_used
  FROM ai_read_allowance a
  WHERE a.workspace_id = p_workspace AND a.day = p_day;

  IF p_total_limit > 0 AND v_total >= p_total_limit THEN
    RETURN QUERY SELECT false, 'total'::text, NULL::integer;
    RETURN;
  END IF;
  IF v_used >= p_user_limit THEN
    RETURN QUERY SELECT false, 'user'::text, NULL::integer;
    RETURN;
  END IF;

  INSERT INTO ai_read_allowance AS a (workspace_id, day, user_key, used)
  VALUES (p_workspace, p_day, p_user, 1)
  ON CONFLICT (workspace_id, day, user_key) DO UPDATE SET used = a.used + 1;
  RETURN QUERY SELECT true, NULL::text, v_used + 1;
END
$$;

-- ---------------------------------------------------------------- readings with usage

-- Record one reading with what the `Application` document cannot carry: a
-- failure, the run label, the position, and the pages and tokens it used.
-- A succeeded reading of the application's current pages becomes the current
-- reading at its position; a failed one is kept as history and counted.
--
-- p_reading:
--   { "position": 1, "engine": "anthropic:claude-opus-5", "run_label": null,
--     "status": "succeeded" | "failed" | "running", "pages_version": 0,
--     "requested_by": "...", "started_at": "...", "finished_at": "...", "retries": 0,
--     "reader_id": "...", "reasoner_id": "...", "reader_ms": 0, "reasoner_ms": 0,
--     "reader": { ReaderOutput }, "reasoner": { ReasonerOutput },
--     "error": { "stage": "reader", "code": "rate_limit", "message": "..." },
--     "usage": [ { "stage": "reader", "model": "...", "tier": "standard", "calls": 1, "pages": 3,
--                  "input_tokens": 0, "output_tokens": 0,
--                  "cache_read_input_tokens": 0, "cache_write_input_tokens": 0 } ] }
CREATE FUNCTION record_ai_reading(p_workspace uuid, p_token text, p_reading jsonb) RETURNS bigint
LANGUAGE plpgsql
SET search_path = citizen_connect, pg_temp
AS $$
DECLARE
  v_id        bigint;
  v_position  smallint := coalesce((p_reading ->> 'position')::smallint, 1);
  v_status    text := p_reading ->> 'status';
  v_app_pages integer;
  v_pages     integer;
  v_current   boolean;
BEGIN
  SELECT pages_version INTO v_app_pages
  FROM applications WHERE workspace_id = p_workspace AND token = p_token FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'application % not found', p_token USING ERRCODE = 'no_data_found';
  END IF;
  v_pages := coalesce((p_reading ->> 'pages_version')::integer, v_app_pages);
  -- A reading of pages that were rescanned meanwhile is kept, but is not current.
  v_current := v_status = 'succeeded' AND v_pages = v_app_pages;

  IF v_current THEN
    UPDATE ai_readings SET is_current = false
    WHERE workspace_id = p_workspace AND token = p_token AND reading_position = v_position AND is_current;
  END IF;

  INSERT INTO ai_readings (workspace_id, token, reading_position, pages_version, engine, reader_id, reasoner_id, status,
                           is_current, run_label, requested_by, started_at, finished_at, reader_ms, reasoner_ms, retries,
                           reader_output, reasoner_output, error_stage, error_code, error_message)
  VALUES (p_workspace, p_token, v_position, v_pages, p_reading ->> 'engine', p_reading ->> 'reader_id',
          p_reading ->> 'reasoner_id', v_status, v_current, p_reading ->> 'run_label', p_reading ->> 'requested_by',
          (p_reading ->> 'started_at')::timestamptz, (p_reading ->> 'finished_at')::timestamptz,
          (p_reading ->> 'reader_ms')::integer, (p_reading ->> 'reasoner_ms')::integer,
          coalesce((p_reading ->> 'retries')::smallint, 0),
          nullif(p_reading -> 'reader', 'null'::jsonb), nullif(p_reading -> 'reasoner', 'null'::jsonb),
          p_reading #>> '{error,stage}', p_reading #>> '{error,code}', p_reading #>> '{error,message}')
  RETURNING id INTO v_id;

  INSERT INTO ai_usage (workspace_id, purpose, reading_id, occurred_at, engine, run_label, stage, model, tier, calls, pages,
                        input_tokens, output_tokens, cache_read_input_tokens, cache_write_input_tokens)
  SELECT p_workspace, 'reading', v_id, (p_reading ->> 'started_at')::timestamptz, p_reading ->> 'engine',
         p_reading ->> 'run_label', u ->> 'stage', u ->> 'model', coalesce(u ->> 'tier', 'standard'),
         coalesce((u ->> 'calls')::integer, 1), (u ->> 'pages')::integer, (u ->> 'input_tokens')::bigint,
         (u ->> 'output_tokens')::bigint, (u ->> 'cache_read_input_tokens')::bigint,
         (u ->> 'cache_write_input_tokens')::bigint
  FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_reading -> 'usage') = 'array' THEN p_reading -> 'usage'
                                 ELSE '[]'::jsonb END) AS u;

  RETURN v_id;
END
$$;

GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA citizen_connect TO citizen_connect_app;
