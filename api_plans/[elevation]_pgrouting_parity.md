---
tag: elevation
depends_on: ["pgrouting engine + elevation columns (STATUS.md, landed)"]
status: deferred
---

# pgRouting / native elevation parity (Item C of the retired duration/API-surface plan)

> **Unnumbered** — it depends only on landed capability (the pgRouting engine is wired; the
> `elevation_m` column and cost model are landed), not on any open plan
> (`skills/plan-management/SKILL.md`). It replaces Item C of
> `01_[elevation]_duration_and_api_surface.md`, which has been deleted as landed. **Low priority**
> per plan 03's recorded gate: native A* is the permanent production default and pgRouting is
> global opt-in behind `FEATURE_PGROUTING_ENABLED` (default false; selected per region only when the
> extension is present on that datasource).

## The divergence (already logged, not fixed)

With `FEATURE_PGROUTING_ENABLED=true` and the extension installed on a region's datasource,
`pgr_dijkstra` reads `road_network_edges_pgr.cost`, which is **pure meters**, so it returns the
flat-optimal route while the native engine returns the elevation-aware one (elevation cost/duration
remains inert on pgRouting-routed regions). Same OD pair, two deployments, two answers. Native A*
stays the permanent default/fallback, and the composite repo logs a fallback warning when the flag
is on but the extension is unavailable
(`internal/repository/composite_routing_repo.go:223-236`); keep native as the default and the
flag opt-in.

**Do not** fix this by writing a weighted `cost` into `road_network_edges_pgr`. That column is the
meters contract `total_distance_m`, the fare, and pgRouting's own `agg_cost` all depend on
(STATUS.md invariant: never "fix" `road_network_edges_pgr.cost`).

## The clean fix (when/if parity is wanted)

Costs are computed by a **separate backfill script that is then referenced by `import-osm`** —
not inline in the importer, and not a weighted `cost`.

1. **Migration** (append-only, next free numeric prefix; the `011` table has **no** `reverse_cost`
   — verified `internal/database/migrations/011_create_routing.up.sql:17-22`) adds:
   ```sql
   ALTER TABLE road_network_edges_pgr
     ADD COLUMN IF NOT EXISTS reverse_cost       DOUBLE PRECISION;  -- meters, reverse
   ALTER TABLE road_network_edges_pgr
     ADD COLUMN IF NOT EXISTS cost_ascent        DOUBLE PRECISION;  -- metres + w*ascent, fwd
   ALTER TABLE road_network_edges_pgr
     ADD COLUMN IF NOT EXISTS reverse_cost_ascent DOUBLE PRECISION; -- metres + w*ascent, rev
   ```
   `reverse_cost` and the ascent columns are needed because the reverse direction must be priced
   separately; plan 03 explicitly forbade an `edges_sql` that references a `reverse_cost` that
   does not exist.
2. **Second edges SQL** — an `elevationAwareEdgesSQL` constant beside `edgesSQL`
   (`internal/repository/pgrouting_repo.go:19`), selecting `cost_ascent` / `reverse_cost_ascent`
   with `WHERE cost_ascent IS NOT NULL`, **selected by the same elevation flag** as the native
   path. Add a matching region-scoped variant beside `regionEdgesSQLFmt` (`:52`).
3. **Backfill script** — a new script that computes `reverse_cost` and the ascent costs from the
   vertices' `elevation_m` + the cost weights, idempotent and coverage-gated, **referenced from
   `scripts/import-road-network.sh`** so a fresh import populates it. Run it after
   `make import-elevation` (the importer never writes elevation columns; the graph holds `EleM`
   loaded at boot — restart the API after a backfill).
4. **Verification** — the same OD pair routed through both engines with elevation on, compared,
   and the expected difference documented rather than papered over; a parity tolerance test.

## Why deferred

Plan 03's benchmark gate kept `native` (~163,000× faster than pgRouting on the `hop` workset) and
STATUS.md records native as the permanent default with pgRouting global opt-in. Parity is therefore
a documentation problem now and a migration problem only if pgRouting ever returns to being a
city-hop engine. Until then documenting the divergence (with native default / pgRouting opt-in) is
the whole deliverable.
