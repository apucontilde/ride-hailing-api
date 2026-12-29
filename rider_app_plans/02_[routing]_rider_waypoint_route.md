---
tag: routing
depends_on:
  - "api_plans/[routing]_waypoint_route_contract.md"
  - "shared route response validation + framing helpers (rider_app_plans/STATUS.md)"
status: open
---

# Rider: adopt server waypoint route on Home and trip

> **Stage 02 of the rider `routing` chain** — depends on the open API route
> contract and shared response helpers. Does not depend on pending-stop progress
> and can land before it.

## Scope

- Add generated-client method for `POST /api/v1/navigation/route` in
  `apps/rider/src/services/api.ts` (body = pickup/dropoff + ordered stops; same
  payload shape as price/request).
- Replace `fetchItineraryRoute` leg stitching in
  `apps/rider/src/features/map/route.ts` with one waypoint-route request mapped
  through shared strict `routeStateFromResponse`; delete obsolete multi-leg
  tests, keep error/estimate honesty tests. `useLiveQuote.ts` sends composer
  stops in one route request + price request; stale `alive` guard remains and
  stops issuing price when the effect is stale.
- Trip destination-change/conflict/retry paths (`App.tsx`) call the same single
  waypoint route with server response stops filtered by `kind !== 'destination'`
  (typed selector helper lands in stage 03; until then use a local typed
  `ModelRideStop` filter, not positional slicing). Remove the retry-path
  `MapPoint → fake ModelRideStop` round-trip.
- Remove conditional “if server contract not available” fallback; server
  endpoint is mandatory prerequisite. No partial line: strict response validation
  returns error for malformed/one-point 200 payloads.
- Tests: one route request for N stops + price call; query/body snapshot of
  ordered stops; error clears line and does not call price;
  destination-change/conflict/retry route calls with destination-sentinel stops;
  stale effect/cleanup (including price not dispatched after unmount/stale
  selection).

## Verification

- `npm run test:unit`, `npm run lint`, `npm run api:check`, `npm run verify`.
