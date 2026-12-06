-- Is the shuffle balanced? Applications per engine at each position, within
-- typed and handwritten letters. Each engine should have the same count at
-- position 1 in every letter type.
-- psql variables: tenant, run
SELECT coalesce(a.letter_type, 'unlabelled') AS letter_type,
       p.reading_position,
       p.engine,
       count(*) AS applications
FROM citizen_connect.reading_assignments p
JOIN citizen_connect.applications a ON a.tenant_id = p.tenant_id AND a.token = p.token
WHERE p.tenant_id = (SELECT id FROM citizen_connect.tenants WHERE slug = :'tenant')
  AND p.run_label = :'run'
GROUP BY a.letter_type, p.reading_position, p.engine
ORDER BY 1, 2, 3;
