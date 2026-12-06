-- For applications imported from the JSON store: rebuild the per-field scores
-- of the reading staff verified from the audit trail. A field with a
-- "field_edited" entry written at verification was edited (the entry holds the
-- confirmed value); every other field was accepted as read.
-- Skips readings that already have scores, so it is safe to run again.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -v workspace=pilot -f db/maintenance/backfill_scores_from_audit.sql
INSERT INTO citizen_connect.reading_field_scores
  (workspace_id, reading_id, field, ai_value, confirmed_value, confidence, outcome, reviewed_by, reviewed_at)
SELECT a.workspace_id, r.id, f.field, f.value,
       CASE WHEN e.seq IS NULL THEN f.value ELSE coalesce(e.to_value, 'null'::jsonb) END,
       f.confidence,
       CASE WHEN e.seq IS NULL THEN 'accepted' ELSE 'edited' END,
       a.verified_by, a.verified_at
FROM citizen_connect.applications a
JOIN citizen_connect.ai_readings r
  ON r.workspace_id = a.workspace_id AND r.token = a.token AND r.reading_position = 1 AND r.is_current
CROSS JOIN LATERAL citizen_connect.reading_field_values(r.reader_output, r.reasoner_output) f
LEFT JOIN LATERAL (
  SELECT e.seq, e.to_value
  FROM citizen_connect.application_audit e
  WHERE e.workspace_id = a.workspace_id AND e.token = a.token
    AND e.action = 'field_edited' AND e.field = f.field AND e.at = a.verified_at
  ORDER BY e.seq DESC
  LIMIT 1
) e ON true
WHERE a.workspace_id = (SELECT id FROM citizen_connect.workspaces WHERE slug = :'workspace')
  AND a.verified_at IS NOT NULL
  AND r.finished_at <= a.verified_at
  AND NOT EXISTS (SELECT FROM citizen_connect.reading_field_scores s
                  WHERE s.workspace_id = r.workspace_id AND s.reading_id = r.id);
