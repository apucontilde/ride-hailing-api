---
tag: routing
depends_on: ["api_plans/[routing]_waypoint_route_contract.md"]
status: open
---

# Shared: route response validation + framing helpers

> **Stage 01 of the rider `routing` chain** — depends on the open API plan
> `[routing]_waypoint_route_contract.md`. Delivers package exports consumed by
> rider and driver route stages; no app-local shim/duplicate helper.

## Scope

- Harden `packages/mapkit/src/route.ts` (`routeStateFromResponse`):
  - accept a route response only when `polyline` is an array of at least two
    finite in-range lat/lng points; reject (return `{status:'error'}`) if **any**
    point is missing/non-finite or the list is <2 points (no silent filtering
    into a one-point/partial line);
  - keep `is_estimate === true` ⇒ `{status:'estimate'}` dashed; no client line
    synthesis.
- Add exact framing helper in `packages/mapkit/src/locator.ts` (exported from
  `packages/mapkit/src/index.ts`):
  - `itineraryFramingPoints({pickup, stops, dropoff, route})` returning
    `LatLng[]` including valid stops and route geometry when present;
  - existing manual locator `locatorBounds`/`mapFraming` stays the single bounds
    implementation used by rider and driver `MapView.web.tsx`/`MapView.native.tsx`.
- Add tests in `packages/mapkit/test/`: malformed/empty/one-point/NaN/out-of-range
  response rejection, estimate ready semantics, framing includes stops outside
  pickup/dropoff bounds and dedupes; existing mapkit tests stay green.
- No HTTP client wrapper/shim layer is added here: generated client operations
  remain in `packages/api-client`; apps call them through thin typed facades.

## Verification

- `npm run test:unit`, `npm run lint`, `npm run design:parity`.
