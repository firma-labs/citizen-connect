-- Usage and cost per day and engine, readings and briefings together, failed
-- readings included. Cost = counts × the prices passed in (one currency).
-- psql variables: workspace, prices. Every run is included; filter on run_label
-- in ai_usage_daily for one run.
WITH price AS (
  SELECT model, coalesce(tier, 'standard') AS tier, per_page, per_mtok_in, per_mtok_out,
         per_mtok_cache_read, per_mtok_cache_write
  FROM jsonb_to_recordset(:'prices'::jsonb) AS p (
    model text, tier text, per_page numeric, per_mtok_in numeric, per_mtok_out numeric,
    per_mtok_cache_read numeric, per_mtok_cache_write numeric)
)
SELECT u.day,
       u.engine,
       sum(u.calls) AS calls,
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
FROM citizen_connect.ai_usage_daily u
LEFT JOIN price p ON p.model = u.model AND p.tier = u.tier
WHERE u.workspace_id = (SELECT id FROM citizen_connect.workspaces WHERE slug = :'workspace')
GROUP BY u.day, u.engine
ORDER BY u.day, u.engine;
