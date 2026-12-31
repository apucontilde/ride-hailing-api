#!/usr/bin/env bash
# start-fresh-db.sh — bootstrap an EMPTY database into a ready local dev DB.
#
# This script NEVER deletes data. Destructive reset is deliberately manual:
#   docker compose down -v   # fresh Docker volume (data deletion)
#   # or drop/recreate the database manually for a native Postgres install
# Then run this script to start Postgres if needed and populate the fresh DB:
#   1. fresh-database guard (aborts rather than touching an initialized DB)
#   2. boot the API once to apply embedded migrations + seed places, then stop
#   3. seed the required region fare card (fail-closed pricing)
#   4. optional test data (scripts/seed.sql)
#   5. region-scoped OSM road-network import          (skip with --skip-road-network)
#   6. SRTM elevation backfill + coverage gate         (skip with --skip-elevation)
#   7. verify counts and print the API start command  (or --keep-running)
#
# Prerequisites for the host where this runs: bash, go, curl, psql on PATH;
# git-bash/MSYS/bash on Windows works (osm2pgrouting's mapconfig is detected
# next to the executable by import-road-network.sh).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_ROOT"

# DB/env defaults mirror the Makefile and the Go config.
DB_HOST="${DB_HOST:-localhost}"
DB_PORT="${DB_PORT:-5432}"
DB_USER="${DB_USER:-ridehail}"
DB_PASSWORD="${DB_PASSWORD:-ridehail_pass}"
DB_NAME="${DB_NAME:-ridehailing}"
REGION="${REGION:-cr-sj}"
TIMEZONE="${TIMEZONE:-America/Costa_Rica}"
CURRENCY="${CURRENCY:-USD}"
API_PORT="${API_PORT:-${SERVER_PORT:-8099}}"
READY_TIMEOUT="${READY_TIMEOUT:-300}"
OSM_INPUT="${OSM_INPUT:-}"
DEM_DIR="${DEM_DIR:-data/dem}"
MIN_COVERAGE="${MIN_COVERAGE:-0.99}"
PLACES_GEOJSON_PATH="${PLACES_GEOJSON_PATH:-data/places.geojson}"

DO_DOCKER=1
SKIP_ROAD=0
SKIP_ELEVATION=0
SEED_TEST_DATA=0
KEEP_RUNNING=0
SEED_PLACES_REQUIRED=1

usage() {
  cat <<'EOF'
Usage: scripts/start-fresh-db.sh [options]

Bootstraps an EMPTY database after a MANUAL reset (script never deletes data).
Default reset workflow:
  docker compose down -v     # manual: fresh volume / deletes data
  scripts/start-fresh-db.sh  # starts postgis + initializes everything

Options:
  --no-docker            Do not run `docker compose up -d postgis`; assume DB is up
  --port <n>             API port for the migration boot / --keep-running (default 8099)
  --ready-timeout <s>    HTTP readiness timeout for migration boot (default 300)
  --region <id>          Region id for fare/roads/elevation (default cr-sj)
  --timezone <iana>      Fare region timezone (default America/Costa_Rica)
  --currency <code>      Fare currency (default USD)
  --osm-input <path>     OSM .osm/.pbf input for road import (default script auto-pick)
  --dem-dir <path>       Elevation DEM cache dir (default data/dem)
  --skip-road-network    Do not import road network (also skips elevation)
  --skip-elevation       Do not backfill elevation (flat duration fallback)
  --seed-test-data       Load scripts/seed.sql (test accounts, promo, sample ride)
  --keep-running         Leave the API server running after setup (log .tmp/fresh-db/api.log)
  -h, --help             This text

Database connection env (defaults match Makefile/config):
  DB_HOST=localhost DB_PORT=5432 DB_USER=ridehail DB_PASSWORD=ridehail_pass
  DB_NAME=ridehailing

After setup, start the API from the repo root with:
  DEBUG_LOGGING=true go run ./cmd/server
(or rerun with --keep-running).
EOF
}

die() { echo "ERROR: $*" >&2; exit 1; }
step() { echo; echo "==> $*"; }
info() { echo "    $*"; }

while [ $# -gt 0 ]; do
  case "$1" in
    --no-docker)         DO_DOCKER=0; shift ;;
    --port)              [ $# -ge 2 ] || die "--port needs a value"; API_PORT="$2"; shift 2 ;;
    --ready-timeout)     [ $# -ge 2 ] || die "--ready-timeout needs a value"; READY_TIMEOUT="$2"; shift 2 ;;
    --region)            [ $# -ge 2 ] || die "--region needs a value"; REGION="$2"; shift 2 ;;
    --timezone)          [ $# -ge 2 ] || die "--timezone needs a value"; TIMEZONE="$2"; shift 2 ;;
    --currency)          [ $# -ge 2 ] || die "--currency needs a value"; CURRENCY="$2"; shift 2 ;;
    --osm-input)         [ $# -ge 2 ] || die "--osm-input needs a value"; OSM_INPUT="$2"; shift 2 ;;
    --dem-dir)           [ $# -ge 2 ] || die "--dem-dir needs a value"; DEM_DIR="$2"; shift 2 ;;
    --skip-road-network) SKIP_ROAD=1; shift ;;
    --skip-elevation)    SKIP_ELEVATION=1; shift ;;
    --seed-test-data)    SEED_TEST_DATA=1; shift ;;
    --keep-running)      KEEP_RUNNING=1; shift ;;
    -h|--help)           usage; exit 0 ;;
    *) usage >&2; die "unknown option: $1" ;;
  esac
done

case "$REGION" in
  *[!A-Za-z0-9_-]*|"") die "--region must match [A-Za-z0-9_-]+ (got '$REGION')" ;;
esac
case "$API_PORT" in
  ''|*[!0-9]*) die "--port must be numeric (got '$API_PORT')" ;;
esac
if [ "$SKIP_ROAD" = 1 ] && [ "$SKIP_ELEVATION" = 0 ]; then
  info "note: --skip-road-network implies --skip-elevation (no road vertices to sample)"
  SKIP_ELEVATION=1
fi

if [ "$DO_DOCKER" = 1 ]; then
  command -v docker >/dev/null 2>&1 || die "docker not found; pass --no-docker to target an already-running Postgres"
  docker compose version >/dev/null 2>&1 || die "'docker compose' v2 is required (or pass --no-docker)"
fi
command -v go >/dev/null 2>&1 || die "go is not on PATH"
command -v curl >/dev/null 2>&1 || die "curl is not on PATH"
command -v psql >/dev/null 2>&1 || die "psql is not on PATH (install the PostgreSQL client or add it to PATH)"

if [ "$DO_DOCKER" = 1 ]; then
  step "Starting PostGIS container (docker compose up -d postgis)"
  info "Deletion is manual by design: this script never runs 'docker compose down -v' or drops data."
  docker compose up -d postgis
  for _ in $(seq 1 60); do
    health="$(docker inspect -f '{{.State.Health.Status}}' ride-hailing-db 2>/dev/null || echo starting)"
    [ "$health" = healthy ] && break
    sleep 2
  done
  [ "$(docker inspect -f '{{.State.Health.Status}}' ride-hailing-db 2>/dev/null || echo starting)" = healthy ] \
    || die "ride-hailing-db is not healthy (docker compose logs ride-hailing-db)"
  info "ride-hailing-db: healthy"
fi

export DB_HOST DB_PORT DB_USER DB_PASSWORD DB_NAME
export PLACES_SEED_ON_START=true
export PLACES_GEOJSON_PATH

psql_db() {
  PGPASSWORD="$DB_PASSWORD" psql -v ON_ERROR_STOP=1 -h "$DB_HOST" -p "$DB_PORT" \
    -U "$DB_USER" -d "$DB_NAME" "$@"
}

# ---------------------------------------------------------------------------
# Wait for Postgres + verify the database is genuinely fresh
# ---------------------------------------------------------------------------
step "Checking database connection and freshness"
for _ in $(seq 1 30); do
  if PGPASSWORD="$DB_PASSWORD" psql -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" \
      -d "$DB_NAME" -Atqc "SELECT 1" >/dev/null 2>&1; then
    break
  fi
  sleep 2
done
PGPASSWORD="$DB_PASSWORD" psql -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" \
  -d "$DB_NAME" -Atqc "SELECT 1" >/dev/null 2>&1 \
  || die "cannot connect to PostgreSQL database '$DB_NAME' on ${DB_HOST}:${DB_PORT} as '$DB_USER'"

CORE_TABLES=$(psql_db -Atq -c "SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_name IN ('schema_migrations','users','rides','places','fare_regions','road_network_edges_pgr');")
if [ "${CORE_TABLES:-0}" != "0" ]; then
  echo "ERROR: database '$DB_NAME' is not fresh (found $CORE_TABLES app/schema table(s))." >&2
  echo "       This script intentionally never drops/deletes data." >&2
  echo "       Reset manually, then rerun:" >&2
  echo "         docker compose down -v && scripts/start-fresh-db.sh   # Docker" >&2
  echo "         # or drop/recreate database '$DB_NAME' manually, then rerun with --no-docker" >&2
  exit 1
fi
info "database '$DB_NAME' is empty/fresh"

if [ "$SEED_PLACES_REQUIRED" = 1 ] && [ ! -f "$PLACES_GEOJSON_PATH" ]; then
  die "places seed file missing at '$PLACES_GEOJSON_PATH'; set PLACES_GEOJSON_PATH or restore data/places.geojson"
fi

LOG_DIR="$REPO_ROOT/.tmp/fresh-db"
mkdir -p "$LOG_DIR"
case "$(uname -s)" in
  MINGW*|MSYS*|CYGWIN*) SERVER_BIN="$LOG_DIR/server.exe" ;;
  *)                    SERVER_BIN="$LOG_DIR/server" ;;
esac

kill_tree() {
  local pid="$1"
  [ -n "$pid" ] || return 0
  if command -v taskkill >/dev/null 2>&1 && case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) true ;; *) false ;; esac; then
    taskkill //F //T //PID "$pid" >/dev/null 2>&1 || kill "$pid" 2>/dev/null || true
  else
    kill "$pid" 2>/dev/null || true
  fi
  wait "$pid" 2>/dev/null || true
}

wait_health() {
  local pid="$1" log="$2" waited=0
  while [ "$waited" -lt "$READY_TIMEOUT" ]; do
    if curl -fsS -o /dev/null "http://127.0.0.1:$API_PORT/health/ready" 2>/dev/null; then
      return 0
    fi
    if ! kill -0 "$pid" 2>/dev/null; then
      echo "    server exited before becoming ready; last log lines ($log):" >&2
      tail -n 30 "$log" 2>/dev/null | sed 's/^/      /' >&2 || true
      return 1
    fi
    sleep 2; waited=$((waited + 2))
    [ $((waited % 20)) -eq 0 ] && info "waiting for API readiness... ${waited}s"
  done
  echo "    API did not become ready within ${READY_TIMEOUT}s; see $log" >&2
  tail -n 30 "$log" 2>/dev/null | sed 's/^/      /' >&2 || true
  return 1
}

# ---------------------------------------------------------------------------
# Apply embedded migrations + seed places by booting the API once
# ---------------------------------------------------------------------------
step "Applying migrations and seeding places (temporary API boot)"
info "building server binary: $SERVER_BIN"
go build -o "$SERVER_BIN" ./cmd/server
MIGRATE_LOG="$LOG_DIR/migrate.log"
: > "$MIGRATE_LOG"
SERVER_PORT="$API_PORT" DEBUG_LOGGING=true "$SERVER_BIN" >"$MIGRATE_LOG" 2>&1 &
MIGRATE_PID=$!
if ! wait_health "$MIGRATE_PID" "$MIGRATE_LOG"; then
  kill_tree "$MIGRATE_PID"
  die "migration/seed boot failed; see $MIGRATE_LOG"
fi
info "migrations applied; places seed complete; /health/ready is up"
kill_tree "$MIGRATE_PID"

PLACES_COUNT=$(psql_db -Atq -c "SELECT count(*) FROM places;")
if [ "${PLACES_COUNT:-0}" = "0" ]; then
  die "places table is empty after startup seed check ($PLACES_GEOJSON_PATH)"
fi
info "places: $PLACES_COUNT rows"

# ---------------------------------------------------------------------------
# Required region fare card
# ---------------------------------------------------------------------------
step "Seeding fare card for region '$REGION' ($CURRENCY / $TIMEZONE)"
go run ./cmd/faretool --region "$REGION" --timezone "$TIMEZONE" --currency "$CURRENCY"

if [ "$SEED_TEST_DATA" = 1 ]; then
  step "Seeding test data (scripts/seed.sql)"
  psql_db -q -f "$SCRIPT_DIR/seed.sql"
  info "test data seeded (password for seed users: SecurePass1)"
fi

# ---------------------------------------------------------------------------
# Road network + elevation
# ---------------------------------------------------------------------------
if [ "$SKIP_ROAD" = 0 ]; then
  step "Importing road network for region '$REGION'"
  if [ -n "$OSM_INPUT" ]; then
    bash "$SCRIPT_DIR/import-road-network.sh" --region "$REGION" "$OSM_INPUT"
  else
    bash "$SCRIPT_DIR/import-road-network.sh" --region "$REGION"
  fi
else
  info "skipping road-network import (--skip-road-network)"
fi

if [ "$SKIP_ELEVATION" = 0 ]; then
  step "Backfilling elevation for region '$REGION' (coverage gate $MIN_COVERAGE)"
  DEM_DIR="$DEM_DIR" MIN_COVERAGE="$MIN_COVERAGE" \
    bash "$SCRIPT_DIR/import-elevation.sh" --region "$REGION"
else
  info "skipping elevation backfill (--skip-elevation)"
fi

# ---------------------------------------------------------------------------
# Summary
# ---------------------------------------------------------------------------
step "Fresh DB summary"
ROAD_V=$(psql_db -Atq -c "SELECT count(*) FROM road_network_vertices_pgr WHERE region_id = '$REGION';" 2>/dev/null || echo 0)
ROAD_E=$(psql_db -Atq -c "SELECT count(*) FROM road_network_edges_pgr WHERE region_id = '$REGION';" 2>/dev/null || echo 0)
ELEV_V=$(psql_db -Atq -c "SELECT count(elevation_m) FROM road_network_vertices_pgr WHERE region_id = '$REGION';" 2>/dev/null || echo 0)
FARE_REGIONS=$(psql_db -Atq -c "SELECT count(*) FROM fare_regions WHERE region_id = '$REGION';" 2>/dev/null || echo 0)
info "database: $DB_NAME @ ${DB_HOST}:${DB_PORT}"
info "places: ${PLACES_COUNT:-0} rows"
info "fare region '$REGION': $FARE_REGIONS row(s)"
info "road network '$REGION': $ROAD_V vertices, $ROAD_E edges"
info "elevation '$REGION': $ELEV_V vertices with elevation_m"
if [ "$ROAD_V" = "0" ]; then
  echo "WARNING: no road network imported; route requests will fail closed (500) until an import runs." >&2
fi

if [ "$KEEP_RUNNING" = 1 ]; then
  step "Starting API on port $API_PORT (log $LOG_DIR/api.log)"
  API_LOG="$LOG_DIR/api.log"
  : > "$API_LOG"
  SERVER_PORT="$API_PORT" DEBUG_LOGGING=true nohup "$SERVER_BIN" >"$API_LOG" 2>&1 &
  API_PID=$!
  echo "$API_PID" > "$LOG_DIR/api.pid"
  wait_health "$API_PID" "$API_LOG" || { kill_tree "$API_PID"; die "API did not start; see $API_LOG"; }
  info "API running (PID $API_PID): http://127.0.0.1:$API_PORT (ready)"
else
  rm -f "$SERVER_BIN"
  step "Done — fresh database is ready"
  echo "Start the API from the repo root:"
  echo "  DEBUG_LOGGING=true go run ./cmd/server"
  echo "Note: the migration boot used port $API_PORT and has stopped; re-importing OSM/elevation later requires restarting the API because the graph is cached in-process."
fi
