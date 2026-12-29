---
tag: auth
depends_on:
  - "../rider_app_plans/[auth]_rider_login_map_chips.md"
  - "landed driver login screen + shared @poc/ui primitives (STATUS.md)"
status: open
---

# Driver: rotating value chips over the login map (Option 5)

> **Stage 01 of the driver `auth` chain** — depends on the open rider chain head
> `rider_app_plans/[auth]_rider_login_map_chips.md`, which defines and lands the shared
> `MapValueChips` / reduced-motion primitive in `packages/ui`. Do not duplicate the primitive
> in the driver app.

Add a small, non-interactive value-chip rotator hovering over the driver login map so the
sign-in hero communicates what the driver app is for, while the live map, the sign-in form,
auth behavior, and every existing selector stay unchanged. No API contract or client
network changes are required.

## Goal

- The driver login screen's map area carries clear driver value copy (`Driver` app identity
  and benefits) instead of being an empty map next to the form.
- Chips cycle one at a time over the map with restrained motion from the design language
  (fade/translate, `240ms ease-out`, no spring/parallax; driver is a glanceable, no-overshoot
  surface) and a deterministic static state.
- All existing login behavior is preserved: email/password submit, busy state, error toast,
  appearance control, location permission/fix map recenter, portrait/landscape split, 56px
  driver touch targets, keyboard/safe-area handling.
- No duplicate micro-label: chips are sentence-case body/meta copy, not another uppercase
  eyebrow (the login `SectionHeader` remains the one allowed micro-label).

## Current state (evidence)

- Driver login composes a live `MapView` (`NO_ROUTE`, local map center marker) beside a
  scrollable form — `apps/driver/src/features/auth/LoginScreen.tsx:81-134`.
- The map is a plain `View` with no overlay layer today; there is currently **no driver auth
  composition story** (only `packages/ui/src/components/RiderAuthStates.stories.tsx` exists).
- Selector contract for driver login lives in `design/specs/e2e-contract.md:64-68`; login
  flows are described in `design/specs/flows.md:79-81`.
- Shared role-agnostic primitives live in `packages/ui` and are exported from
  `packages/ui/src/index.ts`; motion tokens are `duration.fast`/`duration.normal` and
  `motion.ease` (`packages/tokens/src/base.json:41-46`, `packages/ui/src/theme/tokens.ts:29-30`).
- Driver has no self-serve registration or forgot-password entry on login today (login and
  appearance only); do not add one in this plan.

## Scope

In scope:

- Reuse the shared role-agnostic `MapValueChips` primitive and reduced-motion helper landed
  by `rider_app_plans/[auth]_rider_login_map_chips.md` in `packages/ui`; wait for that
  prerequisite rather than duplicating the primitive.
- Driver login composition wiring/copy, selector contract row, a new driver auth composition
  story with baselines, unit/a11y tests.
- Update `design/specs/flows.md` login note if needed.

Out of scope:

- Option 6 (full-bleed floating-island login, decorative pickup/dropoff markers and car
  animation) — separate big-picture plan.
- Any API/auth/network/session changes; adding driver registration/forgot-password UI;
  login layout split changes; interactive map controls; real data or live-status claims in
  chips.
- Changing the login header/eyebrow copy or top bar (separate copy work).

## Copy (driver)

Initial driver chips, sentence case, honest product copy with no guarantees, live numbers or
hardcoded currency:

1. `Ride offers near you`
2. `See earnings at a glance` (locked 2026-12-29)
3. `Go online in one tap`

Copy lives in the driver composition (not in `packages/ui`); no mock earnings amounts,
currency symbols, or ETA/countdown fiction. Keep each chip short enough to fit at 200% text
scale without clipping (prefer wrapping to at most two lines inside the chip).

## Shared primitive: `MapValueChips`

Use the shared `packages/ui/src/components/MapValueChips.tsx` primitive landed by the rider
plan (`rider_app_plans/[auth]_rider_login_map_chips.md`) — role-agnostic props only,
tokenized surface/shadow/radius/spacing, no role checks in `packages/ui`.

Behavior contract (must hold for driver too):

- Props: `items: readonly string[]`, `testID?: string`, `intervalMs?: number` (default
  ~4000), `animate?: boolean` (default `true`), `textScale?: number`, optional
  `density`/`mode`. One chip visible at a time; reserved layout area so rotation never
  shifts the map or form; `pointerEvents="none"`; non-interactive.
- Rotation: opacity + small translateY using `duration.normal`/`motion.ease`; loops; resets
  on `items` change; empty renders nothing; single item static with no timer; pause when
  backgrounded/hidden; clear timers on unmount.
- Reduced motion: shared `useReducedMotion` helper/hook (RN `AccessibilityInfo` + web
  `matchMedia('(prefers-reduced-motion: reduce)')`); app renders the first chip static when
  requested; no timers when reduced motion or `animate === false`.
- Accessibility: decorative ambient copy hidden from the accessibility tree
  (`importantForAccessibility="no-hide-descendants"` / `aria-hidden`), not a live region,
  not focusable. 56px driver targets unaffected (chips are not controls).
- Placement contract (locked 2026-12-29): **top-center** tokenized overlay inside the map
  container; safe-area aware; must not cover MapLibre attribution (always visible, bottom
  corners), driver map controls, or form controls in portrait (map top, form bottom) and
  landscape (map left, form right).
- Rotation timing (locked 2026-12-29): **4000 ms** loop, pause while hidden/backgrounded,
  static first chip under reduced motion or `animate === false`.

## Driver composition

- `apps/driver/src/features/auth/LoginScreen.tsx`: wrap the existing map `View` with a
  `position: relative` overlay layer and render `MapValueChips` with
  `testID="driver-login-map-chips"` and driver copy above the map. Keep `MapView`,
  `driver-login-map`, location recenter, email/password/submit fields, copy, appearance
  control, toast, keyboard/safe-area behavior, and all selectors unchanged. Match the
  driver login's existing text-scale behavior (no `useTextScale` today — pass default or
  add only if consistent with the screen; do not change other driver screens).
- Selector contract first: add `driver-login-map-chips` to the Login row in
  `design/specs/e2e-contract.md` (preserve `driver-login`, `driver-login-email`,
  `driver-login-password`, `driver-login-submit`, `driver-login-map`, `driver-login-error`,
  `driver-appearance-*`). Note the overlay is decorative and non-interactive. Update
  `design/specs/flows.md` driver login note if it describes the map area.
- Add `packages/ui/src/components/DriverAuthStates.stories.tsx` (or a driver login story in
  the existing driver compositions) mirroring the driver login screen: map canvas with chips
  (`animate={false}` deterministic first chip), driver copy, email/password/submit, copy
  line, appearance control, error toast, 200% text, portrait/landscape-safe layout. It must
  render in both rider and driver token modes with visual baselines under
  `packages/ui/baselines/compositions-driverauthstates/` (follow the existing composition
  story conventions in `RiderAuthStates.stories.tsx` / `RiderCompositionFixtures.tsx`).

## Tests and gates

- Shared primitive tests live with the rider plan (`packages/ui/test/map-value-chips.test.tsx`);
  if both plans land together, do not duplicate the primitive.
- Add `packages/ui/test/driver-login-a11y.test.tsx` (or extend an existing driver a11y test
  if one exists) covering `driver-login-map-chips` non-interactive/accessibility hiding,
  contrast and 200% text of the driver login composition, plus login selector presence.
- App test: add `apps/driver/test/login-map-chips.test.ts` (or extend an existing login test)
  for the driver chip copy list (non-empty, sentence-case, no currency/earnings digits/ETA)
  and that the login screen composes the primitive with the driver testID; keep existing
  driver auth/online tests untouched.
- Visual baselines: create/review the new driver auth story baselines in all four modes and
  keep existing driver composition baselines unchanged unless the story shares them.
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
