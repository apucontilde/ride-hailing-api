# rider-app — Status

> Expo + TypeScript rider at `apps/rider/`, shared runtime/design in `packages/`. Owner: `rider-planner`.
> Verify: `npm run verify`, `npm run test:unit`, `npm run lint`, `npm run design:parity`,
> `npm run visual:baselines`, `npm run build:apps && npm test`; `npm run test:android` only on the
> native Windows emulator host (`AGENTS.md` fact 1). Evidence is repo-relative `file:line`.
> Production rollout checklist: [`docs/production-readiness.md`](../docs/production-readiness.md).

## Landed

### [theme]

- **Rider light/dark appearance:** shared appearance state resolves System/Light/Dark and persists manual override; complete rider dark tokens and shared AppearanceControl cover login and the menu footer; rider root, status bar, web root, login/home/search/matching/trip/receipt/error states consume the selected UI theme — `packages/theme/src/provider.tsx:54-94`, `packages/theme/src/tokens.ts:43-56`, `packages/tokens/src/rider-dark.json:1-25`, `packages/ui/src/components/AppearanceControl.tsx:18-62`, `apps/rider/src/features/auth/LoginScreen.tsx:118`, `apps/rider/src/features/menu/AppMenu.tsx:72-77`, `apps/rider/src/features/home/HomeScreen.tsx:96`, `design/specs/e2e-contract.md:34,36`, `e2e/specs/rider-core.spec.ts:75-99`; landed 2026-12-16, request-ride appearance removed 2026-12-27.

### [expo]

- **Expo workspace + toolchain:** npm workspaces, root verify/build/test scripts, Expo 54 + React
  19 + RN 0.81 apps — `package.json:6-27`, `apps/rider/package.json:1-20`.
- **Generated HTTP boundary:** the rider facade wraps `ApiClientBase`; the client manifest records
  the OpenAPI source hash and 120 operations / 158 schemas — `apps/rider/src/services/api.ts`,
  `packages/api-client/src/generated/manifest.json`.
- **Design gate closed before screen code:** 13 approved `design/wireframes/*.excalidraw` scenes;
  Look C · Neutral Utility locked in `design/specs/design-decision.json:2-26` and
  `design/specs/design-language.md`; flows and selectors locked in `design/specs/flows.md` and
  `design/specs/e2e-contract.md:1-53`.
- **One primitive truth + role deltas:** alias-only rider/driver token files, parity + contrast gates
  — `packages/tokens/scripts/check-parity.mjs:70-169`,
  `packages/tokens/scripts/check-contrast.mjs:2,75-91`.
- **Dual-mode visual baseline:** every Storybook story is screenshotted in rider *and* driver modes
  plus 390x844/412x915 phone captures for `Compositions/Rider*`; 672 approved PNGs under
  `packages/ui/baselines/` with DOM audits for touch targets, accessible names, overlap, clipping
  and labelled media roles — `scripts/visual-baselines.mjs`.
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

- **Rider shell and map markers:** tokenized display/title/heading/body/meta/micro roles, explicit 58/42 portrait compositions, a sticky confirm action, separator-based tier/place rows, and pickup ring/dropoff dot/directional vehicle symbols — `packages/tokens/src/base.json:54-68`, `packages/ui/src/theme/style.ts:25-53`, `apps/rider/src/features/home/HomeScreen.tsx:78-201`, `apps/rider/src/features/search/PlaceSearchScreen.tsx:38-75`, `packages/ui/src/components/PlaceResultRow.tsx:14-59`, `packages/ui/src/components/TierRow.tsx:47-75`, `apps/rider/src/features/map/MapView.web.tsx:140-163`, `apps/rider/src/features/map/MapView.native.tsx:58-115`; pickup/dropoff search writes the correct endpoint — `apps/rider/App.tsx:294-310,395-405`; adversarially confirmed 2026-12-16.
- **Visual + accessibility gates:** six composed rider state families
  (`RiderAuthStates`, `RiderHomeStates`, `RiderPlaceSearchStates`, `RiderActiveTripStates`,
  `RiderReceiptStates`, `RiderAccountStates`) cover login/home/route states/place search/active
  trip/receipt/profile/payments/preferences and 200% text, with regenerated 390x844/412x915
  rider-light/dark baselines and DOM audits; unit gates cover 48px targets, light/dark contrast
  (normal 4.5:1, large 3:1), semantic labels/roles/live regions, 200% scaling, no raw colors/app
  shims/role branches; rider screens use polite deduped `LiveStatusHeader` status announcements
  (no location-fix churn), `ScreenFrame` safe-area + keyboard avoidance/scroll on auth, place
  search, ride/rating/tip, feedback and account forms, `useTextScale` propagation into shared
  primitives, and stacked favorites/payment rows at large scale — `packages/ui/src/components/Rider*States.stories.tsx`,
  `RiderCompositionFixtures.tsx`, `packages/ui/test/rider-a11y.test.tsx`,
  `packages/tokens/scripts/check-contrast.mjs`, `apps/rider/src/features/a11y/*`,
  `apps/rider/test/a11y.test.ts`, `apps/rider/src/features/**` screen frames/status/scale wiring.
  Native Android release snapshots/physical-device 200% verification remain on the Windows
  emulator checklist; shared primitives without a `textScale` prop keep OS-default scaling.
- **Rider trip-state hierarchy:** matching, accepted, arrived, in-progress, receipt, and error states use one centralized copy hierarchy; matching has one status root and no duplicate primary copy; active-trip retry restores the latest confirmed destination and clears stale route geometry/ETA; accepted ETA comes only from ride API/WS data, never quote duration — `apps/rider/src/features/ride/state.ts:49-119,147-155`, `apps/rider/App.tsx:58-90,337-377`, `apps/rider/src/features/ride/MatchingScreen.tsx:69-75`, `apps/rider/src/features/ride/TripScreen.tsx:82-94`, `apps/rider/test/state.test.ts:43-46,94-104`, adversarially confirmed 2026-12-20.
- **Active waiting/on-the-way declutter (landed `70bc40c`):** matching/trip status headers drop eyebrow micro-labels and render one primary line (known ETA kept on accepted, no `Waiting at pickup`, `On the way` + `Destination · <address>` on in-progress); active ride payment compacts to one `rider-ride-payment-summary` method/status row with accessible labels, hides the long Cash sentence while active (receipt/confirm copy unchanged), and preserves all selectors, honesty banners, actions, refresh/change/error behavior, and visual baselines — `apps/rider/src/features/ride/state.ts:234-258`, `apps/rider/src/features/a11y/{LiveStatusHeader.tsx:23-42,liveStatus.ts:3-43}`, `apps/rider/src/features/payments/RidePaymentSection.tsx:101-185`, `apps/rider/test/active-trip-declutter.test.tsx`, `apps/rider/types/poc-ui.d.ts:272-280`, `design/specs/{e2e-contract.md,flows.md}`.

### [menu]

- **Always-visible sidebar menu scaffold (authenticated stages):** role-agnostic `MenuButton` /
  `SidebarMenu` primitives (token-only drawer, explicit Close, disabled `Planned` item rows,
  appearance + sign-out footer) are mounted on every authenticated rider stage except login;
  the rider composition supplies Home, Ride history, Profile, Safety & SOS, and Feedback, with
  stage-driven auto-close and session-clearing sign out. The shared
  `TopBar` layout row puts Back in the leading slot (only rider search) and the menu trigger
  in the trailing slot so they never overlap —
  `packages/ui/src/components/TopBar.tsx:24-85`,
  `packages/ui/src/components/SidebarMenu.tsx:30,89-104`, `packages/ui/src/index.ts:50-57`,
  `apps/rider/src/features/menu/AppMenu.tsx:13-25,37-87`,
  `apps/rider/App.tsx:96-98,414-445,458-572`, `design/specs/e2e-contract.md:34-36,53-55,59-64`,
  `design/specs/flows.md:54-61`; proposed 2026-12-27.

### [auth]

- **Invalid/expired token → login:** failed refresh or persistent 401 clears the stored session and
  the app tears down authenticated state/socket/location and returns to the login screen with a
  session-expired notice; intentional sign-out teardown never triggers the expiry path —
  `packages/core/src/api.ts`, `apps/rider/src/services/api.ts`, `apps/rider/App.tsx`,
  `apps/rider/test/account.test.ts`.
- **Account flow:** register/forgot/reset, rider-role `NOT_A_RIDER` checks, secure session store,
  cold-start restore/exchange, atomic rotated-token persistence, single-flight refresh
  rotation/no recursion with definitive-401 vs transient-5xx handling, and sign-out server logout
  that never refreshes/rotates tokens during teardown; profile verification section posts generated
  verify-email/phone code entry with verbatim errors and no fake verified state; social sign-in
  posts generated `/auth/social` only for build-time `EXPO_PUBLIC_SOCIAL_PROVIDERS` and preserves
  401/403/503 messages — `apps/rider/src/features/auth/{LoginScreen.tsx,social.ts}`,
  `src/features/profile/{profile.ts,verification.ts,VerificationSection.tsx}`,
  `src/services/api.ts`, `App.tsx`, `apps/rider/test/{account.test.ts,profile.test.ts}`,
  `design/specs/e2e-contract.md`. Residual provider work: no HTTP request/resend code endpoint,
  no profile verification flags in API responses yet, and no runtime social-provider discovery;
  UI stays honest/hidden until those contracts exist.
- **Rider login map value chips:** shared role-agnostic `MapValueChips` overlay primitive (one chip
  at a time, locked 4000 ms loop, reserved layout box, `pointerEvents="none"`, decorative
  accessibility-hidden, pause while hidden/backgrounded, timer cleanup, static first chip under
  reduced motion/`animate={false}`) + shared `useReducedMotion` hook drive the rider login map
  overlay with sentence-case copy (`Upfront price estimate` / `Request in a few taps` /
  `Track every trip`), selector `rider-login-map-chips`, composer story/baselines and tests;
  existing login behavior/selectors unchanged — `packages/ui/src/components/MapValueChips.tsx:149`,
  `packages/ui/src/components/mapValueChipsModel.ts:1-82`,
  `packages/ui/src/a11y/useReducedMotion.ts:88`,
  `apps/rider/src/features/auth/{LoginScreen.tsx:120,loginChips.ts:2}`,
  `packages/ui/src/components/RiderAuthStates.stories.tsx:60`,
  `design/specs/e2e-contract.md:22`, `apps/rider/test/login-map-chips.test.ts`,
  `packages/ui/test/{map-value-chips.test.tsx,map-value-chips-lifecycle.test.tsx}`;
  landed 2026-12-29.

### [request]

- **Rider request-ride screen:** real current location/pickup, clear/swap, ordered stops with add/
  remove/reorder, reverse geocode via place search, nearby drivers, tier breakdown and selected-tier
  confirm label; `POST /rides` sends identical quote stops with `Idempotency-Key`, live quote
  requests only when both endpoints are valid, and Home/trip map routes use one server
  `POST /navigation/route` waypoint request over ordered stops (strict response validation, no
  client leg stitching) — `apps/rider/src/features/home/HomeScreen.tsx`,
  `apps/rider/src/features/home/useLiveQuote.ts`, `apps/rider/src/features/home/quoteLoader.ts`,
  `apps/rider/src/features/map/route.ts`, `apps/rider/src/features/ride/itinerary.ts`,
  `apps/rider/src/features/ride/tripRoute.ts`, `apps/rider/App.tsx`,
  `apps/rider/test/request-helpers.test.ts`, `apps/rider/test/route.test.ts`,
  `apps/rider/test/quote-loader.test.ts`, `apps/rider/test/trip-route.test.ts`.
- **Create/WS state convergence:** ride creation resolves a non-null response immediately,
  reconciles ambiguous/failed create outcomes via `GET /rides/current`, guards active stages from
  Home, applies monotonic status ordering, and recovers from missing-local-ride `ride.updated`
  events (active + terminal) with stale-ride/tombstone protection — `apps/rider/src/features/ride/requestFlow.ts`,
  `apps/rider/src/features/ride/state.ts`, `apps/rider/App.tsx`,
  `apps/rider/test/request-flow.test.ts`.
- **Final ride-request confirmation sheet:** Home's `rider-request` (`Confirm ride`) always opens the
  shared `@poc/ui` `RideConfirmSheet` overlay (rider composition `RequestConfirmOverlay`) restating
  the API-quoted total/breakdown, pickup/ordered stops (with `Stop N` fallback or explicit `No stops`)
  /Destination plus known route distance/ETA summary, price-tier caveat, and selected payment option
  (Cash + supporting copy or saved method; no placeholder/no-method option, explicit
  `payment_method_type:'cash'`/`payment_method_id` create body); an immutable snapshot fingerprint marks the sheet stale on any
  endpoint/stop/tier/payment/quote change (submit disabled, Refresh/Back) and quote refreshes pause
  while open; only `rider-request-confirm-submit` creates via the existing
  `resolveRideCreation` single-flight/idempotency path (no auto-retry/double create), failures keep
  the sheet open with inline public error, and dismiss/back/backdrop/hardware back/stage/restore/
  sign-out close without POST — `packages/ui/src/components/{RideConfirmSheet.tsx:21,rideConfirm.ts:45}`,
  `apps/rider/src/features/home/{requestConfirmation.ts:197,RequestConfirmOverlay.tsx:30,HomeScreen.tsx:632}`,
  `apps/rider/App.tsx:193,233,289,875`,
  `apps/rider/test/{request-confirmation.test.ts,request-confirm-overlay.test.tsx}`,
  `packages/ui/test/ride-confirm-sheet.test.tsx`, `design/specs/e2e-contract.md:37`,
  `design/specs/flows.md:80-88`, `e2e/specs/rider-core.spec.ts:209`; landed 2026-12-29.
- **Completed-ride Done clears Home request draft:** a single `resetRequestDraft` shared by
  `handleDone` and sign-out bumps in-flight location/geocode/search/destination/restore/payment
  generations and clears pickup/dropoff/stops/tier/payment/errors/cancel result/quote/search state
  while the completed receipt stays intact until Done, so Home runs the normal fresh auto-location
  flow; completed-ride tombstone guard blocks late WS/restore frames from refilling endpoints,
  `useLiveQuote` renders cleared state immediately with no stale quote frame, and cancellation
  Continue/active-restore behavior stays unchanged — `apps/rider/App.tsx:1506-1549`,
  `apps/rider/src/features/ride/state.ts:939-946`,
  `apps/rider/src/features/home/useLiveQuote.ts:58-60,127-144`,
  `apps/rider/test/request-flow.test.ts:371-460`,
  `e2e/specs/rider-core.spec.ts:397-423`, `design/specs/flows.md:95-99`; landed 2026-12-29.
- **Rider Destination terminology, gated Add stop + itinerary editor:** rider-facing copy uses
  `Destination` everywhere (wire fields/stable testIDs unchanged); `rider-stops`/`rider-stop-add`
  render only when a final Destination exists (clearing hides them while preserving hidden
  intermediate stops; a new Destination restores them; cap 8 disables Add stop); `Add stop` opens
  the Home overlay sheet (`rider-itinerary-editor`, same stacking level as confirmation, mutually
  exclusive) with Pickup context (`Choose pickup` placeholder when null), ordered stop rows with
  accessible Move up/Move down/Remove controls, current Destination last with Change destination,
  inline quote loading/error/retry, and Close/back/backdrop/Escape that keep applied edits; App
  owns `itineraryEditorOpen`/`searchOrigin` (editor search return reopens the editor, Menu closes
  the editor first), `moveStop` replaces direct reorder, and add/remove/reorder/change-destination
  clear tier while the live quote recomputes —
  `apps/rider/src/features/home/{ItineraryEditorSheet.tsx:102-310,HomeScreen.tsx:210-227,430,476-498}`,
  `apps/rider/src/features/ride/itinerary.ts:1-41`,
  `apps/rider/src/features/home/{requestConfirmation.ts:268,RequestConfirmOverlay.tsx:107}`,
  `apps/rider/src/features/{search/copy.ts:20-26,history/history.ts:281}`,
  `apps/rider/App.tsx:251-252,445-451,1179-1246,1857-1928,2058-2172`,
  `packages/ui/src/components/RiderItineraryEditorStates.stories.tsx`,
  `design/specs/{e2e-contract.md:41,flows.md:129-145}`,
  `apps/rider/test/{itinerary-editor.test.tsx,home-clear-destination-markers.test.tsx,request-helpers.test.ts}`,
  `e2e/specs/rider-core.spec.ts:2059-2157`; landed 2026-12-30.
- **Rider Home nearby-drivers inline refresh timer:** one notice row (`rider-nearby-drivers`) with
  ready `Nearby drivers available` / zero `No nearby drivers` / `Loading nearby drivers…` on every
  refresh / verbatim public error, trailing icon-only `IconButton` refresh
  (`rider-nearby-drivers-retry`, `Refresh nearby drivers`, busy while loading, clicks supersede
  in-flight requests) and zero-padded `NNs` `rider-nearby-drivers-timer` hidden from assistive
  tech; pure injected `createNearbyDriversController` deadline timer auto-refetches at `00s` and
  resets to `10s`, manual press refreshes immediately and resets to `10s`, stale responses are
  ignored, timing/fetch runs continuously while authenticated with a pickup (including
  background/menu-hidden/search/active ride), and only null pickup/sign-out/unmount/draft reset
  clears it (App passes `stage !== 'login' && !booting`, no home-only gate) —
  `apps/rider/src/features/home/nearbyDrivers.ts:3-176`,
  `apps/rider/src/features/home/useNearbyDrivers.ts:4-35`,
  `apps/rider/src/features/home/HomeScreen.tsx:52,109,519-597`,
  `apps/rider/App.tsx:406`,
  `packages/ui/src/components/RiderHomeStates.stories.tsx:210-264`,
  `apps/rider/test/{nearby-drivers.test.ts,home-nearby.test.tsx}`,
  `packages/ui/test/rider-a11y.test.tsx:714-759,1262`,
  `design/specs/{e2e-contract.md:36,flows.md:138-150}`,
  `e2e/specs/rider-core.spec.ts:2220`; landed 2026-12-30.

### [routing]

- **Shared route response validation + itinerary framing helpers:** `routeStateFromResponse`
  accepts only ≥2 finite in-range points (any malformed/short response is `error`, never a partial
  line) while preserving `is_estimate` dashed/ready semantics; `itineraryFramingPoints` returns
  unique valid pickup/ordered stops/dropoff/route geometry points for shared
  `locatorBounds`/`mapFraming`, exported from `@poc/mapkit` — `packages/mapkit/src/route.ts:47-76`,
  `packages/mapkit/src/locator.ts:233-248`, `packages/mapkit/src/index.ts:2`,
  `packages/mapkit/test/mapkit.test.ts:57-95`, `packages/mapkit/test/locator.test.ts:207-248`;
  landed commit `0a259b5`.
- **Shared typed stop selectors:** `intermediateStops`/`pendingStops`/
  `routeWaypoints`/`markerStops` exclude the destination sentinel by `kind`, order by sequence,
  drop passed stops, keep missing-status legacy rows pending and tolerate invalid rows; consumed
  by rider and driver trip routing/markers — `packages/mapkit/src/routeStops.ts:30-78`,
  `packages/mapkit/src/index.ts:5`, `packages/mapkit/test/routeStops.test.ts`.
- **Server waypoint route adoption (stage 02, landed):** Home live quote and trip
  destination-change/conflict/retry use ONE server `POST /navigation/route` waypoint request per
  itinerary (no multi-leg GET stitching): `riderApi.waypointRoute` wraps the generated
  `postNavigationRoute` with the shared pickup/dropoff + ordered-stops body;
  `routeStateFromApi` maps one response through shared strict `routeStateFromResponse` (malformed
  or short 200 → `error`, never a partial line); `loadLiveQuote` requests route first, requests
  price only after route success, and resolves stale/unmounted effects to `undefined` so price is
  never dispatched after replacement (same `alive` guard in `useLiveQuote`); `requestTripWaypointRoute`
  selects pending intermediate server stops in sequence order via shared `pendingStops`
  (`kind`/`status`, destination sentinel excluded, passed stops dropped; never positional slicing)
  and applies the ride/epoch stale guard on changed/conflict/retry responses.
  Tests cover one route request + price for N stops, ordered body snapshot, route error clears line
  and skips price, destination/conflict/retry route calls excluding the destination sentinel,
  malformed/short response rejection, and stale effect cleanup —
  `apps/rider/src/services/api.ts` (`waypointRoute`), `apps/rider/src/features/map/route.ts`,
  `apps/rider/src/features/home/{quoteLoader.ts,useLiveQuote.ts}`,
  `apps/rider/src/features/ride/tripRoute.ts`, `apps/rider/App.tsx`; tests
  `apps/rider/test/{quote-loader,trip-route,route,request-helpers}.test.ts`.
  The legacy two-point `riderApi.route` GET facade remains defined but has no remaining caller.
- **Rider typed pending-stop markers, pending-only on-trip route and WS stop progress (stage 03
  landed):** `RiderRideStop` preserves `kind`/`sequence`/`status`/`passed_at` and drops malformed
  coordinate rows; `mergeRiderStops`/`applyStopProgressToStops` reconcile authoritative
  `ride.stop_progress` frames (flat and `{type, data}`) monotonically so stale restore/sync frames
  and late/duplicate frames never resurrect or rewrite passed stops, the destination sentinel is
  never passable, and login/receipt/terminal/tombstone/other-ride guards skip updates;
  `markerPointsFromStops` feeds TripScreen `markerStops` (pending intermediate stops only, one
  destination marker), Home keeps its composer stops, on-trip route requests use pending stops in
  sequence order, and trip stop-progress refreshes the waypoint route with an
  auth/ride/terminal/request-generation stale guard — `apps/rider/src/features/ride/{stops.ts:16-219,state.ts:308-387,514,687,748,983-996,tripRoute.ts:21-77,TripScreen.tsx:22-91}`,
  `apps/rider/App.tsx:254-301,641-656,1135-1137,1195-1197,1304-1305,1931-1945`,
  `apps/rider/test/{rider-stop-markers.test.ts,trip-route.test.ts,map-person-marker.test.tsx,lifecycle.test.ts,payments.test.ts}`;
  `npm run test:unit` (94 files / 785 tests) and `npm run lint` green; landed 2026-12-29.
- **Rider active-trip route state, restore and stop-aware camera framing (stage 04, landed):**
  restored active rides (`matching`/`trip`) fetch one server waypoint route for pickup → pending
  stops → destination on restore/reconnect/cold start; failures clear line/totals together and set
  `tripRouteError` for the existing retry, and stale/superseded responses resolve without touching
  state; destination change/conflict and stop-progress refresh update `routeState`,
  `totalDistanceM`, `totalDurationS` and `etaSeconds` atomically from typed authoritative stops;
  the retry guard keys on auth epoch + ride id + request id + terminal tombstone/stage/status so
  concurrent `driver.location`/non-terminal WS updates do not discard an in-flight retry while
  destination/ride/auth/terminal changes invalidate it; `useLiveQuote` clears/sets route+totals
  together and `riderRouteRetryReset` clears totals/route ETA; active-trip driver ETA stays
  ride-API/WS-owned (`riderEtaForStage` ignores route duration); new `framing.ts` +
  web/native `MapView` auto-fit pickup/pending stops/destination/route geometry only on
  itinerary-key changes (not driver/location or route-coordinate updates), preserve manual locator
  focus until gesture/itinerary change, and fall back to the rider marker —
  `apps/rider/src/features/ride/tripRoute.ts:79-147`,
  `apps/rider/App.tsx:274-385,735-750,1187-1424,1688-1723`,
  `apps/rider/src/features/home/useLiveQuote.ts:57-68,154-173`,
  `apps/rider/src/features/ride/state.ts:103-117,194-201`,
  `apps/rider/src/features/map/framing.ts:39-67`,
  `apps/rider/src/features/map/MapView.web.tsx:76-83,135-202`,
  `apps/rider/src/features/map/MapView.native.tsx:94-146`,
  `apps/rider/test/{active-trip-route,map-framing,state}.test.ts`,
  `apps/rider/test/map-person-marker.test.tsx`, `e2e/specs/rider-core.spec.ts:434-501`;
  `npm run test:unit` (97 files / 816 tests) and targeted rider lint green; restored-route
  Playwright spec added (not executed in this review); landed 2026-12-29.
- **Rider/shared road-snapped endpoints (stage 01, landed):** shared `@poc/mapkit`
  `SnapPair`/`isValidSnapPair`/`snappedPoint`/`snappedOrRaw`/`displayPointForRoute`/
  `isRawEstimateRoute` require finite/in-range/non-`(0,0)` pairs else raw fallback; raw request
  selectors stay raw (`routeWaypoints`, `intermediateStops`/`pendingStops`/`markerStops`, display
  stop helper); temporary `snapPickupToRoad` deleted; rider parses/hydrates ride+stop snaps
  (`RiderRideStop` flat fields; malformed pair treated as absent without dropping raw rows),
  Home/quote consumes ordered route `snapped_waypoints` aligned by echoed raw coordinates (no
  geometry matching), Matching/Trip/Safety display markers and framing/locator resolve valid
  snaps else raw with `is_estimate` forcing raw for the whole itinerary and raw labels/addresses
  unchanged; WS `ride.updated` additive raw+snapped `PlaceInfo` merges under
  ride/version/generation/terminal guards (stale destination snap cleared; destination sentinel
  mirrors dropoff) while `ride.stop_progress` preserves existing stop snaps; Safety map renders
  snapped display pickup/dropoff while SOS coordinate payload always uses raw ride pickup; raw
  request/confirmation/fingerprint/history/nearby/SOS inputs stay raw —
  `packages/mapkit/src/{snapped.ts:13-85,routeStops.ts:98,locator.ts:86,270}`,
  `packages/mapkit/test/{snapped.test.ts,routeStops.test.ts,locator.test.ts}`,
  `packages/mapkit/test/mapkit.test.ts:80`,
  `apps/rider/src/features/ride/displayRouteMarkers.ts:56-260`,
  `apps/rider/src/features/ride/stops.ts:20-34,116-130,291-294,414-439`,
  `apps/rider/src/features/home/{quoteLoader.ts:92,useLiveQuote.ts:57-72,245-246,HomeScreen.tsx:116,220-227}`,
  `apps/rider/src/features/ride/tripRoute.ts:123`,
  `apps/rider/src/features/map/{framing.ts:38-84,MapView.web.tsx:79-90,MapView.native.tsx:80-84}`,
  `apps/rider/src/features/safety/SafetyScreen.tsx:46-76,107-114`,
  `apps/rider/App.tsx:299,2106`,
  `apps/rider/test/{display-route-markers.test.ts,rider-ws-place-info.test.ts,rider-route-snaps.test.ts,app-route-snaps.test.ts,map-marker-key.test.ts}`,
  `design/specs/{e2e-contract.md:16-17,32,44,50,65,flows.md:37-73}`,
  `e2e/specs/rider-core.spec.ts:105-324`; landed 2026-12-30.
- **Shared mapkit curved road-geometry rendering + rider consumption (cross-domain routing stage 01,
  landed 2027-01-01):** shared `@poc/mapkit` validates and preserves dense/curved API polylines
  verbatim (≥2 finite in-range points, malformed point rejects the whole response, degenerate
  `[p,p]` accepted), exposes shared route geometry/paint/layout builders
  (`ROUTE_LINE_JOIN='round'`, solid cap `round`, estimate cap `butt`; join/cap live in the MapLibre
  `layout` properties, not `paint`) with web/native adapters, and rider web/native maps consume
  them with no app-local route GeoJSON/paint or client geometry math (error ⇒ null line, estimate
  ⇒ dashed API geometry); curved/dense framing/locator include every route bend plus pending
  stops; rider Playwright route fixtures use realistic multi-bend geometry —
  `packages/mapkit/src/route.ts:3-9,99-189`,
  `packages/mapkit/src/adapters/{web.ts:53-71,react-native.ts:46-119}`,
  `apps/rider/src/features/map/MapView.web.tsx:23-29,62,230-247`,
  `apps/rider/src/features/map/MapView.native.tsx:24,56,312-322`,
  `packages/mapkit/test/{mapkit.test.ts:93-203,locator.test.ts:256-319}`,
  `apps/rider/test/{route.test.ts:112-172,map-framing.test.ts:240-288,map-person-marker.test.tsx:733-778}`,
  `e2e/specs/rider-core.spec.ts:158-236`; `npm run test:unit` (130 files / 1166 tests),
  `npm run lint`, `npm run design:parity`, `npm run build:apps`, and rider/mapkit
  `tsc --noEmit` green 2027-01-01; Android Maestro/native on-device visual check of joins/caps/
  endpoints remains a Windows-host rollout gate (not run in this review).

### [history]

- **Ride history + receipt detail (cursor pagination):** `rider-menu-item-history` loads
  `GET /rides/history?limit=&cursor=` and each selected ride's receipt through the generated
  client, with loading/error/retry/empty states and read-only detail rows; explicit **Load more**
  appends stable server pages with `next_cursor`/`has_more`, dedupes by ride id, keeps existing rows
  on load-more failure with inline retry, preserves receipt selection, and guards stale/double-tap
  responses (selectors `rider-history-load-more`, `-loading-more`, `-load-more-error`,
  `-load-more-retry`) — `apps/rider/src/features/history/{HistoryScreen.tsx,history.ts}`,
  `apps/rider/src/services/api.ts`, `design/specs/e2e-contract.md`,
  `apps/rider/test/{history.test.ts,sections-api.test.ts}`.

### [cache]

- **Conditional GET / ETag adoption:** shared `ApiClientBase.callConditional` + per-account
  in-memory ETag store (never persisted, cleared on sign-out/account switch) power rider profile,
  history/ratings, ride detail and receipt revalidation; matching `If-None-Match` returns bodyless
  304 and preserves current data/rows/selection without loading flicker, fresh-mount 304
  materializes the cached body, `no-store` realtime routes/errors are never cached, and 401
  refresh retry keeps the pinned cache key/validator without replaying under another account —
  `packages/api-client/src/client.ts`, `packages/core/src/conditionalCache.ts`,
  `apps/rider/src/services/api.ts`, `features/{profile,history,ride}/*`,
  `apps/rider/test/{conditional,profile,history,receipt}.test.ts`.

### [consistency]

- **Optimistic concurrency (versions):** rider profile, preferences, destination changes and
  ride payment-method changes send loaded server `expected_version` (body or
  `X-Expected-Version`), apply confirmed returned versions, and on stale `409` preserve drafts/
  selection with explicit refresh/retry (no auto-loop); lifecycle reducer rejects stale
  terminal/version snapshots and merges payment fields/WS versions monotonically without
  resurrecting exited rides — `apps/rider/src/features/consistency/version.ts`,
  `features/{profile,payments,ride}/*`, `apps/rider/App.tsx`,
  `apps/rider/test/{optimistic-concurrency,profile,preferences,payments}.test.ts`.

### [promotions]

- **Promotions list + apply/evaluate (partial — pre-booking API contract pending):**
  capability-gated (`features.promotions.enabled === true`, fail closed) cursor-paginated
  available-promotions list with Load more/error/retry, open-ride apply via
  `POST /promotions/apply` with integer cents and one `Idempotency-Key` per logical request
  (server messages verbatim, authoritative ride re-read, no fake applied state), and clearly
  labelled non-mutating quote evaluation invalidated on quote-context changes; no client-side
  discount math and no pre-booking discounted quote fabrication — selectors in
  `design/specs/e2e-contract.md`; `apps/rider/src/features/promotions/*`,
  `apps/rider/test/promotions.test.ts`.

### [features]

- **Global arrival-geofence capability:** rider reads only global
  `GET /api/v1/version` `features.arrival_geofence.enabled` (fail closed when missing/off/malformed),
  gates arrival-specific copy/affordances while server statuses remain authoritative (no
  client-side arrival synthesis) — `apps/rider/src/features/ride/{arrivalGeofence.ts,useArrivalGeofenceCapability.ts,TripScreen.tsx}`,
  `apps/rider/test/arrival-geofence.test.ts`, `design/specs/e2e-contract.md`.

### [legacy]

- **Shared package canonical aliases/token syntax:** removed `LEGACY_DRIVER_TOKENS`, duplicate
  mapkit marker aliases, `RatingSheet.submittedScore` (canonical `submitted` prop), and legacy
  token `value`/`type` fallback (DTCG `$value`/`$type` only, fail closed otherwise); consumers,
  stories, tests and baselines migrated — `packages/theme/src/tokens.ts`,
  `packages/mapkit/src/contract.ts`, `packages/ui/src/components/RatingSheet.tsx`,
  `packages/tokens/scripts/token-utils.mjs`, `packages/tokens/style-dictionary.config.mjs`,
  rider/driver receipts.

### [profile]

- **Rider profile:** `GET/PUT /rider/me` view/edit (name/phone; email/role read-only) with honest
  "Not provided", saved/error states and selectors — `apps/rider/src/features/profile/ProfileScreen.tsx`,
  `apps/rider/test/profile.test.ts`.

### [safety]

- **Safety & SOS:** explicit two-step confirmation, real ride/pickup coordinate resolution, generated
  `POST /platform/sos`, no ride mutation, map/status context and retryable errors —
  `apps/rider/src/features/safety/SafetyScreen.tsx`, `apps/rider/test/safety.test.ts`.

### [support]

- **Rider feedback:** `POST /platform/feedback` form with type/message/optional ride id, in-flight
  guard, verbatim API error/retry, and clears only on success — `apps/rider/src/features/support/FeedbackScreen.tsx`,
  `apps/rider/test/feedback.test.ts`.

### [receipt] / [rating]

- **Receipt breakdown + owner-rider ledger summary (integer minor units):** final-charge receipt
  renders the complete API `breakdown` (base/distance/time/subtotal, itemized tax/fee lines with
  inclusive/exclusive context, tax/fees/discount/tip/total/grand total) using currency +
  `minor_unit_exponent` via shared `formatMinor`, plus the additive owner-rider
  `receipt.payment` ledger status/totals when present (omitted when absent); no legacy float
  fields, no client arithmetic or fabricated paid state, and guarded completion receipt Retry —
  `apps/rider/src/features/ride/{ReceiptScreen.tsx,receiptBreakdown.ts,receiptFlow.ts}`,
  `apps/rider/src/features/tips/{tips.ts,TipSection.tsx}`, `packages/api-client/src/money.ts`,
  `apps/rider/test/{receipt.test.ts,receipt-screen.test.tsx,tips.test.ts}`,
  `packages/ui/src/components/RiderReceiptStates.stories.tsx`, `design/specs/e2e-contract.md`
  (`rider-receipt-error`, `rider-receipt-retry`, breakdown/payment-summary selectors).
- **Rate driver / shared rating UI:** both rider and driver receipts use the role-agnostic
  `@poc/ui` `RatingSheet` primitive with explicit no-default 1–5 score selection, optional comment,
  in-surface error row, single-flight submit, submitted live region, and shared helpers;
  role-specific copy/selectors and API endpoints stay app-specific; existing `rider-rating-*` /
  `driver-rate-*` selectors preserved (`driver-rating-error` added) —
  `packages/ui/src/components/{RatingSheet.tsx,rating.ts}`, `packages/ui/test/rating*.test.*`,
  `apps/rider/src/features/ride/ReceiptScreen.tsx`, `apps/rider/App.tsx`,
  `apps/driver/src/features/payment/{DriverRating.tsx,rating.ts,ReceiptScreen.tsx}`,
  `apps/rider/test/rating.test.ts`, `apps/driver/test/receipt-rating.test.tsx`,
  `design/specs/e2e-contract.md`.

### [cancel]

- **Cancel ride + stale-state convergence:** explicit confirmation on matching/trip with
  server-authoritative state; `CancelRideControl` keeps selectors/retryable errors; pure lifecycle
  reducer clears all ride-local state on restore-null, converges terminal statuses once, refreshes
  authoritative state on cancel conflict, and ignores stale async/WS responses; the confirmed
  cancellation result replaces Home's bottom action bar (no `rider-request` while visible) and
  Continue returns to Home with previous endpoints/stops kept but vehicle tier cleared —
  `apps/rider/src/features/ride/state.ts:246-603`, `CancelRideControl.tsx`, `CancelRideSuccess.tsx`,
  `apps/rider/src/features/home/HomeScreen.tsx`, `apps/rider/App.tsx`,
  `apps/rider/test/lifecycle.test.ts`. Backend `CancelRide` contract verified with `404/409/422/500`,
  idempotent cancelled repeat and conditional transition (`internal/service/ride.go`,
  `internal/handler/ride.go`, `tests/cancel_contract_test.go`).
- **Cancellation fee preview + fee payment recovery:** matching/trip cancel opens the shared
  role-agnostic `@poc/ui` `CancellationSheet` fed by fresh `GET /rides/:id/cancellation-options`
  (loading/retry, server reason labels/options, exact fee/waiver/deadline copy via shared money
  formatting, optional 500-char note, no `detail`/default `other`); one idempotency key per explicit
  confirm with no auto-retry, authoritative reconcile/conflict handling, confirmed cancel result,
  and active WS status transitions refresh the ride version for optimistic-concurrency writes;
  cancelled history/receipt render server cancellation/fee/waiver summaries and owner-only fee
  payment status with explicit fee-payment retry separate from fare retry (no fake paid, no
  client-side fee math), with required idempotency keys on mutation facades — evidence
  `packages/ui/src/components/{CancellationSheet.tsx:21,cancellation.ts:47}`, `packages/ui/test/cancellation.test.ts`,
  `apps/rider/src/features/ride/{CancelRideControl.tsx:42,cancelFlow.ts:39,CancelRideSuccess.tsx:13,CancellationReceiptSection.tsx:47,ReceiptScreen.tsx}`,
  `apps/rider/src/features/history/{HistoryScreen.tsx,history.ts:10}`, `apps/rider/src/services/api.ts`,
  `apps/rider/App.tsx`, `apps/rider/test/{cancel-sheet.test.tsx,cancellation-fees.test.ts,cancel.test.ts,history.test.ts,receipt-screen.test.tsx}`,
  composed states `packages/ui/src/components/RiderCancellationStates.stories.tsx`,
  `design/specs/e2e-contract.md:40`, `e2e/specs/rider-core.spec.ts:269`; landed 2026-12-29.
- **Driver-cancelled ride notice (landed 2027-01-01):** a WS/REST terminal `cancelled` frame with
  `cancelled_by=driver` reaches Home and renders an inline `DriverCancelledNotice` card
  (`rider-driver-cancelled-notice`/`-actor`/`-reason`/`-continue`, polite live region) showing
  `Cancelled by driver` + server catalog reason label (generic `Driver cancelled the ride`
  fallback, never driver note or fee); the reason is refreshed from authoritative
  `GET /rides/:id`, notice state is recovered on boot/reconnect/reopen for recent driver-cancelled
  rides until dismissed, dismissed markers persist per account + ride id and clear on sign-out,
  and Continue/new quote/new active ride/rider self-cancel/`no_driver_available` keep their
  existing behavior without a duplicate notice —
  `apps/rider/src/features/ride/state.ts:64-132,649,1303-1348`,
  `apps/rider/src/features/ride/driverCancelledNoticeStore.ts:3-4,64-178`,
  `apps/rider/src/features/ride/DriverCancelledNotice.tsx:20-67`,
  `apps/rider/src/features/home/HomeScreen.tsx:31,103-106,320`,
  `apps/rider/App.tsx:344-356,722-832,985-1010,1347-1363,1838-1855,2637-2642`,
  `design/specs/{e2e-contract.md,flows.md}`; tests
  `apps/rider/test/{driver-cancelled-notice.test.ts,driver-cancelled-notice.test.tsx}`,
  `e2e/specs/rider-core.spec.ts:1018-1040`; landed `7e3bc77`.

### [places]

- **Place details + reverse geocode:** map-backed place search (`rider-place-map`) with per-result
  details action and explicit loading/404/empty/retryable-error/select states using the real
  `GET /places/details` and geocode endpoints; selected coordinates reverse-geocode through the
  typed facade with honest empty/error/retry UI and no fabricated addresses; route/quote/favorite/
  destination confirmation behavior preserved — `apps/rider/src/features/search/{placeDetails.ts,PlaceSearchScreen.tsx}`,
  `apps/rider/src/features/ride/places.ts`, `apps/rider/src/features/home/HomeScreen.tsx`,
  `apps/rider/App.tsx`, `apps/rider/src/services/api.ts`, `apps/rider/test/place-details.test.ts`,
  `design/specs/e2e-contract.md`. Manual map-pin press adjustment remains follow-up if a pin-press
  map prop is added.

### [map]

- **Shared map locator:** pure locator state/copy/bounds logic lives in `@poc/mapkit` and the
  tokenized `LocatorControl` primitive in `@poc/ui`; both rider and driver web/native maps consume
  them (duplicate app-local copies removed); first press centers current location, next frames
  trip when itinerary exists, missing fix stays honest, no writes/stage changes; Playwright covers
  visibility/target size/labels and zero non-GET writes on both apps — `packages/mapkit/src/locator.ts`,
  `packages/ui/src/components/LocatorControl.tsx`, `apps/{rider,driver}/src/features/*/MapView.*`,
  `apps/{rider,driver}/test/locator.test.ts`, `e2e/specs/{rider,driver}-core.spec.ts`.
- **Shared map markers + car icon:** rider web/native adapters consume `@poc/mapkit` marker contract
  and shared tokenized car glyph; pickup/destination/stop/vehicle distinguished; existing
  `rider-driver-marker`, locator, attribution and route behavior preserved —
  `packages/mapkit/src/markers.ts`, `packages/ui/src/icons/Icon.tsx`,
  `apps/rider/src/features/map/MapView.{web,native}.tsx`, `packages/mapkit/test/markers.test.ts`.
- **Initial map camera sync:** both rider maps center on the first real location/endpoint as soon as
  it resolves instead of staying on the `(0, 0)` placeholder; single-point framing centers at the
  locator zoom rather than fitting to max zoom; locator press/gesture focus is preserved —
  `packages/mapkit/src/locator.ts` (`firstValidLocation`, `mapFraming`),
  `apps/rider/src/features/map/MapView.{web,native}.tsx`, `apps/rider/test/locator.test.ts`,
  `packages/mapkit/test/locator.test.ts`.
- **Aspect-aware car marker + mask-free window (partial — Android manual/native visual check pending):**
  shared marker layout keeps the 120×84 car aspect (height = `size.vehicle`, width ≈46) and renders
  the car as one token-colored evenodd compound body/window path plus wheel path (no SVG masks/ids);
  `Icon` supports car width/height aspect sizing while other icons stay square; web adapter,
  rider/driver native maps and story fixture consume the shared geometry/tokens; unit tests added;
  affected baselines (`components-icon/all-icons`, `compositions-drivertripstates`,
  `compositions-rideractivetripstates`) are captured in the worktree with matching manifest
  SHA-256 hashes. Remaining: Android manual/native visual check and commit/final-tree visual
  confirmation — `packages/mapkit/src/markers.ts:177-265`,
  `packages/mapkit/src/adapters/web.ts:133-138`,
  `packages/ui/src/icons/Icon.tsx:77-81,433-479`,
  `apps/rider/src/features/map/MapView.native.tsx:139-146`,
  `apps/driver/src/features/trip/MapView.native.tsx:102-111`,
  `packages/ui/src/components/{RiderCompositionFixtures.tsx:169,DriverTripStates.stories.tsx:42-45}`,
  `packages/mapkit/test/markers.test.ts:146-203`, `packages/ui/test/icon-car.test.tsx`.
- **Rider person marker visibility on login + Home (partial — Android manual check pending):**
  shared `@poc/mapkit` `mapCenterPoint`/`mapFramingPoints`/`locatorItineraryPoints` include the
  `rider` point; rider web/native `MapView` center/frame on it (rider-only login at default city
  avoids `(0,0)`), add the `rider`-marker dependency/key and render the icon-only accent-green
  person glyph (`aria-label="You"`) with `rider-login-marker`/`rider-home-marker` selectors
  (native also exposes the sibling accessibility anchor because GL `<Marker>` children are not in
  Android's view hierarchy); `LoginScreen` passes the default-city/fix marker, `HomeScreen` passes
  the rider's own location only when present while preserving pickup/dropoff/stops/driver/locator,
  and matching/active-trip maps stay unchanged; story fixtures (`RiderAuthStates` login,
  `RiderHomeStates`), contract/flows, unit/a11y tests and Playwright marker-centering coverage
  added — `packages/mapkit/src/locator.ts:102-131,213-226`,
  `packages/mapkit/src/markers.ts:158-172,264-281`,
  `packages/mapkit/src/adapters/web.ts:129-140`,
  `apps/rider/src/features/map/MapView.web.tsx:83-98,151-197,225-270`,
  `apps/rider/src/features/map/MapView.native.tsx:72-107,109-155,267-308`,
  `apps/rider/src/features/auth/LoginScreen.tsx:113-119`,
  `apps/rider/src/features/home/HomeScreen.tsx:178-188`,
  `apps/rider/src/features/ride/TripScreen.tsx:82-91`,
  `packages/ui/src/components/{RiderCompositionFixtures.tsx:290-305,RiderAuthStates.stories.tsx:51-56,RiderHomeStates.stories.tsx:40-44}`,
  `design/specs/{e2e-contract.md:23,29,flows.md:79-90}`, `apps/rider/test/{map-person-marker.test.tsx,locator.test.ts}`,
  `packages/mapkit/test/locator.test.ts:88-125,180-205`, `packages/ui/test/rider-a11y.test.tsx:650-688,744-754`,
  `e2e/specs/rider-core.spec.ts:132-163`; targeted unit/component tests 53/53 green.
  Remaining: native Android manual login-map check on the Windows emulator host (`npm run test:android`
  / manual verification at default city and after location permission).

### [payments]

- **Rider Cash payment confirmation window ("Did you already pay?") (landed `8942fea`):** completed
  receipt auto-prompts once per session for an authoritative completed + strict Cash + pending +
  unreported ride with receipt-resolved total/loading/error/retry and `Yes, I paid`/`Not now`;
  `Yes, I paid` calls the idempotent rider cash-report endpoint single-flight with one key per
  attempt (reused only for inline retry), applies authoritative `cash_payment_reported_at`/version,
  shows verbatim retryable error/Retry, closes and blocks reopen, and never marks paid (receipt
  stays `Payment pending` + `Refresh` with honest "You reported paying the driver — waiting for
  driver confirmation." line); `Not now` suppresses session auto-prompt while receipt keeps manual
  `Did you pay the driver?` (`rider-cash-payment-confirm`) reopen, paid/reported states close/block,
  per-account+ride state clears on sign-out, and card/wallet/active/cancelled/paid/unknown rides
  never show it — `apps/rider/src/features/payments/{cashPaymentConfirmation.ts,CashPaymentConfirmationWindow.tsx,RidePaymentSection.tsx,payments.ts}`,
  `apps/rider/src/features/ride/ReceiptScreen.tsx`, `apps/rider/App.tsx`,
  `apps/rider/src/services/api.ts`, `apps/rider/test/{cash-payment-confirmation.test.ts,cash-payment-confirmation-window.test.tsx}`,
  `design/specs/{e2e-contract.md,flows.md}`.
- **Rider Cash payment picker + explicit request selection:** request payment control is a
  collapsed selected-option button (`rider-request-payment-selected`, accessible expanded/disabled,
  visible/accessible `Default` marker) that opens a token-only scrollable dropdown
  (`rider-request-payment-menu`) listing Cash first with supporting copy
  `Pay the driver directly. The app only records that payment was received.` then server-ordered
  saved methods with server `Default` only on the saved default; Cash derives `Default` only when
  no saved default card exists, auto resolves saved default card else Cash once methods settle,
  explicit Cash persists even with a saved default, explicit deleted method falls back to auto,
  and selection resets with the shared request draft on Done/sign-out; saved-method loading shows
  `Loading payment methods…` and error shows `Payment method unavailable` + inline
  `rider-request-payment-error`/Retry even collapsed, keeping `rider-request`/confirmation blocked
  and never transiently resolving Cash; no retired `-none`/`No payment method`; confirmation
  snapshot/payment fingerprint/copy carry Cash or saved method and create body sends exactly one
  explicit field (`{payment_method_type:'cash'}` with no `payment_method_id` or
  `{payment_method_id}` only), and update bodies send explicit Cash
  `{payment_method_type:'cash', expected_version?}` or `{payment_method_id, expected_version?}`
  through typed generated request types (no implicit server default lookup) —
  `apps/rider/src/features/payments/payments.ts:179-232,240-512` ,
  `apps/rider/src/features/home/{RequestPaymentControl.tsx:26-311,HomeScreen.tsx:47-48,95-96,197,requestConfirmation.ts:134-147,248-305}`,
  `apps/rider/src/services/api.ts:135-146,696-698,749`,
  `apps/rider/App.tsx:223,438,2172`,
  `packages/ui/src/components/RiderHomeStates.stories.tsx:405-414`,
  `apps/rider/test/{payments-cash.test.ts,payments.test.ts,payments-screen.test.tsx,request-confirmation.test.ts}`,
  `packages/ui/test/rider-a11y.test.tsx`, `design/specs/{e2e-contract.md:37,60,flows.md:158-177}`,
  `e2e/specs/rider-core.spec.ts:1137-1371`; landed 2026-12-30.
- **Rider Cash ride/receipt state + convergence refresh:** receipt `receipt.payment` and ride
  snapshots parse `payment_method_type` strictly (missing/invalid = `unknown`/`Payment method`,
  never inferred Cash); Cash pending renders `Payment pending` (completed detail `Pay the driver
  directly. The driver confirms receipt in their app.`) and Cash paid renders `Payment received`
  on both `rider-receipt-payment-status` and `rider-ride-payment-status` while receipt ledger
  Captured/Net rows stay method-agnostic and history cancellation shows `Payment received`;
  open rides expose the active picker with `rider-ride-payment-option-cash` always
  visible/enabled independent of saved-method loading/error, a 409 keeps change retry available,
  completed rides have no `Change payment method`/change action, and Cash has no card
  retry/`Attempt payment`/503 copy (`canRetryRidePayment` false); explicit
  `rider-ride-payment-refresh`/`rider-receipt-payment-refresh` plus re-fetch on screen
  re-entry/foreground refreshes ride detail + receipt/history under stale/generation guards and
  conditional 304 (ride detail supplies payment status, receipt supplies method/totals) so stale
  pending never regresses confirmed paid; failed-payment copy comes from fixed public codes and
  card/wallet keep explicit `POST /rides/:id/payment/attempts` retry with non-retryable
  `503 PAYMENT_UNAVAILABLE` copy and no fake paid —
  `apps/rider/src/features/payments/{payments.ts:730,966,RidePaymentSection.tsx:98-280}`,
  `apps/rider/src/features/ride/{receiptBreakdown.ts,ReceiptScreen.tsx:34-52,122-177,state.ts}`,
  `apps/rider/src/features/history/history.ts:272-295`,
  `apps/rider/App.tsx`, `apps/rider/test/{payments-cash.test.ts,ride-payment-section.test.tsx,receipt.test.ts,receipt-screen.test.tsx,history.test.ts}`,
  `design/specs/{e2e-contract.md:47,61-63,flows.md:189-211}`,
  `e2e/specs/rider-core.spec.ts:1498-1620`; landed 2026-12-30.
- **Rider Payments menu + server-confirmed default:** authenticated sidebar gains “Payment methods”
  (`payments`, icon `card`, description “Saved methods and default”, selector
  `rider-menu-item-payments`) as a first-class `RiderStage`/`RiderMenuSection` with section Back
  (`rider-section-back`), drawer close on navigation, and sign-out/stage reset; the dedicated
  `rider-payments` screen owns list/add/delete/default (loading/empty/load-error/action-error/
  retry, busy single-flight, 200% stacked rows) while Profile no longer hosts payment management
  and the history/receipt cancellation “open payment methods” callback navigates to `payments`;
  explicit “Set as default”
  calls the typed `setDefaultPaymentMethod(id)` facade that always sends `Idempotency-Key` (no
  body), applies only the server-returned method as the single authoritative default (no
  optimistic marker), disables/no-ops repeating the current default, keeps the list on failure with
  the verbatim public API message + retry, and reloads authoritative rows on 404/409/malformed
  reply —
  `apps/rider/src/features/menu/AppMenu.tsx:87`,
  `apps/rider/src/features/ride/state.ts:33,37-45`,
  `apps/rider/App.tsx:206-208,387-394,1701,1884-1888,1951-1962,2094-2100`,
  `apps/rider/src/features/payments/{PaymentsScreen.tsx:11-31,PaymentMethodsSection.tsx:65-484,defaultPaymentFlow.ts:29-47,payments.ts:45-61,145-205,PaymentMethodOptionRow.tsx:34}`,
  `apps/rider/src/services/api.ts:668-676`, `apps/rider/src/features/home/HomeScreen.tsx:606-616`,
  `apps/rider/src/features/profile/ProfileScreen.tsx:181-324`,
  `design/specs/{e2e-contract.md:53-54,63,flows.md:69-72,94-97}`,
  `apps/rider/test/{payments.test.ts,payments-screen.test.tsx,request-confirmation.test.ts}`,
  `packages/ui/src/components/RiderAccountStates.stories.tsx`,
  `packages/ui/test/rider-a11y.test.tsx`, `e2e/specs/rider-core.spec.ts:657-788`; landed
  2026-12-29.



### [favorites]

- **Saved places UI:** place picker renders rider favorites with loading/empty/retryable-error
  states, save-current-endpoint and optimistic remove with failure revert, and selecting a favorite
  fills the active pickup/dropoff/stop/destination target without skipping destination confirmation
  or creating a ride; manual search remains usable on favorites failure and only the planned
  selectors were added — `apps/rider/src/features/favorites/{favorites.ts,useFavorites.ts,FavoritesSection.tsx}`,
  `apps/rider/src/features/search/PlaceSearchScreen.tsx`, `apps/rider/App.tsx`,
  `apps/rider/src/services/api.ts`, `apps/rider/test/favorites.test.ts`,
  `design/specs/e2e-contract.md`.

### [e2e]

- **Android location injection:** shared PowerShell helpers for lng-first `adb emu geo fix` (`set`/
  `nudge`/`move`/`hold`/`discover`), two-AVD role→serial resolution, host-side ride-status track
  loop (approach pickup / hold / optional complete), paired-emulator Maestro runner
  (`test:android:pair`, preserves single-emulator `test:android`), pure script test harness and
  `e2e/maestro/README.md` setup/checklist — `scripts/android-{geo,devices,geo-track,geo-lib,geo-tests,two-emulator}.ps1`,
  `package.json`, `e2e/package.json`, `e2e/maestro/README.md`. Native paired-emulator execution
  remains on the Windows Android host checklist.
- **Web location injection:** shared geolocation helpers (`pinLocation`/`nudgePosition`/
  `moveLocation`/`holdLocation`), two-context two-live-UI ride spec exercising rider + driver web
  apps over real dispatch/geofence/completion, and `e2e/web-geo.mjs` CDP CLI
  (`list`/`set`/`nudge`/`move`/`hold` with validation/dry-run/keep-alive/launch) plus
  secure-context/DevTools Sensors docs in `e2e/README.md` — `e2e/web-geo.ts`,
  `e2e/specs/web-two-apps.spec.ts`, `e2e/web-geo.mjs`, `e2e/helpers.ts`, `e2e/README.md`.

### [tips] / [preferences]

- **Post-trip tips:** receipt checks global `GET /api/v1/version` `features.tips.enabled`
  (flags are global-only; no region query), hides the entire tip entry when disabled/failed,
  offers API-derived preset and custom
  positive amounts within the cap, submits via generated `POST /rides/:id/tip` with one ride-scoped
  `Idempotency-Key`, treats 201/200 as stored success only from API data, shows API errors verbatim,
  and never alters the final charge or blocks receipt Done — `apps/rider/src/features/tips/{tips.ts,TipSection.tsx}`,
  `apps/rider/src/features/ride/ReceiptScreen.tsx`, `apps/rider/src/services/api.ts`,
  `apps/rider/test/tips.test.ts`, `design/specs/e2e-contract.md`.
- **Rider preferences:** profile loads/saves opaque JSON object preferences via generated
  `GET/PUT /rider/me/preferences`, validates JSON syntax/object/16 KiB limit, shows API errors
  verbatim, never fabricates defaults on malformed/failed reads, and guards stale/unmount updates —
  `apps/rider/src/features/profile/{preferences.ts,PreferencesSection.tsx,ProfileScreen.tsx}`,
  `apps/rider/src/services/api.ts`, `apps/rider/test/preferences.test.ts`,
  `design/specs/e2e-contract.md`.

### [tracking]

- **Rider location stabilization + debounce:** matching/on-trip location pings use the platform
  location adapters (accuracy/timestamp), wait for a stable start fix (1 s retries, shared
  accuracy/pair/timeout rule), then share the throttled ≥5 s / ≥10 m movement / 15 s heartbeat
  publisher with the driver; inactive/sign-out resets pending state — 
  `apps/rider/src/features/ride/useLocationPing.ts:16-84`,
  `apps/rider/src/services/location.native.ts:18-31`, `apps/rider/src/services/location.web.ts:11-24`,
  `packages/core/src/location.ts:13-27,128-226,289-360`; unit gates green
  (`packages/core/test/location.test.ts`, `npm run test:unit`, `npm run build:apps`).

### [push]

- **Rider push device registration:** real expo notification permission/token adapter, canonical
  `/device-tokens` register after login/restore, best-effort unregister before clearing sign-out
  state, non-blocking status/error UI and no fake tokens (legacy `/devices` alias removed) —
  `apps/rider/src/services/pushCore.ts`,
  `push.native.ts`, `push.web.ts`, `apps/rider/App.tsx:277-307,434-459`,
  `apps/rider/test/push.test.ts`.

## Known bugs & issues

| # | Issue | Evidence | Severity | Owner |
| --- | --- | --- | --- | --- |

> Known bug #1 (client route stitching / multi-leg partial line / estimate divergence) closed by
> landed stage 02 (`[routing]` above); stage 03 (pending stop markers / pending-only route / WS stop
> progress) landed 2026-12-29; known bugs #2/#3 (restored active-trip route/retry + stale
> destination totals/retry epoch guard; stop-aware map framing) closed by landed stage 04
> (`[routing]` above) 2026-12-29.
>
> API-owned known bug #44 (Cash confirmation recomputes expected net from the current
> `PAYOUT_COMMISSION_RATE`; a rate change before/after confirmation fails closed with retryable
> `500 ErrCashPaymentInconsistent`, no partial paid; `api_plans/STATUS.md` known bug #44) is not
> fixed in the apps. Cash rides stay `Payment pending` until driver confirmation, have no card
> retry/Cash cancellation-fee retry, and completed rides cannot switch payment method; missing or
> invalid `payment_method_type` remains `unknown`, never Cash.

E2E requires `cmd/e2eserver` on port 8099 — a harness prerequisite, not an app bug
(`design/specs/e2e-contract.md:8-14`).

## Open plans

| File | Tag | Depends on | What remains |
| --- | --- | --- | --- |
| `[map]_car_marker_size_and_window.md` | map | landed shared marker contract + little-car glyph (`STATUS.md`) | **Partial** — aspect-aware car layout + mask-free evenodd window path + Icon/web/native/fixture/test implementation landed (`STATUS.md`); affected baselines (`components-icon/all-icons`, `compositions-drivertripstates`, `compositions-rideractivetripstates`) captured in the worktree with matching manifest hashes (to commit); remaining: Android manual/native visual check and final-tree visual confirmation. |
| `[map]_rider_person_marker_visibility.md` | map | landed rider login map + shared marker contract (`STATUS.md`) | **Partial** — shared rider center/framing helpers, web/native `MapView` rider prop/camera/dependency/marker anchor, login + Home scope, stories/fixtures/contract/tests/Playwright marker-centering landed and condensed in `[map]` (`STATUS.md`); remaining: native Android manual login-map check on the Windows emulator host (`npm run test:android` / default-city and location-fix visibility). |
| `[auth]_login_map_immersion_big_picture.md` | auth | landed login/auth + shared `@poc/ui`/`@poc/mapkit` primitives (`STATUS.md`) | **Deferred (owner decision, 2026-12-29)** — big picture (cross-app): login-screen-only map-first redesign: full-bleed map with decorative pickup/dropoff markers + popping/animating vehicle behind floating UI islands carrying brand/role identity and minimal sign-in/register controls; rider + driver phases, open design decisions and design/test gates. |
| `[promotions]_rider_promotions.md` | promotions | deferred pair with `api_plans/[promotions]_rider_promotions.md` (owner decision 2026-12-29; unnumbered deferred pair — not an active chain stage) | **Deferred (owner decision, 2026-12-29)** — pre-booking promo-code entry into estimate/ride creation is paused with the deferred API contract; landed list + open-ride apply + non-mutating quote evaluation remain in place. |
| `01_[tests]_route_stop_regression.md` | tests | open driver `routing 01`; landed rider stages 02/03/04/road-snapped endpoints, API waypoint/pending-stop (rider `STATUS.md`, `api_plans/STATUS.md`) | **Open cross-app gate (partial)** — base coverage in `f29ea84` plus Playwright route-through-stops/geometry assertions (rider Home ordered stops + 8-stop one-POST/no-GET storm + in-progress destination-change pending-only stops + restored-ride route retry/error; driver multi-stop response geometry/pass removal/destination-not-duplicated, estimate/outage honesty, offer snapshot privacy with real stops) and driver Maestro destination-not-duplicated assertions; Android Maestro 2/2 current (2026-12-30) and targeted shared route unit tests/Playwright green. Remaining: driver `routing 01` remainder, final-tree full verify. Owner-locked cross-domain `tests` gate stage `01` label (numbering exception: depends on open driver `routing` stage 01 across domains; no same-tag `tests` chain). |

**Numbering exceptions:** `[promotions]_rider_promotions.md` stays unnumbered as one half of the
deferred owner pair with `api_plans/[promotions]_rider_promotions.md` (both paused 2026-12-29, no
active dependency chain). `01_[tests]_route_stop_regression.md` is the owner-locked cross-domain
`tests` gate stage `01` whose number tracks its open driver `routing` stage `01` prerequisite across
domains (tag-chain numbering exception per `skills/plan-management/SKILL.md`).

## Decisions & invariants

- The landed thin loop is the baseline; request-ride (including Destination wording/gated Add stop
  itinerary editor and the nearby-drivers inline refresh timer), history, profile, safety, feedback,
  receipt, rating, cancel, explicit Cash request/ride/receipt payment behavior, road-snapped display
  endpoints, map markers (with the partial verification rows above) and push are landed (see
  Landed); remaining app work is tracked in the open plans table above (not considered implemented
  until that plan lands).
- No client-synthesized straight route on any error; `is_estimate` keeps API geometry behind a
  banner; a 5xx is retryable, never a user-facing "bad input".
- The API is the single road-snap authority: apps never compute client road-snap/edge geometry,
  keep request bodies/labels/addresses raw, render valid persisted/route snapped coordinates else
  raw, and force raw whole-itinerary markers/line on a raw-pin estimate. Persisted ride/stop snaps
  are booking-time values and do not follow later graph/elevation changes; road-graph/elevation
  re-imports require an API restart, and pgRouting partial-edge `pgr_with_points` parity remains
  deferred (`api_plans/STATUS.md` `[routing]`/`[rides]`).
- Cash payment selection is explicit (`payment_method_type:'cash'` with no `payment_method_id`, or
  `payment_method_id` only; no implicit server default lookup); there is no payment-method switch
  after completion, Cash has no card retry/cancellation-fee retry, Cash is excluded from
  withdrawable/Available earnings, and Cash `Payment received` comes only from authoritative
  driver confirmation/refresh.
- `eta_seconds === 300` (or missing/non-positive) means unknown; never render a fake ETA.
- Receipts/tips format API integer minor units with returned currency + `minor_unit_exponent`;
  never read removed legacy float money fields, hardcode a symbol, or round to whole units. Other
  API money follows the documented major-unit contract where applicable.
- Vehicle class is a **price tier only**; dispatch ignores `vehicle_type`.
- Arrival status stays server-owned: the rider never synthesizes `driver_arrived` from location;
  automatic proximity arrival is capability-gated by global `features.arrival_geofence.enabled`,
  and when disabled the ride still converges through authoritative server statuses.
- `packages/` owns pure runtime and UI primitives; role variation is theme + props only; screens use
  tokens and imported barrels, never raw design literals or app-local shims.
- `testID`s follow `design/specs/e2e-contract.md`; Playwright uses `[data-testid]`; Maestro uses the
  same literal IDs. New selectors require a contract update first.
- `design/options/` is retired; do not recreate or reference it. Look C is locked.
- Do not recreate Flutter files or Flutter-era plans. New rider work gets a plan in this directory
  per `skills/plan-management/SKILL.md`.

## Skip list (remaining non-goals, not bugs)

Remaining thin-loop non-goals: driver isochrone/heatmap, driver queue/rider stubs, iOS verification,
store signing, and unspecified Flutter parity beyond the open plans above. Promotions list/apply/
quote evaluation, optimistic concurrency, conditional GET, the expanded receipt breakdown/ledger
summary, Destination itinerary editor, nearby-drivers inline refresh timer, explicit Cash
picker/ride/receipt/refresh and road-snapped display endpoints are landed; pre-booking promo code
wiring is deferred (owner decision, 2026-12-29), while
cancellation-fee preview/result and receipt/history fee payment UX are landed. Place
geocode/details UI, social login, verify-email/phone UI and the rider account flow are landed (see
`[places]`/`[auth]` above); request-ride, history, profile, safety, feedback, receipt, rating,
cancel, map markers (aside from the partial map verification rows above) and push are landed.
Re-verify against `internal/router/router.go` before loosening any row.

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

Current verification (2026-12-30 current-tree evidence for the six landed plans): `npm run
test:unit` 124 files / 1104 tests green; Go `go test -count=1 ./...`, `go vet ./...`,
`golangci-lint` and `npm run api:check` green; visual gate 170 stories / 680 captures / 0 audit
failures; Playwright rider-core 19/19, driver-core 18/18, web-two-apps 1/1 green; Android Maestro
2/2 current on the native Windows `Pixel_6_API_33` host (rider-core + driver-core). No single full
`npm run verify` log or full `make test-integration` run is claimed here; manual on-device
visual/behavior checks and full live-Postgres integration remain rollout gates
(`docs/production-readiness.md`). `npm run design:parity`, `npm run test:unit`, `npm run lint`,
`npm run api:check`, and app builds are required gates; native Android checks run only on the
Windows emulator host. Earlier per-feature landing matrices are in git history.
