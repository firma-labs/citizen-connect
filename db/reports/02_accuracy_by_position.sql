-- Accuracy per engine by where it was shown: as Reading 1 (the draft that was
-- corrected) or as Reading 2 (judged on its differences).
-- psql variables: workspace, run, comparable_only
SELECT d.engine,
       d.reading_position,
       d.field_kind,
       count(DISTINCT d.token) AS applications,
       count(*) AS reviewed,
       count(*) FILTER (WHERE d.correct) AS correct,
       round(100.0 * count(*) FILTER (WHERE d.correct) / count(*), 1) AS accuracy_pct
FROM citizen_connect.field_score_details d
WHERE d.workspace_id = (SELECT id FROM citizen_connect.workspaces WHERE slug = :'workspace')
  AND d.run_label IS NOT DISTINCT FROM nullif(:'run', '')
  AND d.method = 'review'
  AND (d.comparable OR NOT :'comparable_only'::boolean)
GROUP BY d.engine, d.reading_position, d.field_kind
ORDER BY d.engine, d.reading_position, d.field_kind;
