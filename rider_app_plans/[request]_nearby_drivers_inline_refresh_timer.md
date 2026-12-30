---
tag: request
depends_on:
  - "landed rider Home live quote + nearby-drivers context (rider_app_plans/STATUS.md)"
  - "landed shared @poc/ui IconButton/refresh icon + meta typography tokens (rider_app_plans/STATUS.md)"
status: open
---

# Rider Home: nearby-drivers inline refresh icon + 10s timer

> **Owner request (2026-12-29).** Remove the separate nearby-drivers `Retry` button/error row.
> The nearby-drivers notice must be one compact line: notice text on the left, then a circular-arrow
> icon-only refresh/retry control and a small seconds timer on the right, for example
> `Nearby drivers available  [↻] 10s`. The timer is 10 seconds, renders as small tabular digits, and resets
> on every manual retry; the icon click retries immediately.
>
> No API/backend change is required. `GET /api/v1/geo/nearby-drivers` and
> `normalizeNearbyDriverCount` keep their current contract and honesty: malformed/error responses
> stay errors (never a fabricated zero count), and the error message remains public/verbatim.
>
> **Review revision (2026-12-29, owner decisions resolved 2026-12-30):** revised after adversarial
> review to lock the refresh/loading/error state machine, supersede/clock semantics, App-level
> lifecycle, continuous background timer, executable pure-controller tests, copy/a11y/layout
> details, and contract/story/E2E work. All owner decisions are resolved below and supersede the
> earlier provisional text.

## Current state (verified)

- `apps/rider/src/features/home/HomeScreen.tsx:431-458`: renders ready count copy, a loading line,
  or `ErrorRow` + full secondary `Retry` button (`rider-nearby-drivers-retry`).
- `apps/rider/src/features/home/useNearbyDrivers.ts:24-50`: called from `App.tsx:386` with
  `useNearbyDrivers(pickup, stage === 'home' && !booting)`; fetches on `enabled`/pickup object/
  `version` change; unconditionally sets `{status:'loading',count:undefined,error:undefined}` at
  fetch start; exposes `retry` only.
- `apps/rider/src/features/home/nearbyDrivers.ts`: pure count normalization only.
- `packages/ui/src/components/IconButton.tsx`: `refresh` icon exists (`Icon.tsx:42,322`),
  `IconButton` has 48px target, `accessibilityLabel` required, `accessibilityHint`, `disabled`,
  `accessibilityState`, and `variant` `primary|secondary|quiet`.
- `RiderHomeStates.stories.tsx:109-113` is a hand-duplicated Home fixture, not production
  `HomeScreen`. `rider-a11y.test.tsx:558-620` manually registers composed stories and
  `:671-700` asserts Home selectors. Root Vitest is Node-only (no jsdom/RTL/react-test-renderer);
  existing working pattern is a pure injectable controller (`mapValueChipsModel.ts:43-82`).

## UX contract

### Single-line layout and copy

- `rider-nearby-drivers` remains the row root for a known pickup (`pickup !== null`) and renders one
  horizontal row: `flexDirection:'row'`, `alignItems:'center'`, `justifyContent:'space-between'`,
  token gap. Left notice has `flex:1, minWidth:0` and may wrap at large text; trailing refresh+timer
  group has `flexDirection:'row'`, `alignItems:'center'`, `flexShrink:0`, token gap — at normal
  scale everything stays on one line; at 200% text the notice wraps while icon+timer remain together
  (resolved owner default).
- Left notice uses honest copy per state with the resolved “available” ready wording:
  - initial/loading: `Loading nearby drivers…` (muted meta/body text);
  - ready with count > 0: `Nearby drivers available` (matching the owner example; count remains
    available in state/tests, not fabricated);
  - ready with count 0: `No nearby drivers` (clear zero-count variant);
  - error: public `nearbyDrivers.error` verbatim (fallback `Nearby drivers unavailable`), rendered
    as plain notice text (no bordered `ErrorRow`, no alert-icon action row, no full-width Retry
    button), `theme.color.fg`, one-shot `accessibilityLiveRegion="polite"` (do not announce every
    timer tick).
- Trailing controls on the same line:
  - icon-only `IconButton` `name="refresh"`, `variant="quiet"`, `density="compact"`,
    `testID="rider-nearby-drivers-retry"` (it remains the retry control; no visible `Retry` text),
    `accessibilityLabel="Refresh nearby drivers"`,
    `accessibilityHint="Refreshes nearby drivers. Automatic refresh runs every 10 seconds."`,
    `accessibilityState={{ busy: status === 'loading' }}` (not disabled; clicks supersede),
    48px shared touch target, glyph size bounded from theme tokens to avoid 2× glyph clipping at
    large text.
  - small timer `Text` `testID="rider-nearby-drivers-timer"` using `metaText(theme)` +
    `fontSize: theme.font.meta * textScale` + `numericText(theme)`; format `NNs` zero-padded
    lowercase (`10s`, `09s`, … `00s`); visually hidden from the accessibility tree
    (`accessibilityElementsHidden`/`importantForAccessibility="no"`, no live region) so the button
    hint carries cadence.
- If `onRetryNearbyDrivers` is absent (presentational default), render the icon disabled but visible;
  never duplicate the action or emit a full Retry button.

### Refresh/loading/error state machine

- `NearbyDriversState` gains `refreshInSeconds: number` (0–10); status remains
  `'idle' | 'loading' | 'ready' | 'error'`, count/error keep authoritative values in
  `ready`/`error`.
- Owner decision: **show `Loading nearby drivers…` on every refresh** (status becomes `loading` at
  each fetch start, clearing prior notice; no stale count flicker). Success sets `ready` with
  count/message; error/malformed payload sets `error` with verbatim public message — never converts
  malformed/error response to zero. Keep `NearbyDriversState` count/error semantics tested.
- **Supersede policy (not single-flight):** a manual click or auto tick at `00s` while a request is
  in flight starts a new request generation and resets the countdown synchronously to `10s`; the
  previous request’s late response is ignored via generation/request-id guard (no abort signal
  required). Button stays enabled; `accessibilityState={{ busy: status === 'loading' }}`. Each
  click/tick immediately triggers `riderApi.nearbyDrivers` and stale responses cannot overwrite
  newer state. Auto tick still runs on schedule; manual click resets it to `10s`.

### Timer, lifecycle, and visibility

- `NEARBY_DRIVERS_REFRESH_SECONDS = 10`; visible countdown starts at `10s`, decrements each second
  to `00s`; at `00s` triggers a refresh and restarts at `10s`. Manual icon press triggers immediate
  refresh and resets to `10s`. Use an injected deadline clock (`now`, `setTimeout`/`clearTimeout`)
  rather than naive drift-prone decrement intervals; format/controller helpers clamp
  negative/NaN/Infinity/out-of-range to `00s`–`10s` (`formatNearbyDriversTimer`).
- **Owner decision: run continuously.** `useNearbyDrivers` stays enabled whenever the rider is
  authenticated and a pickup coordinate exists (including menu-hidden Home, search, matching/trip
  and background/foreground); `App.tsx:386` must not gate timing on `stage === 'home'`/
  `menuSection`. Countdown and 10s auto-refresh continue in background/while hidden; no visibility
  hook/pause required (do not extract `useAppActive`). Clear/stop timer/state only when pickup is
  null, user signs out/unmounts, or request draft resets.
- **Changed pickup key:** derive a coordinate key (`lat,lng`) rather than object identity so
  reverse-geocode label updates (`App.tsx:504-507,533-536`) do not trigger duplicate requests/timer
  resets; pickup coordinate change starts a fresh request and resets `10s`; pickup null clears to
  idle and clears timeouts.

## Implementation architecture

- `apps/rider/src/features/home/nearbyDrivers.ts` — pure timer helpers and a pure injected
  refresh/timer controller/state reducer (`createNearbyDriversController({now, setTimeout,
  clearTimeout, fetch, onState})` or equivalent) so all timer/race logic is Node-testable without
  DOM/React hook rendering. React hook `useNearbyDrivers` only wires controller to
  `riderApi.nearbyDrivers` (existing generated client; no abort signal support) and React state,
  keeping the timer/fetch continuous while authenticated.
- `apps/rider/src/features/home/useNearbyDrivers.ts` — expose `refreshInSeconds`, `retry`,
  status/count/error; supersede/generation guard, enabled-while-authenticated/pickup-key/continuous
  timer integration.
- `apps/rider/src/features/home/HomeScreen.tsx` — one notice row + icon button + timer; remove
  `ErrorRow` retry/full `Button` layout; preserve loading/ready/error honesty; ready copy
  `Nearby drivers available` (count>0) / `No nearby drivers` (0).
- `apps/rider/App.tsx` — keep nearby hook active for authenticated pickup regardless of
  menu/stage/background; existing prop passing spreads `nearbyDrivers` and callback.
- `design/specs/e2e-contract.md:31` add all three selectors (`rider-nearby-drivers`,
  `rider-nearby-drivers-retry` icon-only, `rider-nearby-drivers-timer` `NNs`) and update contract
  error-control wording; `design/specs/flows.md:85-97` add a nearby-drivers paragraph (currently no
  nearby text exists).

## Tests, stories, contract, and E2E

- Pure controller/unit tests in a new `apps/rider/test/nearby-drivers.test.ts` (Node fake
  timers/scheduler + deferred fetch promises; no DOM/RTL):
  timer formats/clamps `10s`→`00s`; ticks 0→10; auto-refresh at 0 resets `10s`; manual click
  immediately fetches + synchronously resets `10s`; disabled/null pickup clears/no-ops; unmount/
  sign-out clears; continuous background/menu-hidden fetch continues without pause; clicks/tick
  while loading supersede and stale older response cannot overwrite newer pickup/retry; each fetch
  shows loading notice; malformed/error refresh keeps honesty (never zero); pickup label-object
  change does not refetch/reset; coordinate change does.
- Production `HomeScreen` render test (new test file or existing rider Home test with mocked
  `react-native`, not only the story fixture): notice + icon + timer share one row styles; icon
  accessible label/hint/busy/48px; no text `Retry` button or ErrorRow retry action; ready copy
  `Nearby drivers available` / `No nearby drivers`, loading copy, error verbatim beside control;
  timer `meta`/`numericText` and hidden from a11y.
- Storybook/a11y/visual: update `RiderHomeStates.stories.tsx:109-113` fixture to the inline control
  line and add error/refreshing story; register new/renamed stories in
  `packages/ui/test/rider-a11y.test.tsx:558-620` (and `:671-700` assertions); all four token modes
  generated; 200% text no clipping/overlap; run `npm run visual:baselines:update` after review and
  verify manifest hashes, avoiding unrelated baseline drift.
- Playwright `e2e/specs/rider-core.spec.ts`: add dedicated nearby test intercepting
  `GET **/api/v1/geo/nearby-drivers*` with deterministic count/error/message fixtures and request
  counter (e2eserver's mock geo returns 0 drivers); assert notice/icon/timer same-line geometry
  (bounding boxes/markup), no full `Retry` button, click triggers request/supersedes and resets
  `10s`; use `page.clock.install()` before `openApp`/Home mount + `runFor(10_000)` (or explicit
  timeout-adjusted test, not `test.slow` alone) to assert auto refresh/reset; assert error state
  verbatim with control still visible. Confirm no Maestro change (no nearby selectors in
  `e2e/maestro/rider-core.yaml`).

## Resolved owner decisions (2026-12-30)

- **Notice wording:** use “Nearby drivers available” for ready count >0; zero count remains
  `No nearby drivers`; loading/error copy unchanged/verbatim.
- **Timer meaning:** 10s countdown auto-refetches at `00s` and resets; icon click retries
  immediately and resets to `10s`.
- **Refresh/error UI:** show `Loading nearby drivers…` on every refresh; clicks may supersede and
  ignore stale responses (no disabled/single-flight); errors replace notice verbatim.
- **Visibility:** run continuously while authenticated with pickup (background/menu-hidden/search
  included); no AppState/visibility pause hook.
- **Formatting/layout/a11y:** zero-padded `10s`→`00s` lowercase `s` in small `meta` tabular text;
  timer hidden from a11y; label `Refresh nearby drivers` + 10s hint; allow notice wrap at 200% with
  icon+timer trailing.
- **Story scope:** add error/refreshing stories, register in rider-a11y gate, capture intentional
  baselines/manifest.

## Verification

```bash
npm run test:unit
npm run lint
npm run design:parity
npm run visual:baselines:update   # after reviewing intentional captures
npm run visual:baselines
npm run verify
npm run api:check
# Native Windows host only:
npm run test:android
```

Targeted while implementing: new pure nearby-drivers controller tests, production Home render /
rider-a11y tests, isolated-port Playwright rider-core with route stub + clock, `git diff --check`.
