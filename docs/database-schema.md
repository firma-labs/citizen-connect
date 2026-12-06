# Citizen Connect: PostgreSQL schema

Design note for the schema in `prisma/migrations/`. It covers the tables, how each field of today's `Application` record maps onto them, the SQL behind each `Store` method, the acceptance-test and usage reports, deletion, the import of existing records, what the app does not record yet, and the decisions still open.

**Two words for one thing.** The database calls each citizen's submission a *grievance* (`grievances`, `grievance_pages`, `save_grievance` and so on), because the product is a grievance system and a workspace may later take grievances directly from citizens. The app's code and screens still call it an application (the `Application` type, `/api/applications`, the `applications/` folder of the JSON store). The JSON document passed between them is unchanged; only the database's names differ.

This is the schema only. The app still runs on JSON files (local) and Vercel Blob (preview and production); nothing in `src/` has changed and no environment has a database connection.

## 1. What is in the branch

| Path | What it is |
|---|---|
| `prisma/migrations/20261206000100_core/migration.sql` | Offices (workspaces) with their venues, departments and categories; grievances; pages; audit trail; messages; AI readings and usage; the app's database role and row-level security |
| `prisma/migrations/20261206000200_store_functions/migration.sql` | The SQL behind the `Store` interface |
| `prisma/migrations/20261206000300_acceptance/migration.sql` | Acceptance logging for PRD §9: per-field scores, acceptable marks, briefings, report views |
| `prisma/migrations/20261206000400_second_engine/migration.sql` | Only needed when two engines read the same grievance: the shuffle plan, Reading 2 verdicts, the blind view of both readings |
| `prisma/schema.prisma`, `scripts/db-migrate.mjs` | Prisma Migrate applies the files in order, each once (`prisma migrate deploy`). The script picks the database and keeps Prisma's bookkeeping table in the `citizen_connect` schema |
| `db/seed/pilot.sql` | The first office with its 3 venues, 13 departments and 14 categories (generated from `src/lib/reference.ts` and `messages/*.json`) |
| `db/reports/*.sql` | Ten report queries, one `SELECT` each |
| `db/maintenance/*.sql` | Delete a test run, delete an office's records, rebuild scores for imported records |
| `scripts/db-proof.mts` | Loads mock grievances and checks the round trip and the report figures (67 checks) |
| `supabase/config.toml` | A local Supabase in Docker for this project: the database and Studio |
| `db/local.sh` | Starts and stops that local database and Studio |

`001` and `002` are what the app needs to run as it does today. `003` is needed before the acceptance test, with one engine or two. `004` is needed only for the two-engine comparison.

### Running it locally

With the app, through the dev script:

```bash
./scripts/dev.sh start
```

```bash
./scripts/dev.sh start --migration
```

```bash
./scripts/dev.sh stop
```

`start` brings up the app, its phone URL, the local database and Supabase Studio (the table browser and SQL editor). It applies the migrations only when `--migration` is given; without it, it lists any migrations in `prisma/migrations/` that the local database does not have yet and applies none. A production start (`--prod`) runs `npm run build`, which applies them as its last step. `stop` shuts all of it down, and so does Ctrl+C in the terminal running `start`: the database and Studio go down with the server. The data is kept between runs. Docker must be running.

Without the app, for work on the schema:

```bash
npm run db:start
```

```bash
npm run db:migrate:local
```

```bash
npm run db:proof
```

```bash
npm run db:stop
```

The local database is off until one of these scripts starts it. The Supabase CLI creates its containers to restart whenever Docker starts; `db/local.sh` switches that off after every start, so nothing comes back on its own after the Mac or Docker restarts. For the same reason, start it through the scripts rather than with `supabase start` by hand.

Studio is switched off in `supabase/config.toml`; the scripts turn it on at every start by overriding the setting through the environment (`SUPABASE_STUDIO_ENABLED`, `SUPABASE_API_ENABLED`).

The local database is `postgresql://postgres:postgres@127.0.0.1:54422/postgres` and Studio is at `http://127.0.0.1:54423`. Ports are 544xx so the stack runs beside another local Supabase project on the default ports. The Supabase command line tool is a development dependency, pinned to the exact version `supabase/config.toml` was written and tested with (2.98.2). The scripts use only that copy: a newer major version refuses the config file.

The proof script creates its own scratch database on that server, runs everything there and drops it. It needs `psql` on the PATH and a Node version that runs TypeScript directly (22.18 or later; tested on 24.3). `DATABASE_URL=... npm run db:proof` points it at another server.

### Migrations with Prisma

Prisma Migrate applies the migrations, the same way as in firm-bz (Prisma 6.19.3, pinned). They run in three places:

| When | What runs |
|---|---|
| `npm run build` (and so every Vercel build, and `./scripts/dev.sh start --prod`) | `postbuild` runs `node scripts/db-migrate.mjs --if-available`: it applies to the configured database; with none configured it applies to the local database if that is up; otherwise it skips and the build carries on |
| `./scripts/dev.sh start --migration` | Applies to the local database before the dev server starts |
| `npm run db:migrate:local`, or `DIRECT_URL=postgresql://... npm run db:migrate` | By hand, for the local database or any other |

`npm run db:migrate:status` shows what Prisma has recorded as applied.

**Which database.** `DIRECT_URL` if set, otherwise `DATABASE_URL`: the same two names Prisma uses in firm-bz. Migrations create tables and a role, so they need the owner's direct connection, not a pooled one. The app is meant to connect as the restricted role (§3); once it does, `DATABASE_URL` is that role's connection and `DIRECT_URL` is the owner's. No environment has either today, so on Vercel the step prints "skipped" and nothing else changes.

**Where Prisma keeps its record.** The script adds `?schema=citizen_connect` to the address, so Prisma's `_prisma_migrations` table sits in the `citizen_connect` schema and `public` stays empty. Running `npx prisma migrate deploy` directly, without that, still creates every table in `citizen_connect` (each migration sets its schema for itself only), but Prisma's own table then lands in `public`.

**The SQL is written by hand.** `prisma/schema.prisma` has a datasource and no models. Most of this design is in things a Prisma schema cannot describe: row-level security, functions, views, check constraints, grants. So:

- Do not run `prisma migrate dev` or `prisma db push` here. With no models they treat every table as surplus and offer to drop it.
- Prisma Client is not installed. The app's database layer is still to be written; whether it uses Prisma Client (through raw queries, since the mapping lives in SQL functions) or a plain driver is open.

**Changing the schema.** Add a folder `prisma/migrations/<YYYYMMDDHHMMSS>_<name>/` with a `migration.sql`. Start the file with `SET LOCAL search_path = citizen_connect;` and do not put `BEGIN` or `COMMIT` in it: Prisma sends the file as one unit, so it applies whole or not at all. Never edit a migration that has been applied to a database you keep; Prisma records a checksum of each file.

**A database made before Prisma.** One created with the earlier `db/migrate.sh` has the tables but no Prisma record, so Prisma would try to create them again and stop. Only the local database was in that state, and it was rebuilt. For any other, either drop the `citizen_connect` schema and apply again, or mark the four migrations as applied with `prisma migrate resolve --applied <name>`.

## 2. Design in brief

**Plain PostgreSQL.** PostgreSQL 15 or later, no extensions, no Supabase Auth, Storage, Realtime or REST. The same files run on Supabase and on RDS. Everything lives in its own schema, `citizen_connect`, so Supabase's Data API (which serves `public`) never exposes it.

**A workspace is an office.** ("Workspace" is this schema's word for what multi-tenant systems call a tenant.) The top of the model is the office of one elected representative: a minister, an MLA or an MP, in a state or at the centre (`workspaces.office_type`, `level`, `state_code`, `constituency`, `office_holder`). Each office has its own venues, its own departments with their response times, and its own categories, with names held per language. Nothing about Maharashtra, Marathi or the first office's department list is fixed in the schema.

**Workspace on every row.** Every workspace-owned table has `workspace_id` as the first column of its primary key, and every foreign key between them includes it (`(workspace_id, token)`, `(workspace_id, reading_id)`). A row cannot point at another office's row, a token only has to be unique within its office, and deleting one office's records is a handful of `DELETE ... WHERE workspace_id = ...` statements.

**Document in, document out.** The app reads and writes a grievance as one JSON document. SQL functions (`grievance_doc`, `create_grievance_if_absent`, `save_grievance`) hold the only copy of the mapping between that document and the tables. The store, the import and the proof all go through them, so the callers of `Store` do not change.

**Readings are rows.** Each reading of a grievance by an engine is a row in `ai_readings`, failed ones included, with its position, engine, run label and failure details. What staff see as `extraction` is the current reading at the lowest position.

**Usage is counts, never money.** `ai_usage` holds pages and tokens per reading, step and priced model. There is no cost column, no price table, no currency and no per-call ledger. The report multiplies counts by prices passed to it.

**Scores are rows, accuracy is a query.** One row per reading and field. No percentage is stored.

### Entity diagram

```mermaid
erDiagram
  workspaces ||--o{ venues : has
  workspaces ||--o{ departments : has
  workspaces ||--o{ categories : has
  workspaces ||--o{ grievances : receives
  workspaces ||--o{ removed_grievances : "delete markers"
  workspaces ||--o{ ai_read_allowance : "staff daily cap"
  workspaces ||--o{ briefings : generates
  workspaces ||--o{ ai_usage : "pages and tokens"
  venues ||--o{ grievances : "captured at"
  departments ||--o{ grievances : "routed to"
  categories ||--o{ grievances : "sorted as"
  grievances ||--o{ grievance_pages : "page images"
  grievances ||--o{ grievance_audit : history
  grievances ||--o{ grievance_messages : "messages to citizen"
  grievances ||--o{ ai_readings : "read by engines"
  grievances ||--o{ reading_assignments : "shuffle plan"
  ai_readings ||--o{ ai_usage : used
  ai_readings ||--o{ reading_field_scores : "scored per field"
  ai_readings ||--o{ reading_marks : "acceptable marks"
  briefings ||--o{ ai_usage : used
  briefings ||--o| briefing_marks : "acceptable mark"

  workspaces {
    uuid id PK
    text slug UK
    text office_type
    text level
    text state_code
    text timezone
  }
  grievances {
    uuid workspace_id PK
    text token PK
    text venue FK
    text letter_type
    text status
    timestamptz verified_at
    text department FK
    bigint row_version
  }
  ai_readings {
    uuid workspace_id PK
    bigint id PK
    text token FK
    smallint reading_position
    text engine
    text status
    boolean is_current
    text run_label
    jsonb reader_output
    jsonb reasoner_output
  }
  ai_usage {
    bigint id PK
    bigint reading_id FK
    bigint briefing_id FK
    text model
    text tier
    integer pages
    bigint input_tokens
    bigint output_tokens
  }
  reading_field_scores {
    bigint reading_id PK
    text field PK
    jsonb ai_value
    jsonb confirmed_value
    text confidence
    text outcome
  }
```

## 3. Tables and why

| Table | Holds | Why it is its own table |
|---|---|---|
| `workspaces` | One row per office | The top of the model |
| `venues`, `departments`, `categories` | An office's own lists, names by language, `sla_days` per department | These differ per office. Grievances reference them, so a grievance cannot be routed to a department its office does not have |
| `grievances` | Scan state, the confirmed record, routing, deadline, closure, archive | One row per grievance; the confirmed record is typed columns |
| `grievance_pages` | Where each page image is in object storage | The image is never in the database; the key is needed to serve and to delete it |
| `grievance_audit` | Every status change and field edit, in order | Append-only, grows without limit, and reports read it across grievances |
| `grievance_messages` | Messages to the citizen (the record's `sms` list) | Append-only log |
| `removed_grievances` | Marker left by a permanent delete | Blocks a phone from uploading the scan again |
| `ai_read_allowance` | Staff readings taken per day and person | The daily cap is a counter of its own (see §5) |
| `ai_readings` | One row per reading by one engine, failed ones kept | Several per grievance: re-reads, a second engine, failures |
| `ai_usage` | Pages and tokens per reading (or briefing), step and priced model | Outlives its reading so day-wise totals survive deletion |
| `briefings`, `briefing_marks` | Each Minister's briefing and its acceptable mark | A briefing belongs to no grievance; today it is not stored at all |
| `reading_field_scores` | Per reading and field: engine value, confirmed value, confidence, outcome, reviewer, time | The acceptance report |
| `reading_marks` | Acceptable or not, on a reading's summary and recommendation | PRD §9 brief quality and routing |
| `reading_assignments` | Which engine is Reading 1 and Reading 2 for each test grievance | The balanced shuffle, fixed before the run |

Views: `field_score_details`, `acceptance_mark_details`, `ai_reading_outcomes`, `ai_usage_daily`. All are `security_invoker`, so row-level security applies to whoever queries them.

### Typed columns, child tables or `jsonb`

- **Typed columns** for everything the app filters, counts or validates: status, venue, the nineteen confirmed fields, deadline, closure, archive. `letter_date` is a `date`; all times are `timestamptz`. Check constraints hold the fixed lists (status, priority, archive reason) and two all-or-nothing rules (a record is either unverified with no confirmed values, or verified with the required ones).
- **`text[]`** for the four short lists on the confirmed record (`secondary_departments`, `prior_follow_ups`, `attachments`, `signatories`) and `integer[]` for `pages_received`. They are short, ordered, and always read and written whole; a child table each would add four tables and four joins for nothing. One consequence: `secondary_departments` is not checked against the office's department list by the database (the app checks it, as today).
- **Child tables** where rows accumulate or are queried on their own: pages, audit, messages, readings, usage, scores.
- **`jsonb`** in four places, each for a reason:
  - `ai_readings.reader_output` and `reasoner_output`: what the engine returned, kept as returned. It is nested (page transcriptions, unclear passages), its shape belongs to the engine contract rather than the database, and it is never updated. The nineteen form fields are pulled out of it by one function (`reading_field_values`) when a reading is scored.
  - `grievances.reading_live`: partial output while a reading is in progress. Unfinished JSON by nature, cleared when the reading ends.
  - `grievance_audit.from_value` and `to_value`: an audit value can be a string, a number, a list or an object.
  - `labels` on venues, departments and categories: names by language code, so adding a language is data, not a schema change.

### Workspace isolation and how the app sets the workspace

The app connects as a login role that is a member of `citizen_connect_app`. That role does not own the tables and cannot bypass row-level security. Every workspace-owned table has one policy:

```sql
CREATE POLICY workspace_isolation ON <table>
  USING (workspace_id = citizen_connect.current_workspace())
  WITH CHECK (workspace_id = citizen_connect.current_workspace());
```

`current_workspace()` reads the setting `app.workspace_id`. The app sets it at the start of every transaction, and it lasts only for that transaction, so it is safe with a transaction-mode connection pooler:

```sql
BEGIN;
SELECT set_config('app.workspace_id', $1, true);   -- $1 = the office's id
-- the Store statements of this request
COMMIT;
```

With no workspace set the policies match nothing: the app sees zero rows and can write none. The functions also take the workspace as an argument; if the two ever disagree, the policy refuses the write. `workspaces` itself has no policy and is read-only to the app, because the app must find an office by its slug before it can set the workspace. An office's lists are read-only to the app too (an administrator changes them).

Row-level security is not forced on the table owner. Migrations, reports across the whole office and the deletion scripts run as the owner. On Supabase the `postgres` role bypasses row-level security, which is why the app needs its own role.

The login role is created by hand, once, outside the migrations (no password is ever in a file):

```sql
CREATE ROLE citizen_connect_login LOGIN PASSWORD '...' IN ROLE citizen_connect_app;
```

One thing found while testing: on the Supabase image, `GRANT citizen_connect_app TO CURRENT_USER` crashes the server. Name the role in full (`TO postgres`).

### Indexes

Primary keys carry most lookups because they start with `workspace_id` and the token. The extra ones:

| Index | For |
|---|---|
| `grievances_newest (workspace_id, captured_at DESC, token)` | `Store.list`: the newest N of one office |
| `grievance_audit_by_action (workspace_id, action, at)` | Reports by kind of event across grievances |
| `ai_readings_one_current` (unique, partial) | At most one current reading per grievance and position; also finds `extraction` |
| `ai_readings_by_grievance (workspace_id, token, reading_position, started_at)` | A grievance's readings; the cascade when it is deleted |
| `ai_readings_by_run`, `briefings_by_run` (partial) | Reporting on and deleting one run |
| `ai_usage_by_day (workspace_id, occurred_at)` | Day-wise usage |

There is no index by status, department or deadline yet. The app today loads the newest 200 or 2,000 documents and filters in memory, so no query would use one. Add them when the dashboard and the queue move to SQL.

## 4. Where each `Application` field goes

| `Application` field | Stored in | Notes |
|---|---|---|
| `token` | `grievances.token` | Checked against the token pattern. Unique per office |
| `venue` | `grievances.venue` | Must be one of the office's venues |
| `captured_at`, `captured_by`, `page_count` | same-named columns | |
| `pages_received` | `grievances.pages_received integer[]` | |
| `pages_version` | `grievances.pages_version` | Absent in old records reads back as `0` |
| `status` | `grievances.status` | Check constraint on the eight values |
| `read_started_at`, `read_error`, `read_error_code` | same-named columns | |
| `extraction` | `ai_readings`: the current reading at the lowest position | `reader` → `reader_output`, `reasoner` → `reasoner_output`, `engine.reader` / `engine.reasoner` → `reader_id` / `reasoner_id`, `timings_ms` → `reader_ms` / `reasoner_ms`, `read_at` → `finished_at` |
| `reading_live` | `grievances.reading_live jsonb` | |
| `verified` (19 fields) | Typed columns on `grievances` | `letter_date` as `date`; the four lists as `text[]`; `category` and `department` must be in the office's lists |
| `verified_at`, `verified_by` | same-named columns | |
| `sla_due_at`, `closing_remark` | same-named columns | |
| `resolved_at`, `resolved_by`, `resolved_on_spot` | same-named columns | Absent reads back as `null`, `null`, `false` |
| `reminders_sent`, `last_reminder_at` | same-named columns | Absent reads back as `0`, `null` |
| `sms[]` | `grievance_messages`, one row per message | `to` → `recipient`, `at` → `sent_at`; `channel` and `detail` only appear in the document when stored |
| `audit[]` | `grievance_audit`, one row per entry | `by` → `actor`, `from` / `to` → `from_value` / `to_value`. A key that was absent stays absent; a key that was `null` stays `null` |
| `archived` | `archived_at`, `archived_by`, `archive_reason`, `archive_note` | Absent reads back as `null` |
| `updated_at` | `grievances.updated_at` | Set by the store on every save, as today |
| (not in the document) | `letter_type`, `row_version`, `created_at` | Typed or handwritten label; the version for safe saves |

Optional keys come back in their empty form rather than missing (`pages_version: 0`, `archived: null`). The app already treats the two alike (`a.pages_version ?? 0`, `!a.archived`). Apart from that, a document saved and read back is equal to the original, key for key; the proof checks this for nine documents covering every status.

Staff users and sessions are not in the schema. They are not stored through this layer today (users come from environment variables, the session is a signed cookie); see open decision 9.

## 5. The SQL behind each `Store` method

Every method runs inside the transaction shown in §3, after the workspace is set. `$1` is the workspace id throughout.

**`get(token)`**

```sql
SELECT citizen_connect.grievance_doc($1, $2);
```

**`list(limit)`** uses `grievances_newest`:

```sql
SELECT citizen_connect.grievance_doc(a.workspace_id, a.token)
FROM citizen_connect.grievances a
WHERE a.workspace_id = $1
ORDER BY a.captured_at DESC
LIMIT $2;
```

**`createIfAbsent(app)`** is one statement. Inside, `INSERT ... ON CONFLICT (workspace_id, token) DO NOTHING` lets exactly one of two simultaneous calls insert; both get back what is stored.

```sql
SELECT citizen_connect.create_grievance_if_absent($1, $2::jsonb);
```

**`update(token, fn)`** reads the document with its version, applies `fn` in the app, and saves against that version:

```sql
SELECT a.row_version, citizen_connect.grievance_doc(a.workspace_id, a.token)
FROM citizen_connect.grievances a
WHERE a.workspace_id = $1 AND a.token = $2;

-- fn(app) runs in the app; if it returns null, nothing is written

SELECT citizen_connect.save_grievance($1, $3::jsonb, $4);   -- $4 = the row_version read
```

`save_grievance` locks the row, compares the version, and returns the new version, or `NULL` if another save got there first. On `NULL` the store reads again and re-applies `fn`, a few times, then raises `StoreBusyError`, which is what the Blob store does today. No lock is held while `fn` runs. The alternative, for a caller that prefers to wait rather than retry, is `SELECT ... FOR UPDATE` on the row and `save_grievance` with no version, in one transaction (open decision 3).

Inside the save, the audit trail and the message log are append-only: entries beyond those stored are inserted, and a document with fewer entries than stored is refused. The app role has no `UPDATE` or `DELETE` on those two tables at all.

**`putPage(token, idx, page)`** uploads the bytes to object storage under `<workspace id>/pages/<token>/<idx>`, then records the key:

```sql
INSERT INTO citizen_connect.grievance_pages
  (workspace_id, token, page_index, storage_key, content_type, byte_size, pages_version)
SELECT a.workspace_id, a.token, $3, $4, $5, $6, a.pages_version
FROM citizen_connect.grievances a
WHERE a.workspace_id = $1 AND a.token = $2
ON CONFLICT (workspace_id, token, page_index) DO UPDATE
  SET storage_key = EXCLUDED.storage_key, content_type = EXCLUDED.content_type,
      byte_size = EXCLUDED.byte_size, pages_version = EXCLUDED.pages_version, uploaded_at = now();
```

**`getPage(token, idx)`** finds the key, then fetches the bytes from object storage:

```sql
SELECT storage_key, content_type
FROM citizen_connect.grievance_pages
WHERE workspace_id = $1 AND token = $2 AND page_index = $3;
```

**`remove(token, by)`** leaves the marker, deletes the grievance with everything under it, and returns the storage keys of its page images. The store deletes those objects after the transaction commits.

```sql
SELECT citizen_connect.remove_grievance($1, $2, $3);
```

**`wasRemoved(token)`**

```sql
SELECT EXISTS (SELECT FROM citizen_connect.removed_grievances WHERE workspace_id = $1 AND token = $2);
```

**`takeAiRead(day, user, userLimit, totalLimit)`** takes a transaction-level advisory lock for the office and day, so one caller at a time checks and takes. It checks the overall limit first, then the person's, as today.

```sql
SELECT ok, reason, used FROM citizen_connect.take_ai_read($1, $2::date, $3, $4, $5);
```

**`aiReadsOn(day, user)`**

```sql
SELECT coalesce(sum(used) FILTER (WHERE user_key = $3), 0) AS "user", coalesce(sum(used), 0) AS total
FROM citizen_connect.ai_read_allowance
WHERE workspace_id = $1 AND day = $2::date;
```

The staff cap is a counter, not a count of `ai_readings` rows. A second engine's reading or a batch run is recorded with `record_ai_reading`, which never touches the counter, so those readings cannot use up a staff member's allowance. Briefings take a slot, as today.

### Recording a reading with its usage

The `Application` document cannot carry a failure, a run label, a position or usage. Those go through one call, made by whatever ran the engine:

```sql
SELECT citizen_connect.record_ai_reading($1, $2, $3::jsonb);
```

```json
{ "position": 2, "engine": "sarvam:option-a", "run_label": "uat-1", "status": "failed",
  "started_at": "...", "finished_at": "...", "retries": 1,
  "error": { "stage": "reader", "code": "timeout", "message": "..." },
  "usage": [ { "stage": "reader", "model": "sarvam:document-parse", "calls": 2, "pages": 4 } ] }
```

A reading that succeeded on the grievance's current pages becomes the current reading at its position. A failed one is kept and counted. The app as it is today does not call this: when it saves a document whose `extraction` is new, `save_grievance` creates the reading row itself (position 1, no usage). Both paths are in the proof.

## 6. AI readings, the engine name, and usage

### Keeping the engine out of the browser

The engine and model names exist in four tables only: `ai_readings` (`engine`, `reader_id`, `reasoner_id`), `ai_usage` (`engine`, `model`), `reading_assignments` (`engine`) and `briefings` (`engine`, `briefer_id`). Everything staff judge (the reading's content, scores, marks) is keyed by reading id and position.

For the comparison screen the server calls:

```sql
SELECT citizen_connect.grievance_readings_doc($1, $2);          -- for the browser
SELECT citizen_connect.grievance_readings_doc($1, $2, true);    -- for the report only
```

The first form returns, per position, the status and the reading's content and nothing that tells the engines apart: no engine or model name, no timings, no run label, no error text (a failed position says only `failed`). The proof checks the returned text for those strings.

Three places in the app as it is today would give the engine away during a comparison and must change when the comparison is built: the `extraction.engine` and `extraction.timings_ms` keys in the grievance document sent to the browser, the audit entry for a reading (it names the engine and its time), and the line on the verify page that shows the engine and seconds (`src/app/verify/page.tsx`, around line 575). The API should strip those while a run is in compare mode. A stricter database-level option is open decision 12.

### Usage

`ai_usage` has one row per reading, step and priced model, because a price is quoted per model: a parse step billed per page and a language model billed per token are two rows of the same reading. Retried calls add into the same row (`calls` counts them). Failed readings record what they used; a failed call is still billed.

| Column | Meaning |
|---|---|
| `model` | What a price is quoted for (`anthropic:claude-opus-5`, `sarvam:document-parse`, `sarvam:sarvam-105b`) |
| `tier` | `standard` or `batch`, as the provider reports it; the same model costs less through a batch API |
| `pages`, `input_tokens`, `output_tokens` | `NULL` where the provider does not bill by that unit |
| `cache_read_input_tokens`, `cache_write_input_tokens` | Filled only when the provider reports them. Kept because cached input is reported separately and priced differently from ordinary input. The app does not use caching today, so they are `NULL` |

A briefing's usage goes in the same table (`purpose = 'briefing'`, `briefing_id` set), so the day-wise total covers every AI call.

Each usage row carries its own engine, time and run label. When its reading or briefing is deleted the row is detached (`reading_id` becomes `NULL`), not deleted, so day-wise totals stay complete after test records are removed. A detached row holds counts only, no citizen data.

## 7. Reports

Each file in `db/reports/` is one `SELECT`, run with `psql` variables: `workspace` (the office's slug), `run` (the run label, empty for none), `comparable_only`, and `prices` for the two cost queries.

| Query | Answers |
|---|---|
| `01_field_accuracy.sql` | Accuracy per field and engine |
| `02_accuracy_by_position.sql` | The same by reading position (does being Reading 1 help?) |
| `03_accuracy_by_letter_group.sql` | By kind of letter: `typed_mr`, `typed_en`, `handwritten` |
| `04_confident_errors.sql` | Values that were wrong although the engine marked them high confidence |
| `05_acceptance_marks.sql` | Summary, recommendation and briefing acceptance per engine |
| `06_failure_rate.sql` | Failed readings, retries and average seconds per engine |
| `07_usage_cost_by_day.sql` | Pages, tokens and cost per day and engine |
| `08_usage_cost_by_grievance.sql` | The same per grievance and engine |
| `09_prd_acceptance.sql` | The three PRD §9 figures per kind of letter, handwritten apart |
| `10_shuffle_balance.sql` | Whether each engine is Reading 1 equally often, within typed and handwritten |

```bash
psql "$DATABASE_URL" -v workspace=pilot -v run=uat-1 -v comparable_only=true -f db/reports/01_field_accuracy.sql
```

**How a field is scored.** When staff verify, `record_primary_review` writes one row per field for the reading they verified: `accepted` if the confirmed value equals what the engine read, `edited` if not. It is called in the same transaction as the verifying save, because a later transfer changes the department on the record. For the other reading, `record_secondary_review` writes `matched` where it equals the confirmed value and the reviewer's verdict (`also_acceptable` or `wrong`) where it differs; it refuses to finish while a differing field has no verdict. The two summaries are not scored field by field (a second engine's wording always differs); they are judged by their acceptable mark.

**Comparable grievances.** `field_score_details.comparable` is true when two positions of the same grievance were scored in the same run. A grievance where one engine failed has one scored reading: `comparable_only=true` leaves it out of the head-to-head figures, while its failed reading still counts in `06_failure_rate.sql`.

**Cost.** Prices are passed in, in one currency, and are stored nowhere:

```bash
psql "$DATABASE_URL" -v workspace=pilot -f db/reports/07_usage_cost_by_day.sql -v prices='[
  {"model": "anthropic:claude-opus-5", "per_mtok_in": 450, "per_mtok_out": 2250},
  {"model": "sarvam:document-parse", "per_page": 0.5},
  {"model": "sarvam:sarvam-105b", "per_mtok_in": 10, "per_mtok_out": 25}
]'
```

A model with no price in the list is named in `unpriced_models` and left out of the cost, so a missing price shows instead of counting as zero. Days are the office's own calendar days (`workspaces.timezone`). The figures above are examples for the mock data, not quotes.

Day-wise cost is the required report; cost per grievance comes from the same rows and needed nothing extra.

## 8. What the app records today, and the gaps

Checked across `src/`. The app can produce none of the PRD §9 figures from what it stores now except "fields accepted without correction", and that only by inference.

| Needed | Today | To do in the app |
|---|---|---|
| Fields accepted or edited | Only edits are logged (`field_edited` in the audit trail). Accepted fields are implied by the absence of an edit | Call `record_primary_review` when staff verify |
| Case brief acceptable | Not recorded anywhere | An acceptable / not acceptable control on the summary; insert into `reading_marks` |
| Department recommendation acceptable | Not recorded (only inferable from whether the department was edited) | The same control on the recommendation |
| Briefing acceptable | Briefings are not stored at all; the text goes straight to the browser | Call `record_briefing`; a control for the mark |
| Typed or handwritten | Not recorded | Set `grievances.letter_type` on test grievances |
| Pages and tokens used | The provider's usage figures are discarded (`msg.usage` is never read) | Pass them in `record_ai_reading` / `record_briefing` |
| Failed readings | Only the last error text on the grievance and an audit line; no row, no code | Record every attempt with `record_ai_reading`, with an error code |
| Retries | The app does not retry, so nothing to count yet | Count them when retries are added |
| Run label | Does not exist | Set on readings and briefings made during a test run |
| Engine kept from the reviewer | Engine and seconds are shown on the verify page and written in the audit trail | Strip them in compare mode (§6) |

Smaller things found on the way:

- The API accepts any string as `letter_date`; the column is a `date`. A value that is not a date is refused by the database. The verify form uses a date picker, so this only matters for a hand-made request (open decision 15).
- After a rescan with fewer pages, the images of the dropped pages stay in storage. `grievance_pages.pages_version` makes them findable: rows whose version is lower than the grievance's.
- Venues, departments, categories and the AI limits are read from code and environment variables. With more than one office they must come from the office's rows.

## 9. Deletion

**One test run** (PRD §9: test records are deleted when testing ends):

```bash
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -v workspace=pilot -v run=uat-1 -v delete_usage=false -f db/maintenance/delete_test_run.sql
```

One transaction: the run's briefings, its readings (scores and marks go with them), and its shuffle plan. The grievances stay, with their confirmed records. Nothing to delete from object storage, because the grievances still own their page images.

**Everything of one office:**

```bash
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -v workspace=pilot-uat -v delete_usage=false -f db/maintenance/delete_workspace_data.sql
```

One transaction, four deletes: grievances (pages, audit, messages, readings, scores, marks and plans cascade), briefings, delete markers, the staff allowance. The office's row and its lists stay. The script first prints the storage keys of the page images.

**Object storage.** The page images must be deleted separately, or the letters themselves survive: everything under `<workspace id>/pages/`. With that key layout it is one prefix delete per office. After the switch from JSON files, the old store must be emptied too: `applications/`, `pages/`, `deleted/` and `ai-usage/` in Vercel Blob, and `.data/` on developer machines.

**One grievance** (`Store.remove`) is described in §5.

**Usage counts** survive all three unless `delete_usage=true` is passed (open decision 1).

## 10. Importing existing records

`create_grievance_if_absent` is the import. For each stored JSON record:

```bash
psql "$DATABASE_URL" -X -q -v ON_ERROR_STOP=1 -v t="$WORKSPACE_ID" -v doc="$(cat applications/NM-0112-ABCD2.json)" <<'SQL'
SELECT citizen_connect.create_grievance_if_absent(:'t', :'doc') ->> 'token';
SQL
```

It is idempotent: a record already imported is left alone, so the import can be re-run. The proof imports nine documents this way and reads each back equal.

Order of work:

1. Create the office and its lists (the seed file for the first office).
2. Import each `applications/<token>.json`.
3. Copy each page image to `<workspace id>/pages/<token>/<idx>` and insert its `grievance_pages` row.
4. Insert a `removed_grievances` row for each `deleted/<token>.json`.
5. Run `db/maintenance/backfill_scores_from_audit.sql`. It rebuilds the accepted / edited scores of verified records from their `field_edited` audit entries. The proof checks that the rebuilt scores equal those recorded at verification.

What an imported record cannot have: usage (never recorded), failed readings as rows (only the last error text survives), acceptable marks, letter type. A record whose venue, category or department is not in the office's lists, or whose `letter_date` is not a date, is refused with the constraint named; fix the record and run again.

The loader that walks the Blob store and copies images is part of switching the app over, not of this change. Only the mock documents in the proof have been imported; no real record has been read.

## 11. What was verified, and what was not

Verified on the local Supabase container (its own PostgreSQL 17.6 image), with `npm run db:proof`, 67 checks, all passing:

- The four migrations apply in order; a second run applies nothing; the seed loads and is repeatable.
- Nine mock grievances, covering every status, a failed read that was archived, one being read, and an old-format record, saved step by step as the app saves them, read back equal. The same nine imported in one call read back equal.
- `createIfAbsent` twice changes nothing; a save with a stale version is refused and writes nothing; shortening the audit trail is refused; the app role cannot delete audit rows.
- The staff allowance: per-person and overall limits; twelve simultaneous requests for five slots grant exactly five; second-engine readings do not touch it.
- Offices are kept apart: the same token in two offices; nothing visible with no workspace set; reading or writing another office's rows returns nothing or is refused; routing to a department the office does not have is refused.
- All ten report queries return the figures worked out independently in the script from the description of the mock data: six test letters, two engines, a balanced shuffle, one engine failing on one letter, readings either side of midnight in India, two briefings.
- The blind view carries no engine, model, timing or run label.
- Deleting one grievance, one run, and one office: what must go is gone, other offices are untouched, and day-wise usage is unchanged until `delete_usage=true`.

Also run: `npm run typecheck` and `npm run lint`.

Not verified:

- **Hosted Supabase and Amazon RDS.** No project or instance exists; creating one is a step for the project owner. The SQL is standard PostgreSQL 15+, and PostgreSQL 17 is assumed for the hosted database; `supabase/config.toml` must be kept equal to its major version.
- **The app on a hosted database.** The app's PostgreSQL store (§13) is tested only against the local database (`npm run test:db`). TLS, a connection pooler and the restricted login role on a hosted server are untried.
- **A connection pooler.** `set_config(..., true)` is transaction-scoped by definition, but no pooler was in the path locally.
- **Volume.** Nothing was measured beyond a handful of rows.
- **Real records.** By rule, only mock data was used.

## 12. Open decisions

Each with a recommendation. None blocks merging the schema.

1. **Keep page and token counts after test records are deleted?** Recommended: keep. They hold no citizen data and are the cost record. The deletion scripts keep them by default and remove them with `delete_usage=true`. The Product Owner should confirm this satisfies "all test records are deleted".
2. **The document mapping in SQL functions, or in TypeScript?** Recommended: SQL functions, as built. One copy of the mapping serves the store, the import and the tests, and each save is one round trip.
3. **Version check with retry, or a row lock held while the change is computed?** Recommended: version check with retry, as built. It matches the Blob store's behaviour and holds no lock during slow work. Both are supported.
4. **Test data in an office of its own, or flagged per row?** Recommended: an office of its own for the acceptance test (for example `pilot-uat`), so deleting it cannot touch live records. `run_label` separates runs within it.
5. **Which fields count toward extraction accuracy?** Recommended: all except the two summaries, with exact-match fields (mobile, date, language, category, department, priority) reported as the headline and free text and lists beside them. Fields empty in both the letter and the reading currently count as accepted; the Product Owner should agree to that or exclude them.
6. **One acceptable mark per brief, or one per language?** Recommended: one, reported by the letter's language.
7. **How is the first engine's acceptance counted when it is shown as Reading 2?** `accepted` and `edited` exist only for the reading staff verify; a Reading 2 has `matched`, `also_acceptable`, `wrong`. Report 09 uses verified readings only. The Product Owner should decide whether the PRD §9 thresholds are judged on Reading 1 figures alone.
8. **Is a workspace an office or a person?** Recommended: an office, with the office holder as an attribute, as built. Records then stay with the office when the holder changes.
9. **Where do staff accounts live once there is more than one office?** Today they are environment variables. Recommended: a per-office staff table before a second office is onboarded. Not built here, since nothing stores users through this layer yet.
10. **How does a request, and the public status check, find its office?** Tokens are unique per office, not across offices. Recommended: a subdomain per office using the slug (`pilot.<domain>`), resolved to the workspace id on the server.
11. **Per-office AI limits and settings.** Today they are environment variables for the whole deployment. Recommended: columns on `workspaces` when a second office is onboarded.
12. **Stricter concealment of the engine.** The API layer keeps engine names out of responses. If that is not thought enough, the request-serving role can be denied the engine columns outright with column privileges, with a second role for reports. Recommended: not now; revisit if the comparison is ever run by people with database access.
13. **Supabase's Data API.** The schema is outside `public`, so the API does not serve it. Recommended: leave `citizen_connect` out of the exposed schemas on the hosted project, and turn the Data API off if nothing else uses it.
14. **Supabase command line tool version.** Decided: it is a development dependency pinned to 2.98.2, the version the config was tested with. Still open: moving to version 3, which needs `[inbucket]` renamed to `[local_smtp]` in `supabase/config.toml`, a re-test of the scripts, and new Docker images. Recommended: not until there is a reason to.
15. **Validate `letter_date` as a date in the API.** Recommended: yes, a small change in the verify route when the app is switched over.
16. **Briefing languages.** `briefings` stores English and Marathi text, as the app produces today. An office in another state needs a different second language. Recommended: change to text by language code when the second office's language is known.
17. **Prisma beyond migrations.** Decided: Prisma Migrate applies the migrations, with the SQL written by hand. Still open: whether the app's database layer uses Prisma Client. It would have to call the SQL functions through raw queries and set the workspace at the start of each transaction, so Prisma models would add little; a plain driver is the smaller option. Recommended: decide when the database layer is written.

## 13. The app's PostgreSQL store, and the comparison of two engines

Added after the schema: the app can now keep its records in this database. It is off unless asked for. With `STORE=postgres` unset the app runs on JSON files or Vercel Blob as before and records none of what follows.

### Switching it on

| Setting | Meaning |
|---|---|
| `STORE=postgres` | Use this database. A database address alone does not move the data. |
| `DATABASE_URL` | The connection the app uses |
| `DATABASE_ROLE` | Optional. A role to act as in every transaction (`citizen_connect_app`), for a connection that logs in as the owner, so row-level security still applies |
| `WORKSPACE_SLUG` | Which office this deployment serves (default `pilot`) |
| `OBJECT_STORE` | `local` or `blob`: where page images go (default: Vercel Blob on Vercel, `.data/objects` elsewhere). Keys are `<workspace id>/pages/<token>/<page>` |

The store is `src/lib/server/store/postgres.ts`, behind the same `Store` interface as the JSON stores. It calls the SQL functions of §5 and holds no copy of the document mapping. Every statement runs in a transaction that sets `app.workspace_id` first. Records already in the JSON stores are not imported (§10 still applies).

What only this store does is grouped in `store.evaluation`:

- **Every reading is recorded with its usage**, failed ones included (`record_ai_reading`), in the same transaction as the change of status, so a save from elsewhere cannot land between the two.
- **Verification and its scores are one transaction**: the verifying save, `record_primary_review` for the reading staff verified, `record_secondary_review` for a second reading, and the marks. If the review is incomplete nothing is saved and the API answers 422 with the fields and marks still missing.
- **Briefings are stored with their usage** (`record_briefing`) and can be marked.

### A test run, and two engines

| Setting | Meaning |
|---|---|
| `AI_RUN_LABEL` | Names the test run. Readings and briefings carry it; reviewers must mark each summary, department recommendation and briefing acceptable or not, and say whether the letter is typed or handwritten |
| `AI_COMPARE_READER`, `AI_COMPARE_REASONER` | A second engine, in the format of `AI_READER`. Every letter is read by both |
| `AI_SHUFFLE_SEED` | Fixes which engine is Reading 1 for each letter (default: the run label) |

With a second engine:

- Both engines read the letter at the same time. Each is tried once more if it fails. Nothing is shown while they read. The whole reading has 105 seconds, inside the route's 120.
- Which engine is Reading 1 is decided once per letter and stored in `reading_assignments`: the engine that has been Reading 1 less often among letters of the same type (typed, handwritten) goes first; on a tie a coin fixed by the seed decides. So each engine is Reading 1 exactly half the time within each type, whatever is deleted or re-read along the way.
- The screen shows two tabs, "Reading 1" and "Reading 2". Reading 1 fills the form as before. Reading 2 is read-only: each field that is not exactly what the form holds asks for "Wrong" or "Also acceptable". The saved record is always the form.
- If one engine fails after its retry, the other reading stands alone, the failure is recorded against the engine that failed, and the letter is left out of the field comparison (`comparable = false`). If both fail the letter is marked failed with a message that names neither.
- Nothing that tells the engines apart reaches the browser: no engine or model name, no timings, no error text of one engine. `/api/health` and Settings say only that two engines are being compared. The staff AI allowance is spent once per letter.

The engine names are in the database, so whoever runs the reports can see them; reviewers should not be given database access during the run.

### Sarvam

`AI_READER=sarvam:sarvam-105b` (or the same as `AI_COMPARE_READER`) is Sarvam's Document AI Parse for the page text, then the chat model for the fields, the summary and routing, and the briefing. Usage is recorded as `sarvam:document-parse` in pages and `sarvam:sarvam-105b` in tokens, under the engine name `sarvam:option-a`. It was written from Sarvam's published API reference and tested against simulated replies only (`tests/sarvam.test.ts`): no call has been made to Sarvam, so the first run with a key is the real test. What the reference leaves open is listed at the top of `src/lib/server/ai/sarvam.ts` and can be set without a code change (`SARVAM_MAX_TOKENS`, `SARVAM_PARSE_LANGUAGE`, `SARVAM_CHAT_API`).

### Tests

- `npm test`: the shuffle, the usage meter and the Sarvam engine against simulated replies. No database, no network.
- `npm run test:db`: the store and the whole flow (one engine; two engines read, reviewed and scored; one engine failing; both failing; a rescan; briefings; the day-wise usage view) on a scratch database on the local server, as the restricted role, with mock engines.

Not built: a batch job that gives a second reading to grievances read before the comparison was switched on (`record_secondary_review` with no judgements already scores such a reading in the background), and an import of the JSON stores' records.
