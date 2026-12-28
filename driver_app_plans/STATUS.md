# driver-app — Status

> Expo + TypeScript driver at `apps/driver/`, shared runtime/design in `packages/`. Owner:
> `driver-planner`. Verify: `npm run verify`, `npm run test:unit`, `npm run lint`,
> `npm run design:parity`, `npm run visual:baselines`, `npm run build:apps && npm test`;
> `npm run test:android` only on the native Windows emulator host (`AGENTS.md` fact 1).
> Evidence is repo-relative `file:line`.

## Landed

### [expo]

- **Expo workspace + toolchain:** npm workspaces, root verify/build/test scripts, Expo 54 + React
  19 + RN 0.81 apps — `package.json:6-27`, `apps/driver/package.json:1-20`.
- **Generated HTTP boundary:** the driver facade wraps `ApiClientBase`; no hand-edited generated code
  — `apps/driver/src/api/client.ts:3-15`, `packages/api-client/src/generated/manifest.json:4-10`.
- **Design gate closed before screen code:** 13 approved `design/wireframes/*.excalidraw` scenes;
  Look C · Neutral Utility locked in `design/specs/design-decision.json:2-26` and
  `design/specs/design-language.md`; flows and selectors locked in `design/specs/flows.md` and
  `design/specs/e2e-contract.md:1-53`.
- **One primitive truth + role deltas:** alias-only rider/driver token files, parity + contrast gates
  — `packages/tokens/scripts/check-parity.mjs:70-169`,
  `packages/tokens/scripts/check-contrast.mjs:2,75-91`.
- **Dual-mode visual baseline:** every Storybook story is screenshotted in rider and driver light/dark modes;
  96 approved PNGs under `packages/ui/baselines/` — `scripts/visual-baselines.mjs:22-23,215-225,227-247,271-280`, `packages/ui/baselines/manifest.json:8-13`.
- **Shared-code boundaries enforced mechanically:** apps → packages only; `packages/ui` is
  role-agnostic; app screens reject raw color literals (hex, `rgb/hsl`, named, numeric); no app-local
  shims — `eslint.config.mjs:201-231,255,273-275`.
- **Full-width web map + OpenFreeMap Positron basemap:** shared token/app roots fill the viewport,
  both web maps load MapLibre CSS, and detailed vector roads/labels keep visible provider/data
  attribution; native uses the same style contract and routes remain API-owned —
  `packages/ui/src/theme/TokenProvider.tsx:20`, `apps/driver/App.tsx:407`,
  `packages/mapkit/src/contract.ts:22-38`, `packages/mapkit/src/adapters/react-native.ts:11-19`,
  `apps/driver/src/features/trip/MapView.web.tsx:4,127`,
  `apps/driver/src/features/trip/MapView.native.tsx:57-71,73-86`.
- **Thin driver loop:** login → online toggle + location publishing → offer sheet (countdown,
  explicit Accept/Pass) → accept → trip stages → receipt/fare breakdown + earnings → rate rider —
  `apps/driver/App.tsx:33-74,112-161,190-296,329-368,382-443`,
  `apps/driver/src/features/auth/LoginScreen.tsx:38-68`,
  `apps/driver/src/features/online/OnlineScreen.tsx:41-80`,
  `apps/driver/src/features/offer/OfferSheet.tsx:37-86`,
  `apps/driver/src/features/trip/TripScreen.tsx:46-86`,
  `apps/driver/src/features/payment/ReceiptScreen.tsx:36-119`.
- **Server-owned arrival:** only `ride.updated status=driver_arrived` advances to `arrived`; a
  `near_pickup` frame is advisory and never mutates stage — `apps/driver/src/core/stage.ts:4-32`,
  `apps/driver/App.tsx:144-161`, `apps/driver/test/stage-transitions.test.ts:7-11`.
- **Route honesty + money:** failed route shows Retry with no line, `is_estimate` keeps API geometry
  behind a banner, `eta_seconds === 300` renders `ETA unavailable`; receipts use API currency and
  earnings use integer cents — `apps/driver/src/core/honesty.ts:9-34`,
  `apps/driver/src/features/trip/RouteHonesty.tsx:21-37`,
  `apps/driver/src/features/trip/useDriverRoute.ts:59-83`,
  `packages/api-client/src/money.ts:15-20`.
- **Web E2E green:** Playwright covers the core loop, appearance persistence/system fallback, and unknown-ETA honesty —
  `e2e/specs/driver-core.spec.ts:78-149`; `npm run verify` last green with 7/7 Playwright tests.
- **Android E2E green on `Pixel_6_API_33`:** release APK inlines `http://10.0.2.2:8099`, cleartext is
  provided by `plugins/withCleartextTraffic.js`, and Maestro reaches online → offer → accept → trip →
  earnings/rate — `e2e/maestro/driver-core.yaml:107-113`, `e2e/package.json:10`;
  `npm run test:android` last green with 2/2 flows.
- **API contract synced:** the generated client boundary now carries the payment/tips/preferences/
  favorites contract (typed ride payment fields, payment status, receipt `tip_amount`, WS
  `payment_status`); `go test -count=1 ./...`, `npm run api:check`, lint, unit and visual gates
  last green.
- **Flutter hard-deleted:** `rider_app/`, `driver_app/`, `shared/`, `pubspec.yaml`, `pubspec.lock`,
  `melos_ride_hailing.iml`, Flutter Makefile targets, and Flutter-era plans are gone; rollback tag
  `pre-expo-hard-delete` exists; git history is the archive — `Makefile`, `AGENTS.md:9-35`,
  `README.md`.

### [design]

- **Driver ledger, receipt, and rating a11y:** receipt has one final `Total` without a duplicate
  TierRow/chip; earnings expose Today/Available/This month in API units; rating follows completion;
  56 px targets, semantic labels, tabular numerals, and safe-area/keyboard scrolling are covered,
  with 390x844/412x915 and 200% text Storybook baselines — `apps/driver/src/features/payment/ReceiptScreen.tsx:19-181`,
  `packages/ui/src/components/DriverLedgerStates.stories.tsx:17-155`,
  `scripts/visual-baselines.mjs:248-280`,
  `design/specs/e2e-contract.md:44-45`; adversarially confirmed 2026-12-20.
- **Driver offer surface:** shared `OfferCard` renders explicit 100/50/0 countdown states, polite milestone announcements, 56 px Accept/Pass/Dismiss targets, and an expiry Dismiss state — `packages/ui/src/components/OfferCard.tsx:73-95,112-150,168-185`, `packages/ui/src/components/OfferCountdown.ts:1-11`, `packages/tokens/src/driver.json:13-16`; the app also rejects stale Accept calls at the API expiry deadline — `apps/driver/App.tsx:223-227,293-300`, `apps/driver/src/features/offer/OfferSheet.tsx:35-77`.
- **Honest offer fallback:** ID-only offers retain missing-detail copy; route estimate/error and missing/non-positive ETA stay honest; 4xx route errors have no Retry, while retryable 5xx/network errors do — `apps/driver/src/core/honesty.ts:8-26`, `apps/driver/src/features/trip/RouteHonesty.tsx:17-35`, `apps/driver/src/features/trip/useDriverRoute.ts:32-71`. A Pass/E2E 390x844/412x915 action-size gate proves explicit dismissal and on-screen actions — `e2e/specs/driver-core.spec.ts:151-179`, `design/specs/e2e-contract.md:33-41`; adversarially confirmed 2026-12-16.
- **Trip state rail:** accepted/enroute, arrived/at-pickup, in-progress, and completed share one rail with state-specific primary copy and no repeated status chip/title — `packages/ui/src/components/TripStateRail.tsx:15-66`, `apps/driver/src/features/trip/TripScreen.tsx:86-157`, `apps/driver/src/features/payment/ReceiptScreen.tsx:47-139`. Server arrival and advisory `near_pickup` remain separate — `apps/driver/src/core/stage.ts:41-53`, `apps/driver/App.tsx:149-171`; route endpoints switch pickup/driver/dropoff honestly and receipt/earnings stay at their API boundaries — `apps/driver/App.tsx:56-61`, `apps/driver/src/features/payment/ReceiptScreen.tsx:27-32`. Stable state/testID coverage includes unit copy/transition checks, six composed Storybook states, and 390x844/412x915 E2E reachability — `apps/driver/test/stage-transitions.test.ts`, `packages/ui/src/components/DriverTripStates.stories.tsx`, `e2e/specs/driver-core.spec.ts:181-217`, `design/specs/e2e-contract.md:42-43`; adversarially confirmed 2026-12-16.

### [earnings]

- **Driver earnings screen:** `driver-menu-item-earnings` loads `GET /driver/me/earnings`, renders
  Today/Available/This month from API integer cents with API currency, and offers conditional
  withdraw with confirmation and per-confirmation `Idempotency-Key` — `apps/driver/src/features/earnings/EarningsScreen.tsx`,
  `apps/driver/src/api/client.ts`, `apps/driver/test/earnings.test.ts`.

### [history]

- **Driver trip history:** `driver-menu-item-history` loads `GET /driver/rides/history`, shows
  loading/error/retry/empty/rows and a read-only receipt detail sheet via `GET /rides/:id/receipt`;
  uses API major-unit ride amounts (not cents) — `apps/driver/src/features/history/HistoryScreen.tsx`,
  `apps/driver/src/core/history.ts`, `apps/driver/test/history.test.ts`.

### [profile]

- **Driver profile:** `driver-menu-item-profile` reads/updates `GET/PUT /driver/me` with editable
  name, read-only email, phone/driver status, and honest saved/error states —
  `apps/driver/src/features/profile/ProfileScreen.tsx`, `apps/driver/src/core/profile.ts`,
  `apps/driver/test/profile.test.ts`.

### [support]

- **Driver feedback:** `driver-menu-item-feedback` submits `POST /platform/feedback` with type,
  message, optional ride id, in-flight guard, error/retry, and sent state —
  `apps/driver/src/features/support/FeedbackScreen.tsx`, `apps/driver/src/core/feedback.ts`,
  `apps/driver/test/feedback.test.ts`.

### [payments]

- **Shared rating UI on completed receipt:** driver rating now uses the shared `@poc/ui`
  `RatingSheet` via `DriverRating`/`rating.ts` with no default score, explicit `driver-rate-*`
  selectors, in-surface `driver-rating-error`, shared submitted `driver-rating-submitted` live
  region, single-flight submit, and independent `driver-receipt-done` exit; rating failures do not
  overwrite completion errors — `apps/driver/src/features/payment/{DriverRating.tsx,rating.ts,ReceiptScreen.tsx}`,
  `apps/driver/App.tsx`, `apps/driver/test/receipt-rating.test.tsx`,
  `design/specs/e2e-contract.md`.
- **Read-only rider payment status on completed receipt:** completion fetches ride detail
  independently (non-blocking, parallel with receipt/earnings), parses only `pending`/`paid`/
  `failed` + fixed public failure codes, and renders a read-only status/failure row with no
  payment controls or earnings changes — `apps/driver/App.tsx`, `apps/driver/src/core/receipt.ts`,
  `apps/driver/src/features/payment/ReceiptScreen.tsx`, `apps/driver/test/payment-status.test.ts`.

### [map]

- **Mid-trip route:** `routeEndpointsForStage` maps `in_progress` to real driver → dropoff and
  `enroute`/`arrived` to driver → pickup, with no fabricated route when the fix/target is missing;
  `useDriverRoute` serializes refreshes, keeps the existing route while pending, ignores <10 m
  jitter, and web map updates route GeoJSON/paint in place without flicker —
  `apps/driver/src/features/trip/routeTargets.ts`, `apps/driver/src/features/trip/useDriverRoute.ts`,
  `apps/driver/src/features/trip/MapView.web.tsx`, `apps/driver/test/route-targets.test.ts`.
- **Shared map markers/car icon:** driver web/native adapters consume the shared `@poc/mapkit`
  marker contract and tokenized car glyph; letter blocks are removed; route/locator/attribution
  behavior preserved — `packages/mapkit/src/markers.ts`, `packages/ui/src/icons/Icon.tsx`,
  `apps/driver/src/features/trip/MapView.{web,native}.tsx`, `packages/mapkit/test/markers.test.ts`.

### [trip]

- **Completed trip exit:** `driver-receipt-done` performs a local-only reset back to Online &
  offers, clearing completed ride/receipt/earnings/payment state while preserving online state,
  socket, location loop, appearance, and pending offer; lifecycle generation/retired-ride guards
  ignore late completed events or stale restores, and a new offer/ride still works immediately —
  `apps/driver/src/core/tripExit.ts`, `apps/driver/App.tsx`,
  `apps/driver/src/features/payment/ReceiptScreen.tsx`, `apps/driver/test/completed-trip-exit.test.ts`,
  `design/specs/e2e-contract.md` (`driver-receipt-done`).

### [offer]

- **Honest offer-expiry copy:** no protocol-facing “awaiting API/waiting for server” strings; fixed
  `Offer expiry unavailable` visible copy and accessible announcement, progress bar hidden when
  expiry is absent, and Accept/Pass stay enabled — `packages/ui/src/components/OfferCountdown.ts`,
  `packages/ui/src/components/OfferCard.tsx`, `apps/driver/test/offer-countdown.test.ts`.

### [theme]

- **Driver System/Light/Dark appearance:** shared theme provider resolves and persists manual
  overrides, follows the device under System, and applies the result across the driver root/status
  bar — `packages/theme/src/provider.tsx:54-94`, `apps/driver/App.tsx:385-388,466-487`.
- **Complete driver light/dark token sets + login/menu appearance control:** alias-only
  role/appearance sources, 56 px touch targets, role-agnostic shared control, and stable driver
  selectors; the online screen has no inline appearance options —
  `packages/tokens/src/driver-light.json:1-25`, `packages/tokens/src/driver-dark.json:1-25`,
  `packages/ui/src/components/AppearanceControl.tsx:18-54`,
  `apps/driver/src/features/auth/LoginScreen.tsx:130`,
  `apps/driver/src/features/menu/AppMenu.tsx:62-67`,
  `design/specs/e2e-contract.md:53-55`.
- **Theme gates:** light/dark contrast and parity plus four-mode visual baselines and Playwright
  persistence/system tests — `packages/tokens/scripts/check-contrast.mjs:12-51,59-94`,
  `packages/tokens/scripts/check-parity.mjs:14-43,94-121`,
  `scripts/visual-baselines.mjs:22-23,215-225,227-247,271-280`,
  `e2e/specs/driver-core.spec.ts:133-160`.

### [menu]

- **Always-visible sidebar menu scaffold (authenticated stages):** role-agnostic `MenuButton` /
  `SidebarMenu` primitives (token-only drawer, explicit Close, disabled `Planned` item rows,
  appearance + sign-out footer) are mounted on every authenticated driver stage except login/boot;
  the driver composition supplies Online & offers (available), Earnings, Trip history, Profile,
  and Feedback (planned), with stage-driven auto-close and session-clearing sign out. The
  shared `TopBar` layout row keeps the menu trigger in the trailing slot (driver has no
  screen-level Back) —
  `packages/ui/src/components/TopBar.tsx:24-85`,
  `packages/ui/src/components/SidebarMenu.tsx:30,89-104`, `packages/ui/src/index.ts:50-57`,
  `apps/driver/src/features/menu/AppMenu.tsx:11-18,29-77`,
  `apps/driver/App.tsx:76-78,412-434,463-548`, `design/specs/e2e-contract.md:34-36,53-55,59-64`,
  `design/specs/flows.md:54-61`; proposed 2026-12-27.

## Known bugs & issues

| # | Issue | Evidence | Severity | Owner |
| --- | --- | --- | --- | --- |
| 18 | **Online driver goes dark when backgrounded.** Foreground-only Expo loop publishes fixes while the app is active; the Android foreground service, coupled background/foreground-service permissions, runtime `POST_NOTIFICATIONS`, first-run notice, and resume re-publish remain open. Retired Flutter WIP code is not ported — git history is the archive. | `apps/driver/App.tsx:222-282` (foreground lifecycle); `rider_app_plans/02_[expo]_background_tracking.md` | medium | `02_[expo]_background_tracking.md` |

Harness drift (not a product bug): HTTP accept answers the ride but not the WS offer channel —
dispatch can log `offer_timeout` 30 s later; Maestro's companion driver is pushed through HTTP and the
flow refreshes online status/location before dispatch (`e2e/maestro/api.js`,
`e2e/maestro/driver-core.yaml`). E2E requires `cmd/e2eserver` on port 8099
(`design/specs/e2e-contract.md:8-14`).

## Open plans

| File | Tag | Depends on | What remains |
| --- | --- | --- | --- |
| `rider_app_plans/02_[expo]_background_tracking.md` | expo | landed `[expo]` core loop (this `STATUS.md` and `rider_app_plans/STATUS.md`); owner-locked stage label retained after head landing | Android foreground service, `ACCESS_BACKGROUND_LOCATION` + foreground-service permissions, **runtime** `POST_NOTIFICATIONS`, first-run notice + settings deep-link, offline stop, resume re-publish, on-device screenshots/API log, adversarial review. Owned by `driver-planner`; supersedes retired Flutter bug #18. |
| `rider_app_plans/[map]_map_locator_button.md` | map | landed rider + driver thin loops | **Partial** — locator behavior/camera controls landed in both apps; remaining: extract duplicated app-local locator state machine/control into one shared `packages/` primitive and add Playwright coverage for both maps; consumed by reference from the rider plan. |
| `rider_app_plans/[e2e]_android_location_injection.md` | e2e | landed Maestro Android flows + e2eserver harness | Automated adb emulator location injection for the Android suite; the driver-side emulator/companion half is covered by reference from the rider-owned plan. |
| `rider_app_plans/[e2e]_web_location_injection.md` | e2e | landed Playwright web suite + `e2e/helpers.ts` geolocation helpers | Automated browser geolocation for both Expo web apps; driver web spec/helper half consumed by reference from the rider-owned plan. |

## Decisions & invariants

- Arrival is server-owned: no manual "arrived" button; a device fix is never required for arrival.
- The offer sheet is explicit-dismissal only (Accept / Pass / Dismiss when expired); never dismiss by
  scrim, drag, or back.
- Accept is WS-first with an HTTP fallback; the open server-confirm work is not a re-litigation of
  this landed behavior.
- `eta_seconds === 300` (or missing/non-positive) means unknown; never render a fake ETA.
- Money comes from API major units + returned currency; earnings from integer cents; final charge is
  the only charge shown — no quoted-vs-charged line and no hardcoded symbol.
- Earnings come only from `GET /driver/me/earnings`; no client-side sum over loaded rides.
- The server geofence owns `accepted → driver_arrived`; `near_pickup` is advisory only.
- An online driver without a fresh location fix is invisible to dispatch by design.
- `packages/` owns pure runtime and UI primitives; role variation is theme + props only; screens use
  tokens and imported barrels, never raw design literals or app-local shims.
- `testID`s follow `design/specs/e2e-contract.md`; Playwright uses `[data-testid]`; Maestro uses the
  same literal IDs. New selectors require a contract update first.
- `design/options/` is retired; do not recreate or reference it. Look C is locked.
- Do not recreate Flutter files or Flutter-era plans. New driver work gets a plan in this directory
  per `skills/plan-management/SKILL.md`.

## Skip list (thin-loop non-goals, not bugs)

Vehicle documents/data writes, driver queue/rider stubs, HTTP decline fallback, real push delivery,
social login, verify-email/phone, iOS verification, store signing/background-location declaration,
and full parity with the retired Flutter screens. Re-verify against `internal/router/router.go`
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

Trip-state landing matrix (2026-12-16): `npm run lint`, `npm run test:unit` (71/71), `npm run design:parity`, `npm run visual:baselines` (184/184 unchanged), and the 390x844/412x915 driver trip-state Playwright gate passed; adversarial review confirmed no significant remaining issues.

Offer landing matrix (2026-12-16): `npm run verify` OK (Playwright 8/8, unit 70/70, visual 156/156 unchanged), `npm run lint`, `npm run test:unit`, `npm run design:parity`, `npm run visual:baselines`; adversarial review found no significant remaining issues.

Last full matrix (2026-11-28): `npm run verify` OK (5/5 Playwright, 44 baselines unchanged),
`npm run lint`, `npm run test:unit`, `npm run design:parity`, `npm run design:check`,
`npm run api:check`, `npm run visual:baselines`, `go test -count=1 ./...`, and
`npm run test:android` (2/2 Maestro flows) all green. Android artifacts:
`C:\Users\Ricardo\.maestro\tests\2026-11-28_194825`.
