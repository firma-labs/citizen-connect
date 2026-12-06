# Report queries

Each file is one `SELECT`, run with `psql`. Parameters are psql variables:

| Variable | Meaning |
|---|---|
| `tenant` | The tenant's slug |
| `run` | The run label; empty for readings that have none |
| `comparable_only` | `true` = only applications where two readings were scored (the head-to-head set); `false` = every scored reading |
| `prices` | For the two cost queries: a JSON list of prices, all in one currency (see below) |

```bash
psql "$DATABASE_URL" -v tenant=ganesh-naik -v run=uat-1 -v comparable_only=true -f db/reports/01_field_accuracy.sql
```

Prices are not stored in the database. Pass the list price in force, one entry per model and tier, in one currency:

```bash
psql "$DATABASE_URL" -v tenant=ganesh-naik -v run=uat-1 -f db/reports/07_usage_cost_by_day.sql -v prices='[
  {"model": "anthropic:claude-opus-5", "per_mtok_in": 450, "per_mtok_out": 2250},
  {"model": "sarvam:document-parse", "per_page": 0.5},
  {"model": "sarvam:sarvam-105b", "per_mtok_in": 10, "per_mtok_out": 25}
]'
```

`tier` defaults to `standard`; add a second entry with `"tier": "batch"` for a model also used through a batch API. A model with no price is reported in `unpriced_models` and its cost is left out, so a missing price is visible.
