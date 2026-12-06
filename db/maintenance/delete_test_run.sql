-- Delete one run: its readings with their scores and marks, its briefings and
-- its shuffle plan. The applications themselves stay.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -v workspace=pilot -v run=uat-1 -v delete_usage=false \
--        -f db/maintenance/delete_test_run.sql
--
-- delete_usage=false keeps the run's page and token counts, so day-wise usage
-- and cost stay complete (the counts hold no citizen data).
-- delete_usage=true removes them as well.
-- Page images are not touched: the applications still own them.
BEGIN;

SELECT id AS workspace_id FROM citizen_connect.workspaces WHERE slug = :'workspace' \gset
\if :{?workspace_id}
\else
  \echo 'No workspace with that slug.'
  ROLLBACK;
  \quit
\endif

DELETE FROM citizen_connect.briefings
WHERE workspace_id = :'workspace_id' AND run_label = :'run';

-- Scores and marks go with their reading. Usage rows are detached, not deleted.
DELETE FROM citizen_connect.ai_readings
WHERE workspace_id = :'workspace_id' AND run_label = :'run';

DELETE FROM citizen_connect.reading_assignments
WHERE workspace_id = :'workspace_id' AND run_label = :'run';

-- An application still waiting for its check whose reading has just gone is
-- ready to be read again. Verified applications keep their confirmed record.
WITH reset AS (
  UPDATE citizen_connect.applications a
  SET status = 'captured', read_started_at = NULL, read_error = NULL, read_error_code = NULL, reading_live = NULL,
      updated_at = date_trunc('milliseconds', now()), row_version = row_version + 1
  WHERE a.workspace_id = :'workspace_id' AND a.status = 'read'
    AND NOT EXISTS (SELECT FROM citizen_connect.ai_readings r
                    WHERE r.workspace_id = a.workspace_id AND r.token = a.token AND r.reading_position = 1 AND r.is_current)
  RETURNING a.workspace_id, a.token, a.updated_at
)
INSERT INTO citizen_connect.application_audit (workspace_id, token, seq, at, actor, action, to_value)
SELECT r.workspace_id, r.token,
       1 + (SELECT coalesce(max(e.seq), 0) FROM citizen_connect.application_audit e
            WHERE e.workspace_id = r.workspace_id AND e.token = r.token),
       r.updated_at, 'system', 'reading_deleted', to_jsonb(:'run'::text)
FROM reset r;

\if :delete_usage
  DELETE FROM citizen_connect.ai_usage WHERE workspace_id = :'workspace_id' AND run_label = :'run';
\endif

COMMIT;
