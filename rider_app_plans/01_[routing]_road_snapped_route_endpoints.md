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
>
> **Review revision (2026-12-29, owner decisions resolved 2026-12-30):** revised after
> adversarial review to add the API client sequencing gate, exact shared mapkit contract (raw
> selectors stay raw), a separate raw-vs-display rider model, WS snapped `PlaceInfo` hydration,
> Home snapped `snapped_waypoints` source, Playwright/mock migration, observable marker test seam,
> Safety/map scope, and full test/Storybook/docs inventory. Resolved choices are recorded below.

## Prerequisite / sequencing gate

Do not add typed rider parsing/state fields or wire UI snapped fields until the API chain head
lands migration/fields/wire contract, OpenAPI/client are regenerated (`npm run api:generate`), and
`npm run api:check` is green. Generated `ModelRideSchema`/`ModelRideStopSchema` currently have no
snapped fields (`packages/api-client/src/generated/schemas.ts:278-290,833-880`); temporary casts must
not become the production boundary. Driver stage 02 depends on the shared helper contract frozen
below; rider 01 and driver 02 must not invent divergent `SnappedPoint`/snapped field shapes.

## Resolved owner decisions (2026-12-30)

1. **Home intermediate snapped source:** API route responses add `snapped_waypoints` (raw+snapped
   ordered pickup/stops/dropoff); rider consumes them for Home/quote marker/display updates.
   Extend quote loader/state to retain them (no client geometry matching).
2. **WS snapped sync:** API extends WS `PlaceInfo` additively with `snapped_lat`/`snapped_lng` on
   `ride.updated` pickup/dropoff (including destination-change dropoff); update
   `packages/api-client/src/ws.ts`, rider reducer/parser, stale/terminal guards; `ride.stop_progress`
   has no coords, preserve existing stop snaps from REST/merge. No fabricated/cleared snaps.
3. **Shared mapkit shape/validity:** flat normalized `{ snappedLat?: number; snappedLng?: number }`
   plus shared validity predicate (both finite/in-range; `(0,0)`/one-sided/non-finite/invalid =
   absent -> raw fallback, never drop raw ride/stop, never reject ride); mapkit consumes normalized
   numbers, never imports `@poc/api-client`; exact exports frozen for driver.
4. **Retire `snapPickupToRoad`:** delete function + `mapkit.test.ts` tests completely; preserve
   commit `73b7e36` smaller shadowed pickup-ring styling/tests.
5. **E2E/mocks/fixtures:** update test-kit/e2eserver fixtures for snapped-ready vs raw-estimate
   shapes; keep raw request-body assertions, replace raw response-polyline assertions; reconcile
   `01_[tests]_route_stop_regression.md` wording. Exact marker coords verified in pure/MapView
   tests; Playwright asserts request/response/marker presence/labels unless a documented test-only
   coordinate seam is added; no coords in aria-label.
6. **Safety/PlaceSearch map:** Safety ride-context map uses snapped display pickup/dropoff while
   SOS coordinate payload stays raw ride pickup/dropoff (`SafetyScreen.tsx:57-61,107-114`);
   PlaceSearch stays raw (no ride snap data/route).
7. **Storybook/visual:** no visible story/baseline change expected unless new snapped-vs-raw
   fixtures are added; verify existing baselines and avoid unrelated recapture. Wireframes/docs
   scope defaults apply (specs/flows/comments updated).

## Goal and locked decisions

Make rider maps/state display the server's road-snapped endpoints (pickup, dropoff, intermediate
stops, route geometry) with no client-invented snapping/off-road connector; preserve raw labels/
addresses, raw request inputs, and honest raw-pin estimates when coverage is absent.

- Server/API is the single snapping authority (nearest road-edge projection); apps never compute
  their own road snap/edge geometry.
- Rider maps use server snapped fields (`pickup_snapped_lat/lng`/`dropoff_snapped_lat/lng` ride,
  `snapped_lat/lng` stop rows) and snapped route polyline; when snapped fields are null/missing/
  malformed or route `is_estimate`, fall back raw with existing estimate honesty. Note exact field
  names: ride fields are prefixed (`pickup_snapped_*`/`dropoff_snapped_*`), stop rows are
  `snapped_lat/lng`; never assume `snapped_lat` on ride.
- Original ride/stop raw coords remain canonical for labels, addresses, request bodies,
  geofence/history, nearby-drivers, SOS, reverse geocode, favorites, confirmation; never rewrite
  raw coordinates client-side.
- Retire temporary client pickup snap `snapPickupToRoad` (delete completely per resolved
  decision); keep committed smaller shadowed pickup ring styling.

## Shared `packages/mapkit` contract (resolved)

Freeze exported pure helpers (barrel exports; no API-client import; consumed by driver stage 02):

- flat normalized snap pair `{ snappedLat?: number; snappedLng?: number }` validity predicate:
  both finite/in-range, `(0,0)`/one-sided/non-finite/out-of-range treated absent -> raw fallback;
- `snappedOrRaw<T extends LatLng>(original: T, snapped?: SnapPair | null): T` returning original
  when snapped invalid, otherwise preserving all original fields (`label`, `address`, `id`,
  heading, provider IDs, stop metadata) with snapped lat/lng;
- display-stop/marker resolver preserving raw address/kind/status/sequence/passed_at; framing/
  locator helper resolves snapped marker points while excluding raw off-road coords when snapped
  exists;
- **raw request selectors stay raw:** `intermediateStops`/`pendingStops`/`markerStops` preserve
  filtering/order and annotated stop metadata; `routeWaypoints` **must continue returning raw**
  `lat/lng` for server request targets (driver uses it directly `routeTargets.ts:44-50`); add
  separate resolved display/marker helpers. Tests prove raw selectors never substitute snapped.
- Delete `snapPickupToRoad`; keep strict route response validation, estimate dashed/no-line
  honesty, pickup ring styling; update stale comments in `packages/mapkit/src/route.ts:78-104`.

## Rider raw-vs-display model and flows

- **Raw state stays raw:** `ApiPoint` (`services/api.ts:82-88`), pickup/dropoff draft, `stops`,
  confirmation snapshot/fingerprint/create input, request bodies (`waypointRoute`, `price`,
  `requestRide`, destination change), favorites/SOS/nearby/geocoding stay raw-only. A snapped
  display update must not mark an open confirmation stale.
- **Separate display-point derivation** from authoritative ride/stops:
  - `RiderRideStop` gains flat normalized `snappedLat/snappedLng` fields; parser accepts malformed
    snapped pair as absent **without dropping raw stop row** (current parser drops row on invalid raw
    at `stops.ts:65-66`; stop load `ok:false` only for invalid raw coordinates, never for snap).
  - Precedence table: pickup = valid `ride.pickup_snapped_lat/lng` else raw ride/draft pickup;
    dropoff = valid `ride.dropoff_snapped_lat/lng` else raw destination/draft dropoff; stops =
    each stop's valid snapped else raw, preserving metadata; route `snapped_waypoints` supplies
    Home/quote snapped marker coords while ride/stops provide ride-backed values; destination
    marker uses top-level dropoff (sentinel mirrors dropoff; destination never passable/row); stop
    progress preserves snapped fields via spread/merge (`stops.ts:112-161`); terminal/cancel/
    sign-out clears snaps with ride state; WS `PlaceInfo.snapped_lat/lng` merged under
    generation/version/terminal guards; `ride.stop_progress` preserves existing stop snaps; stale
    destination snap never survives destination change.
  - `applyRideEndpoints` (`App.tsx:586-611`) updates raw draft only; create response
    (`handleRequest` created path `App.tsx:1088-1096`), restore/current, destination
    change/conflict, stop progress, WS update all feed one snap source; no stale snapshots on
    old ride/terminal clear.
- **Screens:** Home/Matching/Trip/Safety maps receive derived display points (or MapView resolves
  from raw+snap props consistently — freeze one prop contract); Home markers consume route
  `snapped_waypoints` (pickup/stops/dropoff) and ride/stop snapped fields; geofence/arrival now
  evaluates snapped pickup server-side (API plan resolved; no rider raw-only exception), E2E/
  Maestro arrival uses snapped coords with raw fallback case;
  `markerPointsFromStops`/current raw stop marker path replaced/consolidated (remove/retire unused
  `pointsFromStops` `state.ts:245-252`), no second raw path bypasses resolution. Framing/locator and
  `riderItineraryKey` key on resolved display points (not raw; route interior update never
  refits); first snapped-coordinate hydration refits once; when route.status is `estimate`, markers
  use raw coords for whole itinerary to match raw estimate line (resolved); estimate/error/null
  fallback raw; raw off-road coords excluded from bounds when snapped present. Person/
  current-location and driver vehicle markers never snapped; stops outside endpoint bounds remain
  included.
- **Requests/quote:** Home composer text/inputs raw labels; re-quote/price/route/create/destination
  change bodies raw; server returns snapped geometry/fields and display updates. Confirmation sheet
  labels remain raw-address displays, no copy/selector change. Trip/destination/restore/stop-
  progress routes keep server waypoint semantics/stale/error/ETA ownership.
- **Events:** raw pickup/dropoff/stops request payloads unchanged; backend quote/route/ride
  responses carry snapped data. No client fare/route math.

## Contract/docs/e2e/verification

- Update `design/specs/e2e-contract.md` marker/route rows (snapped-or-raw rendering, raw labels),
  `design/specs/flows.md:37` route endpoint wording, stale comments in `e2e/specs/rider-core.spec.ts`
  header, `packages/mapkit` comments, `skills/rider-map/SKILL.md:41`; `AGENTS.md`/guide owned API
  plan must be synced before landing.
- **Playwright/fixture migration:** update raw-polyline assertions (3 locations);
  intercept/assert request body raw coords vs response snapped geometry + `snapped_waypoints`;
  keep one-POST/no-GET-storm, ordered stops, restore/retry/estimate/outage/confirmation tests;
  update test-kit/e2eserver fixtures (or page route intercepts) with
  `packages/test-kit/src/fixtures/navigation.ts:4` comment and snapped ride/stop/WS payloads; ensure
  fixtures exercise real snapped vs raw estimate shapes.
- **Marker coordinate observation seam (resolved):** web marker DOM exposes no coords
  (`adapters/web.ts:147-161`; MapLibre `setLngLat` only `MapView.web.tsx:238-254`). Verify exact
  marker coords in pure resolver tests + component tests passing resolved display points to
  MapView + native MapView tests with mocked Marker capturing lngLat; Playwright asserts
  request/response/marker presence/labels; add test-only coordinate seam only if later required
  and document in contract first; no coords in aria-label.
- **Tests:** mapkit helpers/raw-selector stability/validity/framing/locator; rider parser/stop
  merge/restore/destination/conflict/stop-progress/WS `PlaceInfo` stale; Home/Matching/Trip/Safety
  display-point wiring + `snapped_waypoints`; quote/confirmation raw-in-only & fingerprint
  unaffected; Playwright rider-core updated + new snapped assertions; Storybook/visual scope per
  resolved #7; gates `npm run api:check`, `npm run test:unit`, `npm run lint`,
  `npm run design:parity`, `npm run visual:baselines` (intentional `:update` only if stories
  change), `npm run verify`, `npm run build:apps && npm test`; Android only on Windows host with
  explicit manual/emulator note.
- **Out of scope:** API graph snapping/persistence/route contract (API plan), driver adoption,
  geofence/arrival semantics, labels/addresses, fare/quote math, stop progress semantics,
  confirmation copy, client-local snap math.

## On landing

Condense into `rider_app_plans/STATUS.md` `[routing]`/`[map]` after adversarial review; delete
plan; update driver/rider STATUS references; no Android claim without emulator evidence.
