-- The three PRD §3 / §9 figures, per kind of letter, for the readings staff
-- verified (outcomes accepted / edited):
--   extraction_pct      fields accepted without correction ÷ fields reviewed (summaries left out)
--   brief_pct           case briefs marked acceptable ÷ case briefs reviewed
--   recommendation_pct  department recommendations marked acceptable ÷ reviewed
-- psql variables: workspace, run
WITH fields AS (
  SELECT d.letter_group,
         count(DISTINCT d.token) AS applications,
         count(*) AS fields_reviewed,
         count(*) FILTER (WHERE d.outcome = 'accepted') AS fields_accepted
  FROM citizen_connect.field_score_details d
  WHERE d.workspace_id = (SELECT id FROM citizen_connect.workspaces WHERE slug = :'workspace')
    AND d.run_label IS NOT DISTINCT FROM nullif(:'run', '')
    AND d.outcome IN ('accepted', 'edited')
    AND d.field_kind <> 'generated'
  GROUP BY d.letter_group
), marks AS (
  SELECT m.letter_group,
         count(*) FILTER (WHERE m.item = 'summary') AS briefs_reviewed,
         count(*) FILTER (WHERE m.item = 'summary' AND m.acceptable) AS briefs_acceptable,
         count(*) FILTER (WHERE m.item = 'recommendation') AS recommendations_reviewed,
         count(*) FILTER (WHERE m.item = 'recommendation' AND m.acceptable) AS recommendations_acceptable
  FROM citizen_connect.acceptance_mark_details m
  WHERE m.workspace_id = (SELECT id FROM citizen_connect.workspaces WHERE slug = :'workspace')
    AND m.run_label IS NOT DISTINCT FROM nullif(:'run', '')
    AND m.item IN ('summary', 'recommendation')
    AND EXISTS (
      SELECT FROM citizen_connect.field_score_details d
      WHERE d.workspace_id = m.workspace_id AND d.token = m.token AND d.reading_position = m.position
        AND d.run_label IS NOT DISTINCT FROM m.run_label AND d.outcome IN ('accepted', 'edited'))
  GROUP BY m.letter_group
)
SELECT f.letter_group,
       f.applications,
       f.fields_reviewed,
       f.fields_accepted,
       round(100.0 * f.fields_accepted / f.fields_reviewed, 1) AS extraction_pct,
       coalesce(m.briefs_reviewed, 0) AS briefs_reviewed,
       round(100.0 * m.briefs_acceptable / nullif(m.briefs_reviewed, 0), 1) AS brief_pct,
       coalesce(m.recommendations_reviewed, 0) AS recommendations_reviewed,
       round(100.0 * m.recommendations_acceptable / nullif(m.recommendations_reviewed, 0), 1) AS recommendation_pct
FROM fields f
LEFT JOIN marks m USING (letter_group)
ORDER BY f.letter_group;
