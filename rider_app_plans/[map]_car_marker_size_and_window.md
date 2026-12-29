---
tag: map
depends_on: ["landed shared marker contract + little-car glyph (STATUS.md)"]
status: open
---

# Map markers: car marker size + visible window (rider + driver, web + native)

> **Partial (2026-12-29):** the shared implementation is landed — aspect-aware marker layout,
> mask-free `evenodd` compound window path, `Icon` car width/height, web adapter, rider/driver
> native maps, story fixture/story usage and unit tests (see `rider_app_plans/STATUS.md` `[map]`).
> Remaining before closing this plan: regenerate the affected visual baselines (the driver trip
> composition baseline currently lacks the new marker) and complete the Android manual check.

Fix the vehicle/car marker in the shared map marker system so it is visibly larger on
rider and driver maps and its window cutout is clearly visible in both themes and on both
web and native.

## Goal / acceptance criteria

- The car marker is icon-only (no colored square background/border) with its glyph
  rendered at a legible, intentional size on the map (owner-locked 2026-12-29):
  - glyph height uses the vehicle marker size token (`size.vehicle`, 32px today) with
    proportional width derived from the 120×84 artwork (≈46px wide), not a 32×32 letterboxed
    car that renders only ≈22px tall.
  - the car reads at least as large as the 32px person marker on the same map; no clipping,
    no unintended padding, no layout shift.
- Heading rotation still works for vehicle markers (rotation around the visual center),
  and existing semantics stay intact: `shape: 'car'`, `icon: 'car'`, aria-label `Vehicle`,
  `rider-driver-marker` selector on rider trip maps.
- The window cutout is clearly visible against the map in light and dark/rider and driver
  token modes on web and native. **Rendering is locked to a mask-free transparent compound
  path** (evenodd window hole; no SVG mask ids/mask references); no raw color literals in
  component/app code (tokens only; existing lint rules must stay green).
- Rider `MapView` web + native render the same car glyph; driver `MapView` web + native
  render the same car glyph (both apps share the mapkit geometry); story fixture mirrors
  the real icon-only accent treatment.
- Affected story/visual baselines are regenerated only after both marker fixes are ready
  (see coordination note in `.tmp/person-car-sync.md` if present).

## Current state and root causes (evidence)

- `markerLayout` in `packages/mapkit/src/markers.ts:174-203` computes one square `box =
  tokens.size.vehicle` (32px) and sets `iconSize = box` for all icon-only markers
  (`person` + `car`). Container width and height are both 32px.
- `carGlyphMarkup` (`packages/mapkit/src/markers.ts:222-236`) and `Icon.tsx` car glyph use
  `viewBox="0 0 120 84"`; rendered inside a 32×32 square with default `xMidYMid meet`, the
  car scales to ≈32px wide × ≈22.4px tall, leaving vertical letterboxing and making the
  car look small.
- `Icon` (`packages/ui/src/icons/Icon.tsx:460-485`) renders every icon at a single square
  `size` (`width={dimension} height={dimension}`), with `viewBox="0 0 120 84"` only for
  `car`. Native marker views call `<Icon name="car" size={layout.iconSize} ... />`, so
  native car is letterboxed the same way. Story fixture
  `packages/ui/src/components/RiderCompositionFixtures.tsx` also uses `<Icon name="car"
  size={t.size.vehicle}>`.
- Window cutout is implemented with SVG masks:
  - web `carGlyphMarkup` inlines `<mask id="poc-car-window-mask">` with literal
    white/black rect/path per marker and `mask="url(#poc-car-window-mask)"` on the car
    group — duplicate ids if multiple vehicle markers exist, and mask/fill behavior differs
    across renderers;
  - native `Icon.tsx:80-99` uses react-native-svg `<Mask id="poc-car-window-mask">` with
    appearance-dependent `maskColors` (`surface`/`fg`); mask behavior/id collisions on
    native can hide the cutout;
  - the cutout path (`CAR_WINDOW_CUTOUT_PATH`, ≈18 units tall on the 84-unit canvas) is only
    ≈4–5px tall when the car is rendered ≈22px high, and a transparent hole over a similar
    map background is low-contrast — even a working mask reads as "no window".
- The car glyph is used by rider active-trip maps (`apps/rider/src/features/map/MapView.web.tsx`,
  `MapView.native.tsx` vehicle marker) and driver maps (`apps/driver/src/features/trip/MapView.web.tsx`,
  `MapView.native.tsx`), plus `packages/ui/src/components/RiderCompositionFixtures.tsx`
  and Icon/story compositions.
- Earlier local lint failure on raw `white`/`black` mask colors in `Icon.tsx` was replaced
  by token mask colors, but the mask architecture remains the risk; the fix should keep
  `npm run lint` clean without suppressions.

## Plan / implementation surfaces

1. **Aspect-aware marker layout**
   - Extend `MarkerLayout` in `packages/mapkit/src/markers.ts` with non-square glyph
     dimensions (e.g. `width`, `height`, `iconWidth`, `iconHeight`) derived from a single
     shared car aspect constant/`CAR_GLYPH_VIEW_BOX` in mapkit; do not duplicate magic
     numbers in apps.
   - Keep person marker square 32×32 (`iconOnly` person uses existing box); car marker uses
     height = vehicle marker size (32px), width = height × 120/84 (rounded ≈46px),
     centered/anchored so rotation stays around the visual center. Do not raise the marker
     size token or add app-local constants.
   - Keep borderless/transparent container styling for both icon-only shapes.

2. **Shared glyph geometry + visible window (locked: mask-free compound path)**
   - Export one shared car geometry definition/path (roof, body, wheels + a genuine window
     cutout as a compound path with `fillRule="evenodd"`) from mapkit; web
     `carGlyphMarkup` and native `Icon` consume the same path data/constants. No SVG
     `<mask>`/mask ids or cross-instance references anywhere.
   - Tokenize the body fill only; the transparent window hole must read clearly against
     map tiles at final car size in both light and dark modes. Verify legibility on web
     and Android native; no raw colors.
   - Keep the person glyph (`personGlyphMarkup`, `PERSON_GLYPH_PATH`, `Icon name="person"`)
     untouched.

3. **Renderers and fixtures**
   - `packages/mapkit/src/adapters/web.ts`: use layout dimensions for container and glyph;
     pass the correct color/size to `carGlyphMarkup`; keep icon-only detection.
   - `packages/ui/src/icons/Icon.tsx`: support car aspect ratio (e.g. optional width/height
     or aspect-aware sizing for `car`) while keeping other icons square and tokenized; make
     car glyph mask-free/token-safe.
   - Rider `MapView.native.tsx` and driver `MapView.native.tsx`: pass layout dimensions/aspect
     to the car Icon renderer; keep icon-only box styling, rotation, accessibility labels.
     Check rider `MapView.web.tsx` uses the shared web adapter and needs no extra logic.
   - `packages/ui/src/components/RiderCompositionFixtures.tsx`: car marker branch mirrors
     the real icon-only accent car and aspect; keep `testID="rider-driver-marker"` and
     `accessibilityLabel="Vehicle"`.
   - Check `Icon.stories.tsx` / `IconGrid` and any driver story fixtures for car sizing.

## Tests and verification

- `packages/mapkit/test/markers.test.ts`: assert car layout width/height aspect (width >
  32, height 32), no square letterboxing, heading rotation still applies, shared geometry
  includes a visible window cutout and no raw `#2b2d42` color; keep existing person marker
  tests.
- `packages/ui/test/*` / `rider-a11y.test.tsx`: keep `rider-driver-marker` aria-label
  `Vehicle`; ensure Icon car renders at non-square size without raw color literals and
  that `Icon` tests still pass.
- Add/verify a visual check for the car marker in rider active-trip composition (accepted/
  in-progress) and driver online/trip composition in both token modes; review baselines
  (do the final baseline update once both car + person marker changes are complete).
- Run `npm run test:unit`, `npm run lint`, `npm run design:parity`, `npm run visual:baselines`
  (scoped/final), `npm run verify`; Android emulator `npm run test:android` on the native
  Windows host before landing changes that affect native markers (`AGENTS.md` fact 1).
- Manual/app check: open rider active trip and driver online/trip map on web and Android
  emulator; confirm car size is clearly legible and window is visible in light/dark; confirm
  heading rotation at multiple headings.
