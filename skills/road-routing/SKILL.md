---
name: road-routing
description: Use when working on API routing or the road network — the /api/v1/navigation/route endpoint, polyline generation, road_network_*_pgr tables, make import-osm / import-osm-force, osm2pgrouting / OSM imports, internal/routing A* engine, navigation_repo graph cache, or routing tests. Covers how to inspect, re-import, and verify routing data and behavior in this dev harness.
---

# Road Network & Routing (API side)

## Where routing lives

- **Engine**: `internal/routing/routing.go` + `internal/routing/geometry.go` — A* with a
  haversine heuristic. Edge `cost` must be **meters** (that is what `total_distance_m` uses);
  search weights never rewrite it. Each edge carries its stored source→target geometry polyline
  (`Edge.Geometry`, normalized by `NewGraph`); snapping, coverage, partial-edge arc-length
  fraction `S` and route polylines use that geometry. An `Edge` with omitted `Geometry` is the
  programmatic/test two-point chord fallback; the production loader never omits it.
- **Right-of-way stage 01 (`FEATURE_ROUTING_RIGHT_OF_WAY_ENABLED`, default on per owner decision):** `Edge`
  carries additive `Oneway int8` (`0` bidirectional, `1` source→target, `-1` target→source) and
  `Class uint8` (`0` default/unknown identity; 1 motorway/trunk, 2 primary, 3 secondary,
  4 tertiary, 5 residential/unclassified, 6 service/living_street, 7 track/path/footway/
  cycleway/other). Hard one-way rules are structural (forbidden adjacency omitted in `NewGraph`;
  partial-edge roots/goals/same-edge direct obey orientation — snap/coverage stay
  direction-agnostic). Soft class preference is a search-only multiplicative factor `>= 1`
  (`routing.DefaultRoadClassFactors = {1,1,1,1,1,1.4,2.0,2.5}`; class 0 always identity) carried
  in `CostWeights.ClassFactors`; meters/duration/grade use the raw edge length. Zero-value
  weights/fields = undirected flat router. Flag-off still loads stored geometry and ignores
  direction/class; flag-on selects `oneway`/`road_class` and fails closed (500 + re-import/
  restart message) when those columns are missing. Flag is read at boot/graph build: restart
  after toggling.
- **Repo**: `internal/repository/navigation_repo.go` — routing is region-scoped and the
  `NavigationRepository` contract is `RegisteredRegions` + `Snap` + `RouteInRegion` (no unscoped
  `GetShortestPath` path). `loadRegionEdges` joins `road_edges` on
  `(region_id,id,source,target)` and reads `ST_AsGeoJSON(geom)` in one query, failing closed on
  missing/invalid geometry (offending edge id + re-import hint). The native engine lazily loads
  and caches one graph per region (`regionGraph`, guarded by a mutex; lazily evictable), and
  `tests/testutil/mock_navigation_repo.go` implements the same region-scoped contract.
- **Service**: `internal/service/navigation.go` — `GetRoute`/`GetItineraryRouteContext` route
  between the snapped edge projections (the repository returns the stored-geometry polyline
  starting/ending at the exact snapped points; no raw-pin connector), summing distance = last
  `AggCost`. Duration = last `DurationS` when the native repo supplies the grade-aware value
  (`internal/routing/duration.go`; shape-only external fit, uphill slows, downhill currently flat
  at `kDown=0` boundary), else flat `distance / 11 m/s` (elevation off/missing, estimate,
  pgRouting, legacy doubles). Itinerary legs concatenate with consecutive-point dedup and
  `ensureTwoPointPolyline` keeps zero-length routes as `[p,p]`.
- **Handler**: `internal/handler/platform.go` `NavigationRoute` — validates `from_lat/from_lng/
  to_lat/to_lng` via `parseCoordinates` (422 on missing/invalid), returns `{polyline,
  total_distance_m, total_duration_s}`.
- **Route**: `internal/router/router.go` under `/api/v1/navigation` (Bearer auth).

## Data model

- `road_network_vertices_pgr(id, the_geom, lat, lng)` — WGS84 point; `id` is the osm2pgrouting
  vertex id.
- `road_network_edges_pgr(id, source, target, cost, region_id, oneway, highway_type,
  road_class, osm_way_id, max_speed_kmh)` — adjacency is directed per `oneway` when the
  right-of-way flag is on, undirected when off; `cost` = segment length in meters
  (`ways.length_m`), never a penalty/multiplier. Migration `053` adds the right-of-way columns
  (optional `max_speed_kmh`, reserved `osm_way_id` for stage 02); existing rows default to
  `oneway=0`, `road_class=0`, so pre-reimport regions route exactly like today with flag off.
- The **Go engine in `internal/routing` is the source of truth for routing** and
  `FEATURE_PGROUTING_ENABLED` defaults to `false` (global-only; per-region overrides are not
  supported for now) and native remains the default/fallback. Migration 011 created a *stub*
  `pgr_dijkstra` only when
  the extension is absent; migration 012 removes that stub in that case but never creates or drops
  pgRouting. The optional extension must be provisioned separately. `internal/repository/
  pgrouting_repo.go` reaches it only on the explicit `pgrouting` engine path. Do not assume
  `pgr_dijkstra` is called just because the extension is installed.
- `road_edges`/`road_vertices` (migration 008) are the stored-geometry source used by the
  production graph loader: `road_edges.id` is `ways.gid` (canonical identity
  `(region_id,id,source,target)`) and `road_edges.geom` is the full `LINESTRING(…,4326)` per
  edge. `scripts/import-road-network.sh` copies both schemas and runs a geometry integrity gate
  (fails non-zero with sample ids on identity mismatch or invalid/zero-length/endpoint-mismatched
  geometry). The old import bug that inserted `road_edges` without an explicit id (leaving
  sequential ids unrelated to `ways.gid`, only 936/182,903 matches) is fixed; an existing DB
  imported before the fix must be rebuilt with `--force` + elevation backfill + API restart.
  `road_edges`/`road_vertices` elevation columns from migration 009 remain dead; the elevation
  cost model, DEM ingest and default-on flip are landed in `api_plans/STATUS.md` `[elevation]`.
  `tests`/`cmd/calibtool` analysis helpers that still describe chord geometry are separate from
  the API routing path.
- Elevation columns: migration **014** adds `elevation_m` + `elevation_source` to
  `road_network_vertices_pgr`; `make import-elevation` fills them from SRTM tiles and then
  restarts the API. The native graph caches vertex elevation in-process, so restart after any
  re-import/backfill, and a re-import without `make import-elevation` degrades to flat routing.
- **Turn restrictions (right-of-way stage 02):** migration **054** adds region-scoped
  `road_turn_restrictions(region_id, id, from_edge_id, via_node_id, to_edge_id, kind, manoeuvre)`
  with composite FKs to `road_network_edges_pgr`/`road_network_vertices_pgr`, `kind IN
  ('no','only')`, and via/from indexes. Only OSM via-node restrictions are stored (`from` way +
  `via` node + `to` way); way-via, `restriction:conditional`, car-exempt `except`
  (`motorcar`/`motor_vehicle`/`psv`), unknown manoeuvres and unresolved/ambiguous rows are
  skipped and counted by the importer, never mis-applied. Enforcement is behind global default-on
  `FEATURE_ROUTING_TURN_RESTRICTIONS_ENABLED` (owner decision; unset/empty = on, malformed fails
  closed off; `/version` exposes `features.turn_restrictions`);
  explicit flag off never queries the table and is the pre-restriction engine exactly. Flag on loads and
  validates fail-closed (dangling edge, missing vertex, via not incident to both edges, missing
  table → graph-load error with row id/region + re-import hint). The native A* switches to a
  state-expanded (incoming-edge) search that forbids `no_*` transitions and permits only the
  named `only_*` exits; costs stay pure metres and partial-edge starts/goals apply restrictions at
  the first/last junction (same-edge direct and a start exactly on a vertex are unrestricted).

## Importing / refreshing the road network

San José OSM (`data/san-jose.osm.pbf`, ~36 MB → converted `.osm` XML ~360 MB) is the dev
dataset.

```bash
make download-osm        # one-time: geofabrik → bbox extract (needs osmium)
make import-osm          # idempotent: skips if road_network_edges_pgr has rows
make import-osm-force    # re-run osm2pgrouting + truncate + re-copy
./scripts/import-road-network.sh --skip-osm2pgrouting  # re-copy from existing `ways` tables
```

The script (`scripts/import-road-network.sh`), in order:

1. Pre-filters the extract to the road network with `osmium tags-filter` — keeps object with a
   `highway`, `cycleway`, `tracktype`, or `junction` key (the exact tag set osm2pgrouting's
   `mapconfig.xml` evaluates) plus `r/type=restriction` relations (and `--add-referenced` when the
   installed osmium supports it), so the filtered PBF is self-contained. Written as
   `roads-filtered.osm.pbf` next to the input and reused while newer than the source **and** its
   `.turn-restrictions-v1` marker exists (old pre-restriction filtered files are re-filtered).
   `--index-type=sparse_file_array` (as in `scripts/export-places.sh`) is NOT usable here —
   `osmium cat`/`tags-filter` do not expose it, and osm2pgrouting has no disk index at all; the
   filter is the memory fix (bounds osm2pgrouting's in-RAM graph). Use `--no-filter` to skip it.
2. Converts the (filtered) `.pbf` → `.osm` with `osmconvert` (or `osmium cat`) when the XML is
   missing — **osm2pgrouting 2.3.8 reads XML only, PBF parsing fails** ("not well-formed").
3. Checks `osm2pgrouting` exists (decided before filtering on `road_network_edges_pgr`'s row
   count, so an already-imported DB is not re-filtered).
4. Runs `osm2pgrouting --clean` → `ways`, `ways_vertices_pgr`, `configuration`.
5. Copies `ways_vertices_pgr` → `road_network_vertices_pgr` (id, the_geom, lat, lng).
6. Copies `ways` → `road_network_edges_pgr` with `id=gid`, `source`, `target`,
   `cost=length_m` (skips null/zero-length rows), plus right-of-way attributes: `oneway`
   normalized from osm2pgrouting's `ways.one_way` (2.3.8: 1 forward-only, -1 reverse-only,
   2/3/0 both ways; falls back to `oneway` text or `cost`/`reverse_cost` sign), `highway_type`
   + `road_class` from the `configuration` join (`w.tag_id = c.tag_id`), and
   `osm_way_id = ways.osm_id`. Prints a per-region integrity report (counts by `oneway`/
   `road_class`, NULL/empty `highway_type`) and **fails the import** if any edge has a `oneway`
   outside `{-1,0,1}` or NULL `road_class`. Both `--force` and `--skip-osm2pgrouting` go
   through this same `copy_data` path. Also copies to `road_edges` with explicit `id=w.gid`
   (same geometry, length, cost), then syncs the 008 BIGSERIAL sequences.
7. Runs the geometry integrity gate over the region: every pgr edge must have a unique matching
   `road_edges` row on `(region_id,id,source,target)` with a non-empty `LineString(…,4326)`,
   ≥2 distinct in-range points and endpoints matching the source/target vertices (either
   orientation); failures exit non-zero with sample ids.
8. **Turn restrictions:** while the raw `ways`/`ways_vertices_pgr` tables still exist, runs
   `go run ./cmd/osmtool --input <filtered OSM XML> --region <id>` (DB_* = region datasource): it
   parses `type=restriction` relations, resolves from/to way OSM ids to the pgr edge incident to
   the via node (ambiguous/missing skipped + reported), inserts into `road_turn_restrictions`
   after wiping that region's old rows, and prints read/resolved/skipped-by-reason counts (zero is
   valid but warned loudly). It needs the OSM XML source extract even on `--skip-osm2pgrouting`
   (relations are not in the pgr tables after the raw tables are dropped).

The importer's region wipe deletes `road_turn_restrictions` first, then edges, then vertices
(composite FK order). Existing regions need `--force` re-import (or special handling) plus a
following `make import-elevation`, then an API restart to gain restriction-aware routing (the
flag defaults on; set `FEATURE_ROUTING_TURN_RESTRICTIONS_ENABLED=false` explicitly to disable).

**After any import, restart the API** (`make run`) — the graph is cached in the process.

## Verification

```bash
# Data present?
docker exec ride-hailing-db psql -U ridehail -d ridehailing -Atc \
  "SELECT count(*) FROM road_network_vertices_pgr; SELECT count(*) FROM road_network_edges_pgr;"
# Expect ~153k vertices / ~183k edges (San José, road-network-only import).
# Pre-filtered imports produce slightly LOWER counts than the old full-extract
# imports (~157k/~188k): osm2pgrouting splits ways at every node shared with ANY
# way in the file, so buildings touching roads caused pointless micro-splits;
# those are gone once non-road ways are filtered out.
```

Live endpoint check (needs a bearer token; the original repo runs on :8080, boot a second
instance with `SERVER_PORT=8081` for isolated testing):

```bash
curl -s -X POST localhost:8081/api/v1/auth/register -H 'Content-Type: application/json' \
  -d '{"email":"rider.live@test.com","phone":"+7777777777","password":"SecurePass1"}'
TOKEN=$(curl -s -X POST localhost:8081/api/v1/auth/login -H 'Content-Type: application/json' \
  -d '{"email":"rider.live@test.com","password":"SecurePass1"}' | \
  python3 -c "import sys,json;print(json.load(sys.stdin)['access_token'])")
curl -s "localhost:8081/api/v1/navigation/route?from_lat=9.9333&from_lng=-84.0833&to_lat=9.9433&to_lng=-84.0733" \
  -H "Authorization: Bearer $TOKEN" | python3 -m json.tool
```

Sanity: `polyline` ≥ 2 points inside the SJ bbox (~9.93, -84.08), `total_distance_m` > 0,
HTTP 200; a missing param → HTTP 422.

## Gotchas

- NO pgRouting in the Alpine image — never rely on `pgr_dijkstra`/`pgr_*` in SQL.
- Route cost must stay in meters or `total_distance_m`/duration break. Right-of-way weights are
  search-only and never written into `road_network_edges_pgr.cost`.
- `FEATURE_ROUTING_RIGHT_OF_WAY_ENABLED` defaults on (owner decision) and requires migration 053
  + re-import of each region (`./scripts/import-road-network.sh --region <id> --force`, then
  `./scripts/import-elevation.sh --region <id>`) + API restart (graphs are cached at boot):
  ```bash
  ./scripts/import-road-network.sh --region cr-sj --force
  ./scripts/import-elevation.sh --region cr-sj
  make run
  ```
  Explicit flag off ignores direction/class and needs no right-of-way data re-import (stored
  geometry is still required by the fail-closed geometry loader).
- Covered-but-directed-unreachable trips return `routing.ErrNoRoute` → `500 INTERNAL` (never
  `is_estimate`; estimates are only for uncovered geometry/cross-region/down datasource).
- Turn restrictions are transitions, not weights: keep `cost` pure metres and never encode a
  forbidden turn as a huge edge cost. Flag off = no restriction table query and the original
  node-state A*; flag on with zero restriction rows also falls back to the node-state A*.
- `osmtool` resolution intentionally skips ambiguous from/to edges (an OSM way split on both sides
  of the via node) and reports them; check the importer's skipped-by-reason report after a re-import.
- Change `MockNavigationRepo` only if the interface changes; the mocked route is 5000 m / 454 s
  and several tests assert those exact values.
- `internal/routing/routing_test.go` covers multi-hop, unreachable, same-node, empty-graph,
  and nearest-node cases — keep them green if you touch the engine.