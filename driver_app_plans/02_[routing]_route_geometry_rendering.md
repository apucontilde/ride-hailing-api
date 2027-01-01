---
tag: routing
depends_on:
  - "landed geometry-accurate road routing/polylines (api_plans/STATUS.md [routing])"
  - "rider_app_plans/01_[routing]_route_geometry_rendering.md"
status: open
---

# Driver: road-geometry polyline rendering (stage 02)

> **Stage 02 of the cross-domain `routing` road-geometry chain.** The landed API head
> (`api_plans/STATUS.md` `[routing]`: geometry-accurate road routing/polylines) returns
> road-following polylines; rider stage 01 owns
> the shared `@poc/mapkit` geometry validation/paint contract (round joins; solid round caps,
> dashed estimate butt caps). This stage adopts that shared contract in the driver app and
> verifies the driver trip/offer route experience end-to-end.

## Scope

1. **Adopt shared mapkit paint/geometry contract in driver maps.**
   - Driver web (`apps/driver/src/features/trip/MapView.web.tsx`) and native
     (`MapView.native.tsx` + `routeGeoJson.ts`) consume the shared `@poc/mapkit` route geometry and
     line paint builder/fields from rider stage 01 (remove driver-local duplicate paint rules;
     no role checks or app-local shims). Ready solid routes use round joins/caps; dashed estimate
     routes use round joins/butt caps; API coordinates are rendered verbatim with no client
     simplification/smoothing/snap.
   - Preserve existing route honesty: failed route → Retry + no line; `is_estimate` → API
     geometry dashed behind banner; unknown ETA stays unavailable; driver/vehicle marker never
     snapped; pickup/stop/dropoff markers and framing keep existing snapped-else-raw / raw-on-
     estimate rules. Order/stop rows/pass-stop selectors and `useDriverRoute` request bodies are
     unchanged.
2. **Framing and multi-stop geometry.**
   - Ensure driver trip framing includes all curved route points plus pending stops/destination
     without regressing stop-pass removal, destination-not-duplicated, or pre-accept offer
     privacy (still only `stops_count`, no route/stop preview before accept).

## Tests / verification

- Driver route/geometry unit tests: curved/dense API polyline passes through ordered pending stops,
  destination not duplicated, passed stop disappears from geometry/markers/rows, estimate keeps
  dashed API geometry, outage has no line + Retry, shared paint fields reach web/native layers.
- Update driver Playwright fixtures in `e2e/specs/driver-core.spec.ts` to realistic multi-bend
  road geometry while keeping existing stop/pass/privacy/honesty assertions and selectors. Update
  `e2e/maestro/driver-core.yaml` only if a selector changes (none expected).
- Native Windows host: build release APK after prebuild/cleartext (AGENTS.md fact 1), run
  `npm run test:android`, and manually confirm curved route/turn joins on the `Pixel_6_API_33`
  emulator for accepted/enroute/in-progress/estimate/error states (iOS remains out of scope).

```bash
npm run test:unit
npm run lint
npm run design:parity
npm run visual:baselines
npm run build:apps && npm test
npm run verify
# Native Windows host only:
npx expo run:android --variant release
npm run test:android
```

Adversarial landing review and final-tree gate confirmation are required before condensing into
`driver_app_plans/STATUS.md` and deleting this plan.
