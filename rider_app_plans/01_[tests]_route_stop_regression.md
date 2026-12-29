---
tag: tests
depends_on:
  - "api_plans/[routing]_waypoint_route_contract.md"
  - "api_plans/[rides]_pending_stop_progress.md"
  - "02_[routing]_rider_waypoint_route.md"
  - "03_[routing]_rider_pending_stop_markers.md"
  - "04_[routing]_rider_trip_route_state.md"
  - "driver_app_plans/01_[routing]_driver_stop_route.md"
status: open
---

# Cross-app: route-through-stops regression gate

> **Cross-app `tests` gate stage 01** — depends on the open route/stop API,
> rider and driver plans. Owner plans own their unit tests; this plan owns
> cross-app E2E/contract gates and immediate STATUS truth corrections.

## Cross-app gate scope (no duplication of owner unit matrices)
- Playwright rider-core: Home quote with stops draws a polyline passing through
  each stop marker (assert geometry/route coordinates include stop points);
  destination-change route passes pending stops; restored active trip gets route
  + retry; no line on route error; 8 stops uses one waypoint route request (no
  per-leg GET storm).
- Playwright driver-core: accept → in_progress route includes pending stops
  and the trip card shows one row per pending stop in sequence order with a
  visible map marker for each; passed stop disappears from route, rows, and
  markers; destination not duplicated as stop; no intermediate stop rows or
  markers before `in_progress`; route/ETA honesty on estimate/error; offer
  snapshot shows only `stops_count` pre-accept (no coordinates/stop fetch).
- Maestro rider/driver flows updated only where selectors/route assertions
  change; contract sync in `design/specs/e2e-contract.md` if new stable testIDs
  are required (prefer existing route/marker selectors + geometry assertions).
- Cross-app parity assertions: rider/driver waypoint route response/estimate
  banner and pending-stop selectors share the same package logic; route-vs-price
  aggregate parity covered by API plan tests.
- Gates: `npm run test:unit`, `npm run lint`, `npm run design:parity`,
  `npm run visual:baselines`, `npm run build:apps && npm test`, `npm run verify`,
  `npm run api:check`; Android Maestro on native Windows host.

## Verification

- Playwright rider/driver suites green against `cmd/e2eserver`;
  `npm run verify`; Maestro on Windows host for changed flows; STATUS wording
  matches shipped guarantees after each landing.
