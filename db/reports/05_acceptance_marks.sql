-- Share marked acceptable: case briefs (summary) and department
-- recommendations per engine and letter language, and briefings per engine.
-- psql variables: tenant, run
SELECT m.engine,
       m.item,
       m.language,
       count(*) AS reviewed,
       count(*) FILTER (WHERE m.acceptable) AS acceptable,
       round(100.0 * count(*) FILTER (WHERE m.acceptable) / count(*), 1) AS acceptable_pct
FROM citizen_connect.acceptance_mark_details m
WHERE m.tenant_id = (SELECT id FROM citizen_connect.tenants WHERE slug = :'tenant')
  AND m.run_label IS NOT DISTINCT FROM nullif(:'run', '')
GROUP BY m.engine, m.item, m.language
ORDER BY m.engine, m.item, m.language;
