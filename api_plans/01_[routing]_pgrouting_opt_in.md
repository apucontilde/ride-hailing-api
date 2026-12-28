---
tag: routing
status: open
depends_on: ["[features]_opt_in_feature_flags.md"]
---

# API: pgRouting opt-in via shared feature flags (stage 01)

## Goal

Replace the special-case global `ROUTING_ENGINE=pgrouting` switch with the same default-off
feature-flag/region-override model used for tips. `native` remains the default and permanent fallback;
a region opts into pgRouting only when its feature flag resolves enabled **and** the pgRouting
extension is actually available for that region's datasource.

## Decisions

- **Default off:** `FEATURE_PGROUTING_ENABLED=false`; native A* is the default engine. Remove the
  old `ROUTING_ENGINE=pgrouting` special-case path rather than keeping two global switches.
- **Shared plumbing:** reuse `[features]_opt_in_feature_flags.md`'s `region_features` table and
  resolver under feature key `pgrouting`. Resolution: explicit `region_features` row overrides the
  env default; otherwise the env default applies.
- **Per-region gate:** resolve the feature for the routing region; only use pgRouting when both the
  flag is enabled and `pg_extension` contains `pgrouting` on that region's datasource pool. If the
  extension is absent, log the existing fallback warning and use native. Boot must never fail.
- **Capability exposure:** `GET /api/v1/version` includes `features.pgrouting` (global default and
  region overrides) for consistency/operability, even though rider clients do not act on it.
- **No long-lived global engine choice:** engine selection is per resolved `routing_regions` region,
  not one process-wide `RoutingRepository`.

## Implementation

1. **Config cleanup**
   - Add `FEATURE_PGROUTING_ENABLED` parsing (fail-closed false; default `false`) as part of the
     shared feature config.
   - Remove/replace the `RoutingEngine` field/env use in `internal/config/config.go`; update tests,
     docs, and any `ROUTING_ENGINE` references in `api_plans/STATUS.md`, `AGENTS.md`, config tests,
     routing tests, and commands. Do not retain a second global `ROUTING_ENGINE=pgrouting` path.
2. **Composite region-aware repository**
   - Keep `NativeNavigationRepo` as the default implementation and `PGRoutingRepo` for enabled
     regions.
   - Add a delegating `NavigationRepository`/`Snap`/`RouteInRegion` wrapper that:
     - keeps `RegisteredRegions()` from the region registry;
     - keeps pre-region `GetShortestPath` on native (legacy contract);
     - routes `RouteInRegion(regionID, datasource, ...)` to pgRouting for enabled regions and to
       native otherwise;
     - chooses the datasource pool for the extension check (never assume the local DB has the
       extension when the region points at a remote datasource), caches the availability result
       safely, and falls back to native with the existing boot/log warning on missing extension;
     - retains `ROUTING_SNAP_RADIUS_M`, elevation behavior (`ROUTING_ELEVATION` + native), and
       `ROUTING_MAX_REGIONS_IN_MEMORY` semantics.
   - For a region with pgRouting enabled but extension missing, degrade only that region to native;
     other enabled regions with the extension still use pgRouting.
3. **Capability endpoint**
   - Feed `pgrouting` from the same feature resolver used by `/api/v1/version` in
     `[features]_opt_in_feature_flags.md`; include region overrides in the payload; document in
     `RIDER_API_GUIDE.md`.
4. **Tests**
   - Unit tests: env default false/garbage false; region override true/false/absent precedence;
     composite router selects native when disabled or extension absent, pgRouting only when enabled
     and extension present; `GetShortestPath` stays native; region isolation.
   - Integration/routing tests: fake/stub extension availability or real Postgres where available;
     migrate any existing `ROUTING_ENGINE=pgrouting` test to the new flag; preserve native default
     and elevation configuration tests.
   - `/api/v1/version` response test for `features.pgrouting`; no rider app capability dependency.
5. **Docs/plan updates**
   - Update `api_plans/STATUS.md` [routing] rows and any `ROUTING_ENGINE` references; update
     `AGENTS.md` routing config docs if permitted; record the removed special-case env in the plan
     landing notes.

## Acceptance criteria

- No code path selects pgRouting solely from a global `ROUTING_ENGINE=pgrouting` env value.
- Native is the default for every region with no override; per-region flag works only when the
  extension exists in that region's datasource; missing extension always falls back to native with
  a warning and no boot failure.
- `GET /api/v1/version` exposes `pgrouting` feature state through the shared resolver.
- All routing/config/benchmark tests pass without assuming pgRouting is installed.

## Verification

```bash
gofmt -w internal tests && go vet ./...
go test -count=1 ./...
make lint
make test-integration
make benchmark
```
