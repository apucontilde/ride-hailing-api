---
tag: tests
depends_on:
  - "landed rider stages 02/03/04 + road-snapped endpoints waypoint route, pending-stop markers, active-trip route/framing and snapped display markers (rider_app_plans/STATUS.md)"
  - "landed driver post-accept stop route + pending-stop rows/markers/pass-stop/waypoint ETA (driver_app_plans/STATUS.md)"
status: open
---

# Cross-app: route-through-stops regression gate

> **Cross-app `tests` gate stage 01** — the API waypoint-route and pending-stop
> plans and rider stages 02/03/04 + road-snapped endpoints landed (`api_plans/STATUS.md`, `rider_app_plans/STATUS.md`);
> the driver `routing` stage 01 prerequisite has landed (`driver_app_plans/STATUS.md` `[routing]`). Owner plans own their
> unit tests; this plan owns cross-app E2E/contract gates and immediate STATUS truth corrections.
> Partial coverage already landed in `f29ea84` (driver multi-stop stop rows/markers/pass-stop
> Playwright e2e, offer snapshot/missing fixtures, rider confirmation/waypoint
> destination-retry), and the restored active-ride route retry/error spec plus the cross-app
> route-through-stops/geometry/privacy/honesty Playwright assertions are in the tree (targeted
> isolated-port runs green); Android Maestro 2/2 current (2026-12-30). Remaining: final-tree full
> verify.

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
  aggregate parity covered by landed API tests (`api_plans/STATUS.md` `[routing]`).
- Gates: `npm run test:unit`, `npm run lint`, `npm run design:parity`,
  `npm run visual:baselines`, `npm run build:apps && npm test`, `npm run verify`,
  `npm run api:check`; Android Maestro on native Windows host.

## Coverage landed in the working tree (2026-12-29, uncommitted)

- Rider `e2e/specs/rider-core.spec.ts`: Home quote with ordered stops asserts one
  POST waypoint request, ordered stop payloads, the single response polyline
  passing through every stop point, one map marker per stop + single destination;
  8 stops asserts exactly one waypoint route POST (no per-leg GET storm) with all
  8 stop coordinates in the response geometry; in-progress destination change
  after a passed stop asserts the waypoint POST sends only the remaining pending
  stop (no passed stop, no destination sentinel) with matching response geometry;
  existing estimate/outage, confirmation-stops, destination-change retry and
  restored-active-ride route+retry assertions preserved. No new selectors were
  required (uses existing contract selectors, shared marker `aria-label`s and
  request/response geometry).
- Driver `e2e/specs/driver-core.spec.ts`: multi-stop `in_progress` asserts
  request + response geometry through pending stops in sequence order, destination
  once (never duplicated as a stop in rows/markers), pass-stop removal from rows,
  markers and route geometry; route estimate asserts API geometry behind the same
  estimate banner, route duration as ETA (never 300), no retry; route outage
  asserts Retry + no polyline and recovery; offer snapshot uses a ride with a real
  intermediate stop and asserts only the count is shown with no stop
  address/coordinates, no route preview and no pre-accept stop/route fetch.
- `e2e/maestro/driver-core.yaml` adds destination-not-duplicated assertions
  (`driver-trip-stop-3` / `driver-map-marker-stop-3` absent, destination marker
  present). Android Maestro 2/2 current on the native Windows host (2026-12-30).
- Targeted verification (isolated ports 9199/9191/9192 against `cmd/e2eserver`):
  new rider tests 3/3 green; new/extended driver tests 4/4 green; rider
  confirmation + restored-route + estimate/outage 4/4 green; targeted shared
  package/route unit tests 8 files / 72 tests green.

## Remaining

- Full `npm run verify` / final-tree visual confirmation (current-tree visual gate is
  170 stories / 680 captures / 0 audit failures; no single full `npm run verify` log claimed).
- Driver `routing` stage 01 landed in `driver_app_plans/STATUS.md` (`[routing]`; Android Maestro
  2/2 current 2026-12-30); this cross-app gate's remaining item is the final-tree full verify.

## Verification

- Playwright rider/driver suites green against `cmd/e2eserver`;
  `npm run verify`; Maestro on Windows host for changed flows; STATUS wording
  matches shipped guarantees after each landing.
