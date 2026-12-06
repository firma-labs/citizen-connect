#!/usr/bin/env bash
# The local database for Citizen Connect: Supabase in Docker, as set up in
# supabase/config.toml.
#
#   db/local.sh start            database only, then apply db/migrations/
#   db/local.sh start --studio   the same, with Studio (table browser, SQL editor)
#   db/local.sh stop             stop it; the data is kept in a Docker volume
#   db/local.sh status           what is running, and where
#
# Studio is off in supabase/config.toml; --studio turns it on for this start.
# A later start without --studio turns it off again.
#
# The containers are told not to restart on their own, so they stay down when
# the Mac or Docker starts and come up only when this script (or
# scripts/start-dev.sh, which calls it) starts them.
#
# Uses the Supabase CLI: the project's own if installed, else one on the PATH,
# else `npx supabase`. SUPABASE_CLI=/path/to/supabase names a specific one.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PROJECT="citizen-connect"
DB_URL="postgresql://postgres:postgres@127.0.0.1:54422/postgres"
STUDIO_URL="http://127.0.0.1:54423"

cli() {
  if [ -n "${SUPABASE_CLI:-}" ]; then "$SUPABASE_CLI" "$@" --workdir "$ROOT"
  elif [ -x "$ROOT/node_modules/.bin/supabase" ]; then "$ROOT/node_modules/.bin/supabase" "$@" --workdir "$ROOT"
  elif command -v supabase >/dev/null 2>&1; then supabase "$@" --workdir "$ROOT"
  else npx supabase "$@" --workdir "$ROOT"
  fi
}
running() { docker ps --format '{{.Names}}' | grep -qx "supabase_$1_$PROJECT"; }

COMMAND="${1:-}"
[ $# -gt 0 ] && shift
STUDIO=0
for arg in "$@"; do
  case "$arg" in
    --studio) STUDIO=1 ;;
    *) echo "unknown option: $arg" >&2; exit 2 ;;
  esac
done

case "$COMMAND" in
  start)
    docker info >/dev/null 2>&1 || { echo "Docker is not running. Start Docker Desktop and try again." >&2; exit 1; }
    # Already running, but with Studio in the other state: restart to change it.
    if running db; then
      if { [ "$STUDIO" = 1 ] && ! running studio; } || { [ "$STUDIO" = 0 ] && running studio; }; then
        echo "  restarting the local database to turn Studio $([ "$STUDIO" = 1 ] && echo on || echo off)"
        cli stop >/dev/null
      fi
    fi
    if ! running db; then
      if [ "$STUDIO" = 1 ]; then
        # These two settings override supabase/config.toml for this start only.
        SUPABASE_STUDIO_ENABLED=true SUPABASE_API_ENABLED=true cli start >/dev/null
      else
        cli start >/dev/null
      fi
    fi
    # The CLI creates its containers with "restart unless stopped", which brings
    # them back whenever Docker starts. Switch that off for this project's containers.
    docker ps -q --filter "label=com.supabase.cli.project=$PROJECT" | xargs docker update --restart=no >/dev/null
    "$ROOT/db/migrate.sh" --local
    echo "  database  $DB_URL"
    if running studio; then echo "  Studio    $STUDIO_URL"; else echo "  Studio    off (start with --studio to turn it on)"; fi
    ;;
  stop)
    cli stop
    ;;
  status)
    if running db; then
      echo "  database  $DB_URL"
      if running studio; then echo "  Studio    $STUDIO_URL"; else echo "  Studio    off"; fi
    else
      echo "  the local database is not running"
    fi
    ;;
  *)
    sed -n '2,17p' "${BASH_SOURCE[0]}"
    exit 2
    ;;
esac
