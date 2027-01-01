#!/bin/bash
set -euo pipefail

# ------------------------------------------------------------------
# Idempotent, REGION-SCOPED import of OSM road network via
# osm2pgrouting (api_plans/STATUS.md [routing]).
#
# ONE region per run. `--region cr-sj` (the default) is the only
# importable unit: the skip gate, the wipe and the insert all carry the
# region id, so importing a second city never touches the first one's
# rows. Every row written here lands with region_id = <region>.
#
# Populates BOTH schemas, for this region only:
#   - road_edges / road_vertices                  (migration 008, full geom;
#     road_edges.id is ways.gid — the canonical geometry identity)
#   - road_network_edges_pgr / road_network_*     (migration 011, the tables
#     internal/repository/navigation_repo.go queries for routing)
# The region is self-registered in `routing_regions` (migration 013)
# before the import and its bbox is refreshed from ST_Extent afterwards.
# After copying, the geometry integrity gate fails the import (non-zero with
# sample ids) unless every pgr edge has exactly one matching
# (region_id,id,source,target) road_edges row with a valid LineString(…,4326)
# whose endpoints match its source/target vertices; existing databases must be
# re-imported with --force before the API can load stored road geometry.
#
# Input: first positional arg, or OSM_INPUT env var. Any .osm XML or
# .osm.pbf readable by osmconvert/osmium works. Defaults to
# data/san-jose.osm.pbf, falling back to data/san-jose.osm then the
# whole-country extract. The extract is NOT clipped here — the clip is
# the download's job (`scripts/download-osm.sh --bbox ...`); this script
# records the region you told it about in the registry.
#
# osm2pgrouting reads .osm XML only, so a .osm.pbf input is converted with
# osmconvert (or osmium) first — the XML is written next to the .pbf.
#
# ---- Memory -------------------------------------------------------------
# osm2pgrouting loads the whole ways graph into RAM and exposes no disk-backed
# index option, so its peak memory scales with the input XML. Unlike
# scripts/export-places.sh, --index-type=sparse_file_array CANNOT be applied
# here: osmium only accepts it for subcommands that maintain a node-location
# index (export, add-locations-to-ways), not for the ones this script uses
# (tags-filter, cat).
#
# The equivalent fix, applied by default, is to strip the extract down to the
# road network FIRST with `osmium tags-filter`. The filter keeps the tag set
# osm2pgrouting's mapconfig.xml evaluates (highway + the cycleway/tracktype/
# junction keys it only uses when no highway tag exists), so the imported
# graph is identical to an unfiltered import — only the irrelevant bulk is
# dropped. tags-filter also keeps every node referenced by a matched way, so
# the filtered PBF is still self-contained (coordinates intact) while
# osm2pgrouting's in-RAM graph — the OOM source on whole-country imports —
# is bounded. On San José this shrinks the XML ~3x; on a whole-country
# extract it is the difference between an OOM-kill and a successful import.
# Pass --no-filter to feed the full extract through instead (e.g. osmium not
# installed).
#
# SIZING RULE (warns, never fails): an extract over ~300 MB, or a region box
# country-sized, is almost always an OOM and an accidental mega-region. Split
# it first and import one chunk per region:
#   osmium fileinfo data/costa-rica-latest.osm.pbf
#   osmium extract -p regions/guanacaste.poly data/costa-rica-latest.osm.pbf \
#     -o data/guanacaste.osm.pbf
#   ./scripts/import-road-network.sh --region cr-gua --bbox "..." \
#     --level state data/guanacaste.osm.pbf
#
# Default input discovery prefers the .pbf, since filtering and conversion
# are leaner off PBF than off a multi-hundred-MB XML.
#
# Flags:
#   --region <id>        Registry region id to import into (default: cr-sj)
#   --datasource <id>    routing_datasources id whose Postgres holds this
#                        region's rows (default: "" = this database)
#   --bbox <minLon,minLat,maxLon,maxLat>
#                        Region's admin box, recorded in the registry on
#                        registration and refreshed from ST_Extent after the
#                        import (default: the San José province box)
#   --level <country|state|city>   Registry level (default: state for a new
#                        region; an existing row keeps its own)
#   --name <text>        Human-readable region name (default: the region id)
#   --parent <id>        Parent region id for the registry hierarchy
#   --default            Mark the region as the resolver's default region
#   --force              Re-run osm2pgrouting, wipe and re-copy THIS region
#   --skip-osm2pgrouting Skip osm2pgrouting, re-copy this region from `ways`
#   --no-filter          Skip the osmium nwr/highway pre-filter
# ------------------------------------------------------------------

# data/ is gitignored, so a fresh clone has no such directory. Resolve it
# leniently: --help and flag validation have to work before any import, and
# the default input discovery below already tolerates missing candidates.
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
DATA_DIR="$SCRIPT_DIR/../data"
if [ -d "$DATA_DIR" ]; then
  DATA_DIR="$(cd "$DATA_DIR" && pwd)"
fi

FORCE=false
SKIP_OSM=false
NO_FILTER=false
INPUT=""
REGION="cr-sj"
DATASOURCE=""
# The default box is the San José province clip, the same numbers
# scripts/download-osm.sh defaults to. They must stay in sync: the download
# clips the extract, the registry records the box.
REGION_BBOX="-84.50,9.00,-83.50,10.20"
REGION_LEVEL=""
REGION_NAME=""
REGION_PARENT=""
MARK_DEFAULT=false

die() {
  echo "ERROR: $*" >&2
  exit 1
}

usage() {
  cat <<'USAGE'
Usage: scripts/import-road-network.sh [flags] [path/to/input.osm.pbf|.osm]

  (default)  data/san-jose.osm.pbf, else data/san-jose.osm,
             else data/costa-rica-latest.osm.pbf. OSM_INPUT=<path> also works.

Region flags (one region per run):
  --region <id>     Registry region to import (default: cr-sj).
  --datasource <id> routing_datasources id owning this region's rows
                    (default: "" = this database).
  --bbox <minLon,minLat,maxLon,maxLat>
                    Admin box recorded in routing_regions (default: the San
                    José province box); refreshed from ST_Extent after import.
  --level <country|state|city>  Registry level for a NEW region (default: state).
  --name <text>     Region name in the registry (default: the region id).
  --parent <id>     Parent region id in the registry.
  --default         Mark the region as the resolver's default region.

Import flags:
  --force                Wipe and re-import THIS region.
  --skip-osm2pgrouting   Re-copy this region from the existing `ways` tables.
  --no-filter            Skip the osmium nwr/highway pre-filter.
  -h, --help             This text.
USAGE
}

# Registry/operator ids are validated before they are ever used in SQL: the
# per-region statements bind them as psql variables, but a per-region index
# NAME and the datasource lookup embed them, so keep the charset tight.
valid_id() {
  case "$2" in
    *[!A-Za-z0-9_-]*|"") echo "ERROR: $1 must be non-empty and match [A-Za-z0-9_-]+ (got '$2')" >&2; return 1 ;;
    *) return 0 ;;
  esac
}

while [ $# -gt 0 ]; do
  case "$1" in
    --force)              FORCE=true; shift ;;
    --skip-osm2pgrouting) SKIP_OSM=true; shift ;;
    --no-filter)          NO_FILTER=true; shift ;;
    --region)             [ $# -ge 2 ] || die "--region needs a value"; REGION="$2"; shift 2 ;;
    --datasource)         [ $# -ge 2 ] || die "--datasource needs a value"; DATASOURCE="$2"; shift 2 ;;
    --bbox)               [ $# -ge 2 ] || die "--bbox needs a value"; REGION_BBOX="$2"; shift 2 ;;
    --level)              [ $# -ge 2 ] || die "--level needs a value"; REGION_LEVEL="$2"; shift 2 ;;
    --name)               [ $# -ge 2 ] || die "--name needs a value"; REGION_NAME="$2"; shift 2 ;;
    --parent)             [ $# -ge 2 ] || die "--parent needs a value"; REGION_PARENT="$2"; shift 2 ;;
    --default)            MARK_DEFAULT=true; shift ;;
    -h|--help)            usage; exit 0 ;;
    -*)                   die "Unknown flag: $1 (run with --help for usage)" ;;
    *)
      if [ -n "$INPUT" ]; then
        die "multiple positional args given ('$INPUT' and '$1')."
      fi
      INPUT="$1"
      shift
      ;;
  esac
done

valid_id "--region" "$REGION" || exit 1
if [ -n "$DATASOURCE" ]; then
  valid_id "--datasource" "$DATASOURCE" || exit 1
fi
if [ -n "$REGION_PARENT" ]; then
  valid_id "--parent" "$REGION_PARENT" || exit 1
fi
# Mirrors the routing_regions CHECK so an operator typo fails with a readable
# message instead of a 23514 from the registry upsert.
if [ -n "$REGION_LEVEL" ] && [ "$REGION_LEVEL" != country ] \
   && [ "$REGION_LEVEL" != state ] && [ "$REGION_LEVEL" != city ]; then
  die "--level must be country, state or city (got '$REGION_LEVEL')"
fi
if ! [[ "$REGION_BBOX" =~ ^-?[0-9]+(\.[0-9]+)?,-?[0-9]+(\.[0-9]+)?,-?[0-9]+(\.[0-9]+)?,-?[0-9]+(\.[0-9]+)?$ ]]; then
  die "--bbox must be minLon,minLat,maxLon,maxLat (got '$REGION_BBOX')"
fi
IFS=, read -r BBOX_LON_MIN BBOX_LAT_MIN BBOX_LON_MAX BBOX_LAT_MAX <<< "$REGION_BBOX"

if [ -z "$INPUT" ]; then
  INPUT="${OSM_INPUT:-}"
fi

# Resolve the input, preferring the .pbf over an already-converted .osm so
# the pre-filter and the XML conversion both run off the leanest file.
if [ -z "$INPUT" ]; then
  for candidate in "$DATA_DIR/san-jose.osm.pbf" "$DATA_DIR/san-jose.osm" \
                   "$DATA_DIR/costa-rica-latest.osm.pbf"; do
    if [ -f "$candidate" ]; then
      INPUT="$candidate"
      break
    fi
  done
fi
if [ -z "$INPUT" ]; then
  die "no OSM input found. Run scripts/download-osm.sh first, or pass a path / set OSM_INPUT."
fi
if [ ! -f "$INPUT" ]; then
  die "OSM input not found at $INPUT"
fi
INPUT="$(cd "$(dirname "$INPUT")" && pwd)/$(basename "$INPUT")"

# Database connection — fall back to env or defaults. The LOCAL database always
# holds the region registry; the region's ROWS live in the local database too,
# unless --datasource names another one.
DB_HOST="${DB_HOST:-localhost}"
DB_PORT="${DB_PORT:-5432}"
DB_NAME="${DB_NAME:-ridehailing}"
DB_USER="${DB_USER:-ridehail}"
DB_PASSWORD="${DB_PASSWORD:-ridehail_pass}"

DATA_HOST="$DB_HOST"
DATA_PORT="$DB_PORT"
DATA_DB="$DB_NAME"
DATA_USER="$DB_USER"
DATA_PASSWORD="$DB_PASSWORD"

# ON_ERROR_STOP: a multi-statement heredoc must abort on the first error instead
# of ploughing on (a half-copied region is worse than a failed import).
psql_local() {
  PGPASSWORD="$DB_PASSWORD" psql -v ON_ERROR_STOP=1 -h "$DB_HOST" -p "$DB_PORT" \
    -U "$DB_USER" -d "$DB_NAME" "$@"
}
psql_data() {
  PGPASSWORD="$DATA_PASSWORD" psql -v ON_ERROR_STOP=1 -h "$DATA_HOST" -p "$DATA_PORT" \
    -U "$DATA_USER" -d "$DATA_DB" "$@"
}

# ---- Prerequisite checks -----------------------------------------------
if [ "$SKIP_OSM" = false ] && ! command -v osm2pgrouting &>/dev/null; then
  echo "ERROR: osm2pgrouting is required but not found."
  echo ""
  echo "Install it from: https://github.com/pgRouting/osm2pgrouting"
  echo ""
  echo "  Debian/Ubuntu:  apt install osm2pgrouting"
  echo "  macOS:          brew install osm2pgrouting"
  echo "  Build from source:"
  echo "    git clone https://github.com/pgRouting/osm2pgrouting.git"
  echo "    cd osm2pgrouting && cmake . && make && sudo make install"
  exit 1
fi

# ---- Region schema preflight -------------------------------------------
# Region scoping is not optional: without migration 013 there is no registry
# to write and no region_id column to scope the import to. Fail loudly rather
# than re-creating rows nobody can resolve.
REGION_SCHEMA_OK=$(psql_local -Atq <<'SQL' || echo 0
SELECT count(*) FROM (VALUES ('road_network_edges_pgr'), ('road_network_vertices_pgr'),
                             ('road_edges'), ('road_vertices')) AS t(name)
WHERE EXISTS (SELECT 1 FROM information_schema.columns c
              WHERE c.table_name = t.name AND c.column_name = 'region_id');
SQL
)
if [ "$REGION_SCHEMA_OK" != "4" ]; then
  die "the routing tables have no region_id column. Apply the migrations (013_region_schema) and retry."
fi
if [ "$(psql_local -Atq -c "SELECT to_regclass('public.routing_regions') IS NOT NULL;" || echo f)" != "t" ]; then
  die "routing_regions does not exist. Apply the migrations (013_region_schema) and retry."
fi
if [ "$(psql_local -Atq -c "SELECT to_regclass('public.road_turn_restrictions') IS NOT NULL;" || echo f)" != "t" ]; then
  die "road_turn_restrictions does not exist. Apply the migrations (054_turn_restrictions) and retry."
fi

# ---- Datasource (optional) ----------------------------------------------
# A datasource's row is provisioned by ops; the password is NEVER stored in
# routing_datasources, so it comes from ROUTING_DATASOURCE_PASSWORD or pgpass.
if [ -n "$DATASOURCE" ]; then
  DS_ROW=$(psql_local -Atq -F'|' -v datasource="$DATASOURCE" <<'SQL' || true
SELECT host, port, dbname, db_user FROM routing_datasources WHERE datasource_id = :'datasource';
SQL
)
  if [ -z "$DS_ROW" ]; then
    die "datasource '$DATASOURCE' is not provisioned in routing_datasources (add the row first)."
  fi
  IFS='|' read -r DATA_HOST DATA_PORT DATA_DB DATA_USER <<< "$DS_ROW"
  DATA_PASSWORD="${ROUTING_DATASOURCE_PASSWORD:-$DB_PASSWORD}"
  echo "==> Region '$REGION' targets datasource '$DATASOURCE' ($DATA_USER@$DATA_HOST:$DATA_PORT/$DATA_DB)."
  echo "    The registry upsert below still goes to the LOCAL database."
fi

# ---- Sizing note (warns, never fails) ------------------------------------
INPUT_BYTES=$(wc -c < "$INPUT")
if [ "$INPUT_BYTES" -gt 314572800 ]; then
  echo "==> WARNING: $(basename "$INPUT") is $((INPUT_BYTES / 1048576)) MB. osm2pgrouting holds the"
  echo "    whole ways graph in RAM. Prefer a per-region extract:"
  echo "      osmium fileinfo $INPUT"
  echo "      osmium extract -p regions/$REGION.poly $INPUT -o data/$REGION.osm.pbf"
  echo "    then re-run with --region <id> --bbox <box> <that file>."
fi
# ---- Memory: pre-filter to the road network ----------------------------
# tags-filter keeps every node referenced by a matched way, so the filtered
# PBF is self-contained (coords intact) but drastically smaller — which bounds
# osm2pgrouting's in-RAM graph. Skipped with --no-filter or if osmium is
# missing. Writes roads-filtered.osm.pbf next to the source; reused as long as
# it is newer than the source.
#
# Right-of-way stage 02: the filter also keeps `r/type=restriction` relations
# (plus their member ways/nodes via --add-referenced when the installed osmium
# supports it) so osmtool can extract turn restrictions after osm2pgrouting
# loads the ways. An old filtered PBF without the marker is re-filtered because
# it may have been produced by the pre-restriction filter.
FILTERED_PBF=""
FILTER_MARKER_SUFFIX=".turn-restrictions-v1"
filter_to_roads() {
  local src="$1" dir dst marker
  dir="$(dirname "$src")"
  dst="$dir/roads-filtered.osm.pbf"
  marker="$dst$FILTER_MARKER_SUFFIX"
  if [ "$(basename "$src")" = "roads-filtered.osm.pbf" ]; then
    FILTERED_PBF="$src"
    return 0
  fi
  if [ "$FORCE" = false ] && [ -f "$dst" ] && [ "$dst" -nt "$src" ] && [ -f "$marker" ]; then
    echo "==> Reusing existing filtered road extract: $dst"
    FILTERED_PBF="$dst"
    return 0
  fi
  echo "==> Filtering $src to road network (osmium tags-filter)..."
  local filter_args=()
  if osmium tags-filter --help 2>&1 | grep -q -- '--add-referenced'; then
    filter_args+=(--add-referenced)
  else
    echo "    NOTE: osmium tags-filter lacks --add-referenced; restriction members that"
    echo "          match nwr/highway are kept by the highway filter (verify the report)."
  fi
  osmium tags-filter "$src" -o "$dst" --overwrite \
    ${filter_args[@]+"${filter_args[@]}"} \
    'nwr/highway' 'nwr/cycleway' 'nwr/tracktype' 'nwr/junction' 'r/type=restriction'
  : > "$marker"
  FILTERED_PBF="$dst"
}

# Resolve the pair osm2pgrouting/osmtool consume: OSM_FILE (XML, the actual
# input) and OSM_PBF (the source to convert from, empty for XML).
resolve_osm_paths() {
  OSM_FILE=""
  OSM_PBF=""
  case "$INPUT" in
    *.pbf)
      OSM_PBF="$INPUT"
      base="${INPUT%.pbf}"
      case "$base" in
        *.osm) OSM_FILE="$base" ;;
        *)     OSM_FILE="$base.osm" ;;
      esac
      ;;
    *.osm) OSM_FILE="$INPUT" ;;
    *)
      echo "ERROR: unsupported input extension: $INPUT (expected .osm or .osm.pbf)" >&2
      exit 1
      ;;
  esac
}

# osm2pgrouting only reads .osm XML; convert the .pbf if the XML is missing.
ensure_osm_xml() {
  # Reuse the XML only when it is at least as new as its source PBF: a stale
  # converted XML (e.g. roads-filtered.osm left from a pre-restriction import)
  # would otherwise silently feed old data/relations to osm2pgrouting/osmtool
  # even after the PBF was re-filtered with r/type=restriction.
  if [ -f "$OSM_FILE" ] && { [ -z "$OSM_PBF" ] || [ "$OSM_FILE" -nt "$OSM_PBF" ]; }; then
    return 0
  fi
  if command -v osmconvert &>/dev/null; then
    echo "==> Converting $OSM_PBF -> $OSM_FILE (osmconvert)..."
    osmconvert "$OSM_PBF" -o="$OSM_FILE"
  elif command -v osmium &>/dev/null; then
    echo "==> Converting $OSM_PBF -> $OSM_FILE (osmium)..."
    osmium cat "$OSM_PBF" -o "$OSM_FILE"
  else
    echo "ERROR: need osmconvert or osmium to convert $OSM_PBF to OSM XML."
    exit 1
  fi
}

# ---- Detection: is THIS region already populated? -----------------------
# Gate on the routing tables the API actually queries (migration 011) and on
# the region, so importing cr-lc never trips on cr-sj's data. Decided before
# the pre-filter so an already-imported region isn't re-filtered.
# NOTE (api_plans/STATUS.md [routing]): since the pgrouting image swap, migration 011 does NOT
# seed NYC on fresh DBs (the seed is guarded behind extension-absent) and 012
# purges it on reused volumes — this gate no longer trips on the demo seed, so
# a plain `make import-osm` runs the real import on an empty 02+ database.
FULL_RUN=false
if [ "$FORCE" = true ]; then
  FULL_RUN=true
elif [ "$SKIP_OSM" = false ]; then
  EDGE_COUNT=$(psql_data -Atq -v region="$REGION" <<'SQL' 2>/dev/null || echo 0
SELECT count(*) FROM road_network_edges_pgr WHERE region_id = :'region';
SQL
)
  EDGE_COUNT=$(echo "$EDGE_COUNT" | tr -dc '0-9')
  EDGE_COUNT=${EDGE_COUNT:-0}
  if [ "$EDGE_COUNT" -gt 0 ]; then
    echo "==> region '$REGION' already has $EDGE_COUNT road_network_edges_pgr rows — skipping import."
    echo "    Use --force to re-run or --skip-osm2pgrouting to re-copy only."
    exit 0
  fi
  FULL_RUN=true
fi

# ---- Registry: self-register the region before the data lands -----------
# The operator's --bbox is authoritative for the pre-import row (it is what the
# download clipped to); the post-import refresh replaces it with the real
# extent of the imported network. Omitted --level/--name/--parent keep whatever
# the row already has, so re-importing a seeded region (cr-sj: state, San José,
# parent cr) never degrades it to the bare id. --default is sticky: the
# resolver only needs at most one TRUE row, and ops can flip it with
#   UPDATE routing_regions SET default_region = FALSE WHERE region_id = '...';
register_region() {
  echo "==> Registering region '$REGION' (bbox $REGION_BBOX${DATASOURCE:+, datasource $DATASOURCE})..."
  psql_local -q -v region="$REGION" -v level="$REGION_LEVEL" -v name="$REGION_NAME" \
    -v parent="$REGION_PARENT" -v is_default="$MARK_DEFAULT" -v datasource="$DATASOURCE" \
    -v lon_min="$BBOX_LON_MIN" -v lat_min="$BBOX_LAT_MIN" \
    -v lon_max="$BBOX_LON_MAX" -v lat_max="$BBOX_LAT_MAX" <<'SQL'
INSERT INTO routing_regions (
  region_id, level, name, parent_region,
  bbox_lon_min, bbox_lat_min, bbox_lon_max, bbox_lat_max,
  default_region, datasource
)
VALUES (
  :'region',
  COALESCE(NULLIF(:'level', ''), 'state'),
  COALESCE(NULLIF(:'name', ''), :'region'),
  NULLIF(:'parent', ''),
  :'lon_min'::double precision, :'lat_min'::double precision,
  :'lon_max'::double precision, :'lat_max'::double precision,
  :'is_default'::boolean,
  NULLIF(:'datasource', '')
)
ON CONFLICT (region_id) DO UPDATE SET
  level          = COALESCE(NULLIF(:'level', ''), routing_regions.level),
  name           = COALESCE(NULLIF(:'name', ''), routing_regions.name),
  parent_region  = COALESCE(NULLIF(:'parent', ''), routing_regions.parent_region),
  bbox_lon_min   = EXCLUDED.bbox_lon_min,
  bbox_lat_min   = EXCLUDED.bbox_lat_min,
  bbox_lon_max   = EXCLUDED.bbox_lon_max,
  bbox_lat_max   = EXCLUDED.bbox_lat_max,
  default_region = routing_regions.default_region OR EXCLUDED.default_region,
  datasource     = COALESCE(EXCLUDED.datasource, routing_regions.datasource);
SQL
}

# ---- Region-scoped wipe -------------------------------------------------
# The old global TRUNCATE ... RESTART IDENTITY CASCADE is gone: a second region
# must not erase the first. Delete order matters on the 008 tables, whose FKs
# are (region_id, source)/(region_id, target) -> road_vertices:
# road_edges rows MUST go before road_vertices rows of the same region.
wipe_region_pgr() {
  echo "==> Deleting existing pgr rows for region '$REGION'..."
  psql_data -q -v region="$REGION" <<'SQL'
DELETE FROM road_turn_restrictions   WHERE region_id = :'region';
DELETE FROM road_network_edges_pgr    WHERE region_id = :'region';
DELETE FROM road_network_vertices_pgr WHERE region_id = :'region';
SQL
}

wipe_region_008() {
  echo "==> Deleting existing 008 rows for region '$REGION' (edges before vertices)..."
  psql_data -q -v region="$REGION" <<'SQL'
DELETE FROM road_edges    WHERE region_id = :'region';
DELETE FROM road_vertices WHERE region_id = :'region';
SQL
}

# ---- Per-region indexes -------------------------------------------------
# The region schema shipped ONE partial GIST scoped to cr-sj
# (rn_vertices_gist_region ... WHERE region_id = 'cr-sj'), so a second region
# would have had no spatial index at all and the region-scoped KNN snap would
# degrade to a sequential scan. Every region the importer registers gets the
# same partial GIST.
# The composite btrees are NOT regionalized: the region schema created
# rn_edges_src_region / rn_edges_tgt_region on (region_id, source) and
# (region_id, target) as full-table indexes, and the PKs are already
# (region_id, id) — they serve every region, so emitting per-region copies
# would only bloat the write path. Index names are built from the sanitized
# region id (letters/digits/underscore, truncated to 32 chars) — the same
# charset ValidRegionID enforces on the Go side.
create_region_indexes() {
  local suffix
  suffix=$(printf '%s' "$REGION" | tr '[:upper:]' '[:lower:]' | tr -c 'a-z0-9_' '_' | cut -c1-32)
  psql_data -q -v region="$REGION" -v idx="$suffix" <<'SQL'
CREATE INDEX IF NOT EXISTS rn_vertices_gist_:idx
  ON road_network_vertices_pgr USING gist (the_geom)
  WHERE region_id = :'region';
SQL
}

# ---- Registry bbox refresh ---------------------------------------------
# Replaces the operator's --bbox with the true extent of THIS region's
# vertices. The extent is read on the data connection (the rows may live in
# another datasource) and written to the local registry.
refresh_region_bbox() {
  local extent minx miny maxx maxy
  extent=$(psql_data -Atq -F',' -v region="$REGION" <<'SQL' || true
SELECT COALESCE(ST_XMin(box)::text, ''), COALESCE(ST_YMin(box)::text, ''),
       COALESCE(ST_XMax(box)::text, ''), COALESCE(ST_YMax(box)::text, '')
FROM (SELECT ST_Extent(the_geom) AS box
      FROM road_network_vertices_pgr WHERE region_id = :'region') AS e;
SQL
)
  IFS=, read -r minx miny maxx maxy <<< "$extent"
  if [ -z "${minx:-}" ]; then
    echo "==> WARNING: region '$REGION' has no vertices; keeping the declared bbox $REGION_BBOX."
    return 0
  fi
  psql_local -q -v region="$REGION" -v lon_min="$minx" -v lat_min="$miny" \
    -v lon_max="$maxx" -v lat_max="$maxy" <<'SQL'
UPDATE routing_regions SET
  bbox_lon_min = :'lon_min'::double precision,
  bbox_lat_min = :'lat_min'::double precision,
  bbox_lon_max = :'lon_max'::double precision,
  bbox_lat_max = :'lat_max'::double precision
WHERE region_id = :'region';
SQL
  echo "==> Region '$REGION' bbox refreshed from ST_Extent: $minx,$miny,$maxx,$maxy"
}

# Decide on osm2pgrouting for the current run.
if [ "$FULL_RUN" = true ]; then
  if [ "$NO_FILTER" = false ] && command -v osmium &>/dev/null; then
    filter_to_roads "$INPUT"
    INPUT="$FILTERED_PBF"
  fi

  # Resolve the pair osm2pgrouting consumes: OSM_FILE (XML, the actual input)
  # and OSM_PBF (the source to convert from, empty for XML).
  resolve_osm_paths
  echo "==> Input: $OSM_FILE (source: ${OSM_PBF:-XML as-is})"
fi

# Extract OSM type=restriction relations into road_turn_restrictions. Must run
# while the raw osm2pgrouting `ways` / `ways_vertices_pgr` tables still exist
# (osm2pgrouting imports ways/nodes only, never relations). Requires the OSM
# XML extract even on --skip-osm2pgrouting; the filtered PBF is not a relation
# source once the raw tables are dropped.
extract_turn_restrictions() {
  if [ -z "${OSM_FILE:-}" ]; then
    die "turn restriction extraction requires the OSM XML source extract. Pass the input path (or run without --skip-osm2pgrouting); osm2pgrouting drops relations, so the extract is the only relation source."
  fi
  if [ ! -f "$OSM_FILE" ]; then
    if [ -n "${OSM_PBF:-}" ] && [ -f "$OSM_PBF" ]; then
      ensure_osm_xml
    else
      die "OSM XML source extract not found at '$OSM_FILE'. Turn restriction extraction requires the source extract because osm2pgrouting drops relations; restore the extract and re-run."
    fi
  fi
  echo "==> Extracting OSM turn restrictions from $OSM_FILE (region '$REGION')..."
  (
    cd "$SCRIPT_DIR/.." &&
      DB_HOST="$DATA_HOST" DB_PORT="$DATA_PORT" DB_NAME="$DATA_DB" \
      DB_USER="$DATA_USER" DB_PASSWORD="$DATA_PASSWORD" \
      DB_SSLMODE="${DB_SSLMODE:-disable}" \
      go run ./cmd/osmtool --input "$OSM_FILE" --region "$REGION"
  ) || die "turn restriction extraction failed for region '$REGION' (source extract: $OSM_FILE)"
}

run_osm2pgrouting() {
  ensure_osm_xml

  echo "==> Dropping existing osm2pgrouting output tables..."
  psql_data -q <<'SQL'
    DROP TABLE IF EXISTS ways CASCADE;
    DROP TABLE IF EXISTS ways_vertices_pgr CASCADE;
    DROP TABLE IF EXISTS configuration   CASCADE;
    DROP TABLE IF EXISTS osm_node CASCADE;
    DROP TABLE IF EXISTS osm_way CASCADE;
    DROP TABLE IF EXISTS osm_way_nodes CASCADE;
    DROP TABLE IF EXISTS osm_way_tags CASCADE;
SQL

  # osm2pgrouting prints nothing between "parsing data" and completion, which
  # can be 30+ minutes on a country-wide XML. Poll the DB every PROGRESS_INTERVAL
  # seconds and report table row/sizes so it's possible to tell "working" from
  # "stuck" (growing sizes = inserts flowing; flat sizes = still parsing XML).
  PROGRESS_INTERVAL="${PROGRESS_INTERVAL:-30}"
  # osm2pgrouting's compiled default config path is the Unix install prefix
  # (/usr/share/osm2pgrouting/mapconfig.xml), which does not exist on Windows
  # builds where mapconfig.xml sits beside the binary. Honour an explicit
  # override, else use the Unix default if present, else find it next to the
  # executable (or alongside mapconfig_for_cars.xml).
  if [ -z "${OSM2PGROUTING_CONF:-}" ]; then
    if [ -f /usr/share/osm2pgrouting/mapconfig.xml ]; then
      OSM2PGROUTING_CONF=/usr/share/osm2pgrouting/mapconfig.xml
    else
      OSM2PG_BIN="$(command -v osm2pgrouting || true)"
      if [ -n "$OSM2PG_BIN" ]; then
        OSM2PG_DIR="$(cd "$(dirname "$OSM2PG_BIN")" && pwd)"
        for candidate in "$OSM2PG_DIR/mapconfig.xml" "$OSM2PG_DIR/mapconfig_for_cars.xml"; do
          if [ -f "$candidate" ]; then
            OSM2PGROUTING_CONF="$candidate"
            break
          fi
        done
      fi
    fi
  fi
  OSM2PG_CONF_ARGS=()
  if [ -n "${OSM2PGROUTING_CONF:-}" ]; then
    if [ ! -f "$OSM2PGROUTING_CONF" ]; then
      echo "ERROR: OSM2PGROUTING_CONF not found: $OSM2PGROUTING_CONF" >&2
      exit 1
    fi
    OSM2PG_CONF_ARGS=(-c "$OSM2PGROUTING_CONF")
  fi
  osm2pgrouting \
    -f "$OSM_FILE" \
    ${OSM2PG_CONF_ARGS[@]+"${OSM2PG_CONF_ARGS[@]}"} \
    -h "$DATA_HOST" \
    -p "$DATA_PORT" \
    -d "$DATA_DB" \
    -U "$DATA_USER" \
    -W "$DATA_PASSWORD" \
    --clean &
  OSM_PID=$!
  STARTED=$SECONDS
  (
    while kill -0 "$OSM_PID" 2>/dev/null; do
      sleep "$PROGRESS_INTERVAL"
      rows=$(psql_data -Atq 2>&1 <<'SQL' | tail -n 1
        SELECT COALESCE(string_agg(
                 relname || '=' || n_live_tup::text || ' rows / '
                 || pg_size_pretty(pg_total_relation_size(relid)), ', '),
               '(no tables yet — still parsing XML)')
        FROM pg_stat_user_tables
        WHERE relname IN ('osm_node', 'osm_way', 'osm_way_nodes', 'ways', 'ways_vertices_pgr');
SQL
)
      echo "    [progress $((SECONDS - STARTED))s] $rows"
    done
  ) &
  MON_PID=$!

  set +e
  wait "$OSM_PID"
  STATUS=$?
  set -e
  kill "$MON_PID" 2>/dev/null || true
  wait "$MON_PID" 2>/dev/null || true

  if [ "$STATUS" -ne 0 ]; then
    echo "ERROR: osm2pgrouting failed (exit $STATUS). Common causes on large files:"
    echo "  - out of memory (osm2pgrouting holds the ways graph in RAM;"
    echo "    run without --no-filter so the input is pre-filtered to roads)"
    echo "  - disk full (the source XML is multi-GB)"
    exit "$STATUS"
  fi
}

copy_data() {
  # Order matters on the 008 tables: the region schema made road_edges FK
  # (region_id, source|target) -> road_vertices(region_id, id) and those FKs are
  # IMMEDIATE (not DEFERRABLE), so every edge row must already find its two
  # endpoints. Vertices first, edges second — the reverse order (what this
  # script did before region scoping) dies on the first edge with 23503.
  echo "==> Copying data into road_vertices / road_edges (migration 008) for region '$REGION'..."
  psql_data -q -v region="$REGION" <<'SQL'
    INSERT INTO road_vertices (region_id, id, geom, cnt)
    SELECT :'region', wvp.id, wvp.the_geom, wvp.cnt
    FROM ways_vertices_pgr wvp
    ON CONFLICT (region_id, id) DO NOTHING;
SQL
  psql_data -q -v region="$REGION" <<'SQL'
    INSERT INTO road_edges (
      region_id, id, source, target, geom, length_m, cost, reverse_cost,
      name, highway_type, max_speed_kmh, x1, y1, x2, y2
    )
    SELECT
      :'region',
      -- Canonical identity is ways.gid: the same key road_network_edges_pgr.id
      -- preserves, so (region_id, id, source, target) matches across the 008
      -- geometry table and the 011 routing table with no heuristic join.
      w.gid,
      w.source,
      w.target,
      w.the_geom,
      COALESCE(NULLIF(w.length_m, 0), w.length, 0),
      w.cost,
      w.reverse_cost,
      w.name,
      c.tag_value,
      COALESCE(w.maxspeed_forward, c.maxspeed, 0),
      w.x1, w.y1, w.x2, w.y2
    FROM ways w
    LEFT JOIN configuration c ON w.tag_id = c.tag_id
    WHERE w.source IS NOT NULL AND w.target IS NOT NULL
      AND w.source <> w.target
    ON CONFLICT (region_id, id) DO NOTHING;
SQL
  # Explicit-id copies do not advance the BIGSERIAL sequences. Sync both
  # sequences to the current max id so a future default insert into a fresh
  # region cannot collide with an imported row.
  psql_data -Atq >/dev/null <<'SQL'
    SELECT setval(
      pg_get_serial_sequence('road_vertices', 'id'),
      COALESCE((SELECT MAX(id) FROM road_vertices), 1),
      EXISTS (SELECT 1 FROM road_vertices)
    );
    SELECT setval(
      pg_get_serial_sequence('road_edges', 'id'),
      COALESCE((SELECT MAX(id) FROM road_edges), 1),
      EXISTS (SELECT 1 FROM road_edges)
    );
SQL

  echo "==> Copying data into road_network_vertices_pgr / road_network_edges_pgr (migration 011)..."

  # Right-of-way direction source. osm2pgrouting 2.3.8 `ways` has one_way int
  # (1 = YES forward-only, 2 = NO, 3 = REVERSIBLE, -1 = REVERSED reverse-only,
  # 0 = UNKNOWN) plus cost/reverse_cost (±length). Prefer one_way, then the
  # oneway TEXT column, else derive from cost/reverse_cost (< 0 closes that
  # direction). Normalized to road_network_edges_pgr.oneway ∈ {-1, 0, 1}.
  WAYS_COLS=$(psql_data -Atq -c "SELECT COALESCE(string_agg(column_name, ','), '') FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'ways'")
  has_ways_col() {
    case ",$WAYS_COLS," in
      *",$1,"*) return 0 ;;
      *) return 1 ;;
    esac
  }
  if has_ways_col one_way; then
    ONEWAY_EXPR="CASE WHEN w.one_way = 1 THEN 1 WHEN w.one_way = -1 THEN -1 ELSE 0 END"
  elif has_ways_col oneway; then
    ONEWAY_EXPR="CASE WHEN lower(COALESCE(w.oneway, '')) IN ('yes', 'true', '1') THEN 1 WHEN lower(COALESCE(w.oneway, '')) IN ('reversed', '-1') THEN -1 ELSE 0 END"
  elif has_ways_col cost && has_ways_col reverse_cost; then
    ONEWAY_EXPR="CASE WHEN w.cost < 0 AND (w.reverse_cost IS NULL OR w.reverse_cost >= 0) THEN -1 WHEN w.reverse_cost < 0 AND (w.cost IS NULL OR w.cost >= 0) THEN 1 ELSE 0 END"
  else
    die "ways table has no one_way/oneway/cost+reverse_cost columns; cannot derive edge direction for region '$REGION'"
  fi

  # Region-scoped replacement for the old global TRUNCATE: only this region's
  # rows go, so a co-resident region survives the import.
  wipe_region_pgr
  psql_data -q -v region="$REGION" -v oneway_expr="$ONEWAY_EXPR" <<'SQL'
    INSERT INTO road_network_vertices_pgr (region_id, id, the_geom, lat, lng)
    SELECT :'region', id, the_geom, ST_Y(the_geom), ST_X(the_geom)
    FROM ways_vertices_pgr
    ON CONFLICT (region_id, id) DO NOTHING;

    -- Edge cost is the road length in meters (ways.length_m), so the
    -- accumulated routing cost == route distance in meters. cost stays pure
    -- metres: directionality and road-class preference are separate additive
    -- columns computed by the native engine, never folded into cost.
    --
    -- road_class buckets (mirrored in routing.RoadClass* constants and
    -- api_plans/STATUS.md; 0 = default/unknown identity):
    --   1 motorway/trunk (+links)      2 primary (+link)
    --   3 secondary (+link)            4 tertiary (+link)
    --   5 unclassified/residential/road 6 service/living_street
    --   7 track/path/footway/cycleway/pedestrian/steps/bridleway/other
    INSERT INTO road_network_edges_pgr (
      region_id, id, source, target, cost,
      oneway, highway_type, road_class, osm_way_id, max_speed_kmh
    )
    SELECT
      :'region',
      w.gid,
      w.source,
      w.target,
      w.length_m,
      :oneway_expr,
      c.tag_value,
      CASE lower(btrim(COALESCE(c.tag_value, '')))
        WHEN 'motorway'      THEN 1
        WHEN 'motorway_link' THEN 1
        WHEN 'trunk'         THEN 1
        WHEN 'trunk_link'    THEN 1
        WHEN 'primary'       THEN 2
        WHEN 'primary_link'  THEN 2
        WHEN 'secondary'     THEN 3
        WHEN 'secondary_link' THEN 3
        WHEN 'tertiary'      THEN 4
        WHEN 'tertiary_link' THEN 4
        WHEN 'unclassified'  THEN 5
        WHEN 'residential'   THEN 5
        WHEN 'road'          THEN 5
        WHEN 'service'       THEN 6
        WHEN 'living_street' THEN 6
        WHEN 'track'         THEN 7
        WHEN 'path'          THEN 7
        WHEN 'footway'       THEN 7
        WHEN 'cycleway'      THEN 7
        WHEN 'pedestrian'    THEN 7
        WHEN 'steps'         THEN 7
        WHEN 'bridleway'     THEN 7
        WHEN 'construction'  THEN 7
        ELSE 0
      END,
      w.osm_id,
      CASE
        WHEN w.maxspeed_forward > 0 THEN w.maxspeed_forward::integer
        WHEN c.maxspeed > 0 THEN c.maxspeed::integer
        ELSE NULL
      END
    FROM ways w
    LEFT JOIN configuration c ON w.tag_id = c.tag_id
    WHERE w.source IS NOT NULL
      AND w.target IS NOT NULL
      AND w.source <> w.target
      AND w.length_m IS NOT NULL
      AND w.length_m > 0
    ON CONFLICT (region_id, id) DO NOTHING;
SQL

  # Right-of-way integrity report + gate. Every imported edge must have a
  # valid oneway ∈ {-1,0,1} and a non-NULL road_class (the NOT NULL DEFAULT 0
  # schema makes NULL impossible; the gate proves it and catches unapplied
  # migration 053). Counts are reported by oneway/road_class for operators.
  if ! RO_REPORT=$(psql_data -Atq -v region="$REGION" <<'SQL'
    SELECT
      count(*) FILTER (WHERE oneway = -1)
      || '|' || count(*) FILTER (WHERE oneway = 0)
      || '|' || count(*) FILTER (WHERE oneway = 1)
      || '|' || count(*) FILTER (WHERE oneway IS NULL OR oneway NOT IN (-1, 0, 1))
      || '|' || count(*) FILTER (WHERE road_class IS NULL)
      || '|' || count(*) FILTER (WHERE road_class = 0)
      || '|' || count(*) FILTER (WHERE road_class = 1)
      || '|' || count(*) FILTER (WHERE road_class = 2)
      || '|' || count(*) FILTER (WHERE road_class = 3)
      || '|' || count(*) FILTER (WHERE road_class = 4)
      || '|' || count(*) FILTER (WHERE road_class = 5)
      || '|' || count(*) FILTER (WHERE road_class = 6)
      || '|' || count(*) FILTER (WHERE road_class = 7)
      || '|' || count(*) FILTER (WHERE highway_type IS NULL OR btrim(highway_type) = '')
    FROM road_network_edges_pgr
    WHERE region_id = :'region';
SQL
  ); then
    die "right-of-way integrity report failed for region '$REGION' (are migration 053 columns present?)"
  fi
  IFS='|' read -r OW_NEG OW_ZERO OW_POS OW_BAD CLASS_NULL C0 C1 C2 C3 C4 C5 C6 C7 HW_UNKNOWN <<< "$RO_REPORT"
  if [ "${OW_BAD:-0}" -gt 0 ] || [ "${CLASS_NULL:-0}" -gt 0 ]; then
    die "right-of-way integrity gate FAILED for region '$REGION': oneway outside {-1,0,1}=${OW_BAD:-?}, NULL road_class=${CLASS_NULL:-?}. Fix the source/import (FEATURE_ROUTING_RIGHT_OF_WAY_ENABLED defaults on; set it false only to use the legacy undirected path)."
  fi
  echo "==> Right-of-way report for region '$REGION': oneway[-1=$OW_NEG,0=$OW_ZERO,1=$OW_POS] road_class[0=$C0,1=$C1,2=$C2,3=$C3,4=$C4,5=$C5,6=$C6,7=$C7] highway_type_null_or_empty=$HW_UNKNOWN"

  # Relations are not imported by osm2pgrouting: extract turn restrictions
  # while the raw `ways`/`ways_vertices_pgr` tables still exist, after the
  # region's edges/vertices are in place (FKs point at the pgr tables).
  extract_turn_restrictions

  # Integrity report: self-loop ways are dropped (they become isolated vertices
  # in the native graph and are not valid routing edges) and vertices with no
  # usable incident edge are reported so operators can see import junk. Runtime
  # routing also filters these as defense for existing databases.
  SELF_LOOPS_SKIPPED=$(psql_data -Atq <<'SQL' 2>/dev/null || echo 0
    SELECT count(*) FROM ways
    WHERE source IS NOT NULL
      AND target IS NOT NULL
      AND source = target
      AND length_m IS NOT NULL
      AND length_m > 0;
SQL
)
  SELF_LOOPS_SKIPPED=$(echo "$SELF_LOOPS_SKIPPED" | tr -dc '0-9')
  SELF_LOOPS_SKIPPED=${SELF_LOOPS_SKIPPED:-0}
  # Build the incident vertex-id set once from both edge endpoints. The old
  # correlated `(e.source = v.id OR e.target = v.id)` form prevents a single
  # index probe and loops over every edge per vertex, taking minutes on large
  # imports (it looked like the script had hung after "Deleting existing pgr rows").
  ORPHAN_VERTICES=$(psql_data -Atq -v region="$REGION" <<'SQL' 2>/dev/null || echo 0
    WITH incident AS (
      SELECT e.source AS id
      FROM road_network_edges_pgr e
      WHERE e.region_id = :'region'
        AND e.source <> e.target
        AND e.cost > 0
      UNION
      SELECT e.target AS id
      FROM road_network_edges_pgr e
      WHERE e.region_id = :'region'
        AND e.source <> e.target
        AND e.cost > 0
    )
    SELECT count(*)
    FROM road_network_vertices_pgr v
    WHERE v.region_id = :'region'
      AND NOT EXISTS (SELECT 1 FROM incident i WHERE i.id = v.id);
SQL
)
  ORPHAN_VERTICES=$(echo "$ORPHAN_VERTICES" | tr -dc '0-9')
  ORPHAN_VERTICES=${ORPHAN_VERTICES:-0}
  if [ "$SELF_LOOPS_SKIPPED" -gt 0 ]; then
    echo "==> WARNING: skipped $SELF_LOOPS_SKIPPED self-loop road ways while importing region '$REGION'."
  fi
  if [ "$ORPHAN_VERTICES" -gt 0 ]; then
    echo "==> WARNING: region '$REGION' has $ORPHAN_VERTICES orphan vertices with no usable incident edge;"
    echo "    routing ignores them at snap/route time. Check the source extract if this is unexpected."
  fi

  # ---- Geometry integrity gate -------------------------------------------
  # Fail the import (non-zero, with sample ids) unless every region pgr edge
  # has a matching road_edges row on the canonical (region_id,id,source,target)
  # identity AND a non-empty LineString(…,4326) with >=2 distinct points,
  # finite in-range coordinates, and endpoints matching its source/target
  # vertices (either orientation — the Go loader normalizes orientation).
  # Runs for every copy path, including --skip-osm2pgrouting.
  echo "==> Verifying road geometry integrity for region '$REGION' (pgr edges <-> road_edges.geom)..."
  INTEGRITY=$(psql_data -Atq -v region="$REGION" <<'SQL'
WITH mismatched AS (
  SELECT e.id
  FROM road_network_edges_pgr e
  LEFT JOIN road_edges r
    ON r.region_id = e.region_id
   AND r.id = e.id
   AND r.source = e.source
   AND r.target = e.target
  WHERE e.region_id = :'region'
    AND r.id IS NULL
),
invalid AS (
  SELECT e.id
  FROM road_network_edges_pgr e
  JOIN road_edges r
    ON r.region_id = e.region_id
   AND r.id = e.id
   AND r.source = e.source
   AND r.target = e.target
  LEFT JOIN road_network_vertices_pgr vs
    ON vs.region_id = e.region_id AND vs.id = e.source
  LEFT JOIN road_network_vertices_pgr vt
    ON vt.region_id = e.region_id AND vt.id = e.target
  WHERE e.region_id = :'region'
    AND (
      r.geom IS NULL
      OR ST_IsEmpty(r.geom)
      OR GeometryType(r.geom) <> 'LINESTRING'
      OR ST_SRID(r.geom) <> 4326
      OR ST_NPoints(r.geom) < 2
      OR ST_NPoints(ST_RemoveRepeatedPoints(r.geom)) < 2
      OR vs.the_geom IS NULL
      OR vt.the_geom IS NULL
      OR NOT (
        (ST_DWithin(ST_StartPoint(r.geom), vs.the_geom, 1e-6)
         AND ST_DWithin(ST_EndPoint(r.geom), vt.the_geom, 1e-6))
        OR
        (ST_DWithin(ST_StartPoint(r.geom), vt.the_geom, 1e-6)
         AND ST_DWithin(ST_EndPoint(r.geom), vs.the_geom, 1e-6))
      )
      OR EXISTS (
        SELECT 1
        FROM ST_DumpPoints(r.geom) dp
        WHERE NOT (
          ST_X(dp.geom) >= -180 AND ST_X(dp.geom) <= 180
          AND ST_Y(dp.geom) >= -90 AND ST_Y(dp.geom) <= 90
        )
      )
    )
)
SELECT (SELECT count(*) FROM mismatched)::text
  || '|' || COALESCE((
    SELECT string_agg(id::text, ',' ORDER BY id)
    FROM (SELECT id FROM mismatched ORDER BY id LIMIT 10) s
  ), '')
  || '|' || (SELECT count(*) FROM invalid)::text
  || '|' || COALESCE((
    SELECT string_agg(id::text, ',' ORDER BY id)
    FROM (SELECT id FROM invalid ORDER BY id LIMIT 10) s
  ), '');
SQL
) || die "geometry integrity gate query failed for region '$REGION'"

  IFS='|' read -r MISMATCH_COUNT MISMATCH_SAMPLES INVALID_COUNT INVALID_SAMPLES <<< "$INTEGRITY"
  MISMATCH_COUNT=$(echo "${MISMATCH_COUNT:-x}" | tr -dc '0-9')
  INVALID_COUNT=$(echo "${INVALID_COUNT:-x}" | tr -dc '0-9')
  if [ -z "$MISMATCH_COUNT" ] || [ -z "$INVALID_COUNT" ]; then
    die "geometry integrity gate returned an unreadable result for region '$REGION' ('$INTEGRITY')."
  fi
  if [ "$MISMATCH_COUNT" -ne 0 ] || [ "$INVALID_COUNT" -ne 0 ]; then
    echo "ERROR: road-network geometry integrity gate FAILED for region '$REGION':" >&2
    echo "  pgr edges missing a matching road_edges (region_id,id,source,target) row: $MISMATCH_COUNT (sample ids: ${MISMATCH_SAMPLES:-none})" >&2
    echo "  pgr edges with missing/NULL/non-LineString/invalid/zero-length/non-4326/mismatched-endpoint geometry: $INVALID_COUNT (sample ids: ${INVALID_SAMPLES:-none})" >&2
    echo "  road_edges.id must equal ways.gid (the pgr edge id). Re-run with --force to rebuild this region." >&2
    exit 1
  fi
  echo "==> Geometry integrity gate passed for region '$REGION': 0 identity mismatches, 0 invalid geometries."
}

drop_raw_tables() {
  psql_data -q <<'SQL'
    DROP TABLE IF EXISTS ways CASCADE;
    DROP TABLE IF EXISTS ways_vertices_pgr CASCADE;
    DROP TABLE IF EXISTS configuration   CASCADE;
SQL
}

# ---- Decision logic ----------------------------------------------------

# Register BEFORE any wipe or import so a crashed import still leaves a
# discoverable (empty) row in routing_regions: with the row present the API
# resolves the region, sees zero coverage and returns honest straight-line
# estimates instead of silently falling back to legacy no-region routing.
register_region

if [ "$FORCE" = true ]; then
  # --force re-imports THIS region only; other regions are untouched.
  wipe_region_008
  run_osm2pgrouting
  copy_data
  drop_raw_tables

elif [ "$SKIP_OSM" = true ]; then
  echo "==> --skip-osm2pgrouting: checking for existing ways tables..."
  WAYS_EXISTS=$(psql_data -Atq <<'SQL'
    SELECT EXISTS (SELECT FROM information_schema.tables WHERE table_name = 'ways');
SQL
)
  if [ "$WAYS_EXISTS" != "t" ]; then
    die "ways tables don't exist. Run without --skip-osm2pgrouting first."
  fi
  # Turn-restriction extraction still needs the OSM XML source extract (the
  # only relation source); resolve it before any destructive copy.
  resolve_osm_paths
  if [ ! -f "$OSM_FILE" ] && [ -z "${OSM_PBF:-}" ]; then
    die "OSM XML source extract not found at '$OSM_FILE'. --skip-osm2pgrouting still needs the extract for turn restrictions; pass the extract path."
  fi
  copy_data
  drop_raw_tables

else
  run_osm2pgrouting
  copy_data
  drop_raw_tables
fi

# The per-region GIST index, the true bbox and the row counts are settled
# only once the rows are in.
create_region_indexes
refresh_region_bbox

REGION_ROWS=$(psql_data -Atq -v region="$REGION" <<'SQL' || true
SELECT (SELECT count(*) FROM road_network_vertices_pgr WHERE region_id = :'region')::text
       || ' vertices, '
       || (SELECT count(*) FROM road_network_edges_pgr WHERE region_id = :'region')::text
       || ' edges, '
       || (SELECT count(*) FROM road_turn_restrictions WHERE region_id = :'region')::text
       || ' turn restrictions';
SQL
)
echo "==> Done. Road network imported for region '$REGION'${DATASOURCE:+ (datasource $DATASOURCE)}."
echo "    In region: ${REGION_ROWS:-unknown}."
echo "    NOTE: the API caches road graphs in process, so restart it to route on"
echo "    the freshly imported region."
