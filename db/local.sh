#!/usr/bin/env bash
# The local database for Citizen Connect: PostgreSQL and Supabase Studio, run
# in Docker as set up in supabase/config.toml. scripts/dev.sh calls this; use it
# directly to have the database without the app.
#
#   db/local.sh start    database and Studio, then apply db/migrations/
#   db/local.sh stop     stop both; the data is kept in a Docker volume
#   db/local.sh status   what is running, and where
#
# Studio is switched off in supabase/config.toml and turned on by this script
# at every start.
#
# The containers are told not to restart on their own, so they stay down when
# the Mac or Docker starts and come up only when this script starts them.
#
# Uses the Supabase CLI installed with the project (`npm install`), at the
# version pinned in package.json. supabase/config.toml is written for that
# version; a different one may refuse the file, so no other copy is looked for.
# SUPABASE_CLI=/path/to/supabase overrides this.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PROJECT="citizen-connect"
DB_URL="postgresql://postgres:postgres@127.0.0.1:54422/postgres"
STUDIO_URL="http://127.0.0.1:54423"

CLI="${SUPABASE_CLI:-$ROOT/node_modules/.bin/supabase}"
cli() {
  [ -x "$CLI" ] || { echo "The Supabase CLI is not installed in this project. Run: npm install" >&2; return 1; }
  "$CLI" "$@" --workdir "$ROOT"
}
# Run a CLI command quietly; show what it printed only if it fails.
quiet() { local out; out="$("$@" 2>&1)" || { echo "$out" >&2; return 1; }; }
running() { docker ps --format '{{.Names}}' | grep -qx "supabase_$1_$PROJECT"; }
# Any of this project's containers, running or stopped (after Docker restarts
# they are left stopped, since they no longer restart on their own).
leftover() { [ -n "$(docker ps -aq --filter "label=com.supabase.cli.project=$PROJECT")" ]; }
# Stop and remove the containers (the data stays in its volume). Quiet unless it fails.
stop_stack() { quiet cli stop; }

COMMAND="${1:-}"
[ $# -gt 1 ] && { echo "unknown option: $2" >&2; exit 2; }

case "$COMMAND" in
  start)
    docker info >/dev/null 2>&1 || { echo "Docker is not running. Start Docker Desktop and try again." >&2; exit 1; }
    # Running without Studio (started some other way): restart to bring Studio up.
    if running db && ! running studio; then
      echo "  restarting the local database to turn Studio on"
      stop_stack
    fi
    if ! running db; then
      # Clear away containers left stopped by a Docker restart, or the start trips over them.
      if leftover; then stop_stack; fi
      # These two settings turn on what supabase/config.toml leaves off: Studio,
      # and the API gateway it is served through.
      echo "  starting the containers (about half a minute; longer the first time, while images download)"
      SUPABASE_STUDIO_ENABLED=true SUPABASE_API_ENABLED=true quiet cli start
    fi
    # The CLI creates its containers with "restart unless stopped", which brings
    # them back whenever Docker starts. Switch that off for this project's containers.
    docker ps -q --filter "label=com.supabase.cli.project=$PROJECT" | xargs docker update --restart=no >/dev/null
    "$ROOT/db/migrate.sh" --local
    echo "  database  $DB_URL"
    echo "  Studio    $STUDIO_URL"
    ;;
  stop)
    if ! docker info >/dev/null 2>&1; then
      echo "  Docker is not running, so the local database is not either"
    elif leftover; then
      stop_stack
      echo "  the local database and Studio are stopped; the data is kept in a Docker volume"
    else
      echo "  the local database is not running"
    fi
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
    sed -n '2,16p' "${BASH_SOURCE[0]}"
    exit 2
    ;;
esac
