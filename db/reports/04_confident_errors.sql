-- Values that were wrong although the engine marked them "high" confidence.
-- psql variables: workspace, run, comparable_only
SELECT d.engine,
       d.token,
       d.reading_position,
       d.field,
       d.ai_value,
       d.confirmed_value,
       d.outcome,
       d.letter_group
FROM citizen_connect.field_score_details d
WHERE d.workspace_id = (SELECT id FROM citizen_connect.workspaces WHERE slug = :'workspace')
  AND d.run_label IS NOT DISTINCT FROM nullif(:'run', '')
  AND d.method = 'review'
  AND NOT d.correct
  AND d.confidence = 'high'
  AND (d.comparable OR NOT :'comparable_only'::boolean)
ORDER BY d.engine, d.token, d.field;
