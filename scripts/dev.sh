#!/usr/bin/env bash
#
# Citizen Connect — local start and stop.
#
#   ./scripts/dev.sh start [options]    bring everything up: the app on :4000, its phone URL,
#                                       the local database and Supabase Studio. Runs each
#                                       stage in order and stops at the first one that fails.
#   ./scripts/dev.sh stop               shut everything down: the app, the tailscale config
#                                       this script added, the database and Studio
#
# Everything this script starts goes down with the server: Ctrl+C in the
# terminal running `start` does the same as `stop`.
#
# Options for start:
#   (none)            dev server (hot reload) + tailscale serve (tailnet only)
#   --prod            production build + `next start` — fast, no on-demand compiling or
#                     reloads; use for phone testing. Code changes need a restart.
#                     `--production` means the same.
#   --funnel          expose on the public internet via tailscale funnel
#   --migration       apply the database migrations (prisma/migrations/, with Prisma
#                     Migrate) to the local database before the server starts.
#                     Without it the start-up only says if any are waiting.
#                     A --prod start applies them anyway: `npm run build` does it
#                     as its last step, as it does on Vercel.
#   --no-tailscale    no phone URL (with stop: leave tailscale alone)
#
# Options combine and may come before or after the command, e.g.
# `./scripts/dev.sh --production --funnel --migration start`.
#
# Phone URL: https://<this-machine>.<tailnet>.ts.net:8443
#   - `serve` (default): the phone must be signed in to the same tailnet (Tailscale app).
#   - `--funnel`: reachable from any phone. This pilot has no login — mock letters only.
# HTTPS port 8443 is used so this never clobbers another project's serve/funnel on 443.
#
# Data: JSON files in .data/ on this machine in every mode (Vercel Blob is used
# only when deployed on Vercel).
#
# Local database: PostgreSQL and Studio run as Supabase containers in Docker
# (supabase/config.toml), so Docker must be running. They are off until `start`
# brings them up, and they do not start on their own when the Mac or Docker
# starts. The data is kept between runs. The tables come from prisma/migrations/,
# applied when `--migration` is given or by a production build. The app does not
# use the database yet.
#
# With `start` the Next.js server runs in the foreground.

set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_PORT="${APP_PORT:-4000}"
TS_HTTPS_PORT="${TS_HTTPS_PORT:-8443}"

USE_FUNNEL=0
USE_TAILSCALE=1
PROD=0
MIGRATE=0
COMMAND=""
# The comment block at the top of this file, up to its first blank line.
usage() { awk 'NR > 1 { if (/^#/) print; else exit }' "$0"; }
for arg in "$@"; do
  case "$arg" in
    start|stop)
      [ -n "$COMMAND" ] && { echo "Give one of start or stop, not both (see --help)"; exit 2; }
      COMMAND="$arg" ;;
    --funnel) USE_FUNNEL=1 ;;
    --no-tailscale) USE_TAILSCALE=0 ;;
    --prod|--production) PROD=1 ;;
    --migration|--migrations|--migrate) MIGRATE=1 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $arg (see --help)"; exit 2 ;;
  esac
done
[ -z "$COMMAND" ] && { usage; exit 2; }
STOP=$([ "$COMMAND" = stop ] && echo 1 || echo 0)

# Which run of this script the local database and the tailscale config belong
# to. A newer `start`, or `stop`, takes this over, so an older run that is still
# shutting down does not switch off what the newer one has just brought up.
OWNER_FILE="${TMPDIR:-/tmp}/citizen-connect-dev.owner"

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BOLD='\033[1m'
NC='\033[0m'

step_num=0
log_stage() { step_num=$((step_num + 1)); echo -e "\n${YELLOW}==> [Stage ${step_num}] $1${NC}"; }
log_ok() { echo -e "${GREEN}✔ $1${NC}"; }
log_info() { echo "  $1"; }
fail_and_stop() {
  echo -e "${RED}✘ Stage ${step_num} failed: $1${NC}"
  echo -e "${RED}Stopping startup sequence. Fix the issue above before re-running.${NC}"
  exit 1
}

# tailscale CLI prints a client/daemon version-mismatch warning on every call; hide it.
ts() { tailscale "$@" 2> >(grep -v 'client version' >&2); }

# Stop whatever listens on APP_PORT. Only that port: other projects' dev servers
# are left alone. Prints what it did; returns 1 if the port could not be freed.
free_app_port() {
  local pids still
  pids="$(lsof -ti "tcp:$APP_PORT" -sTCP:LISTEN || true)"
  if [ -z "$pids" ]; then
    log_ok "nothing is running on port $APP_PORT"
    return 0
  fi
  echo "$pids" | xargs kill 2>/dev/null || true
  sleep 1
  still="$(lsof -ti "tcp:$APP_PORT" -sTCP:LISTEN || true)"
  [ -n "$still" ] && { echo "$still" | xargs kill -9 2>/dev/null || true; sleep 1; }
  [ -n "$(lsof -ti "tcp:$APP_PORT" -sTCP:LISTEN || true)" ] && return 1
  log_ok "stopped pid(s) $(echo "$pids" | xargs) on port $APP_PORT"
}

# --- stop: shut down everything `start` brings up, then exit --------------------
if [ "$STOP" = 1 ]; then
  cd "$REPO_ROOT" || fail_and_stop "could not cd into $REPO_ROOT"
  rm -f "$OWNER_FILE"

  log_stage "Stopping the app on port $APP_PORT"
  free_app_port || fail_and_stop "port $APP_PORT still in use"

  if [ "$USE_TAILSCALE" = 1 ] && command -v tailscale >/dev/null; then
    log_stage "Removing the tailscale config for :$TS_HTTPS_PORT"
    ts funnel --https="$TS_HTTPS_PORT" off >/dev/null 2>&1 || true
    ts serve --https="$TS_HTTPS_PORT" off >/dev/null 2>&1 || true
    log_ok "no tailscale serve or funnel on :$TS_HTTPS_PORT"
  fi

  log_stage "Stopping the local database and Studio"
  ./db/local.sh stop || fail_and_stop "the local database did not stop"
  log_ok "local database and Studio are down (the data is kept)"
  exit 0
fi

# --- Stage: repo + dependencies ----------------------------------------------
log_stage "Entering repo and checking dependencies"
cd "$REPO_ROOT" || fail_and_stop "could not cd into $REPO_ROOT"
command -v node >/dev/null || fail_and_stop "node not found"
if [ ! -d node_modules ] || [ package-lock.json -nt node_modules/.package-lock.json ]; then
  npm install || fail_and_stop "npm install failed"
fi
node scripts/copy-vendor.mjs || fail_and_stop "could not copy OpenCV.js into public/vendor"
log_ok "in $(pwd), node $(node -v)"

if [ ! -f .env.local ] && ! grep -qE "^ANTHROPIC_API_KEY=.+" .env 2>/dev/null; then
  log_info "no ANTHROPIC_API_KEY in .env / .env.local — AI runs in mock mode, store is local files (.data/). See .env.example."
fi

# --- Shutdown: everything this run started goes down with the server -------------
TS_URL=""
DB_STARTED=0
cleanup() {
  # A newer start (or stop) has taken over: leave what it is using alone.
  [ "$(cat "$OWNER_FILE" 2>/dev/null)" = "$$" ] || return 0
  rm -f "$OWNER_FILE"
  if [ "$USE_TAILSCALE" = 1 ] && [ -n "$TS_URL" ]; then
    echo -e "\n${YELLOW}Removing tailscale config for :$TS_HTTPS_PORT${NC}"
    if [ "$USE_FUNNEL" = 1 ]; then ts funnel --https="$TS_HTTPS_PORT" off >/dev/null 2>&1 || true; fi
    ts serve --https="$TS_HTTPS_PORT" off >/dev/null 2>&1 || true
  fi
  if [ "$DB_STARTED" = 1 ]; then
    echo -e "\n${YELLOW}Stopping the local database and Studio${NC}"
    ./db/local.sh stop || true
  fi
}

# --- Stage: free the app port --------------------------------------------------
# This run takes over first, so a run that is stopped here leaves the database alone.
echo "$$" > "$OWNER_FILE"
trap cleanup EXIT
log_stage "Freeing port $APP_PORT"
free_app_port || fail_and_stop "port $APP_PORT still in use"

# --- Stage: local database and Studio --------------------------------------------
if [ "$MIGRATE" = 1 ]; then
  log_stage "Starting the local database and Studio, and applying the migrations"
  DB_STARTED=1
  ./db/local.sh start --migrate || fail_and_stop "the local database did not start, or a migration failed (the reason is printed above)"
  log_ok "local database and Studio are up; migrations applied"
else
  log_stage "Starting the local database and Studio"
  DB_STARTED=1
  ./db/local.sh start || fail_and_stop "the local database did not start (the reason is printed above)"
  log_ok "local database and Studio are up"
fi

# --- Stage: production build (before the phone URL goes live) --------------------
if [ "$PROD" = 1 ]; then
  log_stage "Production build"
  # Clean build: a dev server's cache in .next can otherwise leak into it.
  rm -rf .next || fail_and_stop "failed to remove .next"
  npm run build || fail_and_stop "npm run build failed"
  log_ok "build succeeded"
fi

# --- Stage: tailscale ------------------------------------------------------------
ts_is_serving() {
  ts serve status --json 2>/dev/null | tr -d ' \n' \
    | grep -Eq "\"Proxy\":\"http://(localhost|127\.0\.0\.1):$APP_PORT\"" || return 1
  if [ "$USE_FUNNEL" = 1 ]; then ts serve status --json 2>/dev/null | grep -q '"AllowFunnel"' || return 1; fi
}

if [ "$USE_TAILSCALE" = 1 ]; then
  MODE=$([ "$USE_FUNNEL" = 1 ] && echo funnel || echo serve)
  log_stage "Exposing localhost:$APP_PORT with tailscale $MODE on https port $TS_HTTPS_PORT"
  command -v tailscale >/dev/null || fail_and_stop "tailscale CLI not found (brew install tailscale, or the Tailscale app)"
  ts status >/dev/null 2>&1 || fail_and_stop "tailscale is not connected — open the Tailscale app and sign in"
  TS_HOST="$(ts status --json 2>/dev/null | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{process.stdout.write(JSON.parse(s).Self.DNSName.replace(/\.$/,""))}catch{}})')"
  [ -n "$TS_HOST" ] || fail_and_stop "could not determine this machine's tailnet DNS name (is MagicDNS on?)"

  # Always replace this port's config instead of trusting an old one.
  ts serve --https="$TS_HTTPS_PORT" off >/dev/null 2>&1 || true
  ts funnel --https="$TS_HTTPS_PORT" off >/dev/null 2>&1 || true
  if ! ts "$MODE" --bg --https="$TS_HTTPS_PORT" "http://localhost:$APP_PORT" >/tmp/citizen-connect-tailscale.log 2>&1; then
    cat /tmp/citizen-connect-tailscale.log
    fail_and_stop "tailscale $MODE failed (HTTPS certificates must be enabled for the tailnet)"
  fi
  for _ in $(seq 1 20); do ts_is_serving && break; sleep 0.5; done
  ts_is_serving || { cat /tmp/citizen-connect-tailscale.log; fail_and_stop "tailscale $MODE config did not become active"; }
  TS_URL="https://$TS_HOST:$TS_HTTPS_PORT"
  export ALLOWED_DEV_ORIGINS="$TS_HOST" PUBLIC_BASE_URL="${PUBLIC_BASE_URL:-$TS_URL}"
  log_ok "tailscale $MODE → $TS_URL"
  [ "$USE_FUNNEL" = 1 ] && echo -e "${YELLOW}  Public internet exposure — mock letters only, no login in this pilot build.${NC}"
fi

# --- Stage: Next.js ----------------------------------------------------------------
print_banner() {
  local mode
  mode=$([ "$PROD" = 1 ] && echo "production (no hot reload — restart this script after code changes)" || echo "development (hot reload; screens compile on first visit)")
  echo -e "\n${GREEN}${BOLD}Citizen Connect is starting${NC}"
  echo "  Mode:   $mode"
  echo "  Local:  http://localhost:$APP_PORT"
  if [ -n "$TS_URL" ]; then
    echo -e "  Phone:  ${BOLD}$TS_URL${NC}   (open in Chrome on Android / Safari on iPhone)"
    node -e 'require("qrcode").toString(process.argv[1],{type:"terminal",small:true},(e,s)=>{if(!e)console.log(s)})' "$TS_URL" 2>/dev/null || true
  fi
  echo "  Health: http://localhost:$APP_PORT/api/health"
  echo "  Database: postgresql://postgres:postgres@127.0.0.1:54422/postgres"
  echo "  Studio: http://127.0.0.1:54423"
  echo "  Ctrl+C to stop everything."
}

if [ "$PROD" = 1 ]; then
  log_stage "Starting next start (production) on :$APP_PORT"
  print_banner
  npx next start -p "$APP_PORT"
else
  log_stage "Starting next dev on :$APP_PORT"
  print_banner
  npx next dev -p "$APP_PORT"
fi
