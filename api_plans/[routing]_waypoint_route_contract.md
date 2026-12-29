---
tag: routing
depends_on: ["landed region-scoped routing + NavigationService.GetItineraryRoute (STATUS.md [routing])"]
status: open
---

# Routing: server-owned ordered-waypoint route endpoint

Expose the existing itinerary route composition as a first-class public contract so
riders, drivers and pricing share one route authority instead of the rider app
stitching up to 9 two-point `GET /navigation/route` responses.

## Contract (locked)

- Add `POST /api/v1/navigation/route` (additive; keep existing `GET` two-point
  route unchanged for compatibility):
  - Auth: same bearer auth + general API rate limiter as the existing
    navigation group. Read-only computation: no `Idempotency-Key`, no response
    cache, `Cache-Control: no-store` (live graph).
  - Request body: same coordinate/ordered-stops shape as
    `POST /estimates/price` / `POST /rides`: `pickup_lat/lng`,
    `dropoff_lat/lng`, ordered `stops[]` (same `coordinateStopsRequest` /
    `stopInputs` / `BuildItinerary` validation and `RIDE_MAX_STOPS` cap).
  - Handler builds the ordered waypoint list and calls
    `NavigationService.GetItineraryRoute` once over `[pickup, ...stops,
    dropoff]`. It drops the `BuildItinerary` destination sentinel row (the
    top-level dropoff is passed explicitly); client-supplied
    `kind:'destination'` stays rejected by existing validation (422).
  - Response: existing route fields only — `polyline`, `total_distance_m`,
    `total_duration_s`, `total_ascent_m`, `total_descent_m`,
    `elevation_aware`, `is_estimate`. **Do not add `legs[]`**: map consumers do
    not need per-leg fare/route data and `RouteLeg` (ascent/descent) is not the
    estimate leg shape (`distance_fare`/`time_fare`).
  - Error semantics: `400 BAD_REQUEST` malformed JSON (standard `bindJSON`);
    `422 VALIDATION_ERROR` invalid coordinates/stops/cap; `500 INTERNAL` hard
    leg/routing error public message stays generic (`failed to calculate
    route`), with leg index, region/datasource, snapped vertex IDs/distances
    attached only as the logged cause. Data-gap/estimate legs collapse to one
    whole-itinerary `200 is_estimate` response (all-straight geometry/totals),
    never partial geometry. Polyline endpoints pinned to every waypoint in
    visit order.
  - Observability: propagate request context/timeouts through
    `GetItineraryRoute` leg calls; count one itinerary outcome plus existing
    per-leg route observations (document metric shape in
    `docs/observability-and-audit.md`).
- **Pricing parity:** refactor `POST /estimates/price` so it composes
  `GetItineraryRoute` once per request and prices all requested vehicle classes
  from that same `RouteInfo` (no 3× itinerary recomputation). Add parity tests:
  same waypoints ⇒ same polyline/totals/`is_estimate`/aggregate distance as the
  new route response. Keep existing `GET /navigation/route` two-point behavior
  and rate/cost semantics unchanged.
- Update swagger annotations/DTO, regenerate canonical `docs/openapi.{json,yaml}`
  via swag + `cmd/openapi`, regenerate generated client via `npm run api:generate`,
  update `RIDER_API_GUIDE.md`, and pass `npm run api:check`.
- On landing: condense this plan into `api_plans/STATUS.md` `[routing]` and
  delete this file.

## Tests / verification

- Handler/service tests: multi-stop route passes exact waypoints; max stops +
  bad coordinates 422; malformed JSON 400; zero stops matches `GET` two-point
  route; hard leg failure 500 with cause context and generic public message; any
  estimated leg or mixed regions returns whole-itinerary estimate with
  all-straight geometry/totals; elevation fields aggregate; legacy GET
  unchanged; route-vs-price parity.
- DB integration regression using the reported San Pedro stop coordinate and
  `TestSelfLoopAndDanglingVerticesAreNotSnapTargets` fixture returns one route
  whose polyline passes through the stop (no `ErrNoRoute`).
- `go test -count=1 ./...`, `go vet ./...`, `make lint`, `npm run api:check`.

## Notes

Recommendation 2 (client stitching hardening) is subsumed by this plan: the
malformed-200 partial-line, endpoint-pinning, tolerance-dedupe and elevation
aggregation issues disappear once clients consume one server response. Rider
keeps only strict defensive response validation (`routeStateFromResponse`
rejects any malformed point or fewer than two finite points) and stale-request
guards.
