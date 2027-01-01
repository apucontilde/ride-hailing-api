---
tag: routing
depends_on: ["01_[routing]_right_of_way.md"]
status: open
---

# Plan 02: Right-of-way routing — turn restrictions

**Stage 02 of the `routing` right-of-way chain.** Depends on the open
`01_[routing]_right_of_way.md` (edge direction/class fields, flag, loader, directed graph,
weights) and on `[routing]_road_geometry.md` (canonical edge identity and geometry slicing).

## 1. Locked scope (owner decisions — do not re-litigate)

1. **Turn restrictions are a search-transition constraint, not an edge cost.** They are
   enforced by a state-expanded (edge-based) A*: state = incoming directed edge + node;
   forbidden transitions are never generated. No `+Inf`/huge penalty on edges (which would
   block straight-through traffic and every other approach too).
2. **`road_network_edges_pgr.cost` stays pure metres**, same invariant as plan 01 and
   `api_plans/STATUS.md` `[elevation]`. `Path.Meters`, duration, grade and fares are
   unchanged in meaning; only the chosen node/edge sequence can change.
3. **Only via-node restrictions are supported** (`from` way + `via` node + `to` way, the
   common OSM form). Way-via restrictions (multi-edge `via` way) and conditional
   restrictions are rejected at import with a reported count, never mis-applied.
4. **`only_*` and `no_*` semantics are exact:** `no_*` forbids one transition
   (approach-edge + via-node + exit-edge); `only_*` forbids every other exit from that
   approach at that node. Restrictions with `except` covering motor vehicles are ignored
   (no restriction for car routing); unknown manoeuvres skip with a report.
5. **Fail-closed on invalid restriction data when the flag is on.** Restriction rows
   referencing missing edges/vertices, or a via node not incident to both the from and to
   pgr edge, fail graph load with the offending row id and an actionable re-import hint.
   Never silently drop a restriction (that would serve an illegal turn).
6. **Flag:** reuse `FEATURE_ROUTING_RIGHT_OF_WAY_ENABLED` (or a split
   `FEATURE_ROUTING_TURN_RESTRICTIONS_ENABLED` default off if owners want independent
   rollout; either way boot-time global-only, `/version`-exposed, off = plan 01 behaviour
   exactly).
7. **Wire contract and apps unchanged.** Same route JSON, same polyline slicing (geometry
   plan), same snap/coverage/estimate rules; no client work.

## 2. Current state

| Fact | Evidence |
| --- | --- |
| Importer strips restriction relations before osm2pgrouting: the pre-filter only matches `nwr/highway`, `nwr/cycleway`, `nwr/tracktype`, `nwr/junction`. | `scripts/import-road-network.sh:317-318` |
| osm2pgrouting loads ways/nodes only — no relation/turn-restriction table exists; nothing in the schema stores restrictions. | `scripts/import-road-network.sh:556-564`; migrations `011`/`013`; repo-wide grep `restriction` → no routing code |
| Engine A* is node-state: `cameFrom`/`gScore` keyed by node id; no approach state. | `internal/routing/routing.go:442-503` (`routeBetween`), `reconstructWeighted` lines 511-535 |
| Partial-edge routing (`RouteEdgeSnapped`) runs its own node-based search over the same graph. | `internal/routing/edgesnap.go` (`routeBetweenSnaps`, `edgeSegmentMetrics`, around lines 302-475) |
| Plan 01 provides directed adjacency, `Edge.Oneway`/`Class`, `edgeGeom` direction flags, `osm_way_id` and the loader/flag seam. | `api_plans/01_[routing]_right_of_way.md` |
| Geometry plan provides canonical `road_edges.id == ways.gid` identity and arc-length polyline slicing. | `api_plans/[routing]_road_geometry.md` |

## 3. Locked design decisions

### 3.1 Schema (new migration)

New table (fresh-start, additive; no existing table writes):

```sql
CREATE TABLE road_turn_restrictions (
    region_id    TEXT NOT NULL,
    id           BIGSERIAL NOT NULL,
    from_edge_id BIGINT NOT NULL,
    via_node_id  BIGINT NOT NULL,
    to_edge_id   BIGINT NOT NULL,
    kind         TEXT NOT NULL CHECK (kind IN ('no', 'only')),
    manoeuvre    TEXT,               -- informational (e.g. no_left_turn, only_straight_on)
    PRIMARY KEY (region_id, id),
    FOREIGN KEY (region_id, from_edge_id) REFERENCES road_network_edges_pgr (region_id, id),
    FOREIGN KEY (region_id, via_node_id)  REFERENCES road_network_vertices_pgr (region_id, id),
    FOREIGN KEY (region_id, to_edge_id)   REFERENCES road_network_edges_pgr (region_id, id)
);
CREATE INDEX ... ON road_turn_restrictions (region_id, via_node_id);
```

(Confirm the exact composite PK/FK shape against `011`/`013` before writing; drop order
stays `restrictions → edges → vertices` in the importer's region wipe.) Edge ids are
`road_network_edges_pgr.id` (== `ways.gid`, stable per region); via node is
`road_network_vertices_pgr.id` (== `ways_vertices_pgr.id`). Duplicate restriction rows are
allowed (multiple `only_*` at the same approach are all retained); a `no_*` row with the
same triple as another is idempotent at load.

### 3.2 Importer

- Add `r/type=restriction` to the `osmium tags-filter` invocation so restriction relations
  (and their referenced ways/nodes) survive the pre-filter. Confirm the installed osmium
  keeps relation members with the current flags; if it needs `--add-referenced`/similar,
  add it and document.
- osm2pgrouting does not import relations. Add a dedicated extraction step run by
  `scripts/import-road-network.sh` (before dropping the raw `ways` tables): either a small
  new Go command (e.g. `cmd/osmtool`) reading the filtered extract via `osmium`/XML, or an
  `osmium export`/`cat` pass parsed by that command. It emits normalized rows and feeds a
  psql copy into `road_turn_restrictions`. Keep it idempotent per region (`DELETE` region
  rows in the wipe, insert in `copy_data`).
- Resolution rules (using OSM ids preserved from `ways`/`ways_vertices_pgr`; plan 01 adds
  `osm_way_id`, plus `source_osm`/`target_osm` from `ways` if needed):
  - `from`/`to` way OSM id → the pgr edge (`ways.gid`) whose `osm_id` matches **and** whose
    source or target is the via pgr vertex (a split OSM way becomes several pgr edges; pick
    the one incident to via). Ambiguous/missing → unresolved (report + skip; not a row).
  - `via` node OSM id → `ways_vertices_pgr.id` via its `osm_id`.
  - Normalize restriction value: `no_*` → `kind='no'`, `only_*` → `kind='only'`; skip
    `restriction:conditional`, way-via members, and `except` containing `motorcar`/
    `motor_vehicle`/`psv` as per policy; log counts by reason.
- Extend the post-import integrity report: restrictions read / resolved / skipped by reason
  (missing via, way-via, conditional, except, duplicate). Print the resolved count per
  region; zero restrictions for a region is valid (not an error) but reported loudly.
- `--force`/normal import path and `--skip-osm2pgrouting` parity: if the raw `ways` table is
  gone, `--skip-osm2pgrouting` must re-extract restrictions from the source extract or
  clearly document that restrictions require the normal/`--force` path. Prefer requiring the
  source extract (it is the only relation source) and fail with a clear message if absent.

### 3.3 Loader (`internal/repository/navigation_repo.go`)

- New `loadRegionTurnRestrictions(db, regionID)` called from `loadRegionGraph` alongside
  nodes/edges, same pool/region; maps rows into `routing.TurnRestriction`.
- Validate each row: from/to edge exist in the region edge set, via vertex exists, via is an
  endpoint of both from and to edges; invalid row → graph-load error naming row id/region
  with re-import hint (fail-closed per decision 5).
- Flag off: do not query the table (old loader path; plan 01 undirected/directed behavior
  without restrictions).
- Flag on and table missing/columns missing → graph-load error (actionable message), same
  security/error split as plan 01.

### 3.4 Engine (`internal/routing`)

- Add `TurnRestriction{FromEdgeID, ViaNodeID, ToEdgeID, Kind}` and a graph option/constructor
  (`NewGraphWithOptions(nodes, edges, opts…)` or equivalent) so existing `NewGraph(nodes,
  edges)` callers/tests stay valid with no restrictions.
- Build a per-node transition lookup (compact maps keyed by (via node, from edge) →
  forbidden exit edges and/or "only these exits") once in graph build; immutable thereafter.
- **State-expanded A***: state = incoming directed edge (equivalently
  (node, incoming edge id) or a directed-edge index); transition from state `e_in` at node
  `v` over outgoing edge `e_out` is allowed unless a `no` rule matches `(from=e_in,
  via=v, to=e_out)` or an `only` rule at `(v, e_in)` names a different exit. Start state
  has no incoming edge (no restriction applies at the start vertex); goal acceptance is on
  reaching the goal node/endpoint (any incoming state). Reconstruct the edge sequence and
  node sequence; `Path.Nodes` and all `Path` telemetry keep their current meaning (meters,
  cost, duration, ascent/descent accumulated per traversed edge, grade model unchanged).
- `routeBetweenSnaps` (`edgesnap.go`): enter the first edge from the snap projection; the
  approach state at the first junction is the partial/first edge, so restrictions apply at
  the junction where the next edge is chosen. Exit edge ends mid-edge: restriction applies
  when entering it, not at the snapped goal point. Same-edge direct candidate is unaffected
  (no junction). Start = goal vertex edge cases must not apply a self-restriction.
- Elevation weights compose unchanged on each transition (`weightedEdgeCost` + class factor
  from plan 01); heuristic admissibility unchanged because restrictions only remove
  transitions (they never lower cost).
- `Expanded` counts states; keep deterministic tie-breaking (edge id order) for reproducing
  snap/route tests. Memory: restriction maps are empty for regions with none; state maps
  are per-route (as today's node maps are).
- No-legal-route on a covered graph (e.g. a one-way + restriction dead-end) → `ErrNoRoute`
  → service 500 (never `is_estimate`), same as plan 01's directed-route rule.
- Optional pgRouting engine path ignores restrictions; served edge-snap routes always run
  native (existing fallback), which is the authoritative path — document, no parity work.

### 3.5 Config / features / service

- Flag parsing/plumbing as in plan 01 (shared or separate flag per decision 6), boot-time
  graph construction, `/version` + admin features exposure.
- Service/handler/OpenAPI unchanged; verify `ErrNoRoute` → 500 mapping and wire shape tests.

## 4. Implementation map

| Area | Files / symbols |
| --- | --- |
| Schema | new migration `054_...up.sql` (+ `.down.sql` doc) creating `road_turn_restrictions`; update wipe order in importer; migration head in `AGENTS.md` |
| Importer | `scripts/import-road-network.sh` (filter `r/type=restriction`, extraction/resolution step, region wipe + insert, integrity report); new helper command under `cmd/` if chosen |
| Engine data | `internal/routing/routing.go` (`TurnRestriction`, graph option, transition index, `NewGraph`); `routing.go`/`edgesnap.go` search rewrite to edge-state A* |
| Repo load | `internal/repository/navigation_repo.go` (`loadRegionTurnRestrictions`, validation, fail-closed, flag branch) |
| Config/features | `internal/config/config.go`, `internal/features/*` (if a separate flag is chosen) |
| Service/handler | Verify only (`internal/service/navigation.go` route paths, error mapping) |
| Tests | `internal/routing/*_test.go` (state search, partial edges, brute-force reference), repository integration fixture, importer fixture/gate, service contract tests |
| Docs | `RIDER_API_GUIDE.md` only if routing prose changes (no schema change), `AGENTS.md`, `skills/road-routing/SKILL.md`, `api_plans/STATUS.md` on landing |

## 5. Tests (required)

**Unit — engine**
- Each restriction kind: `no_left_turn` blocks the specific approach+exit, leaves other
  approaches and straight-through traffic intact; `only_straight_on` blocks every other
  exit from that approach but leaves other approaches free; multiple `only_*` rows on one
  approach allow exactly their union; duplicate rows are idempotent.
- U-turn restriction (`from == to` edge) blocks the U-turn but not continuing forward.
- Directed one-way (plan 01) + restriction composition: restriction referencing a direction
  that is already forbidden is inert.
- Start/goal mid-edge on a restricted approach: restriction applies at the junction after
  the partial edge; goal mid-edge after a restricted turn is still reached; same-edge direct
  ignores restrictions; start vertex with no incoming edge applies no restriction.
- No legal route (all exits restricted / dead-end) → `ErrNoRoute`; optimal route chosen by
  weighted cost with restrictions vs brute-force reference; `Path.Meters` stays true metres
  and `Cost`/`DurationS` consistent.
- Zero restrictions (and `NewGraph(nodes, edges)`) reproduce every existing routing/snap
  test bit-for-bit.

**Repository / integration**
- Migration applies on fresh DB; seeded restriction rows load into graph; invalid
  (dangling edge, via not incident to approach/exit) fails graph load with row id/region;
  flag off does not touch the restriction table; flag on with missing table fails closed.
- Importer fixture (synthetic small OSM XML with a `type=restriction` relation split across
  ways): resolves to the correct pgr edge ids/vertex id; way-via/conditional/except cases
  reported as skipped, not inserted; repeated import is idempotent per region.
- Live routing smoke on a region with restrictions: a route whose shortest path crosses a
  banned turn chooses the legal detour; service returns 500 (not estimate) when no legal
  path exists; response JSON shape unchanged.

**Benchmarks / sizing**
- Extend `internal/routing/benchmark_test.go`: state-expanded A* vs node-based on the
  lattice and on a restriction-heavy fixture; measure expanded states/time/memory; record
  before/after numbers in `api_plans/STATUS.md` on landing. Acceptance: route search stays
  within the plan's measured budget or a documented, owner-accepted delta; graph build is
  O(edges + restrictions).

## 6. Contract / docs

- Wire unchanged: no new fields, codes or app changes; ready polyline follows the legal
  path (plan 01 + geometry slicing), totals stay metres/seconds, estimates/coverage rules
  unchanged.
- Update `AGENTS.md` routing section, `skills/road-routing/SKILL.md` (restriction table,
  importer filter/step, re-import + restart requirement, flag name/default, fail-closed
  validation) and `api_plans/STATUS.md` on landing.
- If the shared flag is split, document both flags in `RIDER_API_GUIDE.md` env section and
  `/version` features payload expectations.

## 7. Non-goals

- Way-via restrictions, conditional restrictions, time-based/vehicle-class-specific
  restrictions, `except` classes beyond the motorcar policy; no per-turn penalties/delays
  beyond hard prohibition (no signal/stop model).
- No turn-by-turn/maneuver/instruction wire fields, no client changes.
- No pgRouting `pgr_trsp`/restriction-table parity; no elevation/duration model change; no
  pricing/dispatch formula change beyond following the returned route distance/duration.
- No historical backfill; existing regions must be re-imported to gain restrictions.

## 8. Runbook after implementation (existing DBs)

```bash
# 1. Apply migrations (startup), then re-import each region to extract restrictions.
./scripts/import-road-network.sh --region cr-sj --force
# 2. Backfill elevation again for the re-imported vertices.
./scripts/import-elevation.sh --region cr-sj
# 3. Restart the API with the flag on; the cached graph includes restrictions.
FEATURE_ROUTING_RIGHT_OF_WAY_ENABLED=true make run
# A region with zero OSM restrictions still imports (empty table) and routes plan-01-style;
# the integrity report prints resolved/skipped counts.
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
