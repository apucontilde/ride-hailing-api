---
tag: routing
depends_on:
  - "api_plans/[routing]_road_edge_snapped_routes.md"
  - "../rider_app_plans/01_[routing]_road_snapped_route_endpoints.md"
  - "landed driver stop-route capability (driver_app_plans/STATUS.md [routing]; owner-locked 01 remainder only Android gates)"
status: open
---

# Driver: consume authoritative road-snapped route and ride endpoints

> **Driver `routing` stage 02** — depends on the open API road-edge contract and
> the shared rider stage 01 `@poc/mapkit` helpers. Owner decisions locked
> 2026-12-29.
>
> **Review revision (2026-12-29, owner decisions resolved 2026-12-30):** revised after
> adversarial review to pin malformed snap fallback, exact authoritative payload sources,
> destination-change handling via API WS `PlaceInfo` snapped fields, shared mapkit contract/raw
> route targets, MapView/refresh dependencies, estimate/marker policy, snapped geofence, harness/
> E2E seams, and stories/contracts/tests. Resolved choices are recorded below.

## Prerequisite / sequencing gate

Driver implementation cannot compile typed snapped fields until API chain head lands
migration/fields/wire contract + client regeneration (`npm run api:generate`, `npm run api:check`)
and rider stage 01 lands/freeze shared `packages/mapkit` helper contract. Current
`ModelRideSchema`/`ModelRideStopSchema` lack snapped fields (`packages/api-client/src/generated/schemas.ts:278-290,833-880`);
mapkit exports no snapped helpers (`packages/mapkit/src/index.ts:1-5`), `RideStopLike` raw only
(`routeStops.ts:9-18`), `routeWaypoints` raw (`:59-70`), and `snapPickupToRoad` still exists
(`route.ts:78-104`). API plan must lock pass-stop response `stop` snapped fields and any destination
WS shape/read path before driver surfaces depend on them.

## Resolved owner decisions (2026-12-30)

1. **Malformed snapped pair policy:** snapped pair usable only when both finite/in-range/valid
   (placeholder `(0,0)` policy shared with mapkit); malformed/one-sided/out-of-range snapped pair =
   snapped absent -> raw fallback; never rejects ride, never sets `stopsUnavailable`, never drops
   raw stop row. Top-level raw validation tightens to range consistently where applicable.
2. **Destination-change sync:** API extends destination-change `ride.updated` `PlaceInfo` with
   additive `snapped_lat`/`snapped_lng`; driver parses WS `PlaceInfo` (pickup/dropoff) directly,
   replaces raw+snapped dropoff under ride/version/generation/exited-ride guards, preserves
   intermediate stops, refreshes route/framing, and adds unit/Playwright tests. No detail re-read
   required for snap fields (still refresh detail on stops/auth changes as today).
3. **Authoritative snapped sources:** detail `GET /driver/rides/:id` (accept follow-up/stops retry/
   completion), `GET /driver/rides/current` (restore/reconnect/converge), status/cancel responses
   when parsed, stop-pass nested `stop` response (API plan exposes snapped fields there), and
   additive WS `PlaceInfo` snapped fields on accepted/destination `ride.updated`; preserve snapped
   through stop-progress monotonic merge and omitted-stops merge; ignore absent fields safely.
4. **Estimate/mixed-coverage markers:** when `route.status==='estimate'`, show raw markers for the
   whole itinerary so markers agree with raw estimate line; when ready use valid persisted snapped
   fields else raw.
5. **Geofence/arrival uses snapped pickup:** server arrival/near-pickup geofence and dispatch/route
   ETA use snapped pickup when valid else raw (API plan resolved); update E2E/Maestro arrival
   movement coordinates to snapped pickup with raw fallback test; no accepted divergence remains.
6. **Shared mapkit contract:** flat normalized `{snappedLat?: number; snappedLng?: number}` validity
   / `snappedOrRaw` signature / raw-only `routeWaypoints` guarantee frozen by rider stage 01;
   `snapPickupToRoad` deleted; driver consumes shared helpers only, no duplicate snapping.
7. **E2E fixtures/coordinate seam:** update test-kit/e2eserver fixtures for snapped-ready vs
   raw-estimate shapes (or deterministic Playwright interception); keep raw request-body assertions;
   verify exact marker coords in pure/MapView tests; Playwright asserts request/response/marker
   presence/labels; no coordinate in aria-label unless a documented test-only seam is added.
8. **Storybook/visual:** `DriverTripStates` map side stays decorative; no new driver routing story
   baselines expected unless new fixtures are added; verify existing baselines without unrelated
   recapture; tooling/docs scope defaults applied.

## Goal and locked decisions

Make every driver map/navigation surface use server road-snapped pickup/dropoff/stops and route
endpoints (including snapped driver origin start) while preserving raw labels/addresses, stop
progress rows, pass-stop behavior, and honest raw-pin estimate fallback.

- No driver-local snapping/off-road connector geometry; API route polylines and ride/stop snapped
  fields are authoritative (nearest road-edge projection).
- Pickup/dropoff/stop markers use snapped when valid (estimate route forces raw whole itinerary per
  resolved #4), raw fallback when null/uncovered; stop rows/labels/addresses remain raw; driver live
  vehicle/current-location marker stays actual GPS/WS fix (never snapped); route polyline starts at
  API-snapped origin road projection. Geofence/near-pickup uses snapped pickup when valid else raw.
- Offer privacy unchanged: no pre-accept stop coordinates snapped or raw beyond `stops_count`.

## Scope and contracts

1. **Model/state/parser:** define `RideSnapshot`/`RideStopSnapshot` flat normalized
   `snappedLat/snappedLng` fields and exact wire→model mapping from authoritative sources resolved
   #3 (including WS `PlaceInfo` snapped fields); validity/malformed pair fallback; preserve raw
   `pickup`/`dropoff`/`stops` addresses/kind/status/sequence/passed_at and stop-progress monotonic
   merge; authoritative refresh/destination/WS response replaces snapped fields; omitted snapped
   fields fall back raw without clearing ride/stops; destination top-level dropoff authoritative
   over destination sentinel snap; destination sentinel never passable/row/marker; terminal/cancel/
   sign-out clears snaps. Update `core/model.ts`, `core/stops.ts`, tests.
2. **Routes/ETA:** `routeTargetsForStage` sends **raw** driver origin, raw pickup/dropoff, raw
   pending stops only (`routeWaypoints` raw); no snapped coordinates in request body; `useDriverRoute`
   dependencies contain raw request inputs only — snapped-only hydration/destination-snap refresh
   must not issue route request; refresh triggers stage change, raw endpoint/waypoint change,
   stop pass/removal, driver origin ≥10 m threshold, explicit retry, destination replacement.
   Consume API geometry as-is; one waypoint request per stage/refresh; existing duration ETA
   honesty, estimate/error/retry/no stop preview before `in_progress`; driver-origin raw fix input,
   API-snapped origin appears only in response polyline start; route line starts at snapped origin
   road point; no client waypoint snap math; estimate forces raw whole-itinerary display per resolved
decision.
3. **MapView/markers/framing:** update `mapTypes.ts`/`TripScreen.tsx`/`MapView.{web,native}.tsx`/
   `OnlineScreen` compatibility with explicit resolved display points using shared flat snap
   helper; update keys/deps/marker effects/framing/initial camera to resolved coords, memoize
   marker arrays/framing to prevent churn/locator focus reset; pickup/destination/stop snapped-or-
   raw with estimate forcing raw whole itinerary, one destination marker, pending intermediate stops
   only `in_progress`, passed removed, stable marker testIDs; shared framing/locator includes
   snapped marker/route points and stops outside endpoint bounds; preserve car glyph sizing/
   rotation, heading, current-location marker, 56px targets/accessibility labels (`Pickup`/
   `Destination`/`Stop N`)/token-only styling/no role branches/no app shims; stop rows keep raw
   labels/addresses/order/next-stop/pass-stop; no pre-accept stop display.
4. **Destination-change/stop/status flows:** parse WS `PlaceInfo` snapped fields on destination
   change/accept under ride/version/generation/exited-ride guards, replace raw+snapped dropoff,
   preserve stops, refresh route/framing; stop-pass response parsing preserves snapped fields;
   stop removal triggers route refresh; status/cancel/restore/reconnect/replay guards preserve/
   invalidate snaps correctly; route vs marker offset documented.
5. **Contracts/stories/E2E/tests:** update `design/specs/e2e-contract.md:65-95` and
   `flows.md:37,51-56,105-106` for snapped markers/route/raw labels/estimate raw fallback/
   destination-change flow; update `e2e/helpers.ts` (`roadRoute` fixture), `cmd/e2eserver`/testutil
   mocks, `e2e/specs/driver-core.spec.ts` ready route/stop pass/destination/restore/estimate/offer
   assertions, Maestro explicit changes (arrival movement coordinates use snapped pickup with raw
   fallback test; Android only Windows host); `packages/test-kit/src/fixtures/navigation.ts:4`
   comment; `packages/mapkit/src/route.ts:78-82` stale comment; Storybook unchanged unless new
   fixtures added; unit/MapView/framing/locator tests; gates.

## Tests / verification

- Driver unit: parser valid/malformed/one-sided/non-finite/out-of-range/`(0,0)` snapped pairs (never
  drop ride/row/stopsUnavailable), model/mapping/destination sentinel precedence, merge/restore/
  stop-progress/pass preservation, WS `PlaceInfo` destination/accept parse + guards, route-target
  raw inputs, route-loader one-request/refresh count across snapped-only hydration, destination-
  change sync, marker/framing/locator resolver.
- MapView web/native tests: marker coords resolved snapped/raw with estimate forcing raw whole
  itinerary, labels raw, camera/locator behavior, memoization/no churn; mapTypes/OnlineScreen
  compile.
- Playwright driver-core: ready request body raw + response snapped endpoints/geometry assertions,
  markers rendered snapped-or-raw with defined observation seam, raw labels/addresses, stop pass/
  removal/re-route, destination-change geometry/sync via WS PlaceInfo, driver-origin snapped start,
  estimate raw fallback, offer privacy unchanged, route estimate/outage/retry/ETA honesty
  preserved; arrival geofence uses snapped pickup coordinates with raw fallback test; update
  fixtures/mocks ownership.
- Gates: `npm run api:check`, `npm run lint`, `npm run test:unit`, `npm run design:check`,
  `npm run design:parity`, `npm run build:apps`, targeted Playwright driver-core, `npm run verify`;
  `npm run visual:baselines` (intentional `:update` only if stories change); `npm run test:android`
  only on native Windows host with explicit evidence.

## Out of scope

API snapping/route/persistence contract (API plan), shared helper implementation (rider stage 01),
offer payload/privacy changes beyond consuming existing snapshot fields, rider screens. Geofence/
arrival now uses snapped pickup per API plan resolved; Online/login map surfaces unaffected except
shared MapView compatibility; active ride endpoints live in TripScreen/MapView.
