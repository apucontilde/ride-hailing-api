# rider-app — Status

> Expo + TypeScript rider at `apps/rider/`, shared runtime/design in `packages/`. Owner: `rider-planner`.
> Verify: `npm run verify`, `npm run test:unit`, `npm run lint`, `npm run design:parity`,
> `npm run visual:baselines`, `npm run build:apps && npm test`; `npm run test:android` only on the
> native Windows emulator host (`AGENTS.md` fact 1). Evidence is repo-relative `file:line`.

## Landed

### [theme]

- **Rider light/dark appearance:** shared appearance state resolves System/Light/Dark and persists manual override; complete rider dark tokens and shared AppearanceControl cover settings/profile UI; rider root, status bar, web root, login/home/search/matching/trip/receipt/error states consume the selected UI theme — `packages/theme/src/provider.tsx:54-94`, `packages/theme/src/tokens.ts:43-56`, `packages/tokens/src/rider-dark.json:1-25`, `packages/ui/src/components/AppearanceControl.tsx:18-62`, `apps/rider/App.tsx:351-490`, `design/specs/e2e-contract.md:31`, `e2e/specs/rider-core.spec.ts:75-99`; landed 2026-12-16.

### [design]

- **Rider shell and map markers:** tokenized display/title/heading/body/meta/micro roles, explicit 58/42 portrait compositions, a sticky confirm action, separator-based tier/place rows, and pickup ring/dropoff dot/directional vehicle symbols — `packages/tokens/src/base.json:54-68`, `packages/ui/src/theme/style.ts:25-53`, `apps/rider/src/features/home/HomeScreen.tsx:78-201`, `apps/rider/src/features/search/PlaceSearchScreen.tsx:38-75`, `packages/ui/src/components/PlaceResultRow.tsx:14-59`, `packages/ui/src/components/TierRow.tsx:47-75`, `apps/rider/src/features/map/MapView.web.tsx:140-163`, `apps/rider/src/features/map/MapView.native.tsx:58-115`; pickup/dropoff search writes the correct endpoint — `apps/rider/App.tsx:294-310,395-405`; adversarially confirmed 2026-12-16.

### [expo]

- **Expo workspace + toolchain:** npm workspaces, root verify/build/test scripts, Expo 54 + React
  19 + RN 0.81 apps — `package.json:6-27`, `apps/rider/package.json:1-20`.
- **Generated HTTP boundary:** the rider facade wraps `ApiClientBase`; the client manifest records
  the Swagger source hash and 78 operations / 67 schemas — `apps/rider/src/services/api.ts:17-44,140`,
  `packages/api-client/src/generated/manifest.json:4-10`.
- **Design gate closed before screen code:** 13 approved `design/wireframes/*.excalidraw` scenes;
  Look C · Neutral Utility locked in `design/specs/design-decision.json:2-26` and
  `design/specs/design-language.md`; flows and selectors locked in `design/specs/flows.md` and
  `design/specs/e2e-contract.md:1-53`.
- **One primitive truth + role deltas:** alias-only rider/driver token files, parity + contrast gates
  — `packages/tokens/scripts/check-parity.mjs:70-169`,
  `packages/tokens/scripts/check-contrast.mjs:2,75-91`.
- **Dual-mode visual baseline:** every Storybook story is screenshotted in rider *and* driver modes;
  44 approved PNGs under `packages/ui/baselines/` — `scripts/visual-baselines.mjs:23,222-225,275-288`.
- **Shared-code boundaries enforced mechanically:** apps → packages only; `packages/ui` is
  role-agnostic; app screens reject raw color literals (hex, `rgb/hsl`, named, numeric); no app-local
  shims — `eslint.config.mjs:201-231,255,273-275`.
- **Full-width web map + OpenFreeMap Positron basemap:** shared token/app roots fill the viewport,
  both web maps load MapLibre CSS, and detailed vector roads/labels keep visible provider/data
  attribution; native uses the same style contract and routes remain API-owned —
  `packages/ui/src/theme/TokenProvider.tsx:20`, `apps/rider/App.tsx:409`,
  `packages/mapkit/src/contract.ts:22-38`, `packages/mapkit/src/adapters/react-native.ts:11-19`,
  `apps/rider/src/features/map/MapView.web.tsx:4,219`,
  `apps/rider/src/features/map/MapView.native.tsx:71-99,105-120,121-134`.
- **Thin rider loop:** login → home/live quote → place search → request → matching → live driver
  marker + ETA → active trip → completion + receipt — `apps/rider/App.tsx:43-72,110-189,192-222,262,352-441`,
  `apps/rider/src/features/home/HomeScreen.tsx:61-129`,
  `apps/rider/src/features/search/PlaceSearchScreen.tsx:34-78`,
  `apps/rider/src/features/ride/TripScreen.tsx:44-77`,
  `apps/rider/src/features/ride/ReceiptScreen.tsx:25-42`.
- **Route honesty:** error ⇒ no line; `is_estimate` ⇒ API geometry, dashed, behind a banner;
  `eta_seconds === 300` ⇒ `ETA unavailable`; money uses the API currency — `apps/rider/src/features/map/route.ts:22-29`,
  `apps/rider/src/features/ride/state.ts:63-86`, `apps/rider/src/features/ride/format.ts:1-15`,
  `packages/api-client/src/money.ts:15-20`.
- **Web E2E green:** Playwright covers the core loop plus estimate and failed-route honesty —
  `e2e/specs/rider-core.spec.ts:75-162`; `npm run verify` last green with 5/5 Playwright tests.
- **Android E2E green on `Pixel_6_API_33`:** release APK inlines `http://10.0.2.2:8099`, cleartext is
  provided by `plugins/withCleartextTraffic.js`, and Maestro reaches login → receipt with the driver
  marker and money assertions — `e2e/maestro/rider-core.yaml:147,167-169`,
  `apps/rider/src/features/map/MapView.native.tsx:95-120`,
  `e2e/package.json:10`; `npm run test:android` last green with 2/2 flows.
- **Go API unchanged:** only OpenAPI/client-generation tooling was touched;
  `go test -count=1 ./...` last green across `cmd/`, `internal/`, and `tests/`.
- **Flutter hard-deleted:** `rider_app/`, `driver_app/`, `shared/`, `pubspec.yaml`, `pubspec.lock`,
  `melos_ride_hailing.iml`, Flutter Makefile targets, and Flutter-era plans are gone; rollback tag
  `pre-expo-hard-delete` exists; git history is the archive — `Makefile`, `AGENTS.md:9-35`,
  `README.md`.

### [design]

- **Rider trip-state hierarchy:** matching, accepted, arrived, in-progress, receipt, and error states use one centralized copy hierarchy; matching has one status root and no duplicate primary copy; active-trip retry restores the latest confirmed destination and clears stale route geometry/ETA; accepted ETA comes only from ride API/WS data, never quote duration — `apps/rider/src/features/ride/state.ts:49-119,147-155`, `apps/rider/App.tsx:58-90,337-377`, `apps/rider/src/features/ride/MatchingScreen.tsx:69-75`, `apps/rider/src/features/ride/TripScreen.tsx:82-94`, `apps/rider/test/state.test.ts:43-46,94-104`, adversarially confirmed 2026-12-20.

### [menu]

- **Always-visible sidebar menu scaffold (authenticated stages):** role-agnostic `MenuButton` /
  `SidebarMenu` primitives (token-only drawer, explicit Close, disabled `Planned` item rows,
  appearance + sign-out footer) are mounted on every authenticated rider stage except login;
  the rider composition supplies Home (available), Ride history, Profile, Safety & SOS, and
  Feedback (planned), with stage-driven auto-close and session-clearing sign out —
  `packages/ui/src/components/SidebarMenu.tsx:30,89-104`, `packages/ui/src/index.ts:48-52`,
  `apps/rider/src/features/menu/AppMenu.tsx:17-81`, `apps/rider/App.tsx:96-98,415-445,553-567`,
  `design/specs/e2e-contract.md:32-33,57-60`, `design/specs/flows.md:54-60`; proposed 2026-12-27.

## Known bugs & issues

None recorded in the Expo rider thin loop. The only open app-domain work is driver-owned Android
background tracking (`02_[expo]_background_tracking.md`, a cross-domain pointer here); it is not a
rider defect. E2E requires `cmd/e2eserver` on port 8099 — a harness prerequisite, not an app bug
(`design/specs/e2e-contract.md:8-14`).

## Open plans

| File | Tag | Depends on | What remains |
| --- | --- | --- | --- |
| `02_[expo]_background_tracking.md` | expo | landed `[expo]` core loop (`STATUS.md` above); label retained by owner decision | Driver-only foreground service, coupled permissions/runtime notification request, first-run notice, resume re-publish, and on-device checklist. Owned by `driver-planner`; supersedes retired Flutter bug #18. |
| `[design]_rider_visual_a11y.md` | design | landed Expo rider core and shared theme/tokens packages | Add composed Storybook states, 390x844/412x915 baselines, 200% text, safe-area, keyboard, and contrast gates. |
| `[history]_rider_ride_history.md` | history | landed sidebar menu scaffold (`STATUS.md`) | `rider-menu-item-history`: `GET /rides/history` list + receipt detail. |
| `[profile]_rider_profile.md` | profile | landed sidebar menu scaffold (`STATUS.md`) | `rider-menu-item-profile`: `GET`/`PUT /rider/me` profile view + edit. |
| `[safety]_rider_safety_sos.md` | safety | landed sidebar menu scaffold (`STATUS.md`) | `rider-menu-item-safety`: explicit-confirm `POST /platform/sos`. |
| `[support]_rider_feedback.md` | support | landed sidebar menu scaffold (`STATUS.md`) | `rider-menu-item-feedback`: `POST /platform/feedback` form. |

## Decisions & invariants

- The thin loop is the definition of done; full Flutter parity is explicitly **not** in scope.
- No client-synthesized straight route on any error; `is_estimate` keeps API geometry behind a
  banner; a 5xx is retryable, never a user-facing "bad input".
- `eta_seconds === 300` (or missing/non-positive) means unknown; never render a fake ETA.
- Money comes from API major units + returned currency (earnings from integer cents); never hardcode
  a symbol or round to whole units.
- Vehicle class is a **price tier only**; dispatch ignores `vehicle_type`.
- The server geofence owns `driver_arrived`; there is no client "arrived" button.
- `packages/` owns pure runtime and UI primitives; role variation is theme + props only; screens use
  tokens and imported barrels, never raw design literals or app-local shims.
- `testID`s follow `design/specs/e2e-contract.md`; Playwright uses `[data-testid]`; Maestro uses the
  same literal IDs. New selectors require a contract update first.
- `design/options/` is retired; do not recreate or reference it. Look C is locked.
- Do not recreate Flutter files or Flutter-era plans. New rider work gets a plan in this directory
  per `skills/plan-management/SKILL.md`.

## Skip list (thin-loop non-goals, not bugs)

Payment methods, tips, promos, place geocode/details, isochrone/heatmap, social login,
verify-email/phone, real device-token delivery, driver queue/rider stubs, iOS verification, store
signing, and full parity with the retired Flutter screens. Re-verify against `internal/router/router.go`
before loosening any row.

## Verification

```bash
npm ci
npm run api:check
npm run tokens:build && npm run design:check && npm run design:parity
npm run lint && npm run test:unit
npm run visual:baselines
npm run build:apps && npm test
go test -count=1 ./...
# Native Windows host only (WSL cannot close these):
npx expo run:android --variant release
npm run test:android
```

Theme landing matrix (2026-12-16): `npm run verify` OK; `npm run lint`, `npm run test:unit`
(68 tests), `npm run visual:baselines` (96 screenshots), and the Playwright E2E suite all pass.

Rider shell landing matrix (2026-12-16): `npm run lint`, `npm run test:unit` (69 tests),
`npm run design:check`, `npm run design:parity`, `npm run build:apps`, and rider-only Playwright
E2E pass. Visual baselines are 124/128 unchanged; four concurrent `OfferCard` ETA baselines remain
unreviewed, and Android E2E was not run on this host.

Rider trip-state matrix (2026-12-20): `npm run lint`, `npm run test:unit` (76 tests),
`npm run build:apps`, `npm run api:check`, and `npm run design:parity` pass.
`npm run visual:baselines` reached rider trip-state screenshots but exited on an iframe
`/index.json` Storybook fetch timeout with 36 existing driver-ledger baseline diffs reported;
it was not updated or approved. Independent adversarial review confirmed landed.

Last full matrix (2026-11-28): `npm run verify` OK (5/5 Playwright, 44 baselines unchanged),
`npm run lint`, `npm run test:unit`, `npm run design:parity`, `npm run design:check`,
`npm run api:check`, `npm run visual:baselines`, `go test -count=1 ./...`, and
`npm run test:android` (2/2 Maestro flows) all green. Android artifacts:
`C:\Users\Ricardo\.maestro\tests\2026-11-28_194825`.
