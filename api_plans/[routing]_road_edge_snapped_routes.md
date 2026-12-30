---
tag: routing
depends_on:
  - "landed region-scoped routing + single-source vertex snap (api_plans/STATUS.md [routing])"
  - "landed ordered-waypoint route contract (api_plans/STATUS.md [routing])"
  - "landed state volume/metadata/check conventions (api_plans/STATUS.md [consistency]/[contract])"
status: open
---

# Routing: road-edge snapped endpoints for every route and persisted ride coordinates

> **Chain head (unnumbered).** Its prerequisites are landed capabilities. Rider
> and driver adoption plans depend on this contract. Owner decisions locked
> 2026-12-29.

## Goal

Make every route endpoint lie on the nearest road, not on the raw request pin:
all routing endpoints (pickup, dropoff, intermediate stops, and driver current
location origin) are projected onto the nearest routable road edge; route
polylines start/end at those projected road points with no off-road connector;
ride records persist and expose both original and snapped coordinates so maps,
routing, navigation, and later product surfaces can use them consistently.

## Locked product decisions (owner, 2026-12-29)

1. **Snap geometry = nearest road-edge projection.** Project the pin onto the
   closest point on a routable road segment, not merely the nearest graph
   vertex/intersection. The projected point must lie on the road edge.
2. **Every routing endpoint is snapped.** Pickup, dropoff, ordered intermediate
   stops, and the driver's current-location route origin are all snapped on all
   route operations (rider quote/trip/destination change/restore, waypoint
   route, fare estimate, driver enroute/trip routes, itinerary legs).
3. **Persist and expose both original and snapped coordinates on rides.** Keep
   the rider-entered/GPS request coordinates and store the snapped road
   coordinates separately; every ride/stop REST/WS/admin/history payload exposes
   both additively. Clients use snapped for route/map endpoints and keep original
   labels/addresses for display.
4. **Change the polyline endpoint contract.** The route polyline now starts and
   ends at the snapped road points (no raw-pin connector segment or off-road
   stub). Raw request pins remain inputs only; update
   `AGENTS.md`/OpenAPI/client/guide/e2e expectations that previously said
   endpoints are pinned to request coords.
5. **No-road coverage keeps the honest raw-pin estimate.** If any required
   endpoint has no road edge within the existing `ROUTING_SNAP_RADIUS_M`
   coverage gate (or mixed-region/cross-region/data-gap conditions apply),
   return `200 is_estimate: true` with the straight-line geometry/totals between
   the **raw** request pins (for multi-waypoint itineraries, straight segments
   through raw request waypoints); never 4xx, never claim snapped road coverage,
   never fabricate a snap.
6. **Geofence/arrival stays unchanged for this slice.** Existing arrival
   geofence continues to evaluate the ride's original pickup coordinates
   (unless a separate product plan changes it); routing/map navigation uses the
   snapped route endpoints. Persisted snapped fields are available for a later
   deliberate geofence decision.

## Current state (evidence)

- `NavigationService.GetRoute` resolves a region/`SnapResult` then routes from
  the snapped vertex ID (`RouteInRegionVertices` or coordinate fallback), but
  `routeInfo` in `internal/service/navigation.go` prepends the **raw** `fromLat/
  Lng` and appends raw `toLat/Lng` to the polyline; distance/duration come from
  graph edges between snapped vertices.
- `GET /api/v1/navigation/route` and `POST /api/v1/navigation/route` share that
  routeInfo contract; `EstimatesPrice` now composes once through
  `GetItineraryRoute` and prices the same route.
- `Snap` returns nearest **vertex** (`VertexID`, lat/lng) only; there is no
  edge-projection position/offset or partial-edge A* support. `NavigationRepository`
  is frozen; add optional capability interfaces like the existing
  `VertexNavigationRepository`/`SnapWithErrorRepository` pattern.
- `rides` stores only raw `pickup_lat/lng`/`dropoff_lat/lng`; `ride_stops` stores
  only raw `lat/lng` (destination sentinel included). No snapped columns exist.
  Migration heads currently end at `050`; next fresh-start migration is `051`.
- Rider currently has a temporary client-only pickup-marker snap
  (`snapPickupToRoad` in `packages/mapkit/src/route.ts`, commit `73b7e36`) that
  uses route interior nodes; this plan retires that hack in favor of the
  authority-defined snapped endpoints.

## Contract

### Snap result and graph support

- Add road-edge snapping in `internal/routing` (pure graph index over routable
  edges using the existing `IsRoutableEdge`/`RoutableNodeIDs` filters):
  - `EdgeSnapResult`: projected `{lat,lng}`, edge ID, edge source/target
    vertices, offset distance/fraction along the edge from its source, and the
    perpendicular snap distance.
  - Pick the closest road-edge projection across the region's routable graph
    within `ROUTING_SNAP_RADIUS_M`; ties deterministic (edge ID/order).
  - Keep the frozen `NavigationRepository` interface intact; add optional
    capability interfaces for edge snap + edge-snap routing implemented by the
    native repository, with safe handling when a repository does not implement
    them.
- **Partial-edge routing:** A* starts/ends at the projected positions on the
  snapped edges. First/last partial edge distance, cost, ascent/descent, and
  grade-aware duration use the same edge grade/clamp/deadband as the full edge
  prorated by the used fraction; interior edges are unchanged. Avoid double
  counting when start and end project onto the same edge (same-direction direct
  partial path; reverse-direction path deterministically handled). Distance
  remains true meters; duration stays grade-aware on native elevation path
  (flat fallback on elevation-off/missing/estimate/pgRouting unchanged).
- **pgRouting opt-in path:** when pgRouting is enabled it must serve equivalent
  road-edge snapped endpoints (nearest-edge projection + partial first/last
  edge) or explicitly avoid claiming snapped geometry; existing native fallback
  and region isolation stay intact. No raw-pin connector or silent vertex-only
  fallback under this contract.
- `GetItineraryRoute`/waypoint route snaps every waypoint (pickup, ordered
  intermediate stops, dropoff); a leg's snapped endpoint is reused as the next
  leg's snapped endpoint so legs join on the road; totals aggregate once. If any
  waypoint lacks edge coverage (or mixed region/data gap), the whole itinerary
  becomes the raw-pin straight-line `200 is_estimate` response per decision 5.
- Driver route requests include the driver's current location as origin; it is
  edge-snapped like every other endpoint. If the origin has no coverage, the
  normal raw-pin estimate behavior applies.

### Route wire contract

- `GET /api/v1/navigation/route` and `POST /api/v1/navigation/route` keep the
  same response field names (`polyline`, `total_distance_m`,
  `total_duration_s`, elevation fields, `is_estimate`) with **no `legs[]`**.
- Ready (`is_estimate=false`) polyline starts at the snapped pickup/origin-edge
  projection, follows road geometry, and ends at the snapped dropoff/destination
  edge projection. No raw request pin points or off-road connector appear.
- `is_estimate=true` remains the raw-request-pin straight line (through raw
  intermediate stops for waypoints) with existing `/11` duration semantics.
- Pricing parity continues: `POST /estimates/price` and booking quote fare/time
  use the same snapped route distance/duration as the route endpoint; route and
  price parity tests assert identical snapped geometry/totals/estimate flags.
- Update `AGENTS.md` routing endpoint contract and `RIDER_API_GUIDE.md` route
  docs, regenerate OpenAPI/client, and remove/adjust assertions that raw pins
  are polyline endpoints.

### Persist + expose both coordinates (migration 051)

- Add `051_ride_route_snap_coords.up.sql` (fresh-start append-only; `.down.sql`
  documentation only):
  - `rides.pickup_snapped_lat/lng`, `dropoff_snapped_lat/lng` nullable double
    precision pairs with both-null/both-present + coordinate-range CHECKs.
  - `ride_stops.snapped_lat/lng` nullable pair + pair/range CHECKs; destination
    sentinel mirrors the ride's snapped dropoff coordinates when covered.
  - Existing rows are nullable (no legacy backfill/transformation; clients fall
    back to raw coordinates when snapped fields are null; fresh local DBs have
    no production migration path to preserve).
- On `POST /api/v1/rides` and destination changes, compute snaps through the
  same edge-snap service (region resolution/topology/services reused, never a
  second snapping algorithm). Store raw request coords unchanged and store
  snapped coords when covered; if any endpoint is uncovered leave snapped
  columns null (raw-pin estimate semantics; no fabricated snap).
- Expose both in every ride/stop payload additively:
  - Ride JSON gains `pickup_snapped_lat`, `pickup_snapped_lng`,
    `dropoff_snapped_lat`, `dropoff_snapped_lng` (nullable/omitted when absent);
    `GET /rides/current`, `GET /rides/:id`, create/destination/status reads,
    history rides, admin ride detail, and WS ride payloads where ride JSON is
    emitted.
  - Ride-stop JSON gains `snapped_lat`, `snapped_lng` alongside existing
    `lat`/`lng` in create/current/detail/destination/history stops map/admin
    detail; destination sentinel carries the dropoff snapped copy.
  - Driver/rider projections stay privacy-safe: snapped coords are exposed only
    where raw ride/stop coords are already visible; no new pre-accept offer
    coordinates/addresses are leaked (`ride.offer` remains stops_count only).
- Geofence/arrival, history labels/addresses, receipts, and original coordinates
  stay unchanged; clients that render maps consume snapped fields when present,
  raw fallback when null/estimate.

## Implementation surfaces

1. `internal/routing`: edge spatial projection + partial-edge route math,
   grade/deadband/elevation/duration fraction helpers, deterministic tests.
2. `internal/repository`: optional edge-snap capability on native/pgRouting/
   composite repos; keep `NavigationRepository` signature frozen.
3. `internal/service/navigation.go` + itinerary: snap all route endpoints,
   edge-to-edge/itinerary composition, raw-pin estimate fallback, context/
   observability/metrics preserved.
4. `internal/handler/platform.go`: route endpoints/estimate price use snapped
   geometry; no raw connectors; error envelope/observability unchanged.
5. Ride model/repo/service/handler + migration 051: payload/snap persistence on
   create/destination change, additive fields everywhere, privacy/geofence
   checks.
6. Swagger/DTO/OpenAPI/client regeneration, `RIDER_API_GUIDE.md`, `AGENTS.md`
   routing contract; tests/mocks/fixtures/integration DB suite; remove obsolete
   pinned-endpoint assertions.

## Tests / verification

- Pure graph/routing tests: nearest edge projection (mid-edge, intersection,
   parallel/adjacent edges, reversals, tie determinism), partial-edge distance/
   cost/ascent/descent/duration, same-edge same/reverse direction, multi-edge
   routes, elevation deadband/MaxGrade/duration parity, elevation-off fallback,
   no-road/outside-radius raw estimate, multi-waypoint any-uncovered whole
   raw-pin estimate, mixed-region estimate, context cancellation.
- Service/repo API tests: `GET`/`POST /navigation/route` ready polyline starts/
   ends at snapped road projections (not raw pins), every waypoint snapped,
   driver-origin snap, pricing parity/same snapped route totals, pgRouting
   parity or explicit fallback behavior; malformed/400/422/500 contract stays.
- Persistence/API tests: create/destination change store raw + snapped fields
   with checks; current/detail/history/admin/WS expose both; uncovered leaves
   null; geofence/arrival unchanged; privacy/pre-accept offer unchanged; fresh
   schema migration 051 integration tests.
- Contract checks: regenerate OpenAPI/client, `npm run api:check`, contract
  schema tests, docs/guide updates; `gofmt`, `go vet ./...`,
  `go test -count=1 ./...`, `make test-integration`, `make lint`.
- On landing: condense into `api_plans/STATUS.md` `[routing]`/`[rides]` and
  update rider/driver plans/STATUS references.
