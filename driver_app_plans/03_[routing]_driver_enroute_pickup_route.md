---
tag: routing
depends_on:
  - "landed shared mapkit curved road-geometry rendering contract + driver rendering (driver_app_plans/STATUS.md [routing])"
  - "landed driver post-accept stop route + shared mapkit route/snap/framing contracts (driver_app_plans/STATUS.md)"
status: open
---

# Driver: On the way screen — driver position + route to pickup (full trip route only after trip start)

> **Stage 03 of the driver `routing` chain.** Builds on the landed shared/driver road-geometry
> rendering contract (`driver_app_plans/STATUS.md` `[routing]`) and the landed post-accept stop
> route/stop-selector contracts. The API waypoint route already supports the pickup-only and
> full-itinerary shapes; this plan owns the driver enroute map/route product behavior, stage
> scoping, and verification.

## 1. Locked scope (owner decisions — do not re-litigate)

1. **"On the way" (`accepted`/`enroute`, and `driver_arrived` before start) shows only the
   approach:** the map shows the driver's current position marker (latest raw GPS fix from
   `PUT /geo/driver/location` / WS `driver.location`, never snapped) and the road route from
   that driver position to the ride pickup (server-snapped endpoints/polyline from
   `POST /api/v1/navigation/route`). No intermediate stops or destination route preview before
   `in_progress`.
2. **The full trip route is requested/shown only after the trip starts (`in_progress`):**
   driver current position → pending intermediate stops in sequence order → destination. The
   route switches atomically on the server-confirmed `in_progress` transition (never from local
   GPS/geofence), and is cleared on terminal/completed/cancelled states.
3. **No client geometry math or route synthesis.** The driver app sends raw coordinates
   (driver fix origin + raw pickup/stops/dropoff) and renders the API polyline verbatim using the
   shared mapkit route geometry/paint/layout contract. Error → no line + Retry (or non-retryable
   4xx copy); estimate → dashed API geometry behind the banner; never a client straight line or
   road-snap.
4. **Route/ETA freshness while enroute:** live driver fixes refresh the driver→pickup route and
   ETA through the existing single-flight/coalesced `useDriverRoute` controller (ignore <10 m
   origin jitter, update after meaningful movement; never cancel an in-flight request). ETA
   remains the route `total_duration_s` with `300`/missing = unavailable.
5. **Wire contract unchanged.** No API schema changes; one waypoint route request per refresh;
   raw request bodies, additive `snapped_waypoints` only for display markers/framing, labels stay
   raw.

## 2. Current state / gap

Already landed and reusable:
- Stage-scoped targets exist in `apps/driver/src/features/trip/routeTargets.ts` (`enroute`/
  `arrived` → driver→pickup; `in_progress` → driver→pending stops→destination; stops hidden
  before `in_progress`).
- `useDriverRoute` / `routeLoader` coalesce waypoint-route requests, carry `total_duration_s`
  ETA honesty, and fail closed on error/estimate.
- Driver Trip map (`TripScreen.tsx`, `MapView.web.tsx`, `MapView.native.tsx`) consumes the
  shared `@poc/mapkit` geometry/paint contract and renders the raw driver vehicle marker plus
  pickup/dropoff/stop markers (snapped display rules); stop rows/pass-stop land only in
  `in_progress`.
- API waypoint route is authority for driver origin → pickup and full itinerary.

Remaining gap for this plan:
- Enforce and pin the **On the way** acceptance contract end-to-end on the driver surface
  (driver marker + pickup-only route while `accepted/driver_arrived`; no destination/stop route
  preview until `in_progress`; full route and stops switch on confirmed start) across web,
  native component tests, Playwright, and Maestro; verify no transient full-route request fires
  on accept/arrival/stage restore.
- Close any stage-render gaps found during verification (e.g. stale pre-start full route held in
  state, driver marker missing without a fix, framing not including driver + pickup, route
  cleared on terminal states).

## 3. Required behavior matrix

| Driver stage | Driver marker | Route request/display | Stop rows/markers |
| --- | --- | --- | --- |
| Offer (pre-accept) | no exact pickup route/coords (privacy invariant) | no route request | none |
| `enroute` ("On the way") | latest raw fix (vehicle, unsnapped) | raw driver fix → raw pickup (API road-snapped polyline); ETA from route | none |
| `driver_arrived` (before Start trip) | latest raw fix | still driver → pickup; arrival banner/action per geofence flag | none |
| `in_progress` (trip started) | latest raw fix | raw driver fix → pending stops in sequence → raw destination; route + ETA switch on confirmed `in_progress` | ordered pending rows + markers; pass-stop removes from route/rows/markers |
| `completed`/`cancelled`/`no_driver_available` | shell per receipt/online | route cleared; no stale line | cleared |

## 4. Implementation map

| Area | Files / symbols |
| --- | --- |
| Stage route targets | `apps/driver/src/features/trip/routeTargets.ts` (`routeTargetsForStage`); ensure pickup-only for `enroute`/`arrived`, full itinerary only `in_progress`; raw-coordinate-only |
| Route request/ETA | `apps/driver/src/features/trip/useDriverRoute.ts`, `routeLoader.ts` (single-flight/coalesce, jitter threshold, failure/estimate honesty, no stale route across stage switch) |
| Map surface | `apps/driver/src/features/trip/TripScreen.tsx`, `MapView.web.tsx`, `MapView.native.tsx`, `displayMarkers.ts`, `mapTypes.ts` (driver vehicle marker from live fix, pickup-only approach geometry, full route after start, framing includes driver + active target, shared mapkit layout/paint) |
| App lifecycle | `apps/driver/App.tsx` (stage transitions/`in_progress` switch, `routeInfo`/ETA wiring, terminal reset, restore/current-ride route) |
| Contract/docs | `design/specs/flows.md` / `design/specs/e2e-contract.md` only if selectors/text change; `driver_app_plans/STATUS.md` on landing |

## 5. Tests / verification

- Unit (`apps/driver/test/`): `routeTargetsForStage` matrix (pickup-only enroute/arrived; full
  itinerary in_progress; no stops pre-start; missing driver fix/pickup => no target);
  `useDriverRoute`/route-loader (stage switch replaces pending/in-flight route without transient
  full-route leak, jitter gate, error/estimate honesty); component render of Trip map in
  `enroute`/`arrived` shows driver marker + pickup route only and in `in_progress` shows full
  route + stop markers; terminal stages clear the line.
- Playwright driver-core (`e2e/specs/driver-core.spec.ts`): accept → enroute request body is raw
  driver origin + raw pickup, map draws pickup-only road geometry, driver marker follows moved
  GPS fix; arrival keeps pickup route; Start trip → one waypoint request through pending stops
  to destination with stop rows/markers and pass-stop removal; estimate/outage honesty; offer
  stays pre-accept private.
- Maestro driver-core on the native Windows emulator host (`Pixel_6_API_33`): enroute driver
  marker + route-to-pickup visible, full route appears only after Start trip; Android visual
  check.
- Gates: `npm run test:unit`, `npm run lint`, `npm run design:parity`, `npm run visual:baselines`,
  `npm run build:apps && npm test`, `npm run verify`; adversarial landing review before
  condensing into `driver_app_plans/STATUS.md` and deleting this plan file.
