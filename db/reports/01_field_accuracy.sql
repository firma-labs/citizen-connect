-- Accuracy per field and engine: fields the reviewer accepted ÷ fields reviewed.
-- psql variables: workspace, run, comparable_only
SELECT d.engine,
       d.field,
       d.field_kind,
       count(*) AS reviewed,
       count(*) FILTER (WHERE d.correct) AS correct,
       round(100.0 * count(*) FILTER (WHERE d.correct) / count(*), 1) AS accuracy_pct
FROM citizen_connect.field_score_details d
WHERE d.workspace_id = (SELECT id FROM citizen_connect.workspaces WHERE slug = :'workspace')
  AND d.run_label IS NOT DISTINCT FROM nullif(:'run', '')
  AND d.method = 'review'
  AND (d.comparable OR NOT :'comparable_only'::boolean)
GROUP BY d.engine, d.field, d.field_kind
ORDER BY d.engine, d.field_kind, d.field;
