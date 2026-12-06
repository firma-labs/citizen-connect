-- Is the shuffle balanced? Grievances per engine at each position, within
-- typed and handwritten letters. Each engine should have the same count at
-- position 1 in every letter type.
-- psql variables: workspace, run
SELECT coalesce(a.letter_type, 'unlabelled') AS letter_type,
       p.reading_position,
       p.engine,
       count(*) AS grievances
FROM citizen_connect.reading_assignments p
JOIN citizen_connect.grievances a ON a.workspace_id = p.workspace_id AND a.token = p.token
WHERE p.workspace_id = (SELECT id FROM citizen_connect.workspaces WHERE slug = :'workspace')
  AND p.run_label = :'run'
GROUP BY a.letter_type, p.reading_position, p.engine
ORDER BY 1, 2, 3;
