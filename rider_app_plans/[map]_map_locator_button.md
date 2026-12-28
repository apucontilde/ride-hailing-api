---
tag: map
status: open
depends_on: ["landed Expo rider thin loop (STATUS.md)", "landed Expo driver thin loop (driver_app_plans/STATUS.md)", "landed rider request screen (STATUS.md)"]
---

# Shared: Map locator button (rider + driver) — shared-primitive remainder

> **Partial (2026-12-28):** the locator behavior and camera controls are landed in both apps
> (`apps/rider/src/features/map/locator.ts`, `LocatorControl.tsx`,
> `apps/driver/src/features/trip/*`, `driver-map-locator`, `rider-map-locator`, `locator.test.ts`
> in both apps). **Remaining:**
> extract the duplicated app-local locator state machine/control into one shared `packages/`
> primitive (no app-local copies) and add Playwright coverage asserting the locator is present and
> non-mutating in both maps.
>
> Canonical shared plan; lives in `rider_app_plans/` because the rider owns the shared map
> primitive contract. The driver app consumes this plan by reference (see
> `driver_app_plans/STATUS.md` → Open plans).

## Goal

Add one small locator button hovering over the map at the bottom-right in both Expo apps. It first
focuses the current location, then on subsequent presses (when a current-location focus is active)
frames the whole trip when an itinerary exists.

## Definition of ready (implementation notes)

- **Rider map:** `apps/rider/src/features/map/MapView.web.tsx`, `MapView.native.tsx`,
  `MapView.tsx`, `types.ts`; pass a real current location from the existing
  `apps/rider/src/services/location.ts` flow (not the manually selected pickup, which may differ).
  Show the button on every rider map stage (`Home`, `Matching`, `Trip`, and search map if it uses
  `MapView`); the action must not change ride state or call a write API.
- **Driver map:** `apps/driver/src/features/trip/MapView.web.tsx`, `MapView.native.tsx`,
  `MapView.tsx`, `mapTypes.ts`; the current location is the driver's existing `driver` position
  (the same fix published while online/on-trip). Show the button on `OnlineScreen` and
  `TripScreen`; switching focus must not trigger a location publish, dispatch change, or stage
  change.
- **Shared primitive/layout:** keep the control role-agnostic. Add a small shared map control
  primitive under `packages/ui` (composed with the existing icon/button vocabulary, or an
  `IconButton` if available) and pass labels/testIDs from each app. Use only tokens (`space`,
  `radius`, `border`, `color.surface`, `color.line`, `color.fg`), never raw colors or app-local
  shims. Rider minimum target is 48 px; driver minimum is 56 px (`theme.size.touchMin`).
- **Placement:** `position: absolute` in the bottom-right of the map viewport, with safe spacing
  from the edge and without covering the map attribution. Rider's attribution is the centered
  bottom overlay; driver web currently attaches MapLibre attribution at bottom-right, so either
  offset the locator above it or adjust the attribution position in the same change. It must
  remain reachable without scrolling and must not cover sheet controls.
- **Web/native APIs:** web uses MapLibre `map.flyTo` for current location and `map.fitBounds` for
  the itinerary; native uses the existing `Camera` control (or an equivalent imperative ref) with
  the same two camera targets. Auto-fit effects on route endpoints must not immediately override a
  locator focus; pressing locator again or changing the itinerary may re-enable auto-fit.
- Keep the existing `MapView` prop shapes backward-compatible where possible; add optional
  `currentLocation` (or equivalent) and `locatorTestID`/callback props rather than duplicating
  camera logic in every screen.

## Behavior

- **No location fix:** pressing locator never moves to a fabricated or stale fallback coordinate.
  If the app already has a current-location fix, focus it; otherwise invoke the existing
  permission/location-retry path (or show the existing unavailable state). A denied/offline state
  must not silently center on `(0, 0)` or a default city.
- **First press (idle / not currently focused on location):** center and zoom to the current
  location; mark the locator as current-focused.
- **Subsequent press while current-focused:** if an applicable itinerary exists, frame the whole
  trip (pickup, ordered stops, dropoff, route/trip bounds, and the driver position when present);
  mark the locator as itinerary-focused. If there is no itinerary (for example rider Home with no
  destination, or driver Online waiting for an offer), the press keeps focusing the current
  location and is a safe no-op.
- **Next press from itinerary-focused:** return to the current location (toggle back). With no
  itinerary the button only ever focuses the current location.
- The pure cycle state (`idle | current | itinerary` and the next action) must be extracted and
  unit-tested so both apps share the same state machine rather than duplicating it.
- Accessible label/state follows the action and focus: e.g. `Center on current location` when
  current focus will be applied, `Show whole trip` when the next press frames the trip, and a clear
  feedback/disabled treatment while a location permission request is pending. The button is a
  proper `accessibilityRole="button"` with an accessible state, not a view with an onPress.
- The locator never writes to the API, never changes `ride.status`, never changes the quote or
  route geometry, and never changes the booking/driver state.

## Selectors

Add `rider-map-locator` and `driver-map-locator` to `design/specs/e2e-contract.md` before
implementation. Keep all existing map/root IDs (`rider-home-map`, `driver-map`, `rider-trip`,
`driver-trip`, etc.) unchanged. If the button has a focus/state test hook, keep the root testID
stable and expose state through accessibility attributes rather than a second selector.

## Tests

- Unit-test the shared `locator` state machine (`idle → current → itinerary → current`, no-itinerary
  case, unavailable location) under `apps/rider/test/` or the shared package.
- Add a focused Playwright assertion that the control is present in both rider and driver maps and
  does not alter ride state; existing map/route honesty tests must stay green.
- Manually verify both web and Android (native Windows emulator host for Android) that presses
  recenter/frame as described, including when the map has no route and when the driver is online
  with no offer.

## Verification

```bash
npm run lint && npm run test:unit && npm run design:parity
npm run build:apps && npm test
npm run test:android   # native Windows emulator host only (not WSL)
```
