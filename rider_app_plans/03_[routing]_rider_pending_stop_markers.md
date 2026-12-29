---
tag: routing
depends_on:
  - "api_plans/[rides]_pending_stop_progress.md"
  - "02_[routing]_rider_waypoint_route.md"
status: open
---

# Rider: typed stop selectors, pending-only on-trip route and markers

> **Stage 03 of the rider `routing` chain** — depends on the open pending-stop
> API plan and rider stage 02. The shared stop-selector module consumed by
> driver is already landed in `packages/mapkit/src/routeStops.ts` (see
> `rider_app_plans/STATUS.md`); remaining work is the rider app integration
> below (state kind/status, destination-excluded markers, pending-only route,
> WS stop-progress reconciliation and tests).

## Scope

- Add `packages/mapkit/src/routeStops.ts` (exported from
  `packages/mapkit/src/index.ts`), structural types so mapkit stays free of
  generated-client import:
  - `RideStopLike { id?, sequence, kind, lat, lng, address?, status?: 'pending'|'passed', passed_at? }`
  - `intermediateStops(stops)` = valid-coordinate stops with `kind !== 'destination'`
    (never positional `slice(0,-1)`);
  - `pendingStops(stops)` = intermediate stops with `status !== 'passed'` (missing
    status treated as pending for legacy payloads only; API contract always
    sends it);
  - `routeWaypoints(stops, destination)` = pickup/current origin → pending
    intermediate stops in sequence order → destination;
  - `markerStops(stops)` = pending intermediate stops only (destination rendered
    once by dropoff marker).
- Preserve `ModelRideStop.kind`/`status` in rider ride state (or derive typed
  selectors before `MapPoint` conversion); stop passing destination-inclusive
  `rideStops` as Home/TripScreen stop markers. TripScreen receives `markerStops`;
  Home composer keeps intermediate stops.
- Rider on-trip map route uses server waypoint route with pending route waypoints
  (passed stops removed); route origin stays pickup unless product locks
  current-driver origin separately (see rider trip state plan).
- Consume `ride.stop_progress` WS updates/additive stop fields to update pending
  statuses monotonically; do not infer progress from rider GPS.
- Tests: package selector tests (destination sentinel, invalid rows, passed
  stops, sequence order, legacy missing status), rider state/marker tests (no
  duplicate destination marker, passed stop disappears), on-trip route request
  waypoints exclude passed stops, WS stop progress reconciliation monotonic.

## Verification

- `npm run test:unit`, `npm run lint`, `npm run design:parity`,
  `npm run visual:baselines`, `npm run verify`.
