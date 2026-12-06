-- Delete one run: its readings with their scores and marks, its briefings and
-- its shuffle plan. The applications themselves stay.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -v tenant=ganesh-naik -v run=uat-1 -v delete_usage=false \
--        -f db/maintenance/delete_test_run.sql
--
-- delete_usage=false keeps the run's page and token counts, so day-wise usage
-- and cost stay complete (the counts hold no citizen data).
-- delete_usage=true removes them as well.
-- Page images are not touched: the applications still own them.
BEGIN;

SELECT id AS tenant_id FROM citizen_connect.tenants WHERE slug = :'tenant' \gset
\if :{?tenant_id}
\else
  \echo 'No tenant with that slug.'
  ROLLBACK;
  \quit
\endif

DELETE FROM citizen_connect.briefings
WHERE tenant_id = :'tenant_id' AND run_label = :'run';

-- Scores and marks go with their reading. Usage rows are detached, not deleted.
DELETE FROM citizen_connect.ai_readings
WHERE tenant_id = :'tenant_id' AND run_label = :'run';

DELETE FROM citizen_connect.reading_assignments
WHERE tenant_id = :'tenant_id' AND run_label = :'run';

-- An application still waiting for its check whose reading has just gone is
-- ready to be read again. Verified applications keep their confirmed record.
WITH reset AS (
  UPDATE citizen_connect.applications a
  SET status = 'captured', read_started_at = NULL, read_error = NULL, read_error_code = NULL, reading_live = NULL,
      updated_at = date_trunc('milliseconds', now()), row_version = row_version + 1
  WHERE a.tenant_id = :'tenant_id' AND a.status = 'read'
    AND NOT EXISTS (SELECT FROM citizen_connect.ai_readings r
                    WHERE r.tenant_id = a.tenant_id AND r.token = a.token AND r.reading_position = 1 AND r.is_current)
  RETURNING a.tenant_id, a.token, a.updated_at
)
INSERT INTO citizen_connect.application_audit (tenant_id, token, seq, at, actor, action, to_value)
SELECT r.tenant_id, r.token,
       1 + (SELECT coalesce(max(e.seq), 0) FROM citizen_connect.application_audit e
            WHERE e.tenant_id = r.tenant_id AND e.token = r.token),
       r.updated_at, 'system', 'reading_deleted', to_jsonb(:'run'::text)
FROM reset r;

\if :delete_usage
  DELETE FROM citizen_connect.ai_usage WHERE tenant_id = :'tenant_id' AND run_label = :'run';
\endif

COMMIT;
