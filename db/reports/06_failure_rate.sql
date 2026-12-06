-- Readings that failed, per engine. Every finished reading counts, including
-- those of applications left out of the field comparison.
-- psql variables: workspace, run
SELECT o.engine, o.readings, o.succeeded, o.failed, o.failed_pct, o.retries, o.avg_seconds
FROM citizen_connect.ai_reading_outcomes o
WHERE o.workspace_id = (SELECT id FROM citizen_connect.workspaces WHERE slug = :'workspace')
  AND o.run_label IS NOT DISTINCT FROM nullif(:'run', '')
ORDER BY o.engine;
