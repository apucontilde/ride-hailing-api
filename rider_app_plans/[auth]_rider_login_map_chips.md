---
tag: auth
depends_on: ["landed rider login screen + shared @poc/ui primitives (STATUS.md)"]
status: open
---

# Rider: rotating value chips over the login map (Option 5)

Add a small, non-interactive value-chip rotator hovering over the rider login map so the
sign-in hero communicates what the rider app is for, while the live map, the sign-in form,
auth behavior, and every existing selector stay unchanged. No API contract or client
network changes are required.

## Goal

- The rider login screen's map area carries clear rider value copy (`Rider` app identity and
  benefits) instead of being an empty map next to the form.
- Chips cycle one at a time over the map with restrained motion from the design language
  (fade/translate, `240ms ease-out`, no spring/parallax) and a deterministic static state.
- All existing login behavior is preserved: email/password submit, busy state, notice/error
  toast, create-account, forgot-password, capability-gated social sign-in, appearance
  control, location permission/fix map recenter, keyboard/safe-area handling, 200% text.
- No duplicate micro-label: chips are sentence-case body/meta copy, not another uppercase
  eyebrow (the login `SectionHeader` remains the one allowed micro-label).

## Current state (evidence)

- Rider login composes a live `MapView` (`NO_ROUTE`, a single `You` driver marker) beside a
  scrollable form — `apps/rider/src/features/auth/LoginScreen.tsx:99-229`.
- The map is a plain `View` with no overlay layer today; the rider login story mirrors the
  same composition — `packages/ui/src/components/RiderAuthStates.stories.tsx:36-128`.
- Selector contract for login lives in `design/specs/e2e-contract.md:20-25`; login flows are
  described in `design/specs/flows.md:54-67`.
- Shared role-agnostic primitives live in `packages/ui` and are exported from
  `packages/ui/src/index.ts`; motion tokens are `duration.fast`/`duration.normal` and
  `motion.ease` (`packages/tokens/src/base.json:41-46`, `packages/ui/src/theme/tokens.ts:29-30`).
- Rider login visual baselines are the `compositions-riderauthstates` stories
  (`packages/ui/baselines/compositions-riderauthstates/`); the a11y test has a stable
  login testID allowlist (`packages/ui/test/rider-a11y.test.tsx:595-607`).

## Scope

In scope:

- A shared role-agnostic `MapValueChips` primitive in `packages/ui` (themed via tokens/props,
  no role checks) plus a shared reduced-motion helper/hook.
- Rider login composition wiring/rider copy, selector contract row, story compositions and
  baseline updates, unit/a11y tests.
- Update `design/specs/flows.md` login note if needed.

Out of scope:

- Option 6 (full-bleed floating-island login, decorative pickup/dropoff markers and car
  animation) — separate big-picture plan.
- Any API/auth/network/session changes; register/forgot/reset/social flows; login layout
  split changes; interactive map controls; real data or live-status claims in chips.
- Changing the login header/eyebrow copy or top bar (separate copy work).

## Copy (rider)

Initial rider chips, sentence case, honest product copy with no guarantees or live numbers:

1. `Upfront price estimate`
2. `Request in a few taps`
3. `Track every trip`

Copy lives in the rider composition (not in `packages/ui`); no fixed-fare/fare-guarantee
wording, no hardcoded currency, no ETA/number fiction. Keep each chip short enough to fit at
200% text scale without clipping (wrap up to two lines inside the chip or keep one line
ellipsized; prefer wrapping so text is not truncated at 200%).

## Shared primitive: `MapValueChips`

New `packages/ui/src/components/MapValueChips.tsx`, exported from the package barrel.

- Props (role-agnostic): `items: readonly string[]`, `testID?: string`, `intervalMs?: number`
  (default ~4000), `animate?: boolean` (default `true`; callers/tests/stories can force a
  static frame), `textScale?: number`, `density?: Density`/`mode?: TokenMode` as needed.
- Visual: one floating pill/surface positioned over the map using tokens only (`color.surface`,
  `color.line`, `color.fg`/`color.muted`, radius/shadow/spacing tokens); fixed/reserved
  height+width so rotation never shifts layout; `pointerEvents="none"` so it never blocks
  map/form gestures; no press action.
- Rotation: one chip visible at a time; transition via opacity + small translateY using
  `theme.duration.normal`/`theme.motion.ease` (no spring, no overshoot). Loop through
  `items`; reset to first item when `items` changes; empty list renders nothing; single item
  is static with no timer.
- Pause/cleanup: pause rotation while app is backgrounded (React Native `AppState`) or the
  web page is hidden; clear timers on unmount; no timers scheduled when `animate === false`
  or reduced motion is active.
- Reduced motion: shared `useReducedMotion` helper/hook (RN `AccessibilityInfo` + web
  `matchMedia('(prefers-reduced-motion: reduce)')` + change listeners) so the real apps render
  the first chip static when the OS/browser requests reduced motion. No animation dependency
  outside existing React Native primitives (no new runtime library).
- Accessibility: decorative ambient copy — hidden from the accessibility tree
  (`importantForAccessibility="no-hide-descendants"` / `aria-hidden`) and not a live region
  (rotating announcements are noisy); not focusable; never the only place app/value copy is
  communicated (the form header already carries role identity).
- Placement contract (locked 2026-12-29): **top-center** tokenized overlay inside the map
  container; safe-area aware; must not cover MapLibre attribution (always visible, bottom
  corners), map locator/controls, or form controls in portrait and landscape.
- Rotation timing (locked 2026-12-29): **4000 ms** loop, pause while hidden/backgrounded,
  static first chip under reduced motion or `animate === false`.

## Rider composition

- `apps/rider/src/features/auth/LoginScreen.tsx`: wrap the existing map `View` with a
  `position: relative` overlay layer and render `MapValueChips` with `testID="rider-login-map-chips"`
  and the rider copy above the map. Keep `MapView`, `rider-login-map` testID, location
  recenter, form copy, buttons, social block, appearance control, toast, and scroll behavior
  unchanged. Use `textScale` from `useTextScale()`.
- Selector contract first: add `rider-login-map-chips` to the Login row in
  `design/specs/e2e-contract.md` (preserve `rider-login`, `rider-login-map`,
  `rider-login-email`, `rider-login-password`, `rider-login-submit`, `rider-login-error`,
  `rider-register*`, `rider-forgot-password`, `rider-social*`). Note the overlay is
  decorative and non-interactive. Update `design/specs/flows.md` login note if it describes
  the map area.
- `packages/ui/src/components/RiderAuthStates.stories.tsx`: add the chips over
  `StoryMapCanvas` in the login composition with `animate={false}` (deterministic first chip)
  so `Login`, `LoginError`, `TextScale200` baselines show the overlay in rider/driver token
  modes without motion nondeterminism. No new role branch in `packages/ui`.

## Tests and gates

- `packages/ui/test/map-value-chips.test.tsx`: renders the first chip; advances on fake timers
  and loops; single item/empty list static; `animate={false}` and reduced-motion render a
  static frame with no timers; `pointerEvents="none"` and decorative accessibility hiding;
  unmount clears timers; `items` change resets index. Add a unit test for the reduced-motion
  hook internals if the helper has pure logic.
- `packages/ui/test/rider-a11y.test.tsx`: include `rider-login-map-chips` in the login
  allowlist and assert it is not exposed as an interactive/accessible control; keep existing
  login/contrast/200% checks green.
- App test: add `apps/rider/test/login-map-chips.test.ts` (or extend an existing login test)
  for the rider chip copy list (non-empty, sentence-case, no currency/ETA digits) and that
  the login screen composes the primitive with the rider testID; keep auth/social/account
  tests untouched.
- Visual baselines: update `compositions-riderauthstates` login/login-error/text-scale-200
  baselines only after reviewing the four-mode diffs (`npm run visual:baselines:update`).
- Playwright/Maestro: existing login flows must stay green unchanged (selectors untouched);
  no new e2e assertions on rotating chip text.

## Verification

```bash
npm run test:unit
npm run lint
npm run design:parity
npm run visual:baselines
npm run verify
git diff --check
```

Android emulator gates (`npm run test:android`) are native-Windows-only on the emulator host
and should be run before landing if login screen code changed (`AGENTS.md` fact 1).
