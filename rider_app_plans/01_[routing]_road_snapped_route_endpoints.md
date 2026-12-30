---
tag: routing
depends_on:
  - "api_plans/[routing]_road_edge_snapped_routes.md"
  - "landed rider waypoint route, pending stops, trip route state, and person/pickup marker visuals (STATUS.md [routing]/[map])"
status: open
---

# Rider + shared: consume authoritative road-snapped route and ride endpoints

> **Stage 01 of the rider `routing` chain** — depends on the open API road-edge
> contract. Delivers shared `packages/mapkit` snapped-coordinate helpers
> consumed by driver; no app-local duplicate snapping. Owner decisions locked
> 2026-12-29.

## Goal

Make the rider app render and route with the server's road-snapped endpoints:
pickup, dropoff, intermediate stops, and route geometry lie on the road as
returned by the API — no client-invented snapping, no raw off-road connector;
preserve original labels/addresses and honest raw-pin estimates when coverage
is absent.

## Locked decisions

- Server/API is the single snapping authority (nearest road-edge projection);
  apps never compute their own road snap or segment/edge geometry.
- Rider maps use `snapped_lat/lng` (ride/stop payloads) and the snapped route
  polyline when present; when snapped fields are null/estimate, fall back to
  raw coordinates with existing `is_estimate` honesty.
- Original ride/stop `pickup_lat/lng`/`lat/lng` remain the canonical labels,
  addresses, booking/geofence/history data; do not rewrite raw coordinates on
  the client.
- The temporary client-side pickup snap added by commit `73b7e36`
  (`snapPickupToRoad` in `packages/mapkit/src/route.ts` and the marker calls in
  rider `MapView.web.tsx`/`MapView.native.tsx`) is retired/replaced by the
  authoritative snapped coordinates (keep the completed smaller shadowed
  pickup-ring styling from that commit).

## Scope

1. **Shared `packages/mapkit` typed helpers** (exported barrel; consumed by
   driver):
   - structural `SnappedPoint`/`snappedOrRaw(original, snapped)` helpers that
     pick snapped when both finite/in-range, otherwise original; no API-client
     import in mapkit;
   - remove `snapPickupToRoad` + its tests, or reduce it to an explicit
     test-only/legacy helper only if a real estimate fallback needs it (no
     client vertex snapping for ready routes);
   - marker/framing helper accepts snapped pickup/dropoff/stops and route
     geometry without changing labels/accessibility; preserve strict route
     validation, estimate-dashed/no-line honesty, and the pickup ring styling.
2. **Rider payload/state model:**
   - parse additive ride fields `pickup_snapped_lat/lng`,
     `dropoff_snapped_lat/lng` and stop `snapped_lat/lng` defensively
     (nullable/missing = no snapped point; reject malformed pairs/out-of-range);
   - preserve both raw and snapped in ride-stops state/restore/create/sync/
     destination-change paths without losing raw addresses/labels or existing
     stop kind/status/sequence/passed_at semantics;
   - destination change/refresh replaces snapped dropoff with the authoritative
     response; restore/current rehydrates both; old/null snapped fields fall
     back raw.
3. **Rider Home / trip / confirmation flows:**
   - Home map pickup/dropoff/stop markers use snapped coordinates when present
     (fallback raw); route line/endpoints already snapped from API; camera
     framing/locator includes the snapped marker/itinerary points; Home
     composer text/inputs keep raw labels and selected points; re-quote uses
     raw request inputs (server snaps) and updates snapped display;
   - confirmation sheet/labels remain raw-address displays; no changed copy or
     selectors; no client fare/route math; trip/destination-change/restore/
     stop-progress routes continue to use the server waypoint route with
     snapped geometry and existing stale/error/ETA ownership;
   - matching/active-trip maps use snapped pickup/dropoff/stop markers and
     route geometry; raw labels/addresses and ETA behavior unchanged.
4. **Stories/fixtures/contracts/e2e:**
   - update rider composition fixtures/story snapshots for snapped vs raw
     fallback states (where baseline changes are intentional; capture scoped
     baselines after verification);
   - `design/specs/e2e-contract.md`/`flows.md`: document snapped marker/route
     behavior, raw fallback on estimate/uncovered, and remove old pinned-raw
     endpoint assumptions;
   - rider-core Playwright assertions using intercepted route/ride fixtures:
     ready route polyline starts/ends at snapped road points, markers render
     snapped coordinates (not raw), labels/addresses stay raw, uncovered
     estimate uses raw pins; preserve all existing request-confirmation/stops/
     restore/route-retry tests.
5. **Tests/gates:** mapkit helper/selector tests, rider parser/state/restore/
   destination tests, map component/marker/framing tests (web + native mocks),
   unit suite, lint, design parity, build apps, targeted Playwright rider-core,
   API contract check; no Android-only claim without emulator verification.

## Out of scope

- API graph snapping/persistence/route contract (API plan); driver app adoption
  (driver plan); changing geofence/arrival semantics, labels/addresses,
  fare/quote math, stop progress semantics, or request confirmation copy.
