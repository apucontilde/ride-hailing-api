---
tag: e2e
depends_on: ["Playwright web suite + geolocation helpers (e2e/helpers.ts, landed)", "e2eserver web origins :8091/:8092 (playwright.config.ts, landed)"]
status: open
---

# Plan: Automated web location injection for the two Expo web apps

> **Owner:** `rider-planner` (shared test harness; the driver web spec/app is consumed by
> reference and owned by `driver-planner`). **Unnumbered** — depends only on landed capability
> (Playwright suite + `grantAndPinLocation`/`openApp`/`nudgeLocation`, the two web origins, and
> `cmd/e2eserver`), not on any open plan. Tag `e2e` (sibling of
> `[e2e]_android_location_injection.md`; independent of it).
>
> **Related but independent:** `api_plans/[tooling]_ridetool_trip_stage_companion.md`
> (deferred, HTTP ride stepping) and `[e2e]_android_location_injection.md` (adb/emulator
> location); this plan covers browser geolocation only.

## Motivation

The web suite already mocks location for the single UI it drives — Playwright grants
geolocation and pins a fix per browser context (`e2e/helpers.ts:152-169`), and each spec creates
its own context with `permissions: ['geolocation']` + `geolocation` options
(`e2e/specs/rider-core.spec.ts:52-59`, `driver-core.spec.ts:49-56`). But:

1. **Only one live web UI moves.** The counterpart role is an HTTP companion (`api.js` on
   Android, `acceptRideAsDriver`/`completeRideAsDriver`/`goOnlineAsDriver` in
   `e2e/helpers.ts:265-343`), so the other app's web UI is never driven through its own
   location-driven screens in the same run. The specs say so explicitly.
2. **Manual web testing has no automation.** Spoofing location requires opening Edge/Chrome
   DevTools → Sensors → Location in each tab by hand (or a CDP call), with no scripted
   `set`/`nudge`/`move` primitive analogous to Android's `adb emu geo fix`.
3. **No generic move/interpolate helper on web.** `nudgeLocation` only sets one new point; a
   driver-approach path or a held-fresh fix loop is written inline in specs.

On web there is no adb equivalent and no device-wide GPS: `navigator.geolocation` is mocked by
the browser via Playwright's `BrowserContext.setGeolocation` (per context) or the DevTools
Protocol `Emulation.setGeolocationOverride` (per page target). No app or server changes are
required.

## Current state (verified)

- `e2e/helpers.ts:152-159` — `grantAndPinLocation` (`grantPermissions` + `setGeolocation`);
  `openApp` `:161-164`; `nudgeLocation` `:167-169`.
- `e2e/helpers.ts:190-224` — `selectPlace` / `requestRideThroughUi`; `:230-262`
  `requestRideViaApi`; `:265-343` driver HTTP companions.
- `e2e/playwright.config.ts` — rider `:8092`, driver `:8091`, API `:8099` (two app origins are
  intentional, AGENTS.md fact 1); `workers: 1`.
- Apps read location through `navigator.geolocation.watchPosition`
  (`apps/rider/src/features/map/useRiderLocation.ts`, `apps/driver/src/features/trip/locator.ts`);
  stationary fixes may not re-emit, hence nudges in specs.
- Geolocation requires a secure context: `http://localhost:8091/8092` qualifies; a LAN-IP
  origin over plain http does not (need HTTPS or the browser's
  `--unsafely-treat-insecure-origin-as-secure` flag).
- Edge is the Playwright channel (`channel: 'msedge'`); Edge/Chrome share the same CDP
  geolocation override surface.

## Deliverables

### D1. Shared Playwright geo API (`e2e/helpers.ts` or `e2e/web-geo.ts` re-exported)

One location primitive so specs stop hand-rolling positions:

- `pinLocation(context, position)` / `nudgePosition(context, meters)` — thin wrappers over
  `setGeolocation` with the existing grant;
- `moveLocation(context, from, to, { durationMs, steps, signal })` — great-circle lerp that
  updates `setGeolocation` every step (driver approach, rider pickup pin, etc.);
- `holdLocation(context, position, { intervalMs, durationMs, signal })` — periodic nudged
  refresh so a long test never leaves a stale driver position (30 s freshness rule);
- optional per-page variant using `page.context().newCDPSession(page)` →
  `Emulation.setGeolocationOverride`, for two tabs sharing one browser context where each tab
  needs its own position (Chromium/Edge only; document the caveat).
- Purely additive; the existing helpers and specs keep working unchanged.

### D2. Two-live-web-UI support

- A paired-context helper (e.g. `openRolePair(browser)` or per-spec contexts) that creates two
  independent Playwright contexts — rider pointed at `RIDER_URL`, driver at `DRIVER_URL` — each
  with its own geolocation, permission grant, and viewport.
- A new spec (e.g. `e2e/specs/web-two-apps.spec.ts`) or an extension of the driver/rider specs
  that drives **both UIs** through a real ride using injected locations for the approach, with
  assertions on both apps' committed testIDs (rider `rider-trip`, `rider-driver-marker`, receipt;
  driver `driver-trip-stage`, receipt) and the server as the sync point.
- Keep all existing specs and `workers: 1` semantics (single in-memory `e2eserver`) unchanged;
  the new spec runs in the same suite without new ports or servers.

### D3. Manual web location tool (`e2e/web-geo.mjs`)

A small Node CLI so a human testing the web apps gets the same `set`/`nudge`/`move`/`hold` UX
without DevTools clicks:

- connects with Playwright `chromium.connectOverCDP` to an Edge/Chrome started with
  `--remote-debugging-port=9222` (reuses the repo's existing Playwright dependency, no new
  package), or launches its own persistent context if asked;
- selects targets by page URL substring (`--match localhost:8092` / `localhost:8091`), lists
  pages when ambiguous;
- commands: `list`, `set --lat --lng`, `nudge --meters`, `move --from --to --duration`,
  `hold --interval --duration`, `--dry-run` (print commands without a browser);
- ensures geolocation permission is granted for the origin and reports the current override;
- documents the zero-script fallback: Edge/Chrome DevTools → More tools → Sensors → Location →
  Other, once per window/tab (two windows or two profiles for rider+driver).

### D4. Documentation and verification

- Update `e2e/README.md` (web section) with the DevTools Sensors recipe, the `e2e/web-geo.mjs`
  usage, the two-context pattern, and the secure-context caveat (localhost vs LAN IP).
- Verification:
  - `npx tsc --noEmit -p e2e/tsconfig.json` stays clean;
  - `npm run verify` (build/lint/unit) and `npm run build:apps && npm test` stay green;
  - the new two-UI spec passes deterministically on `:8091`/`:8092` against `cmd/e2eserver`;
  - `node e2e/web-geo.mjs list --dry-run` and the DevTools Sensors recipe documented and
    manually confirmed once on Edge.
- Update `rider_app_plans/STATUS.md` on landing via the plan-management skill after
  `antagonistic-reviewer` confirms the evidence.

## Decisions (proposed, adjust on pick-up)

- **D1: Playwright `setGeolocation` per context is the primary mechanism**; CDP per-page
  override is an optional helper for same-context tabs. No extension, no OS-level spoofing.
- **D2: Two independent browser contexts, not two pages in one context**, mirror the two
  origins (`:8091`/`:8092`) and the existing spec structure; this also keeps tokens isolated.
- **D3: `e2e/web-geo.mjs` for manual sessions**, not a global browser extension or profile
  hack; it needs the user to start the browser with remote debugging, which is documented.
- **D4: No app changes** — both apps already use `navigator.geolocation`; if a screen ignores
  a web geolocation update it is an app bug, not something this harness papers over.
- **D5: Secure-context rule stays honest** — localhost is the supported origin; LAN-IP/http
  setups are out of scope (document the flag/HTTPS workaround).

## Acceptance criteria

- Reusable `pinLocation`/`nudgePosition`/`moveLocation`/`holdLocation` helpers exist and at
  least one spec uses them.
- A web spec demonstrates **two live app UIs** on separate locations progressing a real ride
  through accept → approach/arrival → in_progress → completed, asserted through committed
  testIDs on both apps.
- `e2e/web-geo.mjs` can `set`, `nudge`, `move`, and `hold` the geolocation of a matched page
  in a CDP-attached Edge/Chrome, with `--dry-run` covered.
- Existing `npm test` suite green; no production code touched.

## Non-goals

- Firefox/Safari DevTools manual location UI (Playwright's `setGeolocation` still works in
  tests on those engines).
- HTTPS/LAN hosting for geolocation on remote devices.
- Changing app polling/watchPosition cadence; replacing the existing API companion helpers
  (they stay for single-UI specs).
