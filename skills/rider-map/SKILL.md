---
name: rider-map
description: Use when working on the Expo rider app's map UI — apps/rider/src/features/map, @poc/mapkit (web MapLibre GL JS + React Native MapLibre adapters), route render states, markers, attribution, the shared OpenFreeMap vector style, or how the app draws the navigation route from the API. Supersedes the retired Flutter flutter_map reference.
---

# Rider App Map UI (Expo, MapLibre)

## Working constraints (IMPORTANT)

- Web and Android have separate implementations: `MapView.web.tsx` (maplibre-gl) and
  `MapView.native.tsx` (`@maplibre/maplibre-react-native`); `MapView.tsx` is the platform entry.
  A change to shared behavior must be mirrored in both adapters.
- All style/color/width/motion values come from `@poc/mapkit`, fed by the built role tokens via
  `apps/rider/src/features/map/tokens.ts`. Never hardcode a hex color, route width or tile URL in a
  screen or adapter.
- Behavior changes belong in `rider_app_plans/STATUS.md` under the owning tag, after the usual
  adversarial review. Web/static gates are `npm run verify` and `npm run design:parity`; Android
  selectors are exercised by `npm run test:android` on the Windows emulator host only.

## Key files

- `packages/mapkit/src/contract.ts` — one OpenFreeMap Positron vector style URL, one attribution
  string, marker palette aliases; `mapStyleContract()` is the shared source for both adapters.
- `packages/mapkit/src/route.ts` — `routeStateFromResponse` / `polylineProps`; the only honest
  error render is no geometry at all. `estimate` keeps API geometry and dashes it.
- `apps/rider/src/features/map/route.ts` — `routeStateFromApi` adapts the generated client's
  `POST /navigation/route` waypoint-route response into that state machine (the legacy two-point
  `GET /navigation/route` facade also exists).
- `apps/rider/src/features/map/MapView.web.tsx` / `MapView.native.tsx` — markers, route layer, camera,
  attribution and the `testID`s locked in `design/specs/e2e-contract.md`.
- `apps/rider/src/features/map/types.ts` — `RiderMapProps`; the host `testID` stays mounted even in
  error states so E2E selectors remain stable.

## Route rendering contract

1. Current rider Home live-quote and active-trip flows call the generated client with a raw
   waypoint body via `POST /navigation/route` (`pickup_lat`/`pickup_lng`, ordered `stops`,
   `dropoff_lat`/`dropoff_lng`; see `waypointRoute` in `apps/rider/src/services/api.ts`). The route
   contract is `GET`/`POST` — the four-coordinate `GET` (`from_lat`, `from_lng`, `to_lat`,
   `to_lng`) is only the legacy two-point facade, not the current rider contract. Coordinates/stops
   are validated server-side (missing/invalid → `422 VALIDATION_ERROR`); a failed/non-2xx request
   goes to `routeStateFromApi(response, true)`.
2. `status: 'error'` renders **no** polyline and an explicit error/retry surface. There is no
   straight-line fallback — that was the Flutter bug this stack deliberately removed.
3. `status: 'estimate'` renders the API geometry dashed with a visible estimate banner.
4. `status: 'ready'` renders the API geometry solid, with the 240 ms token-driven route reveal.
5. Endpoints use the road-edge-snapped pickup/stops/dropoff coordinates from the route response
   (raw pins only for `is_estimate`/missing or malformed snaps); distance is API meters and duration API seconds
   (`total_duration_s`), divided by 11 m/s server-side. `eta_seconds === 300` is "unknown" and must
   render `ETA unavailable`, never `05:00`.

## Android testID caveat

MapLibre RN renders `<Marker>` children in its own native layer, so a `testID` on a marker's child
never appears in Android's view hierarchy. `rider-driver-marker` is therefore also exposed on a
sibling accessibility anchor inside `MapView.native.tsx`; web puts the selector on the GL marker DOM
element. Keep both paths when changing markers.

## QA checklist

- Both adapters show the same attribution (`© OpenFreeMap · © OpenMapTiles · © OpenStreetMap contributors`).
- No raw design values or app identity strings in `packages/mapkit`.
- `npm run lint`, `npm run test:unit`, `npm run verify` and `npm run visual:baselines` stay green.
- Maestro flow selectors match `design/specs/e2e-contract.md` exactly; no selector renaming without
  updating that contract first.
