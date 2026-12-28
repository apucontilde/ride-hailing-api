#!/usr/bin/env bash
set -euo pipefail

# ------------------------------------------------------------------
# One command for the local stack (WSL/Git Bash host):
#   1. docker compose up -d          -> PostGIS (Redis is orphaned, see AGENTS.md fact 9)
#   2. make run                      -> Go API on :8099
#   3. Expo web dev servers          -> rider :8092, driver :8091
#   The API and both Expo servers start concurrently after PostGIS is healthy.
#
# Android verification is NOT part of this script: it needs the native Windows
# emulator host and `npm run test:android` (AGENTS.md fact 1).
#
# Logs land in .tmp/dev/{api,rider,driver}.log. Ctrl-C stops every child.
# ------------------------------------------------------------------

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$REPO_ROOT"

API_PORT="8099"
RIDER_PORT="8092"
DRIVER_PORT="8091"
DO_DOCKER=1
DO_SERVER=1
DO_RIDER=1
DO_DRIVER=1
STOP_DOCKER=0
READY_TIMEOUT=180

usage() {
  cat <<'EOF'
Usage: scripts/dev-all.sh [options]

Starts the local stack: docker compose (PostGIS), the Go API, and both Expo web apps.

Options:
  -p, --port <n>      API port (default: 8099)
      --no-docker     Do not touch docker compose (assume the DB is up)
      --no-server     Do not start the Go API
      --no-rider      Do not start the rider web dev server
      --no-driver     Do not start the driver web dev server
      --stop-docker   On exit, also `docker compose down`
      --ready-timeout <s> HTTP readiness timeout per server (default: 180)
  -h, --help          This text

Examples:
  scripts/dev-all.sh                             # everything
  scripts/dev-all.sh --no-server --no-driver    # rider web only
EOF
}

die() { echo "ERROR: $*" >&2; exit 1; }
step() { echo; echo "==> $*"; }

while [ $# -gt 0 ]; do
  case "$1" in
    -p|--port)          API_PORT="${2:?--port needs a value}"; shift 2 ;;
    --no-docker)        DO_DOCKER=0; shift ;;
    --no-server)        DO_SERVER=0; shift ;;
    --no-rider)         DO_RIDER=0; shift ;;
    --no-driver)        DO_DRIVER=0; shift ;;
    --stop-docker)      STOP_DOCKER=1; shift ;;
    --ready-timeout)    READY_TIMEOUT="${2:?--ready-timeout needs a value}"; shift 2 ;;
    -h|--help)          usage; exit 0 ;;
    *)                  usage; die "unknown option: $1" ;;
  esac
done

LOG_DIR="$REPO_ROOT/.tmp/dev"
API_URL="http://127.0.0.1:$API_PORT"
RIDER_URL="http://127.0.0.1:$RIDER_PORT"
DRIVER_URL="http://127.0.0.1:$DRIVER_PORT"
mkdir -p "$LOG_DIR"

command -v go >/dev/null 2>&1 || die "go is not on PATH"
command -v curl >/dev/null 2>&1 || die "curl is not on PATH"

# Both apps inline this at bundle time; the default in source is the same value.
export EXPO_PUBLIC_API_BASE_URL="$API_URL"

CHILD_PIDS=()
LOG_FILES=()

cleanup() {
  trap - EXIT INT TERM
  local pid
  for pid in "${CHILD_PIDS[@]:-}"; do
    [ -n "$pid" ] || continue
    kill -TERM -- "-$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null || true
  done
  sleep 1
  for pid in "${CHILD_PIDS[@]:-}"; do
    [ -n "$pid" ] || continue
    kill -KILL -- "-$pid" 2>/dev/null || kill -KILL "$pid" 2>/dev/null || true
  done
  if [ "$STOP_DOCKER" = 1 ] && [ "$DO_DOCKER" = 1 ]; then
    echo; echo "==> Stopping docker compose"
    docker compose down >/dev/null 2>&1 || true
  fi
  echo "==> Stopped. Logs kept in $LOG_DIR"
}
on_signal() { echo; cleanup; exit 130; }
trap cleanup EXIT
trap on_signal INT TERM

start_bg() {
  local log="$LOG_DIR/$1.log" label="$2" dir="$3"; shift 3
  LOG_FILES+=("$log")
  ( cd "$dir" && exec setsid "$@" ) >"$log" 2>&1 &
  CHILD_PIDS+=("$!")
  echo "    started $label (pid $!, log $(basename "$log"))"
}

wait_for_url() {
  local label="$1" url="$2" pid="$3" log="$4" waited=0
  while [ "$waited" -lt "$READY_TIMEOUT" ]; do
    if curl -fsS -o /dev/null "$url" 2>/dev/null; then
      echo "    $label is ready: $url"
      return 0
    fi
    kill -0 "$pid" 2>/dev/null || {
      echo "    $label exited before it was ready; last lines of $(basename "$log"):" >&2
      tail -n 20 "$log" | sed 's/^/      /' >&2
      return 1
    }
    sleep 2; waited=$((waited + 2))
    [ $((waited % 20)) -eq 0 ] && echo "    waiting for $label... ${waited}s"
  done
  echo "    $label did not become ready within ${READY_TIMEOUT}s; see $log" >&2
  return 1
}

if [ "$DO_DOCKER" = 1 ]; then
  step "Starting PostGIS"
  docker compose version >/dev/null 2>&1 || die "'docker compose' (v2) is required (use --no-docker)"
  docker compose up -d
  for _ in $(seq 1 60); do
    health="$(docker inspect -f '{{.State.Health.Status}}' ride-hailing-db 2>/dev/null || echo starting)"
    [ "$health" = healthy ] && break
    sleep 2
  done
  [ "$(docker inspect -f '{{.State.Health.Status}}' ride-hailing-db 2>/dev/null || echo starting)" = healthy ] \
    || die "ride-hailing-db is not healthy (docker compose logs ride-hailing-db)"
  echo "    ride-hailing-db: healthy"
fi

if [ "$DO_SERVER" = 1 ]; then
  step "Starting API on $API_URL"
  start_bg api "API (make run)" "$REPO_ROOT" env SERVER_PORT="$API_PORT" make run
  API_PID="${CHILD_PIDS[-1]}"
fi

if [ "$DO_RIDER" = 1 ]; then
  step "Starting rider web on $RIDER_URL"
  start_bg rider "rider (Expo web)" "$REPO_ROOT" \
    npm --workspace @poc/rider-app run web -- --port "$RIDER_PORT"
  RIDER_PID="${CHILD_PIDS[-1]}"
fi

if [ "$DO_DRIVER" = 1 ]; then
  step "Starting driver web on $DRIVER_URL"
  start_bg driver "driver (Expo web)" "$REPO_ROOT" \
    npm --workspace @poc/driver-app run web -- --port "$DRIVER_PORT"
  DRIVER_PID="${CHILD_PIDS[-1]}"
fi

if [ "$DO_SERVER" = 1 ]; then
  wait_for_url API "$API_URL/health/ready" "$API_PID" "$LOG_DIR/api.log" \
    || die "API did not become ready"
fi

if [ "$DO_RIDER" = 1 ]; then
  wait_for_url rider "$RIDER_URL" "$RIDER_PID" "$LOG_DIR/rider.log" \
    || die "rider web did not become ready"
fi

if [ "$DO_DRIVER" = 1 ]; then
  wait_for_url driver "$DRIVER_URL" "$DRIVER_PID" "$LOG_DIR/driver.log" \
    || die "driver web did not become ready"
fi

step "Stack is up -- streaming logs, Ctrl-C to stop"
for log in "${LOG_FILES[@]}"; do
  tail -n 0 -f "$log" | sed "s@^@$(basename "$log" .log) | @" &
  CHILD_PIDS+=("$!")
done
wait
