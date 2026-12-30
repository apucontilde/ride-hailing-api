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
>
> **Review revision (2026-12-29, owner decisions resolved 2026-12-30):** revised after adversarial
> review to pin edge geometry/identity, required snap capability/no silent fallback, partial-edge
> A*, pgRouting behavior, persistence data flow, wire/WS shapes, route-response waypoint snaps,
> performance, call-site/mock/docs inventory, and verification. Resolved choices are recorded below.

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
   coordinates separately; ride/stop REST + history payloads and WS `PlaceInfo`
   events expose both additively; admin rides stay coordinate-free (resolved).
   Clients use snapped for route/map endpoints and keep original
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
6. **Geofence/arrival uses snapped pickup (resolved 2026-12-30).** Arrival
   geofence/near-pickup evaluation uses the ride's snapped pickup when valid,
   falling back to raw pickup only when no snapped pickup exists; dispatch/
   arrival ETA and driver route use the snapped pickup/origin road projection.
   Update arrival tests and E2E/Maestro arrival movement coordinates to the
   snapped pickup (raw fallback exercise still covered). No raw-pickup-only
   geofence exception remains.

## Resolved owner decisions (2026-12-30)

1. **Edge geometry:** straight source→target chords (current graph/polyline
   semantics), add `Edge.ID` and edge list/grid index, local equirectangular
   projection, deterministic `(distance, edge_id)` tie-break; antimeridian out
   of scope. `road_edges.geom` full curves are not used.
2. **Capability fallback:** edge-snap capability is REQUIRED on production
   repos (native/composite); missing implementation fails closed `500`, never
   vertex/raw fallback. Coverage radius is perpendicular edge-projection
   distance consistently for region resolution/coverage/routing/persistence.
   Update all toy/fake repos in tests.
3. **pgRouting:** single native edge-snap authority; when pgRouting is selected
   it falls back to native A* edge-snap routing with existing warning/cache
   semantics instead of claiming pgRouting partial-edge geometry. No vertex/
   raw fallback; pgr_with_points is deferred to a future parity plan. State
   engine switch/warning/`/version` behavior and test native fallback.
4. **Persistence/destination change:** all-or-nothing whole-itinerary
   persistence (covered, non-estimate, single-region); otherwise all snapped
   columns NULL. DB/snap failure fails closed `500` for create/destination
   change. Destination change atomically re-snaps whole itinerary from stored
   raw coords with ride + destination sentinel in same tx/version bump; if new
   destination uncovered/mixed clear all snaps (raw estimate). Persisted snaps
   are booking-time; graph drift documented.
5. **Wire/WS/waypoints:** snapped fields optional nullable (`*float64` +
   `omitempty`; OpenAPI optional nullable; clients treat missing/null same).
   Add additive `snapped_lat`/`snapped_lng` to WS `PlaceInfo` on `ride.updated`
   pickup/dropoff (including destination-change `dropoff`) and parse in
   `packages/api-client/src/ws.ts` + rider/driver reducers; `ride.stop_progress`
   has no coordinates (clients preserve existing stop snaps from REST/merge).
   Admin rides stay coordinate-free (no PII expansion). Add additive
   `snapped_waypoints` to GET/POST route responses (ordered pickup, stops...
   dropoff raw+snapped waypoint records) so rider Home/quote markers can render
   server-snapped intermediate stops; update DTO + manual writer + client.
6. **Same-edge/rounding:** admit direct partial path `|f2-f1|` both directions
   when shorter than detour; zero-length/repeated waypoints dedup/zero; keep
   current `routeInfo` integer truncation with route/fare tolerance parity.
7. **`cmd/calibtool`:** remains separate read-only calibration tool; document
   its vertex-snap/chord model as out of this authority. Driver/rider stories
   unchanged unless new fixtures added; Safety map uses snapped display while
   SOS payload stays raw.

## Current state (evidence)

- `NavigationService.GetRoute` resolves a region/`SnapResult` then routes from
  the snapped vertex ID (`RouteInRegionVertices` or coordinate fallback), but
  `routeInfo` in `internal/service/navigation.go:591-622` prepends raw `from`
  and appends raw `to`; distance/duration come from graph edges between snapped
  vertices (initial raw anchoring remains at `:598,602`).
- `GetRoute` has a raw/vertex fallback path (`navigation.go:227-231`);
  `model.SnapResult` is nearest vertex (`model/region.go:34-44`);
  `CompositeNavigationRepo.Snap` delegates to native (`composite_routing_repo.go:145-152`).
- `GET /api/v1/navigation/route` and `POST /api/v1/navigation/route` share
  `routeInfo`; `EstimatesPrice` composes once through `GetItineraryRoute`.
- Graph has no edge ID/geometry (`routing.go:30-34,154-166`); `loadRegionEdges`
  selects only source/target/cost (`navigation_repo.go:619-633`);
  `routeInfo` converts `AggCost` to int truncation (`navigation.go:604`).
- `rides` stores raw pickup/dropoff (`model/ride.go:10-13,206-218`) and
  `ride_stops` raw lat/lng only; migration head is `050`; next is `051`.
- `CalculateItineraryEstimate` returns only `*FareEstimate` (`service/ride.go:485-529`,
  `service/fare.go:188-203`); no per-waypoint snaps survive to `CreateRide`;
  `RequestRide` has no navigation input; `ChangeDestinationWithVersion` does not
  route (`ride.go:1005-1012`) and uses `context.Background()` for repo mutation.
- Rider temporary client snap `snapPickupToRoad` (`packages/mapkit/src/route.ts:84-104`,
  commit `73b7e36`) is retired in rider plan.

## Contract

### 1. Graph edge identity, geometry, and snap result

- Extend `routing.Edge` with `ID` (per-region pgr `id`/edge key) and retain
  geometry/source/target/cost in an edge list; preserve IDs through adjacency
  and partial routing; load `id` in `loadRegionEdges` deterministically
  (`ORDER BY id`). Keep `IsRoutableEdge`/`RoutableNodeIDs` filters.
- **Resolved geometry:** edge = straight source→target chord; add edge spatial
  index (uniform grid over edge bounding boxes/chords) per cached region graph;
  retain existing graph memory/eviction (`ROUTING_MAX_REGIONS_IN_MEMORY`),
  define lazy/eager build, measure memory delta/load cost. Deterministic
  tie-break `(distance, edge_id)`. Local equirectangular projection meters;
  antimeridian out of scope; document accuracy tolerance.
- Add result type `EdgeSnapResult` (`lat`, `lng`, `edge_id`, source/target
  vertices, fraction `t` along chord from source, `offset_m`,
  `perpendicular_distance_m`, validity); define exact projection math and
  tolerance; `offset_m = t * edge.Cost` and distance/cost/duration use prorated
  edge values consistently (document cost vs chord length relation, no raw
  connector). `offset_m`/partial values appear in route totals/polyline.
- **Required capability (fail closed):** add required
  `EdgeSnapRepository`/`EdgeSnapRouteRepository` interfaces on native/composite;
  missing implementation is internal `500`, never raw/vertex fallback. Remove
  vertex-only coverage ambiguity: coverage radius is perpendicular edge
  projection distance consistently; update `WithinSnapRadius` comments/tests,
  `ResolveRegion` (edge-aware result/new type), `model.SnapResult`, composite
  delegation, logging. Region candidate selection keeps documented candidate
  order (document/test overlap/boundary).
- Route service snaps each waypoint once (pickup, ordered stops, dropoff, and
  driver origin); a leg reuses the same snapped waypoint endpoint as next leg
  start so legs join on road.

### 2. Partial-edge A* and geometry rules

- A* seeds from virtual start on the projected edge and terminates at virtual
  goal: traverse partial first edge to either endpoint, interior edges
  unchanged, partial last edge to goal; admissible heuristic uses projected
  goal (`D * haversine` lower bound). Define accounting for `Expanded`, `Meters`,
  `Cost`, `DurationS`, raw ascent/descent (never include unused full-edge dz).
  Preserve `ErrNoRoute`/disconnected covered graph → 500 (no straight-line
  estimate).
- **Partial-edge elevation/grade:** compute edge grade/deadband consistently on
  the used partial segment (specify interpolation of endpoint `EleM` and apply
  `edgeGrade`/`MaxGrade`/deadband to used fraction or full-edge prorated — lock
  one implementation and test both elevation on/off; recommended evaluate
  grade on the used segment so deadband slope threshold is unchanged, then
  prorate duration/ascent/descent by used geometric fraction). Keep flat
  duration fallback for elevation-off/missing/estimate/pgRouting.
- **Same-edge/direct:** admit direct partial path `|f2-f1|` in both directions
  and compare against valid network detour; zero-length/repeated waypoints
  produce zero-length no duplicate points; avoid double-counting same edge.
- **Polyline:** `[snappedStart, traversed vertices excluding endpoints equal to
  projection, snappedEnd]`; dedup consecutive equal points; 2-point same-edge
  direct; orient traversal direction; no raw pin connectors; estimate polyline
  remains raw pins with `/11` duration.
- **Rounding (resolved):** preserve current `routeInfo` integer truncation with
  tolerance tests; direct same-edge path admitted in both directions when
  shorter than detour; zero-length/repeated waypoints dedup/zero; route/price/
  create share the same `RouteInfo` snap outcome; `total_distance_m`/duration
  parity tested.

### 3. pgRouting and route consumers

- **Resolved pgRouting fallback:** single native edge-snap authority; when
  pgRouting is selected, serve edge-snap routes via native A* edge-snap fallback
  with existing warning/cache semantics (native is the permanent default).
  Do not claim pgRouting partial-edge geometry; no vertex-only/raw fallback.
  State when/how engine switches, warning/cache behavior, `/version` semantics,
  elevation flatness unchanged; add native-fallback tests. `pgr_with_points`
  parity is deferred to a later plan/stub.
- Call-site inventory (all must consume snapped route/endpoints and preserve
  estimate/error semantics): `GET /api/v1/navigation/route`, `POST
  /api/v1/navigation/route`, `GET /api/v1/estimates/eta`, `GET /api/v1/geo/eta`
  (`handler/platform.go:628-647`), `POST /api/v1/estimates/price`
  (`platform.go:471`), `RequestRide` pricing (`service/ride.go:485`),
  dispatch pickup ETA (`service/dispatch.go:815`), offer snapshot pickup/trip
  route (`service/offer_snapshot.go:164,200`; offer values change; mocks
  `tests/testutil/mock_navigation_repo.go` update), rider/driver route helpers.
- Estimate/error cases explicitly tested: uncovered endpoint → raw estimate;
  mixed/cross-region → raw estimate; datasource unavailable (`routingDataGap`)
  → raw estimate; registry unreadable/snap DB error → 500; disconnected
  covered graph → 500; zero-length/repeated waypoints; driver origin uncovered;
  region-boundary candidates; every covered route contains no raw endpoint even
  when pin is on/off vertex.

### 4. Route wire contract and waypoint snaps

- `GET`/`POST /navigation/route` keep existing fields (`polyline`,
  `total_distance_m`, `total_duration_s`, elevation fields, `is_estimate`) with
  no `legs[]`; ready polyline starts/ends at snapped projections, follows road
  geometry, no raw/off-road connector; estimate stays raw straight line through
  waypoints.
- **Resolved additive `snapped_waypoints`:** add ordered additive
  `snapped_waypoints` to GET/POST route responses carrying each waypoint's raw
  and snapped coordinates (`raw_lat`,`raw_lng`,`snapped_lat`,`snapped_lng` and
  ordered pickup, stops…, dropoff matching request order; estimate entries may
  carry null snaps) so rider Home/quote/active maps render server-snapped
  markers without client geometry matching. Update `NavigationRouteResponse`
  DTO/comments (`handler/responses.go:383`), manual `gin.H` writer
  (`handler/platform.go:733-747`), OpenAPI/client/schema tests together; null
  snap fields omitted when absent.
- Pricing parity tests assert internal route/totals/duration/estimate parity
  (price endpoint has no polyline — do not assert geometry on it); route and
  fare share `RouteInfo`.
- Stale docs/comments to update with evidence: `AGENTS.md:222`,
  `RIDER_API_GUIDE.md:1285` and stale `:1237-1243` defect warning,
  `design/specs/flows.md:37`, `skills/rider-map/SKILL.md:41`,
  `internal/handler/responses.go:383`, `internal/service/navigation.go:158-180,588-590`,
  `packages/mapkit/src/route.ts:78-83`, test/e2e header comments.

### 5. Persist + expose both coordinates (migration 051)

- Add `051_ride_route_snap_coords.up.sql` (fresh-start append-only; `.down.sql`
  documentation only; next after `050`):
  - `rides.pickup_snapped_lat/lng`, `dropoff_snapped_lat/lng` nullable double
    precision pairs with pair/range CHECKs; `ride_stops.snapped_lat/lng`
    nullable pair/range CHECKs; destination sentinel mirrors ride dropoff
    snapped values when covered (and never passable); define DB constraint
    strategy/check names.
- **Data flow (resolved all-or-nothing atomic):** route/price/create share one
  snapped itinerary outcome — extend `CalculateItineraryEstimate`/route
  composition or add internal `RouteInfo` waypoint snaps result consumed by
  `RequestRide`/`CreateRide` (not inferred from polyline endpoints/price);
  zero-stop shares path. Persist snapped fields only when whole itinerary is
  covered/non-estimate/single-region, else leave all snap columns NULL. DB/snap
  failures fail closed `500` on create/destination change. Destination change
  atomically re-snaps whole itinerary from stored raw coords with ride +
  destination sentinel in same tx/version bump (`ReplaceDestinationIfVersion`
  both update/append paths `ride_repo.go:416-436`), clearing all snaps if new
  destination uncovered/mixed; graph-drift note documented.
- **Wire exposure (resolved):** ride JSON add optional/nullable
  `pickup_snapped_lat/lng`, `dropoff_snapped_lat/lng`; stop JSON add
  `snapped_lat/lng`; expose in create/current/detail/destination/status/history
  and pass-stop response `stop`; admin rides stay coordinate-free
  (`AdminRideListItem` unchanged). **WS:** add additive optional
  `snapped_lat`/`snapped_lng` to `PlaceInfo` on `ride.updated` pickup/dropoff
  (including destination-change dropoff), update `websocket/messages.go`,
  `packages/api-client/src/ws.ts` and rider/driver parsers; `ride.stop_progress`
  carries no coordinates (preserve stop snaps via merge). Route response
  `snapped_waypoints` per §4. No new pre-accept offer coords; `ride.offer` stops
  count only. Driver/rider projections privacy-safe.
- Every explicit SQL projection/insert updated: `rideColumns` (`ride_repo.go:22-39`),
  `CreateRide` (`:169-196`), `FindStopsByRideID`/`FindStopsByRideIDs`
  (`:217,242`), `PassRideStop` selects/returning (`:298-332`),
  `ReplaceDestination` update/insert (`:416-436`). Admin projection stays
  explicit/coordinate-free.
- **Geofence/arrival (resolved changed):** arrival/near-pickup geofence uses
  snapped pickup when valid else raw; dispatch/arrival ETA and driver route use
  snapped pickup/origin projection; update `service/arrival.go`/dispatch tests
  and E2E/Maestro arrival movement to snapped pickup (raw fallback test kept).
  Labels/addresses, receipts, raw request payloads unchanged; clients render
  snapped when valid else raw on null/estimate.

## Implementation surfaces

1. `internal/routing`: edge IDs/chords/edge spatial index + projection math,
   partial-edge A* / virtual nodes / same-edge direct / elevation/grade/duration,
   polyline helpers, deterministic tests, benchmark/memory.
2. `internal/repository`: required edge-snap capability interfaces on
   native/composite (fail closed `500`), pgRouting→native A* edge-snap fallback
   with warning/cache semantics; no silent vertex/raw fallback; `loadRegionEdges`
   id/geometry; composite parity; update fakes.
3. `internal/service/navigation.go` + itinerary: snap all endpoints once,
   shared leg endpoints, raw-pin estimate on any uncovered/mixed/data-gap,
   failure/error semantics, `ErrNoRoute` 500, context/observability, expose
   internal waypoint snaps; geofence/arrival/dispatch use snapped pickup (raw
   fallback).
4. `internal/handler/platform.go` + `responses.go`: route/estimate DTO/writer,
   additive `snapped_waypoints`, error envelope unchanged.
5. Ride model/repo/service/handler + migration 051: all-or-nothing atomic
   persistence, destination-change whole-itinerary re-snap, wire exposure,
   coordinate-free admin projection, tests/DDL/mocks.
6. Contract/docs/client: swagger DTO/comments, `cmd/openapi`, generated client
   overlays (`packages/api-client/src/generation/overlays.mjs`, `src/ws.ts`
   WS `PlaceInfo` snapped fields), `RIDER_API_GUIDE.md`, `AGENTS.md`,
   `status` docs, stale comment sweep.
7. Performance/tooling: benchmark nearest-edge projection (edge index vs
   linear cross-check, parallel/tie/duplicate edges), full route with snapped
   endpoints vs vertex-snap baseline, graph memory delta; `cmd/calibtool`
   stays separate/document scope.

## Tests / verification

- Pure graph/routing: nearest-edge projection (mid-edge, endpoint/vertex,
  off-edge, parallel/duplicate adjacency, reversals, deterministic tie),
  cost/chord/proration, same-edge same/reverse direct vs detour, zero-length/
  repeated waypoints, multi-edge/virtual-node routes, elevation on/off
  grade/deadband/MaxGrade/duration/raw ascent-descent parity, no-road/outside-
  radius/mixed-region/data-gap raw estimate, `ErrNoRoute` 500, context cancel,
  region candidate overlap, benchmark targets/memory budget.
- Service/repo/API: route ready starts/ends snapped, every waypoint snapped,
  driver-origin snap, no raw endpoint even on-vertex/off-edge; estimate honesty
  for all uncovered/mixed/data-gap cases; ETA/dispatch/offer snapshot updated
  values and mocks; pricing parity/totals; pgRouting→native A* fallback;
  malformed/422/500 contracts; route response `snapped_waypoints`; geofence/
  arrival uses snapped pickup (raw fallback); WS `PlaceInfo` snapped fields
  round-trip; malformed/422/500 contracts.
- Persistence/DB (live Postgres required; DB-less skips silently): fresh schema
  migration 051 constraints; all-or-nothing raw+snapped or null; mixed/
  uncovered all-null; destination-change whole-itinerary re-snap/clear; sentinel
  mirror; transaction/rollback/lock/version; current/detail/history/admin/
  pass-stop projections; WS PlaceInfo; hand-rolled test DDL
  (`testdb_integration_test.go:29-45,155-175`, `consistency_integration_test.go:88`)
  updated; mock lockstep (`MockNavigationRepo`, earnings/ride mocks);
  privacy/offer unchanged; admin stays coordinate-free.
- Contract/docs/gates: `npm run api:generate`/`api:check`, contract schema
  tests, stale-doc grep, `gofmt`, `go vet ./...`, `go test -count=1 ./...`,
  `make test-integration` live DB, `make lint`, `make benchmark`, and
  Expo/app gates coordinated with rider/driver plans.

## On landing

Condense into `api_plans/STATUS.md` `[routing]`/`[rides]`, update rider/driver
plans/STATUS references, remove obsolete pinned-endpoint claims; do not claim
landed until adversarial review confirms code/evidence.
