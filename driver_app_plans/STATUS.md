# driver-app — Status

> Expo + TypeScript driver at `apps/driver/`, shared runtime/design in `packages/`. Owner:
> `driver-planner`. Verify: `npm run verify`, `npm run test:unit`, `npm run lint`,
> `npm run design:parity`, `npm run visual:baselines`, `npm run build:apps && npm test`;
> `npm run test:android` only on the native Windows emulator host (`AGENTS.md` fact 1).
> Evidence is repo-relative `file:line`.
> Production rollout checklist: [`docs/production-readiness.md`](../docs/production-readiness.md).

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
  favorites contract (typed ride payment fields, payment status, receipt `breakdown`/`tip_minor`,
  WS `payment_status`); `go test -count=1 ./...`, `npm run api:check`, lint, unit and visual gates
  last green.
- **Driver background tracking on Android (bug #18 closed):** coupled background-location +
  foreground-service permissions with runtime `POST_NOTIFICATIONS`, native foreground-service task
  with shared ≥5 s throttle clock, first-run notice with settings deep-link, offline stop and
  resume re-publish — `apps/driver/app.json:10-29`,
  `apps/driver/src/core/backgroundLocation.native.ts:68,140,206,287,296`,
  `apps/driver/src/core/backgroundTracking.ts:23-60,148-166`,
  `packages/core/src/location.ts:13-27,128-226`,
  `apps/driver/src/features/online/OnlineScreen.tsx:80-108`,
  `apps/driver/App.tsx:99-134,348-462`, `apps/driver/test/background-tracking.test.ts`;
  verified 2026-12-28 on `Pixel_6_API_33` release APK against `cmd/e2eserver` (merged manifest
  permissions, foreground-service notification, background/asleep location PUTs, offline stop with
  zero further fixes, immediate resume re-publish, denied-background notice + Android location-access
  settings deep-link, foreground-only operation, runtime notification prompt, no crashes/ANRs).
  Two on-device defects were fixed during verification: the notice title rendered the 700 weight
  token as a 700 px font size (`OnlineScreen.tsx:93-97`), and foreground + native loops double-sent
  fixes (`App.tsx:390-417,446-461`, `backgroundLocation.native.ts:68-73,238-246`).
- **Driver location stabilization + publish debounce:** session start waits for a stable fix
  (≤30 m accuracy + nearby pair, 4 s best-fix fallback), then the shared controller throttles to
  ≥5 s, skips <10 m stationary updates until a 15 s heartbeat, and coalesces failed fixes into
  batches; AppState resume no longer force-publishes and web/native fixes carry accuracy/timestamp —
  `packages/core/src/location.ts:13-27,128-226,289-360`,
  `apps/driver/App.tsx:390-478`, `apps/driver/src/core/location.native.ts:17-29`,
  `apps/driver/src/core/location.web.ts:12-25`, `apps/driver/src/core/backgroundTracking.ts:23-100`;
  unit gates green (`packages/core/test/location.test.ts`, `apps/driver/test/background-tracking.test.ts`).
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

- **Driver trip history (cursor pagination):** `driver-menu-item-history` loads
  `GET /driver/rides/history?limit=&cursor=`, shows loading/error/retry/empty/rows and a read-only
  receipt detail sheet via `GET /rides/:id/receipt`; explicit inline **Load more** appends stable
  server pages with `next_cursor`/`has_more`, dedupes by ride id, keeps rows on load-more failure
  with inline retry, preserves the selected receipt sheet, and guards stale/double-tap responses
  (selectors `driver-history-load-more`, `-loading-more`, `-load-more-error`, `-load-more-retry`) —
  `apps/driver/src/features/history/HistoryScreen.tsx`, `apps/driver/src/core/history.ts`,
  `apps/driver/src/api/client.ts`, `design/specs/e2e-contract.md`,
  `apps/driver/test/history.test.ts`.

### [cache]

- **Conditional GET / ETag adoption:** shared `ApiClientBase.callConditional` + per-account
  in-memory ETag store power driver profile, history pages, earnings, ride detail and receipt
  revalidation; 304 preserves current data/rows/receipt selection without loading flicker or
  cross-user cache reuse, `no-store` realtime routes/errors remain uncached, and sign-out/account
  switch clears retained payloads — `apps/driver/src/api/client.ts`,
  `apps/driver/src/core/conditional.ts`, `features/{profile,history,earnings}/*`,
  `apps/driver/App.tsx`, `apps/driver/test/{conditional-requests,conditional-flows}.test.ts`.

### [consistency]

- **Optimistic concurrency (versions):** profile and online/offline writes send loaded
  `expected_version`, apply confirmed returned versions, never flip online optimistically, and
  resolve stale `409` with authoritative profile refresh + explicit retry; login applies the
  profile/version before entering authenticated UI, and reconnect/WS/accept snapshots reject
  older version/stage regressions. Ride status transitions never send unsupported
  `expected_version`, converge via `GET /rides/current` on 400/409, and keep terminal/exited-ride
  guards — `apps/driver/src/core/{profile,stage}.ts`,
  `features/{profile,online,trip}/*.ts`, `apps/driver/App.tsx`,
  `apps/driver/test/optimistic-concurrency.test.ts`.

### [push]

- **Driver push device registration:** real `expo-notifications` token adapter + explicit web
  unsupported adapter register/unregister through canonical generated `/device-tokens`, with
  single-flight account-partitioned lifecycle, denied/unsupported/failure handled without fake
  tokens, best-effort sign-out unregister bounded by timeout + guaranteed local clear (including
  acquired token when sign-out races an in-flight POST), foreground refresh, and no blocking of
  login/online/location/ride/offer flows — `apps/driver/src/services/push*.ts`,
  `apps/driver/src/api/client.ts`, `apps/driver/App.tsx`,
  `apps/driver/test/{push,push-adapters}.test.ts`.

### [features]

- **Global arrival-geofence capability + manual fallback:** driver reads only global
  `GET /api/v1/version` `features.arrival_geofence.enabled` (fail closed on missing/off/malformed);
  enabled keeps server-geofence/near-pickup flow, disabled hides proximity copy and offers an
  explicit `driver-trip-mark-arrived` fallback using `PUT /driver/rides/:id/status`, converging on
  API errors/409 without optimistic stage jumps — `apps/driver/src/core/{features.ts,stage.ts}`,
  `apps/driver/src/features/trip/TripScreen.tsx`, `apps/driver/App.tsx`,
  `apps/driver/test/{arrival-geofence.test.ts,trip-manual-arrival.test.tsx}`,
  `design/specs/e2e-contract.md`.

### [auth]

- **Invalid/expired token → login:** driver transport now uses the shared authenticated client
  with single-flight refresh rotation and one retry; failed refresh or persistent 401 clears the
  session, and the app stops socket/location/push state and returns to login; explicit sign-out
  suspends refresh during teardown — `packages/core/src/api.ts`,
  `apps/driver/src/api/client.ts`, `apps/driver/App.tsx`,
  `apps/driver/test/session-expiry.test.ts`.
- **Driver login map value chips:** driver login map composes the shared `@poc/ui` `MapValueChips`
  + `useReducedMotion` primitive with locked sentence-case copy (`Ride offers near you` /
  `See earnings at a glance` / `Go online in one tap`), selector `driver-login-map-chips`, new
  four-mode `Compositions/DriverAuthStates` story/baselines + a11y/unit tests; existing login
  behavior/selectors unchanged — `apps/driver/src/features/auth/{LoginScreen.tsx:104,loginChips.ts:2}`,
  `packages/ui/src/components/{MapValueChips.tsx:149,DriverAuthStates.stories.tsx:15,84}`,
  `packages/ui/src/a11y/useReducedMotion.ts:88`, `design/specs/e2e-contract.md:71`,
  `apps/driver/test/login-map-chips.test.ts`, `packages/ui/test/driver-login-a11y.test.tsx`,
  `packages/ui/baselines/compositions-driverauthstates/`; landed 2026-12-29.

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

- **Driver-safe receipt breakdown (integer minor units):** driver receipt renders complete
  driver-safe breakdown rows (base/distance/time/subtotal, itemized tax/fee lines, tax/fees/
  discount, single final Total using driver-safe grand total) with API currency +
  `minor_unit_exponent`; legacy float fields and unexpected rider tip/payment data are ignored
  defensively (nonzero tip never rendered; pre-tip total fallback), with no client arithmetic —
  `apps/driver/src/core/receipt.ts`, `apps/driver/src/core/honesty.ts`,
  `apps/driver/src/features/payment/ReceiptScreen.tsx`, `DriverLedgerStates.stories.tsx`,
  `apps/driver/test/{receipt-rating.test.tsx,honesty.test.ts}`.
- **Shared rating UI on completed receipt:** driver rating now uses the shared `@poc/ui`
  `RatingSheet` via `DriverRating`/`rating.ts` with no default score, explicit `driver-rate-*`
  selectors, in-surface `driver-rating-error`, shared submitted `driver-rating-submitted` live
  region, single-flight submit, and independent `driver-receipt-done` exit; rating failures do not
  overwrite completion errors (canonical `submitted` prop; `submittedScore` removed) —
  `apps/driver/src/features/payment/{DriverRating.tsx,rating.ts,ReceiptScreen.tsx}`,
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
- **Initial map camera sync:** both driver maps center on the first real fix/endpoint once it
  resolves instead of staying on the `(0, 0)` placeholder (web jumps once; native recreates the
  camera once), while locator presses and user gestures remain authoritative; single-point
  itinerary framing stays at locator zoom — `packages/mapkit/src/locator.ts` (`firstValidLocation`,
  `mapFraming`), `apps/driver/src/features/trip/MapView.{web,native}.tsx`,
  `apps/driver/test/locator.test.ts`, `packages/mapkit/test/locator.test.ts`.

### [trip]

- **Completed trip exit:** `driver-receipt-done` performs a local-only reset back to Online &
  offers, clearing completed ride/receipt/earnings/payment state while preserving online state,
  socket, location loop, appearance, and pending offer; lifecycle generation/retired-ride guards
  ignore late completed events or stale restores, and a new offer/ride still works immediately —
  `apps/driver/src/core/tripExit.ts`, `apps/driver/App.tsx`,
  `apps/driver/src/features/payment/ReceiptScreen.tsx`, `apps/driver/test/completed-trip-exit.test.ts`,
  `design/specs/e2e-contract.md` (`driver-receipt-done`).

### [offer]

- **Driver offer snapshot card (stage 01 driver half; contract-driven):** `ride.offer` is parsed as
  the privacy-safe snapshot (`expires_at`, `offer_timeout_seconds`, coarse area labels, distances,
  pickup/trip ETAs, intermediate stop count, server integer-minor payout + currency/exponent) with
  defensive omission and legacy address/coordinate/`eta_seconds` fields ignored; pending-offer
  `getRideById` fallback removed and no pre-accept route preview/endpoints; server expiry drives
  countdown/progress (absent expiry hides the row), absent values collapse with a loading skeleton
  and no unavailable placeholders, stops chip only when `> 0`, expired is explicit Dismiss-only, and
  Accept/Pass keep accessible labels + 56 px driver targets. Selectors/contract, stories/baselines,
  unit/UI tests and contract-driven E2E fixtures updated — `apps/driver/src/core/{model,offer}.ts`,
  `apps/driver/src/features/offer/OfferSheet.tsx`, `apps/driver/src/features/trip/routeTargets.ts`,
  `apps/driver/App.tsx`, `packages/ui/src/components/{OfferCard.tsx,OfferCountdown.ts}`,
  `packages/ui/src/components/OfferCard.stories.tsx`,
  `apps/driver/test/{offer-countdown.test.ts,offer-sheet.test.tsx,route-targets.test.ts}`,
  `packages/ui/test/offer-card.test.tsx`,
  `design/specs/{e2e-contract.md,flows.md}`, `e2e/{helpers.ts,specs/driver-core.spec.ts}`.
  Verified 2026-12-29: `npm run test:unit`, `npm run lint`, `npm run design:check`,
  `npm run design:parity`, `npm run build:apps`, offer-card visual baselines, and isolated-port
  driver-core Playwright (`offer-snapshot`, `offer-missing`, `unknown-eta`, pass targets, main
  loop) pass. Remaining: live `cmd/e2eserver` integration waits on the open API plan
  `api_plans/[offer]_driver_offer_snapshot.md`; Android Maestro + adversarial landing review still
  required before the plan file is removed.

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

### [cancel]

- **Cancellation sheet + fault/fee disclosure:** accepted/enroute/arrived trips open the shared
  role-agnostic `@poc/ui` `CancellationSheet` fed by fresh
  `GET /driver/rides/:id/cancellation-options` (loading/retry, server driver reason options, exact
  fee/fault/waiver/deadline disclosure, optional 500-char note, no `detail`/default `other`);
  one idempotency key per explicit confirm with no auto-retry, conflict/network authoritative
  reconcile, and terminal ride/rider-cancel WS convergence that closes the sheet and returns to
  online/trip-cleared state while preserving online socket/location; cancelled history/receipt show
  driver-safe cancellation/fee/fault/waiver summaries (never rider payment method/provider/tip
  fields), with required idempotency keys on mutation facades — evidence
  `packages/ui/src/components/{CancellationSheet.tsx:21,cancellation.ts:47}`, `packages/ui/test/cancellation.test.ts`,
  `apps/driver/src/core/cancellation.ts`, `apps/driver/src/features/cancel/{driverCancellationFlow.ts:100,cancellationShared.ts:21,DriverCancelSheet.tsx:26,CancellationSummary.tsx:101}`,
  `apps/driver/src/features/{trip/TripScreen.tsx,history/HistoryScreen.tsx,payment/ReceiptScreen.tsx}`,
  `apps/driver/src/api/client.ts`, `apps/driver/App.tsx`,
  `apps/driver/test/{cancellation.test.ts,cancellation-ui.test.tsx,history.test.ts,receipt-rating.test.tsx}`,
  composed states `packages/ui/src/components/DriverCancellationStates.stories.tsx`,
  `design/specs/e2e-contract.md:75`, `e2e/specs/driver-core.spec.ts:316`; landed 2026-12-29.

### [menu]

- **Always-visible sidebar menu scaffold (authenticated stages):** role-agnostic `MenuButton` /
  `SidebarMenu` primitives (token-only drawer, explicit Close, disabled `Planned` item rows,
  appearance + sign-out footer) are mounted on every authenticated driver stage except login/boot;
  the driver composition supplies Online & offers, Earnings, Trip history, Profile, and Feedback,
  with stage-driven auto-close and session-clearing sign out. The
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
| 1 | Driver parses ride stops but ignores them for route/markers; no stop-aware post-accept route, no per-stop rows in the trip card, and no pending-stop map display; destination sentinel would duplicate if passed as stops | `apps/driver/src/core/model.ts:103-106`, `apps/driver/src/features/trip/routeTargets.ts:23-37`, `apps/driver/App.tsx:1061-1072`, `apps/driver/src/features/trip/TripScreen.tsx:82-88,119-134` | medium | [routing] `01_[routing]_driver_stop_route.md` |

Harness drift (not a product bug): HTTP accept answers the ride but not the WS offer channel —
dispatch can log `offer_timeout` 30 s later; Maestro's companion driver is pushed through HTTP and the
flow refreshes online status/location before dispatch (`e2e/maestro/api.js`,
`e2e/maestro/driver-core.yaml`). E2E requires `cmd/e2eserver` on port 8099
(`design/specs/e2e-contract.md:8-14`).

## Open plans

| File | Tag | Depends on | What remains |
| --- | --- | --- | --- |
| `../rider_app_plans/[map]_car_marker_size_and_window.md` | map | landed shared marker contract + little-car glyph (`../rider_app_plans/STATUS.md`) | **Partial (shared, driver impact)** — aspect-aware car layout + mask-free evenodd window path + Icon/web/native/fixture/test implementation landed; driver `MapView` web/native parity landed; remaining: regenerate affected visual baselines (driver trip composition baseline lacks the new marker) and Android manual check. |
| `../rider_app_plans/[auth]_login_map_immersion_big_picture.md` | auth | landed driver login/auth + shared `@poc/ui`/`@poc/mapkit` primitives (`STATUS.md`) | **Deferred (owner decision, 2026-12-29)** — big picture (cross-app, driver composition phase): login-screen-only map-first redesign: full-bleed map with decorative pickup/dropoff markers + popping/animating vehicle behind floating UI islands carrying brand/role identity and minimal sign-in controls; driver phase follows the shared plan's design/test gates. |
| `01_[vehicles]_driver_vehicle_menu.md` | vehicles | `api_plans/[vehicles]_driver_vehicle_details.md` | **Open stage 01** — new authenticated sidebar “Vehicle” screen for first setup/editing of make/model/color/year/plate/type with versioned saves and stale-conflict recovery; selector/story/a11y updates and tests. |
| `01_[offer]_ride_offer_snapshot.md` | offer | `api_plans/[offer]_driver_offer_snapshot.md` | **Open stage 01 (driver half implemented + fixture-verified)** — wait for the API WS `ride.offer` snapshot to land in `cmd/e2eserver`, then run live E2E + native Windows `npm run test:android` and adversarial review before condensing/removing this plan. |
| `01_[routing]_driver_stop_route.md` | routing | `api_plans/[routing]_waypoint_route_contract.md`, `api_plans/[rides]_pending_stop_progress.md`, landed shared route/framing/stop helpers (`../rider_app_plans/STATUS.md`), `../rider_app_plans/03_[routing]_rider_pending_stop_markers.md` | **Open stage 01** — show every pending stop post-accept in `in_progress` (ordered trip-card stop rows + one map marker per pending stop, passed removed, destination excluded; none before `in_progress`), post-accept waypoint route through pending stops (pre-accept `stops_count` only/no stop fetch), shared `packages/mapkit` helper reuse, route-duration ETA honesty, framing, tests/Playwright/Maestro; coordinate `01_[offer]_ride_offer_snapshot.md`. |

## Decisions & invariants

- Arrival is server-owned: automatic `accepted → driver_arrived` is gated by global
  `features.arrival_geofence.enabled` (default on); when the flag is off, the explicit
  `driver-trip-mark-arrived` manual status fallback is the only arrival path and never synthesizes
  local GPS arrival. A device fix is never required for arrival.
- The offer sheet is explicit-dismissal only (Accept / Pass / Dismiss when expired); never dismiss by
  scrim, drag, or back.
- The pre-accept offer is WS-snapshot-only: no pending-offer REST fallback, no exact address,
  coordinate or route preview before accept; only coarse area labels, distances, ETAs, stop count
  and server-computed integer-minor estimated earnings. Missing/unknown snapshot values hide their
  rows (loading skeleton only while initialising) with no permanent unavailable placeholders; the
  legacy `eta_seconds` offer field is ignored and `driver-eta-unavailable` stays route/trip-only.
- Accept is WS-first with an HTTP fallback; the open server-confirm work is not a re-litigation of
  this landed behavior.
- `eta_seconds === 300` (or missing/non-positive) means unknown; never render a fake ETA.
- Receipts/tips/earnings format API integer minor units with returned currency/exponent; any
  remaining major-unit ride amount follows its documented contract; final charge is the only charge
  shown — no quoted-vs-charged line and no hardcoded symbol.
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

Vehicle documents upload/verification, multiple-vehicle management, driver queue/rider stubs,
HTTP decline fallback, real push delivery, social login, verify-email/phone, iOS verification,
store signing/background-location declaration, and full parity with the retired Flutter
screens. Vehicle detail setup/editing is covered by the open `[vehicles]` plan above. Driver push token registration,
optimistic concurrency, conditional GET, receipt breakdown and the cancellation-fee sheet are
landed above; remaining open work is tracked in the Open plans table above. Re-verify against
`internal/router/router.go` before loosening any row.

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

Current verification: run command block above on the final tree; `npm run design:parity`,
`npm run test:unit`, `npm run lint`, `npm run api:check`, and app builds are required gates; native
Android checks run only on the Windows emulator host. Earlier per-feature landing matrices are in
git history.
