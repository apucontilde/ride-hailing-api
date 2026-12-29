---
tag: map
depends_on: ["landed rider login map + shared marker contract (STATUS.md)"]
status: open
---

# Rider app: person marker not visible on the login map

Make the rider person marker actually appear in the running rider app (web + native,
light + dark) and remain visible after location recenter, with the existing accent-green
person glyph and `You` label.

## Goal / acceptance criteria

- On the rider login screen the accent-green person marker is visible immediately on first
  render, centered in the map viewport at the default city (no location permission needed),
  and stays visible after a real location fix recenters the map.
- Rider login map works on **both** web and native MapLibre implementations; the marker is
  the icon-only person silhouette (filled `color.action`), not the old car marker, with
  accessible label `You` where exposed.
- No change to login behavior/selectors/API: `rider-login`, `rider-login-map`,
  `rider-login-email`, `rider-login-password`, `rider-login-submit`, register/forgot/social
  and appearance stay intact.
- **Owner-locked scope (2026-12-29):** render the person marker on the rider **login** and
  **Home** maps only; matching/active-trip maps stay unchanged (pickup/dropoff/vehicle/locator
  semantics preserved).
- Existing person marker story (`RiderAuthStates` login) and new runtime verification agree
  with the real map.

## Current state and root causes (evidence)

- `apps/rider/src/features/auth/LoginScreen.tsx:105-110` now passes
  `rider={{ ...mapCenter, label: 'You' }}` to `MapView` (previously it abused `driver=`
  for the "You" marker). `mapCenter` is a random default city until a location fix arrives;
  `mapKey` increments on fix to remount the map.
- Web `MapView` (`apps/rider/src/features/map/MapView.web.tsx`):
  - map creation centers with `firstValidLocation(driver, pickup, dropoff, currentPoint)`
    (`:84`) — **`rider` is not in this list**; when pickup/dropoff/driver/current location
    are absent (login without permission), no center is supplied and the marker at
    `mapCenter` is off-screen (MapLibre default center);
  - the framing effect (`:142-184`) builds `points` from pickup/dropoff/currentPoint only;
    `rider` is ignored and missing from the effect dependencies (so even if map center
    existed, framing/refly does not use the marker).
  - the marker effect (`:230-252`) does add the rider marker (`addMarker(rider, 'rider', ...)`),
    but if the camera is elsewhere the marker is invisible in practice.
- Native `MapView` (`apps/rider/src/features/map/MapView.native.tsx`):
  - `centerPoint = firstValidLocation(pickup, dropoff, driver, currentPoint)` (`:70-75`)
    ignores `rider`; initial camera coordinates default to `[0, 0]` when no other point
    exists;
  - initial camera sync effect (`:80-93`) and endpoint key logic track pickup/dropoff/driver/
    currentPoint but not `rider`; a `rider` change alone does not re-center the camera.
  - marker render (`:250-254`) uses `markerView('rider', ...)` which renders the person
    Icon, but it is placed at `mapCenter` while the camera is at `[0, 0]`.
- The static story fixture (`packages/ui/src/components/RiderCompositionFixtures.tsx`
  `rider` branch, `RiderAuthStates.stories.tsx` login) shows the person marker because the
  story map is a fixture, not the real MapLibre camera — this is why unit/a11y/story baselines
  passed while the running rider app still did not show it.
- Home/trip rider maps do not currently pass `rider`; they show pickup ring, dropoff dot,
  driver vehicle marker and current-location via locator. `firstValidLocation` and
  `locatorItineraryPoints` (`packages/mapkit/src/locator.ts`) know pickup/dropoff/stop/
  driver/route but not the new `rider` prop.

## Plan / implementation surfaces

1. **Camera/framing includes the rider marker**
   - Web `MapView.web.tsx`: include `rider` in the initial center priority for the login
     map (`firstValidLocation(rider, driver, pickup, dropoff, currentPoint)` or agreed
     priority) and in the framing effect fallback points when no pickup/dropoff/current
     is present; add `rider` coordinates/label to effect dependencies. Make sure a real
     location fix (`currentPoint`/mapKey remount) still centers/fits correctly and does not
     fight the marker.
   - Native `MapView.native.tsx`: include `rider` in `centerPoint` priority and in the
     initial-camera-sync effect dependencies/logic so first render and location-fix
     remount center on the person marker; ensure camera doesn't stay at `[0,0]`.
   - Consider extracting/extending a tiny pure mapkit helper (or reusing
     `firstValidLocation` ordering tests) so both web/native share the exact
     login-center priority; update `locatorItineraryPoints` if rider should participate in
     locator fit/locate on screens that pass it.
2. **Verify marker rendering on both platforms**
   - Web: confirm `webMarkerPresentation`/`createWebMarkerElement` person marker DOM is
     visible at 32×32 (transparent container, accent-green SVG `personGlyphMarkup`), not
     obscured by host map CSS/attribution/z-index; check in running rider web login and
     Playwright.
   - Native: confirm `<Marker>` child `markerView('rider', ...)` with transparent View +
     `<Icon name="person" size={layout.iconSize} color={spec.fill} />` is actually visible
     on Android MapLibre inside `Marker`; if react-native-svg inside Marker has rendering
     issues, fix the native marker primitive (or use a supported marker view approach)
     rather than hiding the bug. Keep accessible anchor/testID if needed for Maestro.
   - Check dark mode accent contrast (`color.action` rider-dark `#7BC47F`) on map.
3. **Product scope (locked: login + Home only)**
   - Fix login visibility and pass/render the `rider` person marker on rider **Home** as the
     rider's own position, preserving pickup ring/dropoff/driver vehicle/locator semantics;
     keep Home camera framing/center working when the rider prop is present. Do not add it to
     matching/active-trip maps. Document the login + Home behavior in `design/specs/flows.md`.
   - Preserve the login `You` marker on `rider` prop; do not regress driver car marker
     (`driver` prop) on active trip maps.
4. **Selectors/contract**
   - If adding an e2e/visual assertion for the visible login marker, update
     `design/specs/e2e-contract.md` first (e.g. a stable marker selector such as
     `rider-login-marker` / aria-label `You`) and keep existing login selectors/tests.

## Tests and verification

- Mapkit/unit tests for the center-priority/helper (login with only `rider` resolves to
  rider coordinates; existing pickup/dropoff/driver priorities unchanged; both web/native
  use the same helper or matching tests).
- Home map tests: `rider` prop renders the person marker without replacing pickup/dropoff/
  driver markers or breaking Home framing; matching/active-trip maps do not receive it.
- Rider web Playwright/visual check: login map shows the person marker at the map center
  (and after geolocation fix if applicable); existing login flows still pass.
- React/component tests where practical for `MapView`/story fixture; keep `rider-a11y`
  `aria-label="You"` assertion green.
- Native Android emulator verification on a Windows host (`npm run test:android` / manual
  login map check) because story baselines do not exercise MapLibre camera; confirm the
  person marker is visible on the native login screen at default city and after location
  permission.
- Run `npm run test:unit`, `npm run lint`, `npm run design:parity`, affected visual
  baselines, `npm run verify`.
