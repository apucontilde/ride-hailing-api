---
tag: auth
depends_on: ["landed login/auth screens + shared @poc/ui and @poc/mapkit primitives (STATUS.md)"]
status: deferred
---

# Login-only map-first immersion — big-picture plan (Option 6)

> **Deferred by owner (2026-12-29).** Kept as the experience/roadmap reference; resume only
> after the remaining login design decisions are made.

> **Broad chain-head vision for the login screen only** (rider + driver). No API contract
> changes and no changes to the authenticated app shell. This file sets the experience
> contract, open decisions, and phased roadmap; each implementation stage should be refined
> into concrete app-domain execution before coding. Rider stage owner: `rider-planner`;
> driver stage owner: `driver-planner`.

## Vision

Turn the login screen into a **map-first hero** instead of the current split map + form:

- The map fills the login screen (edge-to-edge, or the dominant layer on every viewport).
- **Floating UI islands** sit *over* the map with minimal chrome, so the map stays visible
  around and behind them:
  - a compact brand/identity island (`Ride hailing` + role badge `Rider` or `Driver`, app
    title, maybe one short line);
  - a login/auth island containing the minimal needed controls — email, password, primary
    `Sign in as rider` / `Sign in as driver`, secondary `Create account` (rider only today),
    `Forgot password?` (rider only today), and appearance control; social sign-in rendered
    only when build-configured providers exist; notices/errors as an inline island message
    or toast;
  - optionally a tiny floating micro-island/control (appearance or brand chip) if the auth
    island needs to stay compact.
- **Map scene behind the UI**: pickup marker, dropoff marker, and a vehicle marker that pops
  in and animates along an illustrative route between/around them. The car and route sit
  *behind* the floating UI islands (z-order: basemap → decorative route/markers/vehicle →
  floating islands), so the island surfaces never hide the whole scene and the map remains
  the visual hero.
- **Role-specific scene**:
  - Rider login: light theme, pickup ring/dropoff dot pair, car approaches the pickup marker
    and pops in; copy/actions for requesting rides.
  - Driver login: dark theme, driver-oriented scene (car cruising/approaching a pickup or
    zone route), no registration entry today; copy/actions for going online and driving.
- The scene is clearly **ambient/decorative** (not live server ride data, no real API ride
  state, no fabricated ETA/fare/money). Route honesty stays intact: it must not masquerade as
  a real server polyline/trip contract on login.

## Scope boundaries (login screen only)

In scope:

- `apps/rider/src/features/auth/LoginScreen.tsx` and
  `apps/driver/src/features/auth/LoginScreen.tsx` redesign and their app-side composition
  modules/tests.
- Shared primitives in `packages/ui` (role-agnostic floating island/surface, brand lockup,
  scene overlay primitives, reduced-motion helper, deterministic animation frame props).
- `packages/mapkit` + app `MapView.{web,native}.tsx` capabilities needed to render the
  decorative login scene (pickup/dropoff markers + vehicle marker along a decorative route)
  on both web and native. Do not build a separate map stack.
- `design/specs/{design-language,flows,e2e-contract}.md` updates first; wireframe/spec
  artifact for the login screen if design gate requires it; Storybook compositions and
  intentional visual baselines for rider and driver login states.
- Existing login/auth behavior must remain byte-for-byte equivalent functionally: email/
  password login, busy/error/notice, register entry (rider), forgot-password entry (rider),
  capability-gated social sign-in (rider), appearance control, location permission/fix and
  map recenter, safe areas, keyboard avoidance, 200% text scale, and all existing login
  selectors.

Out of scope:

- Any authenticated screen, TopBar/menu, home/trip flow, or Option 5 chips (unless the owner
  chooses to fold chips into the islands as a later stage).
- API/auth/session/token/refresh/social contract changes; new auth providers; driver
  self-registration or driver forgot-password flows; onboarding/marketing flows; actual
  ride request/dispatch/live tracking on login.
- Real-time map data or server-owned statuses on login; the decorative scene is not a ride.
- Changing `design/options/`, Look C tokens/parity, or adding raw design values. No new UI
  library or animation dependency if React Native primitives suffice.

## Current state (evidence)

- Both login screens are split map + form, with `NO_ROUTE` and a single local marker:
  `apps/rider/src/features/auth/LoginScreen.tsx:99-229`,
  `apps/driver/src/features/auth/LoginScreen.tsx:81-134`.
- Existing login selectors/contract: `design/specs/e2e-contract.md:20-25,64-68`,
  login flows `design/specs/flows.md:54-67,79-81`.
- Design language gates: map dominance/58–42 split, sparse micro-labels once per screen,
  motion `fast 120ms`/`normal 240ms` ease-out, no parallax/spring overshoot; shared
  primitives in `packages/ui`; roles vary via theme+props only —
  `design/specs/design-language.md:22-66`.
- Rider login story/baselines exist (`RiderAuthStates.stories.tsx`,
  `compositions-riderauthstates`); there is currently no driver auth composition story.
- Map stack: rider/driver `MapView.{web,native}.tsx` over `@poc/mapkit`; marker symbols and
  pickup ring/dropoff dot tokens are already established (`rider_app_plans/STATUS.md`
  `[design]` evidence; `packages/tokens/src/base.json:54-68`).
- No reduced-motion helper exists yet in the repo (grep finds none); Option 5 introduces one
  in `packages/ui`, reusable here.
- Existing uncommitted copy/top-bar work is not part of this plan; this plan owns the
  login-screen map/island composition only.

## Experience contract (to refine in design/specs first)

1. **Layout**
   - Portrait: full-screen map background; brand island near the top; auth island anchored
     toward the bottom (keyboard-aware, scrollable at 200% text and when keyboard opens) with
     enough transparent/visible map around it to read the scene; no full-width opaque panel
     that hides the map.
   - Landscape/tablet: map fills the screen; auth island confined to one side (e.g. right
     or bottom-right, width-capped) and brand/micro islands on the opposite side; island
     never covers MapLibre attribution (always visible, bottom corners) or each other.
   - Island visual: tokenized surface/line/radius/shadow (`color.surface`, `color.line`,
     `radius`, `shadow.surface`), no raw values; role variation only through rider/driver
     tokens. Contrast over map must pass the existing contrast gates (use surface/scrim
     tokens; no text directly on busy map roads without a surface).
2. **Controls retained (minimal)**
   - Rider: email, password, `Sign in as rider` (existing busy label `Signing in…`), `Create
     account`, `Forgot password?`, capability-gated social sign-in section when configured,
     appearance control, error toast/notice. Keep all current selectors (`rider-login`,
     `rider-login-email`, `rider-login-password`, `rider-login-submit`, `rider-login-map`,
     `rider-login-error`, `rider-register`, `rider-forgot-password`, `rider-social*`,
     `rider-appearance-*`).
   - Driver: email, password, `Sign in as driver`, appearance control, error toast. Keep
     `driver-login`, `driver-login-email`, `driver-login-password`, `driver-login-submit`,
     `driver-login-map`, `driver-login-error`, `driver-appearance-*`. No register/forgot
     buttons on driver login unless a future API/domain plan adds those flows.
   - Do not remove any auth entry point or change validation/error/session behavior.
3. **Map scene (decorative)**
   - Pickup marker (ring/tokenized), dropoff marker (dot/tokenized), and a vehicle marker
     that pops in (short token-duration scale/opacity reveal, no spring overshoot) then
     travels along a smooth illustrative route between/around the markers; scene sits behind
     the islands.
   - Scene is deterministic per role and anchored to the login map center/city behavior
     (decide how it interacts with the existing random default city and device fix recenter
     so the route/markers stay visible and plausible rather than drifting off-screen).
   - Route/markers are decorative only: no server `color.route` full-strength real-trip
     styling that implies a live request, no fabricated ETA/fare/seat labels, no network
     dependency for the scene beyond the basemap. (Design/owner must approve exact styling
     and whether an "illustrative" micro-caption is needed.)
   - Map interaction: decide whether pan/zoom stays enabled on login (touch conflicts with
     form/islands must be avoided); basemap attribution and tiles remain the existing
     MapLibre setup.
   - Motion: honor reduced motion (freeze on a composed static frame — car at a readable
     midpoint/end, markers visible), pause when backgrounded/hidden, clear timers/animation
     loops on unmount, transform/opacity only, no continuous layout work; `animate={false}`
     deterministic frame for stories/visual baselines/tests.
   - Accessibility: decorative scene hidden from the accessibility tree (markers/car are not
     controls and are not announced); UI islands remain in logical focus/reading order
     (brand → auth fields/actions → secondary links/appearance); no focus trap; 200% text;
     56px driver targets; errors remain reachable/announceable.
4. **Brand/identity**
   - Identity island carries the role-distinguishing copy already agreed for login
     (`Ride hailing` + `Rider`/`Driver`; titles `Request a ride` / `Go online and drive`) so
     the two apps remain clearly distinguishable on first glance. No second uppercase
     micro-label beyond the one allowed screen label.

## Open decisions to settle before implementation stages

1. **Island layout**: single combined island vs split brand island + auth island + optional
   micro control island; compact always-visible fields vs expandable auth card; exact
   portrait/landscape anchoring and max width/height; keyboard behavior on iOS/Android/web.
2. **Auth island density**: whether appearance control and social sign-in live inside the
   auth island or in a small separate floating control/sheet; rider register/forgot link
   placement; keep everything reachable at 200% text.
3. **Scene honesty/design**: exact decorative route/marker styling that clearly reads ambient
   (not a live trip); whether to show a tiny caption; how the scene anchors to the basemap
   and device-fix recenter; whether map pan/zoom is enabled on login.
4. **Animation spec**: exact pop-in/travel durations/easing within the existing motion
   tokens; loop behavior (ambient infinite loop vs play once on mount vs replay affordance);
   reduced-motion static frame; background pause; web/native implementation route (MapLibre
   symbol/source animation vs React Native overlay marker animation interpolated along the
   route) and parity expectations.
5. **Shared primitives boundary**: which pieces become role-agnostic `packages/ui` primitives
   (floating island/surface, brand lockup, scene overlay, reduced-motion hook) vs app
   composition; whether map scene rendering lives in `packages/mapkit` or app `MapView`s
   with a shared pure scene spec (coordinates/route/interpolation helper).
6. **Story/selector contract**: new map-scene/island testIDs (preserve all existing login
   ids), new driver auth composition story, deterministic animation frame props, exact
   baseline families (login/error/busy/notice/200% text/keyboard open/portrait+landscape/
   reduced motion/rider+driver modes).
7. **Relation to Option 5**: land Option 5 chips first as a standalone quick win, fold them
   into the islands, or supersede them (avoid duplicate rotating chips once islands exist).

## Phased roadmap (broad)

- **Phase 0 — Design/spec gate**
  - Update `design/specs/design-language.md` (login map-first exception/island/floating
    surface/motion rules), `design/specs/flows.md` (login layout, scene, keyboard/landscape),
    and `design/specs/e2e-contract.md` (new selectors first, existing ones preserved);
    create/refresh the login wireframe/spec artifact if the design gate requires it.
  - Settle the open decisions above; define owner-approved copy for both roles.
  - Define Storybook composition states + deterministic animation frame strategy.
- **Phase 1 — Shared building blocks**
  - `packages/ui`: role-agnostic floating island/surface primitive (tokenized, safe-area/
    keyboard-aware, surface contrast over map), brand/identity lockup primitive, shared
    reduced-motion hook, deterministic `animate`/static-frame support (reuse Option 5's
    reduced-motion helper if landed).
  - Map scene: shared pure scene definition/interpolation helper + web/native rendering
    support for decorative pickup/dropoff/vehicle markers and route, using existing mapkit
    markers/style contract; unit tests for scene math/loop boundaries/reduced-motion frame;
    no API calls.
- **Phase 2 — Rider login composition**
  - Rebuild `LoginScreen.tsx` as full-bleed login map + floating islands + decorative scene
    behind them; preserve all existing rider login behavior/fields/links/social/appearance/
    errors/notices/selectors and location recenter behavior.
  - Update rider auth stories/fixtures and baselines; add unit/a11y/keyboard/200%/landscape
    tests; run Playwright/Maestro login flows.
- **Phase 3 — Driver login composition**
  - Rebuild driver `LoginScreen.tsx` with the dark role variant, floating islands and driver
    scene; preserve login behavior/selectors and 56px targets; add
    `DriverAuthStates.stories.tsx` (if not already added by Option 5) and baselines.
  - Add driver unit/a11y tests; run driver login e2e/Maestro flows.
- **Phase 4 — Polish, parity and landing**
  - Verify reduced motion, background pause, animation parity/performance on web + native
    Android emulator, contrast/token parity, no raw values, no role checks in `packages/`,
    all baselines intentional; update `STATUS.md` (condense each landed stage, delete stage
    plans per lifecycle), run adversarial review before landing claims.

## Risks / mitigations

| Risk | Mitigation |
| --- | --- |
| Decorative route reads as a real live trip (route-honesty conflict) | Style clearly ambient/decorative (lower emphasis, no live-trip labels/ETA/fare), no server route data, design approval before implementation |
| Map becomes hard to see under islands (defeats the concept) | Compact islands, measured max height/width, transparent/visible map margins, 200% text/landscape design review before code |
| Keyboard/200% text breaks the floating layout | Keyboard-aware scroll inside auth island, tested story states + web/native checks, portrait/landscape variants |
| Animation hurts battery/distracts or breaks baselines | Transform/opacity only, background pause, reduced-motion static frame, deterministic `animate={false}` story frame |
| Login regressions/social/register/forgot disappear | Preserve all existing auth entry points/selectors/behavior and flows tests; contract-first selectors |
| Web/native map scene parity drift | Shared pure scene spec + tests in mapkit, app `MapView` web/native parity checks, Android emulator gate before landing |
| Duplicate work with Option 5 | Decide fold/supersede relation in Phase 0; shared reduced-motion primitive |

## Verification (per implementation stage)

```bash
npm run test:unit
npm run lint
npm run design:parity
npm run visual:baselines
npm run verify
git diff --check
```

`go test -count=1 ./...`, `go vet ./...`, and `golangci-lint run ./...` remain required if any
Go code changes (not expected for this plan). Android emulator gates (`npm run test:android`)
are native-Windows-only on the emulator host (`AGENTS.md` fact 1).
