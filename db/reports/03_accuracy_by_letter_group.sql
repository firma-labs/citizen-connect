-- Accuracy per engine and kind of letter (typed Marathi, typed English,
-- handwritten), as PRD §9 reports it. The two summaries are left out: they are
-- judged by the "acceptable" mark (05_acceptance_marks.sql).
-- psql variables: workspace, run, comparable_only
SELECT d.engine,
       d.letter_group,
       count(DISTINCT d.token) AS applications,
       count(*) AS reviewed,
       count(*) FILTER (WHERE d.correct) AS correct,
       round(100.0 * count(*) FILTER (WHERE d.correct) / count(*), 1) AS accuracy_pct
FROM citizen_connect.field_score_details d
WHERE d.workspace_id = (SELECT id FROM citizen_connect.workspaces WHERE slug = :'workspace')
  AND d.run_label IS NOT DISTINCT FROM nullif(:'run', '')
  AND d.method = 'review'
  AND d.field_kind <> 'generated'
  AND (d.comparable OR NOT :'comparable_only'::boolean)
GROUP BY d.engine, d.letter_group
ORDER BY d.engine, d.letter_group;
