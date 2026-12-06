#!/usr/bin/env bash
# Apply db/migrations/*.sql to a PostgreSQL database: in file order, each file
# in one transaction, each file once. Needs only psql.
#
#   db/migrate.sh --local                 the local Supabase from supabase/config.toml
#   DATABASE_URL=postgresql://... db/migrate.sh
#   db/migrate.sh --status                list what has been applied, change nothing
#
# The same command is used for the local container, hosted Supabase and RDS.
# Applied files are recorded in citizen_connect.schema_migrations.
set -euo pipefail

LOCAL_URL="postgresql://postgres:postgres@127.0.0.1:54422/postgres"
STATUS_ONLY=0
for arg in "$@"; do
  case "$arg" in
    --local) DATABASE_URL="$LOCAL_URL" ;;
    --status) STATUS_ONLY=1 ;;
    *) echo "unknown option: $arg" >&2; exit 2 ;;
  esac
done
: "${DATABASE_URL:?Set DATABASE_URL, or pass --local for the local Supabase database}"

PSQL="${PSQL:-psql}"
DIR="$(cd "$(dirname "$0")/migrations" && pwd)"
# NOTICE lines ("already exists, skipping") are not shown; warnings and errors are.
run() { PGOPTIONS="${PGOPTIONS:-} -c client_min_messages=warning" "$PSQL" "$DATABASE_URL" -X -q -v ON_ERROR_STOP=1 "$@"; }

run -c "CREATE SCHEMA IF NOT EXISTS citizen_connect" \
    -c "CREATE TABLE IF NOT EXISTS citizen_connect.schema_migrations (
          version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())" 2>/dev/null \
  || run -c "SELECT 1" >/dev/null   # surface a connection error plainly

if [ "$STATUS_ONLY" = 1 ]; then
  run -At -c "SELECT version || '  applied ' || to_char(applied_at, 'YYYY-MM-DD HH24:MI') FROM citizen_connect.schema_migrations ORDER BY 1"
  exit 0
fi

for file in "$DIR"/*.sql; do
  version="$(basename "$file" .sql)"
  if [ "$(run -At -c "SELECT 1 FROM citizen_connect.schema_migrations WHERE version = '$version'")" = "1" ]; then
    echo "  already applied  $version"
    continue
  fi
  run -1 -f "$file" -c "INSERT INTO citizen_connect.schema_migrations (version) VALUES ('$version')"
  echo "  applied          $version"
done
