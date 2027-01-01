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
  batches; web/native fixes carry accuracy/timestamp — `packages/core/src/location.ts:13-27,128-226,289-360`,
  `apps/driver/App.tsx:390-478`, `apps/driver/src/core/location.native.ts:17-29`,
  `apps/driver/src/core/location.web.ts:12-25`, `apps/driver/src/core/backgroundTracking.ts:23-100`;
  unit gates green (`packages/core/test/location.test.ts`, `apps/driver/test/background-tracking.test.ts`).
- **Post-ride dispatch presence refresh:** returning to Online & offers after a completed ride
  (`exitCompletedTrip`) and foregrounding the app force one location publish that bypasses the
  throttle/stationary gate (and records the attempt against the shared Android background throttle
  clock so the native task does not double-send), re-arming server dispatch liveness without an
  offline/online toggle; the same exit path re-syncs/arms Android background tracking so the
  foreground service stays armed across ride completion — `apps/driver/src/features/online/presence.ts:20`,
  `apps/driver/App.tsx:624,1523,1812`, tests `apps/driver/test/presence-refresh.test.ts`.
  Historical note: the earlier 2026-12-28 stabilization pass deliberately removed AppState
  resume force-publish; this entry supersedes that for the explicit foreground/receipt-done
  presence checkpoints only (normal watched-fix publishing still debounces).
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

### [vehicles]

- **Driver Vehicle menu screen:** authenticated sidebar `Vehicle` entry
  (`driver-menu-item-vehicle`, after Earnings, before Trip history) opens `driver-vehicle` with
  make/model/color/year/plate fields plus all seven `vehicle_type` options
  (`accessibilityState.selected`, 56 px targets); generated `getDriverMeVehicle`/`putDriverMeVehicle`
  back first-setup (`{"vehicle": null}` → blank `driver-vehicle-empty`, no fabricated defaults) and
  edits (create omits `expected_version`, edits send loaded/returned version, trimmed strict body +
  local validation mirror), polite `driver-vehicle-saved` clears on edit, stale `409` keeps the
  draft and shows the server message verbatim with explicit Refresh (no auto-loop), load/save
  errors retry honestly, single-flight/stale/unmount guards, Profile stays account-only and saves
  have no online/ride side effects — `apps/driver/src/core/vehicle.ts:5-240`,
  `apps/driver/src/features/vehicle/{vehicleFlow.ts:20,53,VehicleScreen.tsx:36,229}`,
  `apps/driver/src/api/client.ts:136-143`, `apps/driver/src/features/menu/AppMenu.tsx:22,45-100`,
  `apps/driver/App.tsx:1509`, `design/specs/{e2e-contract.md:88-89,flows.md:146-173}`,
  `e2e/specs/driver-core.spec.ts:428`, `cmd/e2eserver/main.go:79`,
  `packages/ui/src/components/DriverVehicleStates.stories.tsx:257-263`,
  `packages/ui/baselines/compositions-drivervehiclestates/`;
  tests `apps/driver/test/{vehicle.test.ts,vehicle-screen.test.tsx,vehicle-screen-flow.test.tsx}`,
  `packages/ui/test/driver-vehicle-a11y.test.tsx`; `DriverVehicleStates` visual baselines +
  manifest captured; adversarially confirmed 2026-12-29; native Windows Android Maestro suite
  2/2 current (2026-12-30).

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
- **Driver Payment Received window, receipt/history Cash controls:** completed pending Cash
  (`status==='completed' && payment_method_type==='cash' && payment_status==='pending'`) opens the
  shared role-agnostic `@poc/ui` `ModalWindow` composition `PaymentReceivedWindow` (title
  `Payment received`, `Cash` + `Pay the driver directly. The app only records that payment was
  received.`, trip total from `GET /rides/:id/receipt` with explicit loading/error/retry and
  confirm disabled until total resolves, primary `Payment received`/busy `Saving…` locking both
  actions and dismissal, secondary `Not now`, inline verbatim public error + Retry with the same
  key; no fake confirmed state); the per-session controller keyed `(accountKey,rideId)` keeps
  `unseen/prompted/dismissed/confirmed`, auto-prompts once from authoritative
  completion/restore/WS only after total resolves, suppresses session auto-prompt after Not now
  while manual reopen from receipt/history stays allowed, never re-prompts confirmed, resets on
  sign-out/account switch/cancelled reset and retires on Done; confirm requires a fresh non-empty
  `Idempotency-Key` per explicit attempt reused only for inline Retry of retryable failures,
  single-flight across receipt/history/auto prompt, reconciles 409, and on success applies the
  authoritative `{ride,stops}`/version atomically, closes and refreshes detail/history/earnings.
  Receipt renders method `Cash`/`Saved payment method` from strict `payment_method_type`
  (missing/invalid = `unknown`, never inferred Cash), status Cash pending `Payment pending`/paid
  `Payment received`, card/wallet existing labels + mapped public failure code, and
  `driver-receipt-payment-received` only for completed pending Cash; non-completed Cash hides
  payment state/action. Trip History rows/detail render per-trip Cash pending/confirmed state
  (`driver-history-payment-status-<rideId>`) with a sibling non-nested
  `driver-history-payment-received-<rideId>` action only for completed pending Cash and an
  accessibility label including payment state; card/wallet are read-only and non-completed Cash
  hides state/action; no payment-method switch after completion —
  `packages/ui/src/components/ModalWindow.tsx:81-224`,
  `apps/driver/src/core/paymentReceived.ts:15-397`,
  `apps/driver/src/core/receipt.ts:151-333`,
  `apps/driver/src/core/history.ts:33-179`,
  `apps/driver/src/features/payment/{PaymentReceivedWindow.tsx:14-64,paymentReceivedFlow.ts:116,ReceiptScreen.tsx:144-198}`,
  `apps/driver/src/features/history/HistoryScreen.tsx:54-199,295-354,426-475`,
  `apps/driver/src/api/client.ts:206-225`,
  `apps/driver/App.tsx:168-308,345-562,682-766,1197-1267,2018-2081`,
  `packages/ui/src/components/DriverLedgerStates.stories.tsx:33-475`,
  `apps/driver/test/{payment-received.test.ts,payment-received-flow.test.ts,payment-received-window.test.tsx,payment-status.test.ts,receipt-payment.test.tsx,history-screen.test.tsx,completed-trip-exit.test.ts}`,
  `packages/ui/test/{modal-window.test.tsx,modal-window-lifecycle.test.tsx,driver-ledger-a11y.test.tsx}`,
  `design/specs/{e2e-contract.md:88-89,93-94,flows.md:245-260,278-284}`,
  `e2e/specs/driver-core.spec.ts:372-604`; landed 2026-12-30.
- **Driver monotonic payment sync + Cash earnings split:** typed `RidePaymentSnapshot` parses
  strict method/status/version/`paid_at`; `mergePaymentSnapshots`/`mergeHistoryPaymentStates` and
  confirmed-snapshot maps keep paid monotonic across stale detail GET/304, reconnect/WS and
  history refresh (never regressing paid→pending) and refresh ride detail/history/earnings from
  one source; `EarningsScreen` parses the complete all-or-nothing Cash set
  (`cash_pending_cents` + `cash_confirmed_cents` = `cash_total_cents`, non-negative safe integers
  + currency; partial/malformed/missing hides the section and never synthesizes zeros), renders
  `driver-earnings-cash-total`/`-pending`/`-confirmed` with `textScale`/200% support and copy
  `Paid directly — not part of Available/withdrawable.`, while Available/Withdraw stay
  `available_cents`-only (Cash excluded from withdrawable, included in lifetime/month) —
  `apps/driver/src/core/{paymentState.ts:76-139,receipt.ts:151-333,history.ts:79-179,earnings.ts}`,
  `apps/driver/src/features/earnings/EarningsScreen.tsx:21-26,73-183,252-312`,
  `apps/driver/App.tsx:258-308,682-766,1197-1267`,
  `apps/driver/test/{payment-state.test.ts,earnings.test.ts,earnings-screen.test.tsx,history.test.ts,conditional-flows.test.ts}`,
  `design/specs/{e2e-contract.md:92,flows.md:282-284}`,
  `e2e/specs/driver-core.spec.ts:478-515`; landed 2026-12-30.

### [map]

- **Mid-trip route:** `routeEndpointsForStage` maps `in_progress` to real driver → dropoff and
  `enroute`/`arrived` to driver → pickup, with no fabricated route when the fix/target is missing;
  `useDriverRoute` serializes refreshes, keeps the existing route while pending, ignores <10 m
  jitter, and web map updates route GeoJSON/paint in place without flicker —
  `apps/driver/src/features/trip/routeTargets.ts`, `apps/driver/src/features/trip/useDriverRoute.ts`,
  `apps/driver/src/features/trip/MapView.web.tsx`, `apps/driver/test/route-targets.test.ts`.
- **Shared map markers/car icon:** driver web/native adapters consume the shared `@poc/mapkit`
  marker contract and tokenized icon-only car glyph with 120×84 aspect (height = `size.vehicle`,
  width ≈46) and mask-free evenodd window path; letter blocks are removed; route/locator/attribution
  behavior preserved — `packages/mapkit/src/markers.ts:177-265`,
  `packages/mapkit/src/adapters/web.ts:133-140`, `packages/ui/src/icons/Icon.tsx:77-81,433-479`,
  `apps/driver/src/features/trip/MapView.{web,native}.tsx:102-111`,
  `packages/mapkit/test/markers.test.ts:146-203`, `packages/ui/test/icon-car.test.tsx`.
  Affected driver baselines (`components-icon/all-icons`, `compositions-drivertripstates`) are
  captured in the worktree with matching manifest SHA-256 hashes; Android manual/native visual check
  remains pending (see Open plans).
- **Initial map camera sync:** both driver maps center on the first real fix/endpoint once it
  resolves instead of staying on the `(0, 0)` placeholder (web jumps once; native recreates the
  camera once), while locator presses and user gestures remain authoritative; single-point
  itinerary framing stays at locator zoom — `packages/mapkit/src/locator.ts` (`firstValidLocation`,
  `mapFraming`), `apps/driver/src/features/trip/MapView.{web,native}.tsx`,
  `apps/driver/test/locator.test.ts`, `packages/mapkit/test/locator.test.ts`.

### [routing]

- **Post-accept stop route, pending-stop rows/markers, pass-stop and waypoint ETA (landed
  2027-01-01; Android Maestro 2/2 current 2026-12-30):** driver ride parsing keeps
  typed `kind`/`status` stops and a failed stops load surfaces an honest
  `driver-trip-stops-error` retry (`stopsUnavailable`) instead of a silent direct
  pickup→dropoff route; `routeTargetsForStage` sends driver fix → pickup only for
  enroute/arrived (no stop preview) and driver origin → pending intermediate stops in sequence
  order → destination for `in_progress` via shared `@poc/mapkit` `routeWaypoints` (destination
  sentinel never duplicated, passed stops dropped). `TripScreen` renders the ordered pending-stop
  list in `in_progress` only under `driver-trip-stops` with `driver-trip-stop-<sequence>` rows
  (`Stop N` + address, first row `Next stop`) and passes shared `markerStops` to the map so list
  order and `driver-map-marker-stop-<sequence>` markers share one selector; destination keeps one
  dropoff marker. Explicit manual authority is the `driver-trip-pass-stop` button calling
  generated `POST /driver/rides/:id/stops/:sequence/pass` with a fresh required `Idempotency-Key`
  (rendered only while more than one pending intermediate stop remains, hidden when the next stop
  is the last remaining stop or none remain; disabled while busy, inline retryable
  `driver-trip-pass-stop-error`, monotonic
  reconciliation from authoritative response and `ride.stop_progress` frames; never advances from
  client GPS). `useDriverRoute` issues one generated `POST /navigation/route` waypoint request
  (coalesced/serialized, jitter-skipped, strict response validation, `total_duration_s` as ETA
  source with `300` still unknown, retry/estimate honesty, no partial line) and both web/native
  maps frame markers/stops via shared geometry. Selectors/flow contract updated in
  `design/specs/{e2e-contract,flows}.md`; Playwright driver-core covers accept → enroute (no
  stop rows/markers/route stops) → in_progress (rows + markers + waypoint route through both
  stops) → pass-stop removal from rows/markers/route → completion, and Maestro
  `driver-core.yaml` asserts the same; unit/UI suites cover route targets, stops parsing,
  pass flow, trip stop list and route hook. Evidence:
  `apps/driver/src/core/stops.ts`, `apps/driver/src/features/trip/{routeTargets,stopPassFlow,routeLoader,useDriverRoute}.ts`,
  `apps/driver/src/features/trip/{TripScreen,MapView.web,MapView.native}.tsx`,
  `apps/driver/App.tsx`, `apps/driver/src/api/client.ts` (`getWaypointRoute`/`passStop`),
  tests `apps/driver/test/{driver-stop-route.test.ts,route-targets.test.ts,trip-stops.test.tsx}`,
  `e2e/specs/driver-core.spec.ts`; Storybook `DriverTripStates` story + `InProgressWithStops`
  baselines captured with matching manifest hashes. Android Maestro 2/2 current (2026-12-30).
- **Driver road-snapped endpoints, PlaceInfo, geofence, markers/framing (stage 02, landed):**
  `RideSnapshot`/`RideStopSnapshot` preserve raw addresses/labels/kind/status/sequence/passed_at
  and normalized flat snapped pairs; malformed/one-sided/non-finite/out-of-range/`(0,0)` snapped
  pairs count as absent → raw fallback without rejecting a ride, dropping a stop row or setting
  `stopsUnavailable`; authoritative detail/current/status/cancel/pass-stop nested `stop` and
  additive WS `ride.updated` raw+snapped `PlaceInfo` pickup/dropoff feed one source (top-level
  dropoff over destination sentinel, intermediate stops preserved, destination sentinel never
  row/marker/passable, stale/older-version/exited frames ignored, stop-progress monotonic merge
  preserves snapped fields, terminal/cancel/sign-out clears snaps); route request targets stay raw
  (raw driver origin + raw pickup/dropoff/pending stops, raw-only `routeWaypointKey` so
  snapped-only hydration issues no route request), one waypoint request per stage/refresh with
  duration-ETA honesty/no partial line and API-snapped response origin/endpoints; markers resolve
  valid snapped on ready/error/null else raw and force raw whole-itinerary on `is_estimate`
  (driver GPS/person/vehicle never snapped, one destination marker, pending stops only
  `in_progress`), framing/locator key resolved points; server arrival/near-pickup geofence and
  E2E/Maestro approach use snapped pickup when valid else raw; offer privacy unchanged (no
  pre-accept coords/stop fetch) —
  `apps/driver/src/core/model.ts:10-51,154-184,268-407`,
  `apps/driver/src/core/stops.ts:47-165`,
  `apps/driver/src/features/trip/{displayMarkers.ts:16-45,rideUpdated.ts:19-89,routeTargets.ts:29-31,useDriverRoute.ts:33-186,TripScreen.tsx:84-122,mapTypes.ts:11-39,MapView.web.tsx:60,MapView.native.tsx:39}`,
  `packages/mapkit/src/{snapped.ts:13-85,routeStops.ts:98,locator.ts:86,270}`,
  `apps/driver/App.tsx:1162-1267`,
  `apps/driver/test/{model-snaps.test.ts,ride-updated.test.ts,driver-map-snapped.test.tsx,driver-stop-route.test.ts,route-targets.test.ts}`,
  `packages/mapkit/test/{snapped.test.ts,routeStops.test.ts,locator.test.ts}`,
  `design/specs/{e2e-contract.md:16-17,79-85,flows.md:37-92,235-284}`,
  `e2e/specs/driver-core.spec.ts:103-172,809-1108,1491-1727`; landed 2026-12-30.
- **Driver On the way pickup-only route + stage-switch guards (routing stage 03, landed
  2027-01-01):** on the way (`enroute`/`driver_arrived`) maps show the raw driver vehicle marker
  plus the API-snapped driver→pickup route only (no stop rows/markers or destination preview), and
  switch to the full driver → pending stops → destination route only on the confirmed
  `in_progress` target; the pure `createDriverRouteCoordinator` behind `useDriverRoute` issues one
  waypoint request at a time, bumps generation and clears the displayed route immediately on a
  stage/itinerary key change so a superseded enroute response never leaks across Start trip (or a
  full-route response pre-start), ignores <10 m origin jitter, refreshes on meaningful GPS
  movement/retry, and clears on terminal/no-target states while keeping estimate/error/ETA honesty;
  wire contract unchanged. Evidence: `apps/driver/src/features/trip/useDriverRoute.ts:89-198,205-260`,
  `apps/driver/src/features/trip/routeTargets.ts:42-54`,
  `apps/driver/test/{driver-enroute-route.test.ts:62-185,driver-enroute-pickup-route.test.tsx:158-211}`,
  `e2e/specs/driver-core.spec.ts:1012-1114`, `e2e/maestro/driver-core.yaml`; `npm run test:unit`
  (133 files / 1182 tests), `npm run lint`, `npm run design:parity`, `npm run build:apps`, and
  driver/mapkit `tsc --noEmit` green 2027-01-01; Android Maestro 2/2 current 2026-12-30 and
  on-device visual confirmation of the route/markers remains the Windows-host rollout gate.
- **Driver curved road-geometry rendering via shared mapkit (cross-domain routing stage 02, landed
  2027-01-01):** driver web/native maps consume the shared `@poc/mapkit` route builders
  (`webRouteLine`/`nativeRouteLine`; line join/cap live in the shared MapLibre `layout` contract and
  API coordinates render verbatim) with driver-local duplicate paint and `routeGeoJson.ts` removed;
  ready routes use round joins/caps, estimates keep dashed API geometry with round join/butt cap
  behind the banner, outage keeps Retry + no line; framing includes every curved route bend plus
  pending stops/destination without duplicating the destination or resurrecting passed stops;
  driver Playwright route fixtures use realistic multi-bend road geometry —
  `packages/mapkit/src/route.ts:3-9,99-189`,
  `packages/mapkit/src/adapters/{web.ts:53-71,react-native.ts:46-119}`,
  `apps/driver/src/features/trip/MapView.web.tsx:20-26,43,156-216`,
  `apps/driver/src/features/trip/MapView.native.tsx:20,51,198-208`,
  `apps/driver/test/{route-targets.test.ts:384-632,driver-map-snapped.test.tsx:439-497,honesty.test.ts:349-357}`,
  `e2e/helpers.ts:1082-1143`, `e2e/specs/driver-core.spec.ts:162,997`; `npm run test:unit`
  (130 files / 1166 tests), `npm run lint`, `npm run design:parity`, `npm run build:apps`, and
  driver/mapkit `tsc --noEmit` green 2027-01-01; Android Maestro/native on-device visual check of
  curved routes/joins remains a Windows-host rollout gate (not run in this review).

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
  `npm run design:parity`, `npm run build:apps`, offer-card visual baselines (matching manifest
  SHA-256 hashes), and isolated-port driver-core Playwright (`offer-snapshot`, `offer-missing`,
  `unknown-eta`, pass targets, main loop) pass; Android Maestro 2/2 current (2026-12-30). The API
  WS snapshot landed (`api_plans/STATUS.md` `[offer]`) and `cmd/e2eserver` uses the same
  router/dispatch wiring. Re-verified 2027-01-01: `npm run test:unit` (126 files / 1138 tests),
  `npm run lint`, `npm run design:parity`, `npm run design:check`, `npm run api:check`,
  `npm run build:apps`; adversarially landed.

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
- **Rider-cancelled ride notice (landed 2027-01-01):** a WS/REST terminal `cancelled` frame with
  `cancelled_by=rider` returns the driver to Online & offers with an inline
  `DriverRiderCancelledNotice` card (`driver-rider-cancelled-notice`/`-reason`/`-continue`, polite
  live region) showing `Rider cancelled the ride` + server catalog reason label (generic fallback,
  never rider payment/fee/note); the reason is refreshed from the authoritative driver ride read
  with stale/ride-id guards, the pending notice persists per account and recovers on
  boot/reconnect/reopen until dismissed (dismissed markers per account + ride id, sign-out clears),
  and Continue/new offer/active ride clear it while the driver stays online/dispatch-eligible and
  driver-own cancellation success/`no_driver_available` stay distinct —
  `apps/driver/src/core/riderCancelledNotice.ts:10-14,36-280`,
  `apps/driver/src/features/cancel/CancellationSummary.tsx:99-139`,
  `apps/driver/src/features/online/OnlineScreen.tsx:103-106`,
  `apps/driver/App.tsx:207,335-374,980-1010,1357-1363,1434,2198-2199`,
  `design/specs/{e2e-contract.md,flows.md}`; tests
  `apps/driver/test/{rider-cancelled-notice.test.ts,cancellation-ui.test.tsx}`,
  `e2e/specs/driver-core.spec.ts:1408-1429`; landed `9c90b97`.

### [menu]

- **Always-visible sidebar menu scaffold (authenticated stages):** role-agnostic `MenuButton` /
  `SidebarMenu` primitives (token-only drawer, explicit Close, disabled `Planned` item rows,
  appearance + sign-out footer) are mounted on every authenticated driver stage except login/boot;
  the driver composition supplies Online & offers, Earnings, Vehicle, Trip history, Profile, and
  Feedback, with stage-driven auto-close and session-clearing sign out. The
  shared `TopBar` layout row keeps the menu trigger in the trailing slot (driver has no
  screen-level Back) —
  `packages/ui/src/components/TopBar.tsx:24-85`,
  `packages/ui/src/components/SidebarMenu.tsx:30,89-104`, `packages/ui/src/index.ts:50-57`,
  `apps/driver/src/features/menu/AppMenu.tsx:11-22,45-100`,
  `apps/driver/App.tsx:76-78,412-434,463-548`, `design/specs/e2e-contract.md:34-36,53-55,59-64`,
  `design/specs/flows.md:54-61`; proposed 2026-12-27.

## Known bugs & issues

| # | Issue | Evidence | Severity | Owner |
| --- | --- | --- | --- | --- |
| — | _No open driver-app bugs recorded._ Bug #1 (driver ignored ride stops for route/markers/stop rows) fixed by landed `[routing]` stop-route implementation; Android Maestro 2/2 current (2026-12-30); landed 2027-01-01. |

> API-owned known bug #44 (Cash confirmation recomputes expected net from the current
> `PAYOUT_COMMISSION_RATE`; a rate change before/after confirmation fails closed with retryable
> `500 ErrCashPaymentInconsistent` and no partial paid; `api_plans/STATUS.md` known bug #44) is not
> fixed in the driver app. Cash stays `Payment pending` until explicit driver confirmation, is
> excluded from Available/withdrawable (included in lifetime/month), has no card retry, and
> completed rides cannot switch payment method. Persisted ride/stop snapped coordinates are
> booking-time values (graph/elevation re-import requires an API restart; `pgr_with_points` parity
> remains deferred), and manual on-device checks (iOS/Android Cash window/history/earnings, snapped
> markers/routes and estimate fallback) plus full `make test-integration` remain rollout gates
> (`docs/production-readiness.md`).

Harness drift (not a product bug): HTTP accept answers the ride but not the WS offer channel —
dispatch can log `offer_timeout` 30 s later; Maestro's companion driver is pushed through HTTP and the
flow refreshes online status/location before dispatch (`e2e/maestro/api.js`,
`e2e/maestro/driver-core.yaml`). E2E requires `cmd/e2eserver` on port 8099
(`design/specs/e2e-contract.md:8-14`).

## Open plans

| File | Tag | Depends on | What remains |
| --- | --- | --- | --- |
| `../rider_app_plans/[map]_car_marker_size_and_window.md` | map | landed shared marker contract + little-car glyph (`../rider_app_plans/STATUS.md`) | **Partial (shared, driver impact)** — aspect-aware car layout + mask-free evenodd window path + Icon/web/native/fixture/test implementation landed; driver `MapView` web/native parity landed; affected driver baselines (`components-icon/all-icons`, `compositions-drivertripstates`) captured in the worktree with matching manifest hashes (to commit); remaining: Android manual/native visual check and final-tree visual confirmation. |
| `../rider_app_plans/[auth]_login_map_immersion_big_picture.md` | auth | landed driver login/auth + shared `@poc/ui`/`@poc/mapkit` primitives (`STATUS.md`) | **Deferred (owner decision, 2026-12-29)** — big picture (cross-app, driver composition phase): login-screen-only map-first redesign: full-bleed map with decorative pickup/dropoff markers + popping/animating vehicle behind floating UI islands carrying brand/role identity and minimal sign-in controls; driver phase follows the shared plan's design/test gates. |

**Numbering note:** the driver `routing` road-geometry chain is fully landed (API road-geometry
routing, shared mapkit curved/road-geometry rendering, driver stage 02, the post-accept stop route
and stage 03 pickup-only enroute route — `[routing]` above); no numbered `routing` stages remain
open.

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
- Earnings come only from `GET /driver/me/earnings`; no client-side sum over loaded rides. Cash
  total/pending/confirmed come only from complete server cents and are excluded from
  Available/withdrawable (`available_cents`-only; included in lifetime/month).
- Cash direct settlement: the driver app records payment received only via explicit confirm on
  completed pending Cash (`POST /driver/rides/:id/payment/received` with required
  `Idempotency-Key`); card/wallet/legacy/unknown never show the window/action, no payment-method
  switch is offered after completion, Cash has no card retry, and a stale pending GET/304/WS frame
  never regresses paid→pending. API-owned known bug #44 (commission-rate change between completion
  and confirmation/replay fails closed retryable `500`) is not fixed in the app.
- The API is the single road-snap authority: the driver sends raw request bodies (raw current fix
  origin + raw pickup/stop/dropoff) and shows raw labels/addresses, while pickup/dropoff/stop
  markers and framing use valid snapped coordinates else raw on ready/error/null routes and force
  raw whole-itinerary markers on a raw-pin estimate; the driver/vehicle marker is never snapped.
  Persisted ride/stop snaps are booking-time values and do not follow graph/elevation changes;
  graph/elevation re-imports require an API restart, and pgRouting partial-edge `pgr_with_points`
  parity remains deferred (`api_plans/STATUS.md` `[routing]`/`[rides]`).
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
screens. Vehicle detail setup/editing is landed in `[vehicles]` above. Driver push token registration,
optimistic concurrency, conditional GET, receipt breakdown, Cash Payment Received/history/earnings
settlement, road-snapped display endpoints and the cancellation-fee sheet are landed above;
remaining open work is tracked in the Open plans table above. Re-verify against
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

Current verification (2027-01-01 current-tree re-verification): `npm run test:unit` 126 files /
1138 tests green; `npm run lint`, `npm run design:parity`, `npm run design:check`, `npm run
api:check`, and `npm run build:apps` green; Go `go test -count=1 ./...`, `go vet ./...`,
`golangci-lint` and `npm run api:check` green; visual gate 170 stories / 680 captures / 0 audit
failures; Playwright rider-core 19/19, driver-core 18/18, web-two-apps 1/1 green; Android Maestro
2/2 current on the native Windows `Pixel_6_API_33` host (rider-core + driver-core). No single full
`npm run verify` log or full `make test-integration` run is claimed here; manual on-device
visual/behavior checks and full live-Postgres integration remain rollout gates
(`docs/production-readiness.md`). `npm run design:parity`, `npm run test:unit`, `npm run lint`,
`npm run api:check`, and app builds are required gates; native Android checks run only on the
Windows emulator host. Earlier per-feature landing matrices are in git history.
