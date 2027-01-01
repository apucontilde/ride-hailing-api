# @poc/mapkit

One MapLibre style contract for both Expo apps. Map styling is shared data, not app code:
the style URL, attribution policy, marker palette, route color/width and reveal motion all come
from `@poc/tokens` (usually via `theme.tokens`). OpenFreeMap Positron supplies the hosted vector
basemap; its roads and labels require network access. No route width or color is hardcoded here.

## API surface

| Export | Purpose |
| --- | --- |
| `MAP_STYLE_URL`, `MAP_ATTRIBUTION`, `mapStyleContract`, `MapStyleContract` | OpenFreeMap Positron vector style plus visible OpenFreeMap, OpenMapTiles, and OpenStreetMap attribution. |
| `markerColors`, `MarkerColors`, `MapKitTokenSource`, `LatLng` | Marker/route palette aliases read from the built role tokens. |
| `routeColor`, `routeWidth`, `RouteRenderState`, `routeStateFromResponse`, `polylineProps`, `PolylineProps` | Honest line props: `ready` → solid, `estimate` → dashed (dash metric derived from the width token), `error` → `null` (**draw nothing**); dense/curved API geometry points are preserved verbatim in order with strict validation. |
| `ROUTE_LINE_JOIN`, `ROUTE_LINE_CAP_SOLID`, `ROUTE_LINE_CAP_ESTIMATE`, `RouteLinePaint`, `routeLinePaint`, `toGeoJsonLine`, `GeoJsonLineFeature` | Shared MapLibre line paint contract: `line-join: round` everywhere, `line-cap: round` on ready solid routes, `line-cap: butt` on dashed estimates; `[lng, lat]` GeoJSON from the same props. |
| `@poc/mapkit/web` → `webMapOptions`, `toGeoJsonLine`, `webPolylineLayer`, `webRouteLine` | MapLibre GL JS adapters; `[lng, lat]` GeoJSON, attribution control on and not compacted, shared join/cap paint. |
| `@poc/mapkit/react-native` → `nativeMapOptions`, `toNativePolylineProps`, `nativePolylineProps`, `nativeLineFeature`, `nativePolylinePaint`, `nativeRouteLine` | MapLibre RN adapters; attribution and logo enabled, same style URL/colors/join/cap paint and GeoJSON line feature. |
| `SnapPair`, `isValidSnapPair`, `snappedPoint`, `snappedOrRaw`, `displayPointForRoute`, `isRawEstimateRoute` | Shared server-snapped coordinate contract: flat `{ snappedLat?, snappedLng? }`, validity (both finite/in-range/non-placeholder; malformed/one-sided = absent → raw fallback), field-preserving snapped-or-raw resolution, and raw-estimate force-raw behavior. |
| `intermediateStops`, `pendingStops`, `markerStops`, `routeWaypoints` | **Raw** request/selector helpers: preserve order/metadata and never substitute snapped coordinates (`routeWaypoints` stays raw for server request targets). |
| `displayStop`, `displayIntermediateStops`, `displayPendingStops`, `displayMarkerStops` | Display/marker stop resolvers: snapped coordinates when valid else raw, preserving raw address/kind/status/sequence/`passed_at`. |
| `displayItineraryFramingPoints`, `displayLocatorItineraryPoints` | Display framing/locator point resolvers: snapped-or-raw endpoints/stops, excluding raw off-road coords when snapped exists; `forceRaw` for raw-pin estimates. |

```ts
import { routeStateFromResponse } from '@poc/mapkit';
import { webRouteLine, webMapOptions } from '@poc/mapkit/web';

const state = routeStateFromResponse(routeResponse, { failed: requestFailed });
const line = webRouteLine(state, theme.tokens); // null on error: no drawn line
```

## Route honesty

- `routeStateFromResponse()` treats any failure, missing response or empty `polyline` as
  `{ status: 'error' }`. There is no straight-line fallback anywhere in this package. Strict
  validation requires ≥2 finite, in-range points and rejects the whole response on one malformed
  point; dense/curved road-following geometry is returned unchanged in order (no simplification,
  smoothing, dedupe/reorder, client road-snap, or connector synthesis).
- `is_estimate: true` uses the **API geometry** with a dashed line; the app still renders the
  explicit “Estimated · not fully road-routed” caption.
- Paint joins/caps are explicit shared contract values, never app-local rules: round joins on every
  route, round caps on ready solid lines, butt caps on dashed estimates so dash gaps stay visible.
- The reveal duration/easing come from `duration.normal` / `motion.ease` and apply on arrival or
  refresh only — never on every driver location fix.
- `eta_seconds === 300` remains “unknown”; that sentinel is handled by `@poc/core` / api-client.

## Renderer dependencies

The adapters deliberately do not import `maplibre-gl` or `@maplibre/maplibre-react-native`; the apps
own those renderer dependencies and pass these plain option/prop objects to their map components.

## Verification

`npm run tokens:build` must have run first (exports resolve to built token files).

```bash
npm test -w @poc/mapkit
```
