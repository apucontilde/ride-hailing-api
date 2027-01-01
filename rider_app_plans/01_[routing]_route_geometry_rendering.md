---
tag: routing
depends_on:
  - "landed geometry-accurate road routing/polylines (api_plans/STATUS.md [routing])"
  - "landed shared mapkit route/snap/framing contracts (rider_app_plans/STATUS.md)"
status: open
---

# Rider + shared mapkit: road-geometry polyline rendering (stage 01)

> **Stage 01 of the cross-domain `routing` road-geometry chain.** The landed API head
> (`api_plans/STATUS.md` `[routing]`: geometry-accurate road routing/polylines) makes ready route
> polylines follow stored OSM
> `road_edges.geom`; this stage owns the shared `@poc/mapkit` rendering contract and the rider
> consumption/E2E verification. No client geometry math: the app renders API coordinates verbatim.

## Scope

1. **Preserve dense/curved API geometry verbatim (shared `@poc/mapkit`).**
   - `packages/mapkit/src/route.ts` (`routeStateFromResponse`, `polylineProps`) keeps strict
     validation (finite/in-range, ≥2 points, malformed point rejects whole response, degenerate
     `[p,p]` still accepted) and returns multi-bend/dense coordinate arrays unchanged in order.
     No simplification, smoothing, dedupe/reorder, road-snap or synthesis; error still yields no
     line and `is_estimate` still yields dashed API geometry.
   - Confirm framing/locator helpers (`packages/mapkit/src/locator.ts`) include all polyline points
     and still frame pickup/stops/dropoff/driver/rider correctly with dense curved geometry;
     add unit coverage for curved/dense routes and pending-stop framing.
2. **Line joins/caps in the shared paint contract.**
   - Extend `PolylineProps` and the web `webPolylineLayer` paint (and the shared native/GeoJSON
     paint contract consumed by both apps) with explicit line join/cap semantics:
     - ready solid route: `line-join: round`, `line-cap: round`;
     - estimate dashed route: `line-join: round`, `line-cap: butt` (preserve visible dash gaps).
   - Values live in shared mapkit constants/builders, not app screens. Consolidate the duplicated
     app-local route paint logic so rider and driver web/native all consume the same shared paint
     contract (no app-local shim/duplicate rules).
   - `toGeoJsonLine`/native polyline props carry coordinates and paint fields as today; no raw
     design color/width literals; token color/width/dash derivation unchanged.
3. **Rider map consumption.**
   - Rider web (`apps/rider/src/features/map/MapView.web.tsx`) and native
     (`MapView.native.tsx` + `routeGeoJson.ts`) consume the shared geometry/paint contract, render
     the returned polyline unchanged, keep pick/drop/stop markers using existing snapped/raw
     display rules, and preserve reveal animation/estimate banner/error-no-line behavior.
   - No new testIDs or selector changes expected; if any contract text changes, update
     `design/specs/e2e-contract.md` first. Storybook compositions/baselines change only if a shared
     visual primitive is intentionally updated (confirm `npm run design:parity` and
     `npm run visual:baselines`).

## Tests

- `packages/mapkit/test/mapkit.test.ts` (or sibling): dense road-following polyline preserved
  exactly; bend points/order survive validation; error/estimate/malformed/degenerate cases stay
  honest; web layer/native paint carry round join and solid-round vs dashed-butt caps; token
  values still drive color/width/dash; framing includes curved route and stops.
- Rider route/geometry tests: API polyline passes through ordered stops and map source feature
  contains the unchanged multi-bend coordinates; estimate keeps API geometry dashed behind
  banner; outage keeps no line/retry.
- Update rider Playwright route fixtures in `e2e/specs/rider-core.spec.ts` to realistic
  multi-bend road geometry (still built from request waypoints for stop assertions), asserting the
  existing ordered-stop/8-stop/destination-change/restored-route checks against the curved
  geometry. Keep existing selectors; no Go/API behavior is faked differently.
- Android verification on the native Windows emulator host: rider Home/active trip renders a
  curved road-following route on web and `npm run test:android` Maestro flow; manual visual check
  of line joins/caps and endpoints on the emulator (iOS remains out of scope).

## Verification

```bash
npm run test:unit
npm run lint
npm run design:parity
npm run visual:baselines
npm run build:apps && npm test
npm run verify
# Native Windows host only:
npm run test:android
```

Adversarial landing review and final-tree gate confirmation are required before condensing into
`rider_app_plans/STATUS.md` and deleting this plan.
