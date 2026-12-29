---
tag: routing
depends_on:
  - "api_plans/[routing]_waypoint_route_contract.md"
  - "api_plans/[rides]_pending_stop_progress.md"
  - "shared route/framing + stop-selector helpers (../rider_app_plans/STATUS.md)"
  - "../rider_app_plans/03_[routing]_rider_pending_stop_markers.md"
status: open
---

# Driver: post-accept stop display, stop-aware route and pending stop markers

> **Stage 01 of the driver `routing` chain** — depends on the API waypoint route
> + pending-stop plans and the shared package exports delivered by rider stages
> 01/03. It consumes `packages/mapkit` exports only, never rider app files.

## Scope

- **Pre-accept privacy (locked):** offer sheet uses only
  `api_plans/[offer]_driver_offer_snapshot.md` `stops_count`; no pending-offer
  REST read or stop coordinates/fetch before accept. Coordinate with open
  `01_[offer]_ride_offer_snapshot.md`; stop route work starts at accept.
- **Post-accept stops:** parse/load ride stops from accept response/ride detail
  (typed `kind`/`status`), fail honestly (no silent direct pickup→dropoff route)
  if stops load fails; exclude destination sentinel from stop markers.
- **Show every pending stop (locked 2026-12-29):** the driver must actually
  see each stop after accept, not just route through it:
  - Before `in_progress` (enroute/arrived): no intermediate stop markers or stop
    preview rows (locked 2026-12-29); only pickup and dropoff are shown.
  - In `in_progress`: `TripScreen` renders an ordered stop list in the trip card
    containing every pending intermediate stop in `sequence` order (row label
    `Stop N` + stop address/label when present; next pending stop marked as
    `Next stop`). Each row has a stable selector
    `driver-trip-stop-<sequence>` under a `driver-trip-stops` list root. Passed
    stops disappear from the list and map after the authoritative stop-pass
    response or `ride.stop_progress` frame; the destination sentinel is never a
    stop row or marker.
  - The trip card list and map markers use the same shared
    `packages/mapkit/src/routeStops.ts` selectors (`pendingStops` /
    `markerStops`) so list order and visible map markers cannot drift.
  - Map markers: one visible marker per pending intermediate stop on the driver
    `MapView` (web + native), including stops outside the pickup/dropoff bounds
    via framing; the dropoff marker remains the single destination marker.
- **Route targets:** `apps/driver/src/features/trip/routeTargets.ts` accepts
  ordered waypoints:
  - enroute/arrived: driver current location → pickup (locked 2026-12-29: no
    intermediate stop preview route or markers before `in_progress`);
  - in_progress: pickup/driver origin → pending intermediate stops in sequence
    order → destination; passed stops removed from route/markers as
    `ride.stop_progress` arrives/refetches.
- **Manual pass control (locked 2026-12-29):** the `in_progress` trip screen
  renders an explicit `Pass next stop` button (`driver-trip-pass-stop` selector,
  added to `design/specs/e2e-contract.md` first) calling the generated
  stop-pass operation with a required `Idempotency-Key`; disabled when there is
  no next pending intermediate stop or while busy; inline retryable error; it
  reconciles from the response/WS `ride.stop_progress` and never advances
  through client GPS. Auto geofence assist may also emit `ride.stop_progress`;
  the button remains the manual authority/fallback.
- **Route + ETA:** `useDriverRoute` calls generated `POST /navigation/route`
  once with ordered waypoints instead of two-point GET; route `total_duration_s`
  is the stop-aware route duration (preserve unknown/no-fake-ETA copy and
  `RouteHonesty`; `/estimates/eta` remains only for legacy two-point driver
  phases where route duration is not appropriate; document per-stage source).
  Propagate `is_estimate`/error/retry honesty, no partial line, no GPS progress.
- **Markers/framing:** pass `stops={markerStops}` (pending intermediate only) to
  driver `MapView`; use shared framing helper including stops/route geometry;
  destination has one dropoff marker.
- Selector/contract sync (design gate first): add `driver-trip-stops`,
  `driver-trip-stop-<sequence>`, `driver-trip-pass-stop` to
  `design/specs/e2e-contract.md` and document the stop-list/`Next stop` copy in
  `design/specs/flows.md` before tests depend on them.
- Tests: pure route-target/waypoint selector tests (stage origins, pending/
  passed, destination filtering, invalid stops, no-fix geofence), TripScreen
  stop-list tests (every pending stop row in sequence order, next highlight,
  passed removal, destination excluded, no stop rows before `in_progress`),
  map marker/list parity tests, hook tests for one waypoint request/error/
  estimate/retry, `Pass next stop` button tests (disabled states, required
  idempotency key, error/retry, WS reconciliation), offer privacy test,
  Playwright driver-core accept → in_progress multi-stop route/markers and
  pass-stop action asserting each stop row and marker is visible then the
  passed stop disappears from both, selector contract sync, Maestro Windows
  host.

## Verification

- `npm run verify`, `npm run test:unit`, `npm run lint`, `npm run design:parity`,
  `npm run visual:baselines`, `npm run api:check`; Android Maestro on native
  Windows host.
