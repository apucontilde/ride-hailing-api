---
name: road-routing
description: Use when working on API routing or the road network — the /api/v1/navigation/route endpoint, polyline generation, road_network_*_pgr tables, make import-osm / import-osm-force, osm2pgrouting / OSM imports, internal/routing A* engine, navigation_repo graph cache, or routing tests. Covers how to inspect, re-import, and verify routing data and behavior in this dev harness.
---

# Road Network & Routing (API side)

## Where routing lives

- **Engine**: `internal/routing/routing.go` — A* with a haversine heuristic. Edge `cost` must
  be **meters** (that is what `total_distance_m` uses).
- **Repo**: `internal/repository/navigation_repo.go` — routing is region-scoped and the
  `NavigationRepository` contract is `RegisteredRegions` + `Snap` + `RouteInRegion` (no unscoped
  `GetShortestPath` path). The native engine lazily loads and caches one graph per region
  (`regionGraph`, guarded by a mutex; lazily evictable), and `tests/testutil/mock_navigation_repo.go`
  implements the same region-scoped contract.
- **Service**: `internal/service/navigation.go` — `GetRoute` prepends the exact pickup point
  and appends the exact dropoff point to the polyline (deduped by `appendPoint`), so the drawn
  line connects to the map pins; distance = last `AggCost`. Duration = last `DurationS` when
  the native repo supplies the grade-aware value (`internal/routing/duration.go`; shape-only
  external fit, uphill slows, downhill currently flat at `kDown=0` boundary), else flat
  `distance / 11 m/s` (elevation off/missing, estimate, pgRouting, legacy doubles).
- **Handler**: `internal/handler/platform.go` `NavigationRoute` — validates `from_lat/from_lng/
  to_lat/to_lng` via `parseCoordinates` (422 on missing/invalid), returns `{polyline,
  total_distance_m, total_duration_s}`.
- **Route**: `internal/router/router.go` under `/api/v1/navigation` (Bearer auth).

## Data model

- `road_network_vertices_pgr(id, the_geom, lat, lng)` — WGS84 point; `id` is the osm2pgrouting
  vertex id.
- `road_network_edges_pgr(id, source, target, cost)` — undirected graph; `cost` = segment
  length in meters (`ways.length_m`).
- The **Go engine in `internal/routing` is the source of truth for routing** and
  `FEATURE_PGROUTING_ENABLED` defaults to `false` (global-only; per-region overrides are not
  supported for now) and native remains the default/fallback. Migration 011 created a *stub*
  `pgr_dijkstra` only when
  the extension is absent; migration 012 removes that stub in that case but never creates or drops
  pgRouting. The optional extension must be provisioned separately. `internal/repository/
  pgrouting_repo.go` reaches it only on the explicit `pgrouting` engine path. Do not assume
  `pgr_dijkstra` is called just because the extension is installed.
- `road_edges`/`road_vertices` (migration 008) are **not** used for routing and are not reliable
  for analysis either: `road_edges` is **empty** on the dev DB, because
  `scripts/import-road-network.sh` inserts it before `road_vertices` (FK violation) inside a
  heredoc with no `ON_ERROR_STOP`. Migration 009 ("elevation costs") is **dead code** — its
  `sample_elevation()` returns `0` and its `UPDATE`s ran at migration time against empty
  tables. Any real elevation work belongs on the 011 vertex table; the elevation cost model,
  DEM ingest and default-on flip are landed in `api_plans/STATUS.md` `[elevation]`.
- Elevation columns: migration **014** adds `elevation_m` + `elevation_source` to
  `road_network_vertices_pgr`; `make import-elevation` fills them from SRTM tiles and then
  restarts the API. The native graph caches vertex elevation in-process, so restart after any
  re-import/backfill, and a re-import without `make import-elevation` degrades to flat routing.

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
   `mapconfig.xml` evaluates) plus every node they reference, so the filtered PBF is
   self-contained. Written as `roads-filtered.osm.pbf` next to the input and reused while newer
   than the source. `--index-type=sparse_file_array` (as in `scripts/export-places.sh`) is NOT
   usable here — `osmium cat`/`tags-filter` do not expose it, and osm2pgrouting has no disk
   index at all; the filter is the memory fix (bounds osm2pgrouting's in-RAM graph). Use
   `--no-filter` to skip it.
2. Converts the (filtered) `.pbf` → `.osm` with `osmconvert` (or `osmium cat`) when the XML is
   missing — **osm2pgrouting 2.3.8 reads XML only, PBF parsing fails** ("not well-formed").
3. Checks `osm2pgrouting` exists (decided before filtering on `road_network_edges_pgr`'s row
   count, so an already-imported DB is not re-filtered).
4. Runs `osm2pgrouting --clean` → `ways`, `ways_vertices_pgr`, `configuration`.
5. Copies `ways_vertices_pgr` → `road_network_vertices_pgr` (id, the_geom, lat, lng).
6. Copies `ways` → `road_network_edges_pgr` with `id=gid`, `source`, `target`,
   `cost=length_m` (skips null/zero-length rows).
7. Copies the same data into migration-008 `road_edges`/`road_vertices` (kept for the 009
   elevation pipeline). Join on `configuration` uses `w.tag_id = c.tag_id` (2.3.8 schema) and
   the highway type is `c.tag_value`, NOT `c.name`.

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
- Route cost must stay in meters or `total_distance_m`/duration break.
- Change `MockNavigationRepo` only if the interface changes; the mocked route is 5000 m / 454 s
  and several tests assert those exact values.
- `internal/routing/routing_test.go` covers multi-hop, unreachable, same-node, empty-graph,
  and nearest-node cases — keep them green if you touch the engine.