---
tag: routing
depends_on: ["[routing]_road_geometry.md"]
status: open
---

# Plan 01: Right-of-way routing — directionality and road-class preference

**Stage 01 of the `routing` right-of-way chain.** Depends on the open
`[routing]_road_geometry.md` (canonical edge identity `ways.gid` in `road_edges`,
geometry-accurate snapping/polylines) because both plans change `routing.Edge`,
`edgeGeom`, `NewGraph`, the loader and the importer. Stage 02
(`02_[routing]_turn_restrictions.md`) depends on this plan.

## 1. Locked scope (owner decisions — do not re-litigate)

1. **`road_network_edges_pgr.cost` stays pure road metres.** No penalty, multiplier or
   sentinel is ever written into `cost`; `total_distance_m`, fare distance, duration, grade
   (`edgeGrade`), snap `OffsetM`, partial-edge proration and `pgr_dijkstra` all keep reading
   metres. Search weight is computed in Go from additive edge attributes.
2. **Hard access constraints are structural, not numeric.** One-way / reverse-only edges are
   enforced by omitting the forbidden adjacency entry in `NewGraph`. Never `+Inf`, never a
   huge finite penalty, never a negative sentinel on the native path.
3. **Snap/coverage is direction-agnostic.** A one-way street remains a valid snap target and
   coverage edge for pins on either side; only traversal is restricted. `is_estimate`
   coverage rules, `snapped_waypoints`, fail-closed 500s and the no-4xx rule stay unchanged.
4. **Soft preference (road class) is a search weight only**, additive (`penalty >= 0`) or a
   multiplicative factor `>= 1`, so the haversine heuristic
   (`scale * HaversineMeters`, `internal/routing/routing.go:496`) stays admissible. Zero /
   default weights reproduce today's routes bit-for-bit (flat-router identity).
5. **Global-only default-off flag** `FEATURE_ROUTING_RIGHT_OF_WAY_ENABLED` (unset/empty =
   off; malformed fails closed to off; `/api/v1/version` exposes it). Because the graph is
   cached in-process, the flag is read at boot/construction and passed to the nav repo; a
   flag flip requires a restart. Flag **off** keeps today's undirected graph and old SQL.
6. **Fresh-start schema.** New additive migration only; no backfill of historical rows, no
   data rewrites. Re-import per region is the upgrade path.
7. **Wire contract and apps unchanged.** `GET`/`POST /api/v1/navigation/route`, ride route
   responses and persisted snaps keep the same shape; the polyline simply follows the chosen
   legal/preferred roads. No rider/driver plan is needed for this stage.
8. **Turn restrictions are out of scope here** (stage 02). This stage is one-way
   directionality + road-class preference only.

## 2. Current state (measured, 2027-01-01)

| Fact | Evidence |
| --- | --- |
| Graph is undirected: every stored edge is added in both directions at the same cost. | `internal/routing/routing.go:227-228`; comment `Edge` "Graph is built undirected" (line 27-29) |
| Loader reads only `id, source, target, cost`. | `internal/repository/navigation_repo.go:641-659` (`loadRegionEdges`), `roadEdge` struct lines 124-129 |
| Importer copies only `gid, source, target, length_m` into `road_network_edges_pgr`; `road_network_edges_pgr` has `(id, source, target, cost)` (+ region PK). | `scripts/import-road-network.sh:647-657`; `internal/database/migrations/011_create_routing.up.sql`, `013_region_schema.up.sql` |
| The import pre-filter keeps all tags of matched highway ways (so `oneway`/`highway` tags survive to osm2pgrouting); relations are irrelevant for this stage. | `scripts/import-road-network.sh:303-320` (`osmium tags-filter nwr/highway …`) |
| osm2pgrouting computes direction into `ways.one_way` and `ways.cost`/`reverse_cost` (`-1` convention), but the copy discards it and overwrites with `length_m`. | `scripts/import-road-network.sh:556-564` (`osm2pgrouting --clean`), 649-657; verify actual `ways` columns with `\d ways` during implementation (2.3.8 schema) |
| `configuration.tag_value` already yields the highway class join used by the 008 copy, but the 011 copy does no class join. | `scripts/import-road-network.sh:628-631` (008 copy) vs 649-657 (011 copy) |
| No right-of-way/turn/one-way logic exists in the engine, loader or filters. | repo-wide grep `oneway|one_way|turn restriction` → none in code/migrations |
| Graph cache, elevation weights, `Path.Meters` vs `Path.Cost`, `AggCost = p.Meters` separation already exist. | `api_plans/STATUS.md` `[elevation]` invariants; `internal/repository/navigation_repo.go:790-791,841`; `internal/routing/elevation.go:37-46` |

## 3. Locked design decisions

### 3.1 Schema (new migration)

Add to `road_network_edges_pgr` (fresh-start, additive columns; `cost` untouched):

- `oneway SMALLINT NOT NULL DEFAULT 0` with `CHECK (oneway IN (-1, 0, 1))` — `0` both ways,
  `1` source→target only, `-1` target→source only. Zero value = today's behaviour.
- `highway_type TEXT` — raw OSM highway class from `configuration.tag_value`
  (e.g. `motorway`, `primary`, `residential`, `service`, `path`).
- `road_class SMALLINT NOT NULL DEFAULT 0` — deterministic class bucket derived by the
  importer from `highway_type`; `0` = default (unclassified/unknown), so a row without class
  data routes exactly like today.
- `osm_way_id BIGINT` — `ways.osm_id`; no consumer in stage 01, reserved for stage 02
  restriction resolution and traceability. (Nullable if legacy rows are present; new imports
  populate it.)
- `max_speed_kmh INTEGER` optional/copied only if trivially available from the
  `configuration` join; not used by routing in this stage. Do not add unused weight columns:
  weights are computed in Go.

Do **not** add `weight`/`penalty` columns to the table (no consumer needs DB-side weights
in this stage; pgRouting parity remains separate/deferred). `road_edges` (008) keeps its
existing `highway_type`/`max_speed_kmh`; this plan does not depend on them.

### 3.2 Importer (`scripts/import-road-network.sh`)

- Read the direction from osm2pgrouting's `ways` table before it is dropped: use
  `ways.one_way` / `oneway_vehicle` if present, else derive from `ways.cost`/`reverse_cost`
  (`< 0` means direction closed) — verify the actual columns on the installed version and
  normalize to `oneway ∈ {-1,0,1}`. Roundabouts/junction rules are already encoded by
  osm2pgrouting's mapconfig; do not re-parse OSM tags in stage 01.
- Join `configuration` (`w.tag_id = c.tag_id`) to copy `highway_type = c.tag_value` and
  derive `road_class` with a documented `CASE` (motorway/trunk → 0/1, primary → 2,
  secondary → 3, tertiary → 4, unclassified/residential → 5, service/living_street → 6,
  track/path/footway/cycleway/other → 7 or as chosen; keep the exact mapping in the script
  and `STATUS.md`). Missing/unknown tags map to `0`.
- Copy into `road_network_edges_pgr` with the existing region scope, self-loop and
  `length_m > 0` filters; `cost` remains `length_m`. `--skip-osm2pgrouting` path must also
  read the direction/class columns (from `ways`), so both entry points produce identical
  rows.
- Extend the post-copy integrity report (next to self-loop/orphan reporting, lines 660-707)
  with: counts by `oneway` value, counts by `road_class`, count of NULL/unknown
  `highway_type`. Gate: `--force`/normal import fails if any edge has a `oneway` value
  outside `{-1,0,1}` or a NULL class after the copy.
- Existing regions remain on old rows until re-imported; flag-off routing must still work on
  them (loader keeps old SQL when flag is off).

### 3.3 Loader (`internal/repository/navigation_repo.go`)

- Extend `roadEdge` + `loadRegionEdges` to scan `oneway`, `road_class` (and `highway_type`
  if logged) and map into additive `routing.Edge` fields. Flag-off path issues the current
  4-column query, so un-migrated/un-reimported DBs boot and route undirected.
- Flag-on path queries the new columns; a missing column/table is a routing-layer failure
  (graph load error → 500, actionable message naming the region and
  `scripts/import-road-network.sh --region <id> --force` + restart). Never silently fall
  back to undirected when the flag is on.
- Weights: build a default `CostWeights`-style profile in `loadRegionGraph` (same spot as
  `resolveElevation`) from the flag/global config and store it in the cached
  `regionGraphEntry` as today. Zero/default class factors must equal today's weights.
  Validate config; invalid falls back to the flat/default profile (same pattern as
  `CostWeights.Validate`).

### 3.4 Engine (`internal/routing`)

- `Edge` additive fields: `Oneway int8` (0/1/-1) and `Class uint8` (0 = default). All
  existing keyed literals stay valid; zero values mean bidirectional and no class penalty.
  `IsRoutableEdge` keeps its length semantics (`Cost > 0`, no self-loop); add a separate
  traversal predicate used by graph build.
- `NewGraph`:
  - insert `source→target` adjacency only when `Oneway != -1`, `target→source` only when
    `Oneway != 1`;
  - keep the edge in `g.edges`, `edgeByKey`, the edge spatial grid and the snap/coverage
    path regardless of direction; `RoutableNodeIDs`/`pruneUnroutableNodes` stay undirected
    (existence of an incident geometric edge), so coverage cannot treat a one-way as
    absent;
  - store direction flags on `edgeGeom` (needed by partial-edge routing in `edgesnap.go`).
- `RouteEdgeSnapped` / `routeBetweenSnaps` (`edgesnap.go`): a snap on a forward-only edge may
  only traverse `source→target`; the start root is the reachable endpoint in the allowed
  direction and the goal is entered from the endpoint that can reach the snap along the
  allowed direction. The same-edge direct candidate is admitted only when the travel
  direction from `S_from` to `S_to` is allowed (respecting stored orientation). Full-edge
  `Cost`/`Meters`/duration math is unchanged. If only one direction is allowed, the
  unavailable endpoint root is not seeded — do not fabricate a two-endpoint root.
- `RouteWithWeights` / `RouteWithWeightsIDs` / `routeBetween`: traversal uses the directed
  adjacency. `weightedEdgeCost` gains the road-class factor for the edge (`factor >= 1` or
  additive `>= 0`; default factor 1 = identity). `metersScore` and duration still accumulate
  the unmodified edge length (`e.cost`) and grade (`edgeGrade(e.cost, dz, w)`); only `gScore`
  uses the weighted value. `Path` shape/fields unchanged.
- Heuristic: the class penalty can only increase cost, so the current admissible heuristic
  holds. Add a unit test/proof-style assertion that weighted edge cost `>= length` for all
  edges under the default and configured profiles.
- `CostWeights` (or a sibling `RoutingProfile` merged into it): validate factor ranges and
  keep zero-value identity. Out-of-range/malformed falls back flat; no negative weights.
  Composition with elevation weights is multiplicative/additive on the same base cost, with
  meters still tracked separately.
- Behaviour on a covered graph with no directed path (e.g. pin snaps mid-one-way pointing
  away from the only connection): existing `ErrNoRoute` → 500 contract; never downgrade to
  `is_estimate` (estimates are only for uncovered geometry).

### 3.5 Flag, config, features

- `internal/config/config.go`: `FEATURE_ROUTING_RIGHT_OF_WAY_ENABLED` parsed with the
  existing `FEATURE_*` bool pattern (default off, malformed fails closed off), added to
  `FeatureFlags` and `Load()`.
- `internal/features`: add the `Feature*` constant to `All` so `/api/v1/version` and the
  admin features payload report it.
- Pass the boot-time bool from `cmd/server`/composition into the `NativeNavigationRepo`
  constructor (and the composite wrapper as needed). The graph cache key/eviction is
  unchanged; document that toggling the flag needs an API restart because graphs are cached.
- Class factors: first implementation as named Go constants/default profile (no new env
  knobs); if ops needs tuning, add validated env values in a later slice, not here.

## 4. Implementation map

| Area | Files / symbols |
| --- | --- |
| Schema | new `internal/database/migrations/053_...up.sql` (+ `.down.sql` doc) adding edge columns/check; update migration head in `AGENTS.md` fact 4 |
| Importer | `scripts/import-road-network.sh` (`copy_data`: direction + class copy, `configuration` join for 011 copy, integrity report, `--skip-osm2pgrouting` parity) |
| Engine | `internal/routing/routing.go` (`Edge`, `edgeGeom`, `NewGraph`, adjacency, `RoutableNodeIDs` note); `elevation.go`/new profile weights (`CostWeights` extension, `weightedEdgeCost`); `edgesnap.go` (direction-aware roots, same-edge direction rule, `edgeGeom` flags) |
| Repo load | `internal/repository/navigation_repo.go` (`roadEdge`, `loadRegionEdges`, `loadRegionGraph`, `resolveElevation`/profile, flag plumbing, fail-closed errors); `composite_routing_repo.go` passport-through |
| Config/features | `internal/config/config.go` (`FeatureFlags`, `Load`), `internal/features/*`, `/version` payload (verify handler reads feature list), repo constructor wiring |
| Service/handler | Verify only: `internal/service/navigation.go` unchanged; `ErrNoRoute` → 500 mapping covers directed no-route; `internal/handler/platform.go` wire shape unchanged |
| Tests | `internal/routing/*_test.go`, `internal/repository/*navigation*test.go`, `internal/service/*route*test.go`; synthetic fixtures only (no app work) |
| Docs | `skills/road-routing/SKILL.md`, `AGENTS.md` routing section, `api_plans/STATUS.md` on landing; no OpenAPI/client regen (wire shape unchanged) |

## 5. Tests (required)

**Unit — engine**
- Zero-value `Edge` fields preserve every existing routing/snap test (bidirectional, costs =
  metres, flat identity with `CostWeights{}`).
- Forward-only edge: forward path succeeds, reverse `RouteWithWeightsIDs` returns
  `ErrNoRoute` when no alternative exists; reverse-only symmetric; roundabout fixture
  (all edges forward-only around a loop) returns only the legal loop direction.
- Directed component with a legal detour selects the detour; `Path.Meters` equals the true
  metre sum (not the weighted cost), `Path.Cost` reflects class penalty, duration unchanged
  by class factor except through the chosen path.
- Partial-edge (`RouteEdgeSnapped`): snap mid forward-only edge seeds only the forward
  endpoint; snap mid reverse-only seeds only the reverse endpoint; same-edge direct blocked
  in the forbidden direction but allowed in the allowed direction; snap/coverage
  (`NearestEdge`, `SnapEdgeWithError`) still finds/accepts one-way edges.
- Class preference: with a synthetic parallel corridor (length-optimal residential vs
  slightly longer arterial), default profile picks the length-optimal corridor; penalty
  profile picks the arterial; heuristic optimality holds against brute-force reference for
  directed/weighted graphs; weighted cost `>= length` invariant test.
- `pruneUnroutableNodes`/`RoutableNodeIDs`: vertex incident only to a one-way edge stays
  routable as a snap target.

**Repository / live-Postgres integration**
- New migration applies on fresh DB; seeded fixture row with `oneway`, `highway_type`,
  `road_class`, `osm_way_id` maps into `routing.Edge` correctly.
- Flag off: old 4-column SELECT runs against a pre-migration schema and routes undirected;
  flag off on a populated new schema ignores direction (current behaviour).
- Flag on: missing column/table errors graph load (500 path, actionable message); seeded
  directed graph loads and routes; re-imported region has 100% populated `oneway`/class.
- HTTP/service contract tests: response fields unchanged; covered-but-directed-unreachable
  route is 500, never `is_estimate`; existing mock `MockNavigationRepo` needs no signature
  change (interfaces unchanged).

**Benchmarks / sizing**
- `internal/routing/benchmark_test.go`: route + graph-build timing on directed lattice
  (same state count as node-based A*; no regression); memory delta for extra edge fields.
  Record before/after numbers in `api_plans/STATUS.md` on landing.

## 6. Contract / docs

- Wire unchanged: `polyline`, `snapped_waypoints`, `total_distance_m`, `total_duration_s`,
  `elevation_aware`, `is_estimate`, error codes. Ready routes may take different roads once
  the flag is on; fares/ETA follow the returned distance/duration.
- Document in `RIDER_API_GUIDE.md` only if route semantics prose mentions undirected routing
  (check; no schema change), and in `AGENTS.md` routing section + `skills/road-routing/SKILL.md`:
  cost stays metres, directed adjacency, flag name/default, re-import + restart requirement,
  flag-off compatibility.
- Update `api_plans/STATUS.md` Open plans row for this file; after adversarial landing
  review condense into Landed and delete the plan file.

## 7. Non-goals

- No turn restrictions, no `no_left_turn`/`only_straight_on` relations, no edge-based search
  (stage 02).
- No intersection priority/signal/stop delay model, no turn-by-turn/maneuver wire fields.
- No changes to elevation cost model/calibration, pricing, dispatch ETA, region resolution,
  `pgr_with_points` parity or the optional pgRouting engine path (served edge-snap routes
  already always run native; the flag-off native path is unchanged).
- No client changes, no client road math, no historical row backfill.

## 8. Runbook after implementation (existing DBs)

```bash
# 1. Apply migrations (startup does pending migrations), then re-import each region so
#    road_network_edges_pgr gains oneway/highway_type/road_class/osm_way_id.
#    (--force wipes only that region's network rows; it does NOT touch rides/users.)
./scripts/import-road-network.sh --region cr-sj --force
# 2. Re-import wiped vertices, so elevation must be backfilled again.
./scripts/import-elevation.sh --region cr-sj
# 3. Restart the API with the flag set; the cached graph is built at boot.
FEATURE_ROUTING_RIGHT_OF_WAY_ENABLED=true make run
# Flag off: no re-import required; old 4-column loader path keeps serving undirected routes.
```

## 9. Verification

```bash
gofmt -w <touched-go-files>
go test -count=1 ./...
go vet ./...
make lint
make benchmark
# targeted live-Postgres integration (scratch/re-imported DB):
go test -count=1 -tags=integration ./internal/repository ./internal/service ./tests/...
npm run api:check   # expected unchanged; run to prove no generated drift
```

Adversarial landing review is required before condensing into `api_plans/STATUS.md` and
deleting this plan.
