---
tag: routing
depends_on: ["landed road-edge snapped routing endpoints (api_plans/STATUS.md [routing])"]
status: open
---

# Plan: geometry-accurate road routing and polylines

**Independent (unnumbered).** The prerequisite is landed road-edge snapped routing
(`api_plans/STATUS.md` → Landed `[routing]`), not another open plan. This is the head of the
cross-domain `routing` road-geometry chain; the rider and driver display stages depend on it.

## 1. Locked scope (owner decisions — do not re-litigate)

1. **Use stored OSM geometry, not more graph nodes or rendering-only smoothing.**
   `road_edges.geom` already stores a full `LINESTRING(…, 4326)` per road edge. The route polyline
   must follow those points, and snapping/coverage/partial-edge routing must use the same polyline
   geometry rather than the straight source→target chord. Densifying graph vertices and
   client-side curve smoothing are rejected (approximation and/or corner-cutting).
2. **Geometry-accurate routing now.** This slice changes both the rendered polyline and the
   routing math: nearest-edge projection, perpendicular coverage distance, arc-length snap offset,
   partial-edge meters/cost/duration/elevation proration, edge spatial grid bounds, and polyline
   stitching all use the stored road geometry.
3. **Wire shape is unchanged.** `GET`/`POST /api/v1/navigation/route` keep the same
   `polyline[]`, totals, `elevation_aware`, `is_estimate` and additive `snapped_waypoints[]`
   fields. Ready routes simply carry road-following geometry with more than two points where the
   road bends; estimates and every error/coverage rule stay exactly as landed.
4. **No client road math.** The API remains the single snap/route authority. Apps render the
   returned polyline verbatim; no client simplification, curve fitting, road snap or leg stitching.

## 2. Current state (measured on this workspace, 2026-12-30)

| Fact | Evidence |
| --- | --- |
| `road_edges.geom` is fully populated for `cr-sj`: **182,903** edges, **0** null/empty/`<2`-point geometries, **0** SRID ≠ 4326, avg **5.55** points, **90,063** edges with >2 points. | `psql` over `road_edges WHERE region_id='cr-sj'`; schema `internal/database/migrations/008_create_road_network.up.sql` |
| The graph loader ignores geometry and builds straight chords. | `internal/repository/navigation_repo.go` (`loadRegionEdges` selects only `id, source, target, cost`); `internal/routing/routing.go` (`edgeGeom` caches source/target coordinates only; comment locks the chord decision) |
| Chord assumptions are spread across snapping, metrics and polylines. | `internal/routing/edgesnap.go` (`projectOntoEdge`, `buildEdgeGrid`, `edgeSegmentMetrics`, `RouteEdgeSnapped`, `routeBetweenSnaps`; `T` is chord fraction; `OffsetM = T*cost`; route polyline appends nodes/chord endpoints) |
| **Identity mismatch blocks loading geometry today:** joining `road_edges` to `road_network_edges_pgr` on `(region_id,id,source,target)` matches only **936 of 182,903** rows. | `scripts/import-road-network.sh`: `road_edges` inserts without `id` (BIGSERIAL assigns sequential ids) while `road_network_edges_pgr.id` preserves `ways.gid`; dropped self-loops/invalid ways leave gid gaps. |
| Geometry length and stored edge cost agree on the current import: `length_m` vs `ST_Length(geom::geography)` avg diff **0.0000 m** / max **0.00 m**; `road_edges.length_m` matches `road_network_edges_pgr.cost` for every source/target/cost match. | `psql` over `road_edges` / `road_network_edges_pgr`; `way.length_m` is the pgr cost and the 008 `length_m` copy |
| Existing chord behavior is the test/benchmark regression baseline. | `internal/routing/edgesnap_test.go`, `internal/routing/benchmark_test.go`; `api_plans/STATUS.md` `[routing]` benchmark record |

## 3. Locked design decisions

### 3.1 Geometry identity and ingestion

- **Canonical identity is `ways.gid`.** Fix `scripts/import-road-network.sh`'s 008 copy to insert
  `w.gid` explicitly into `road_edges.id` (keep `region_id, source, target, geom, length_m, cost, …`
  as-is), so every imported row has one deterministic `(region_id,id,source,target)` match across
  `road_edges` and `road_network_edges_pgr`. Synchronize the `road_edges` id sequence after an
  explicit-id copy so a future default insert cannot collide.
- **Import time integrity gate (fail non-zero with sample ids):** after copying both schemas,
  assert every region pgr edge has exactly one `road_edges` row with matching
  `(region_id,id,source,target)`, a non-empty `LineString(…,4326)` with ≥2 distinct points,
  finite coordinates in range, and endpoints matching the source/target vertices (either
  orientation within a small tolerance; orientation is normalized at load). Report zero mismatches
  and zero invalid geometries on success. `--skip-osm2pgrouting` goes through the same gate.
- **No schema migration.** `road_edges.geom` and the composite primary key already exist. The
  mismatch is data/import identity, not missing columns.
- **Existing databases must be re-imported, not silently patched.** Because the old
  `road_edges.id` values are unrelated to `ways.gid`, a region imported before this fix must be
  rebuilt with `./scripts/import-road-network.sh --region <id> --force …` (and elevation
  backfilled again; see §8). Do not add a heuristic ID backfill: parallel edges make
  `(source,target,cost)` joins ambiguous (4 pgr edges match 2 geometry rows today).

### 3.2 Routing geometry model

- Extend `routing.Edge` with optional stored-direction geometry (e.g. `Geometry []Point` in
  source→target order). Keep all existing keyed literals valid.
- `NewGraph` normalizes each edge geometry into an immutable polyline in stored source→target
  orientation: drop consecutive duplicate points, reject/ignore unusable points only per the
  validation contract below, precompute cumulative arc lengths, total geometry length and the
  full-geometry bounding box. Keep per-edge planar/projection data needed by snapping so hot-path
  projection does not re-project the whole polyline on every query.
- **Production fallback is fail-closed.** `loadRegionEdges` joins `road_edges` on
  `(region_id,id,source,target)` and reads `ST_AsGeoJSON(geom)` (or an equivalent single-query
  representation; no per-edge N+1). Any missing row, NULL/invalid geometry, non-LineString,
  endpoint mismatch or zero-length geometry returns a routing/repository error with the offending
  edge id and an actionable re-import hint. The graph is not built and covered routes answer
  `500 INTERNAL`; never silently degrade to chords or return an estimate for an internal data
  fault.
- **Programmatic/test fallback only:** `NewGraph` treats an `Edge` with omitted/empty `Geometry`
  as the legacy two-point source→target chord so existing synthetic graphs, mocks and lattice
  benchmarks stay valid. Production `loadRegionEdges` must never pass an omitted geometry; add a
  repository test proving it rejects missing geometry rather than constructing a chord graph.
- Preserve `Edge.ID` identity and the `(id, source, target)` edge lookup index.

### 3.3 Geometry math and semantics

- **One local metric per edge.** Transform geometry points and query pins into a local
  equirectangular meters frame anchored at the edge's reference latitude (same `R=6371000`/degree
  conversion convention as today's projection). Project onto every polyline segment with clamped
  segment fraction, choose the nearest foot, interpolate the projected `lat/lng` back onto that
  segment and compute `PerpendicularDistanceM`. Handle curved/bent/concave edges and clamps at
  both endpoints.
- **`T` becomes normalized arc-length fraction `S` (or equivalent renamed field):**
  `S = (cumulative geometry length at foot) / (total edge geometry length)`, clamped to `[0,1]`.
  `OffsetM = S * e.cost`. The chord parameter is removed from all routing math. Document the
  semantic rename in code comments/tests.
- **Full-edge cost remains authoritative.** Keep `e.cost` (road meters, matching stored geometry
  length on this import) as the full-edge cost. Partial-edge meters/cost/duration are prorated by
  the used **arc-length fraction** `|toS - fromS|`; a full edge (`0→1`) is bit-for-bit the
  previous model. This preserves fare/distance units and avoids redefining costs from geometry
  serialization.
- **Elevation:** only vertex elevations exist, so there are no interior geometry elevation
  samples to invent. Keep the full-edge directional profile: deadband and `MaxGrade` are
  evaluated once on the full edge; weighted cost/duration are prorated by arc-length fraction;
  raw ascent/descent telemetry remains the used-segment delta
  `(toS - fromS) * (zTarget - zSource)`. Off/missing elevation still degrades to flat exactly as
  landed.
- **Deterministic ties:** within one edge choose the nearest segment (equal-distance tie = lower
  segment index / lower arc fraction); across edges keep the existing tolerance-based
  `(distance, edge_id, source, target, stored order)` tie-break and first-stored duplicate lookup.
- **Edge spatial grid:** build each edge's bbox from **all** polyline points (not endpoints), and
  keep `NearestEdge` grid results identical to `scanNearestEdge` for curved fixtures, including
  pins in empty cells/outside the bbox and near concave bends. No full-graph scan on the query
  path.

### 3.4 Polyline construction

- Add a shared geometry slicer on the normalized edge: given `(fromS,toS)`, emit the exact
  interpolated start point, every stored intermediate vertex strictly between those arc positions,
  and the exact interpolated end point; reverse point order for decreasing `S`. Full edge
  `0→1` returns the full stored polyline.
- `RouteEdgeSnapped`:
  - same-edge direct candidate uses the slice between the two `S` values in either direction
    (not `[from,to]`), and still compares weighted cost against the network detour;
  - network route stitches: start snapped point → partial `fromEdge` slice to the chosen root
    endpoint (`source` at `S=0` / `target` at `S=1`) → every traversed full edge geometry in its
    actual forward/reverse adjacency orientation → partial `toEdge` slice from the chosen goal
    endpoint to the snapped goal point.
  - The polyline starts and ends at the exact snapped coordinates, follows every selected road's
    full geometry, removes only consecutive exact duplicate points, and preserves the landed
    degenerate `[p,p]` zero-length contract through the service's `ensureTwoPointPolyline`.
  - Reverse routes produce the reverse geometry; partial-edge endpoints remain on the same
    edge/id/source/target and `findSnapEdge` still resolves the stored edge.
- Itinerary (`GetItineraryRouteContext`) still concatenates leg polylines with consecutive point
  dedup; stops remain shared snap points so legs join on the road without client stitching.
- Persisted `snapped_waypoints`, ride/stop snapped columns and WS `PlaceInfo` coordinates naturally
  move to the new geometry-projected positions for **new** bookings/requests. Existing persisted
  snaps are booking-time values and are not backfilled (landed invariant).

## 4. Implementation map

| Area | Files / symbols |
| --- | --- |
| Importer identity + integrity | `scripts/import-road-network.sh` (`copy_data`: explicit `id = w.gid`; post-copy SQL assertions; sequence sync) |
| Geometry model + graph | `internal/routing/routing.go` (`Edge`, `edgeGeom`, `NewGraph`, graph memory/index comments); new geometry helpers in `internal/routing` |
| Snap/coverage/metrics/polyline | `internal/routing/edgesnap.go` (`projectOntoEdge`, `buildEdgeGrid`, `NearestEdge`/`scanNearestEdge`, ties, `edgeSegmentMetrics`, `RouteEdgeSnapped`, `routeBetweenSnaps`, slicer/stitch) |
| Repository load | `internal/repository/navigation_repo.go` (`roadEdge`, `loadRegionEdges`, `regionGraph`; geometry join/validation; fail-closed errors); update stale chord comments in `EdgeSnapRepository`/composite checks |
| Service/handler | Verify `internal/service/navigation.go` (`routeInfo`, itinerary concat, estimates, snap persistence) needs only comments/tests unless shapes demand a small doc update; `internal/handler/platform.go`/`responses.go` wire shape unchanged |
| Tests/benchmarks | `internal/routing/*_test.go`, `internal/routing/benchmark_test.go`, `internal/repository/*navigation*test.go` (+ integration fixture), `internal/service/*route*test.go`, `tests/testutil/mock_navigation_repo.go` if synthetic geometry is useful |
| Docs/contract | `RIDER_API_GUIDE.md` route section, `AGENTS.md` route contract/chord wording, `api_plans/STATUS.md` on landing, generated OpenAPI only if annotation descriptions change (`npm run api:check`) |

## 5. Tests (required)

**Unit — geometry/snapping (`internal/routing`)**
- Curved 3+-point edge: pin near a bend/segment projects onto the polyline foot, not the chord;
  `PerpendicularDistanceM` matches the segment distance; `S` equals arc-length fraction (and
  differs from chord fraction on an asymmetric bent edge); `OffsetM = S*cost`; clamped endpoint
  projections; reverse-oriented geometry normalized to source→target.
- Grid vs linear parity on curved graphs, concave/U-shaped edges, pins outside bbox/empty cells,
  near shared vertices, and equal-distance ties; deterministic `(distance, edge_id, …)` and
  lower-segment tie behavior.
- Partial metrics: same-edge direct forward/backward slices and meters/cost/duration/elevation;
  network path stitches full curved edges in correct orientation with exact snap endpoints and no
  consecutive duplicates; reverse route reverses geometry; full edge `0→1` equals prior metrics
  bit-for-bit; 2-point chord geometry preserves all legacy chord tests; elevation deadband/clamp
  evaluated once, raw ascent/descent uses used `S` delta, elevation-off flat fallback unchanged;
  duplicate stored edge lookup and invalid snap `S` rejection remain.
- Service polyline contract: multi-stop itinerary joins curved legs on-road; zero-length route
  stays `[p,p]`; estimates remain raw straight lines with omitted snap fields.

**Repository / live-Postgres integration**
- Geometry loader joins `(region_id,id,source,target)`, parses `LineString` into routing points,
  normalizes orientation, and constructs a graph whose routed polyline contains intermediate
  stored vertices.
- Missing row, ID/source/target mismatch, NULL/empty/invalid geometry and zero-length geometry
  fail graph load with an error (no chord fallback, no estimate).
- After importer fix on a scratch/live region: pgr-to-`road_edges` match count equals edge count
  (currently the 936/182,903 mismatch must become 100%); importer integrity gate exits non-zero on
  a deliberately broken fixture. Do not run destructive resets on the developer DB unless the
  plan owner explicitly requests the re-import test; scratch DB/region fixtures are preferred.

**Benchmarks / sizing**
- Extend `internal/routing/benchmark_test.go` with a curved (multi-point) geometry fixture and
  record before/after `BenchmarkNearestEdgeGrid`, `BenchmarkNearestEdgeLinear`,
  `BenchmarkRouteEdgeSnapped`, `BenchmarkNewGraph`, `BenchmarkGraphMemory` (chord vs curved).
  Keep existing lattice benchmarks as the chord-fallback baseline.
- Measure real `cr-sj` graph build time and heap/RSS after re-import; record numbers in
  `api_plans/STATUS.md` on landing. Acceptance is algorithmic: O(total geometry points) build,
  grid snap scans local candidates only (grid remains much faster than linear), route adds only
  selected-edge stitching; investigate any >2× hot-path or unexpected memory blow-up rather than
  asserting brittle nanosecond numbers.

## 6. Contract / docs

- Route JSON shape unchanged; ready polyline is road-following (more than two points where
  geometry bends), still starts/ends at snapped road projections with no raw connector.
- `total_distance_m` remains true road meters; partial-edge fractions now reflect geometry arc
  length. `is_estimate`, raw straight-line estimate geometry, no-4xx rule, fail-closed missing
  capability and pgRouting native edge-snap fallback are unchanged (`pgr_with_points` parity still
  deferred).
- Update `RIDER_API_GUIDE.md` and `AGENTS.md` to remove “straight source→target chord” statements
  and document stored OSM geometry + arc-length `S`, fail-closed geometry loading, booking-time
  snap persistence and the re-import/restart requirement. Regenerate OpenAPI/client only for
  annotation description changes, then verify `npm run api:check`.

## 7. Non-goals

- No graph densification / synthetic subdivision, no client-side smoothing/simplification.
- No per-point/interior elevation sampling or new elevation schema; no new wire fields.
- No `pgr_with_points` parity, no intercity/valle_central changes, no fare formula changes.
- No migration rewriting historical `rides`/`ride_stops` snapped coordinates.

## 8. Runbook after implementation (existing DBs)

```bash
# 1. Re-import each region so road_edges.id == ways.gid and geometry integrity passes.
#    (--force wipes only that region's network rows; it does NOT touch rides/users.)
./scripts/import-road-network.sh --region cr-sj --force
# 2. Re-import wiped vertices, so elevation must be backfilled again (100% gate).
./scripts/import-elevation.sh --region cr-sj
# 3. Restart the API so the cached graph loads geometry (graph cache is in-process).
make run
# Fresh DBs need no extra step: scripts/start-fresh-db.sh already runs import + elevation.
```

## 9. Verification

```bash
gofmt -w <touched-go-files>
go test -count=1 ./...
go vet ./...
make lint
make benchmark
# targeted live-Postgres integration (run against a scratch/re-imported DB):
go test -count=1 -tags=integration ./internal/repository ./internal/service ./tests/...
npm run api:check
```

Adversarial landing review is required before condensing into `api_plans/STATUS.md` and deleting
this plan.
