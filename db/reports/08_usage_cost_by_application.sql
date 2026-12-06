-- Usage and cost per application and engine (every reading of it, failed ones
-- included). Covers applications still on record: usage of deleted readings
-- stays in the day-wise totals but no longer belongs to an application.
-- psql variables: workspace, run, prices
WITH price AS (
  SELECT model, coalesce(tier, 'standard') AS tier, per_page, per_mtok_in, per_mtok_out,
         per_mtok_cache_read, per_mtok_cache_write
  FROM jsonb_to_recordset(:'prices'::jsonb) AS p (
    model text, tier text, per_page numeric, per_mtok_in numeric, per_mtok_out numeric,
    per_mtok_cache_read numeric, per_mtok_cache_write numeric)
)
SELECT r.token,
       u.engine,
       count(DISTINCT r.id) AS readings,
       coalesce(sum(u.pages), 0) AS pages,
       coalesce(sum(u.input_tokens), 0) AS input_tokens,
       coalesce(sum(u.output_tokens), 0) AS output_tokens,
       round(sum(
           coalesce(u.pages, 0) * coalesce(p.per_page, 0)
         + coalesce(u.input_tokens, 0) * coalesce(p.per_mtok_in, 0) / 1e6
         + coalesce(u.output_tokens, 0) * coalesce(p.per_mtok_out, 0) / 1e6
         + coalesce(u.cache_read_input_tokens, 0) * coalesce(p.per_mtok_cache_read, 0) / 1e6
         + coalesce(u.cache_write_input_tokens, 0) * coalesce(p.per_mtok_cache_write, 0) / 1e6
       ) FILTER (WHERE p.model IS NOT NULL), 2) AS cost,
       string_agg(DISTINCT u.model || ' (' || u.tier || ')', ', ') FILTER (WHERE p.model IS NULL) AS unpriced_models
FROM citizen_connect.ai_usage u
JOIN citizen_connect.ai_readings r ON r.workspace_id = u.workspace_id AND r.id = u.reading_id
LEFT JOIN price p ON p.model = u.model AND p.tier = u.tier
WHERE u.workspace_id = (SELECT id FROM citizen_connect.workspaces WHERE slug = :'workspace')
  AND u.run_label IS NOT DISTINCT FROM nullif(:'run', '')
GROUP BY r.token, u.engine
ORDER BY r.token, u.engine;
