---
tag: ui
depends_on: []
status: open
---

# [ui] Driver UX pass — core-loop fixes + quick wins

**Status: implemented and verified on the Windows toolchain (2026-11-09).** `dart analyze` is clean
for `driver_app` and `shared`; `flutter test` is **driver 434 / rider 467** green and **shared 205
(+1 skipped) with one pre-existing flaky failure** (`shared/test/network/websocket_service_test.dart`
→ `onConnected fires after every connect`; neither that file nor
`shared/lib/src/network/websocket_service.dart` is modified in this tree, and it passes roughly one
run in three in isolation — a real-socket timing race, not this pass's work). Run on the **Windows**
SDK (Flutter 3.47.7 / Dart 3.13.5) from Git Bash via `make flutter-analyze` / `make flutter-test`:
WSL cannot boot on this machine (`HCS_E_HYPERV_NOT_INSTALLED`), so the FVM 3.47.3 SDK was not the
runner — the same patch-difference caveat the `[ui]` plan-of-record already carries. STATUS.md
Landed still requires the adversarial pass before anything is condensed.

## Why

A full UI/UX audit of `driver_app/` (every screen, the shared UI core, the backend contract). The
app is structurally sound — one shell `Scaffold`, shared tokens/components, honest `—` fallbacks,
keyed test contracts — so the value was concentrated in three defects that break the app's core job
plus a band of cheap, high-perceived-quality polish.

### P0-1 — An offer could be missed entirely (the reason this pass exists)

`OfferSheet` was opened only from `HomeScreen` (`driver_app/lib/features/home/presentation/home_screen.dart:115-132`
before this pass) and the `ShellRoute` (`driver_app/lib/core/router/app_router.dart:68-93`) builds
only the matched section. A driver parked on `/profile`, `/rides-history`, `/settings` or `/vehicle`
when `ride.offer` arrived never saw the sheet: it expired silently after its 30 s window, and the
same latch owned the ride→`/trip` push, so an accept from another section stranded the driver off
the trip screen. Fixed by moving both latches into a shell-mounted `OfferListener`.

### P0-2 — The rating rendered as raw JSON

`rating_summary` is a JSONB column (`internal/database/migrations/004_create_profiles.up.sql:24`)
that the Go model scans into a `string` (`internal/model/user.go:35`), and the app did
`'★ $raw'` — so the profile header *and* the sidebar printed
`★ {"average": 0.0, "count": 0}`. Fixed app-side by parsing; the wire shape should still become
numeric (see "Recorded, not fixed").

### P0-3 — A failed "go online" was invisible

The availability error rendered only inside the "Live location" dev tile
(`home_screen.dart:280-314` before this pass) — verification UI shipped to production, and the one
explanation for "the switch snapped back" was hidden inside it.

## Work items

### Stage A — P0

| # | Change | Where |
| --- | --- | --- |
| A1 | New `OfferListener` owns the offer latch (verbatim sheet options: `isScrollControlled`, `isDismissible: false`, `enableDrag: false`) **and** the `_tripPushed` latch, mounted by `DriverShell` so it is alive for all five sections and under pushed `/trip` and `/safety`. Presentation is suppressed while `rideState.currentRide != null`: dispatch does not exclude a driver who already holds a ride (`internal/repository/geo_repo.go:97-123` filters only `status='online'` + freshness) and `POST /driver/rides/:id/accept` has no offer-channel check, so presenting could double-book and stack a sheet over `/trip`. Home keeps only the active-trip banner. | `driver_app/lib/features/rides/presentation/offer_listener.dart` (new), `driver_app/lib/features/navigation/driver_shell.dart:64-116`, `home_screen.dart` |
| A2 | `DriverProfile` gains tolerant `ratingAverage`/`ratingCount` (JSONB text, decoded object, bare numeric string, empty); `ratingSummaryLabel` renders `New driver` / `★ 4.8` / `★ 4.8 · 12 trips`, never the raw field. | `driver_app/lib/features/driver/model/driver_profile.dart`, `features/profile/providers/profile_notifier.dart:38-56` |
| A3 | Dev tile deleted; `availability.error` renders inline under the status with a retry, and the notifier maps failures through `apiErrorMessage` instead of `e.toString()` (a raw `DioException` was putting the request URL on the driver's screen). | `home_screen.dart`, `features/home/providers/availability_notifier.dart:102-115` |

### Stage B — quick wins

| # | Change | Where |
| --- | --- | --- |
| B1 | Haptics: `heavyImpact` on arrival, `mediumImpact` on accept + start/cancel-confirm, `lightImpact` on decline, `heavyImpact` on complete-confirm. Pinned by capturing `SystemChannels.platform` calls. | `offer_sheet.dart`, `trip_screen.dart` |
| B2 | Countdown depleting bar (`LinearProgressIndicator`, primary → warning ≤10 s → danger ≤5 s) with the number keeping the same escalation. | `offer_sheet.dart` |
| B3 | `To pickup` row: haversine + fixed 8.33 m/s from `lastPositionProvider` (`LocationHelper.calculateDistance`/`estimateEtaSeconds`/`formatDistance`), `—` before the first fix. | `offer_sheet.dart` |
| B4 | No blind accept: with `_loadError` the sheet shows the error + a `Retry`, and Accept stays disabled until the ride detail is on screen. | `offer_sheet.dart` |
| B5 | "Pass" → "Decline", bottom `viewPadding` added to the sheet padding, `bold` → w600. | `offer_sheet.dart` |
| B6 | Trip camera fits **once per leg** (key = waypoint, not `route.fetchedAt`): the old key re-centred the map every ~200 m of movement, so it could never be read ahead and panning was pointless. Added a recentre FAB (`Key('trip-recenter-button')`) since the camera no longer follows. | `trip_screen.dart` |
| B7 | **Navigate** external handoff (`url_launcher`, already a declared dependency and previously unused): `google.navigation:q=` on Android, Maps URL elsewhere, via an injectable `navigationLauncherProvider`; failure answers a SnackBar instead of doing nothing. Manifest `<queries>` gained the `google.navigation` + https VIEW intents (Android 11+ package visibility). | `driver_app/lib/features/trip/navigation_launcher.dart` (new), `trip_screen.dart`, `driver_app/android/app/src/main/AndroidManifest.xml` |
| B8 | SOS asks first (`Key('sos-confirm-dialog')`), both actions carry an in-flight guard (`isLoading` + `_sending*`), and the trip AppBar carries a Safety action (`Key('trip-safety-button')`) — mid-trip is when it is needed, and `/safety` used to be Settings-only. | `features/safety/presentation/safety_screen.dart` (now stateful), `trip_screen.dart` |
| B9 | Copy/contract: "Complete Trip" → "Complete trip"; the false "Rider can cancel from here" → "Cancelling is not possible after the trip has started." (the backend allows nothing out of `in_progress` but `completed` — `internal/service/ride.go:119-126`); the two history error rows have distinct keys (`error-retry-history`, `error-retry-ratings`); the Rate button gets padding + a 32 px minimum instead of bare text; the no-ride trip state is an `AppEmptyState` with a way home. | `trip_screen.dart`, `features/rides/presentation/rides_history_screen.dart` |
| B10 | Profile pull-to-refresh wired to `AuthNotifier.refreshProfile()` (written for exactly this, previously uncalled) + `ProfileNotifier.refresh()`. | `features/profile/presentation/profile_screen.dart` |
| B11 | The driver's Phone field is hidden: `PUT /driver/me` binds only `first_name`/`last_name`/`photo_url` (`internal/handler/driver.go:30-34`, verified by reading the handler), so the field took input and silently discarded it. Additive shared `AppProfileForm({bool showPhone = true})` — the rider's default is unchanged — and `ProfileNotifier.updateProfile` no longer takes a `phone`. | `shared/lib/src/profile/app_profile_form.dart`, `profile_screen.dart`, `profile_notifier.dart` |
| B12 | The raw server URL is now a `Diagnostics` section behind `diagnosticsRowEnabledProvider` (`kDebugMode`), so a release build does not show a driver `http://localhost:8080`. Injectable, mirroring `vehicleFeatureEnabledProvider`. | `features/settings/presentation/settings_screen.dart` |
| B13 | Vehicle's coming-soon state previews what will be asked for (licence / registration / photos) instead of a bare construction icon — the nav row is unconditional by decision (bug #6), so the screen must not be a wall. | `features/vehicle/presentation/vehicle_screen.dart` |
| B14 | Decline falls back to `POST /driver/rides/:id/decline` when the socket is dead (endpoint already bound at `internal/router/router.go:254`, constant already in `endpoints.dart:34`). WS-only decline over a dead socket parked the offer for the rest of its window and blocked the next one. | `features/rides/data/rides_repository.dart`, `offer_sheet.dart` |

## Tests

New: `driver_app/test/features/rides/presentation/offer_listener_test.dart` (offer presents from
`/profile`; the latch releases after a withdrawal; the barrier/back cannot dismiss; **suppressed
while a ride is held**; the ride→`/trip` push from another section; the four cases moved out of
`home_screen_test.dart`), `driver_app/test/features/trip/navigation_launcher_test.dart` (URI per
platform, negative coordinates), `driver_app/test/features/driver/model/driver_profile_test.dart`
(six parse shapes), plus trip cases for the Navigate handoff, the launch failure toast, the recentre
control, the Safety action and the no-ride exit, and an offer-sheet case pinning the haptic.

Updated: `home_screen_test.dart` (offer cases removed — they belong to the listener now),
`offer_sheet_test.dart` (Decline, the third `—`, the deadhead leg, the blind-accept guard, the HTTP
decline fallback, haptics), `trip_screen_test.dart` (copy, `baseOverrides` extracted so a case can
add the launcher override), `rides_history_screen_test.dart` (distinct keys),
`profile_screen_test.dart` + `profile_notifier_test.dart` (no phone; label cases),
`safety_screen_test.dart` (confirm/cancel/in-flight), `vehicle_screen_test.dart` (new copy),
`driver_sidebar_test.dart` + `profile_screen_test.dart` (rating fixtures now carry the parsed pair),
`shared/test/profile/app_profile_form_test.dart` (`showPhone: false`),
`e2e/ui-stories/driver-vehicle-mock.json` (the story's expected copy).

## Recorded, not fixed (out of this domain or needing design)

1. **Batch location body mismatch — the offline buffer never flushes.** The app posts
   `{'points': [...]}` (`driver_app/lib/core/location/location_service.dart:258-259`) while the
   handler binds a bare array (`internal/handler/geo.go:151`), and the failure is swallowed
   (`:267-269`). Owned by the open `[location]_background_tracking.md`; verify at fix time.
2. **`PUT /driver/me` drops `phone`** (`internal/handler/driver.go:30-34`) — the app-side field is
   hidden by B11; the API decision (persist it, or document the omission) is `api_plans`.
3. **Dispatch can offer a ride to a driver who already holds one** (`internal/repository/geo_repo.go:97-123`
   filters only `status='online'` + freshness) **and accept has no ownership/offer-channel check**
   (`internal/handler/ride.go:681` → `service/dispatch.go:400`), so accepting that offer can
   double-book. A1 suppresses the presentation client-side; the server-side funnel is the real fix.
4. **`rating_summary` should be numeric on the wire** (`rating_average`/`rating_count`, or at least a
   JSON object). A2 is the defensive client parse; note that
   `service/dispatch.go:431`'s `strconv.ParseFloat(driver.RatingSummary, 64)` always fails on the
   JSONB text, so riders are shown a 0.0 driver rating.
5. **`cancelled_by` is unreachable on REST restores** — only the WS cancel patch carries it
   (`internal/websocket/messages.go:18`), so a restore-then-cancel shows the generic copy.
6. **Dead `grep`-able surface** worth a later sweep: `WsEventType.location` (never sent to a driver),
   `RidesRepository.currentRideItinerary()` (no caller), `endpoints.dart`'s
   `driverMeDocuments`/`driverRidesQueue`/`driverRideRider` constants.

## Deferred (deliberately out of this pass)

- **Map-first Home** mirroring the rider's `Stack` + `DraggableScrollableSheet` pattern
  (`rider_app/lib/features/home/presentation/home_screen.dart:390-536`), with the online switch as
  the panel's primary control and a **dispatch-readiness strip** (location permission / fix age /
  socket connected / online) so "why am I not getting offers?" is answerable on the device. All the
  pieces exist (`driverMapTileConfigProvider`, `lastPositionProvider`, `appPermissionProvider`,
  `driverWebSocketServiceProvider.isConnected`); it is a Home redesign, not a token change.
- **Persistent online indicator + quick toggle in the shell AppBar** so a driver browsing another
  section knows they are still online.
- **Dark theme** (`AppTheme.light` only today; needs `AppTheme.dark` plus an audit of the
  `AppColors.surface*`/`mutedFaint` role usage that assumes a light surface).
- **Ride-detail sheet on `GET /rides/:id/receipt`** (real endpoint, no client caller) — the home for
  the fare breakdown, timestamps, rating, and a full-size action, which also retires the cramped
  trailing `Rate` button (B9's padding is a stop-gap).
- **Accessibility/localization pass**: Semantics on the map controls, text-scale robustness on the
  offer sheet, `localizationsDelegates`/`supportedLocales` (es-CR).
- **`POST_NOTIFICATIONS` runtime request** — still declared-but-unrequested, owned by
  `[location]_background_tracking.md`.

## Drift found during the audit (no code change here)

- `driver_app_plans/STATUS.md` bug #20 cites `home_screen.dart:106-114` for the offer sheet's
  `isDismissible: false`; those options now live in `offer_listener.dart` (A1).
- The open `01_[offer]_server_confirmed_accept_and_cancel_recovery.md` asserts on the Home
  `_tripPushed` latch ("Home `_tripPushed` latch reset tests"); that latch moved to
  `OfferListener`, so the plan's acceptance criteria must be re-pointed when it lands.
- Both `[ui]_ui_regression_and_mocked_suite.md` files still describe `e2e/ui-stories/` as 25 stories;
  the tree holds 33 (17 rider + 16 driver, 8 driver `-mock`).
- `shared/test/navigation/app_sidebar_test.dart:196-198` still comments that no app passes
  `selectedRoute`; both shells pass it.

## Verification

Run from Git Bash on this Windows checkout (WSL cannot boot here; the Makefile pins
`SHELL := sh.exe` on Windows, and melos resolves from the root `dev_dependency`):

```bash
cd /c/Users/Ricardo/repos/ride-hailing-api
make flutter-analyze    # driver + shared: "No issues found!"  (rider too, on the last full run)
make flutter-test       # driver 434, rider 467, shared 205 (+1 skipped) / 1 pre-existing flake
```

Or per package: `cd driver_app && dart analyze . && flutter test`.

**Results (2026-11-09):**

| Gate | Result |
| --- | --- |
| `dart analyze driver_app` | **No issues found** |
| `dart analyze shared` | **No issues found** |
| `flutter test driver_app` | **434 passed** (baseline 410 → +24) |
| `flutter test rider_app` | **467 passed** — unchanged by this pass (the shared change is additive) |
| `flutter test shared` | 205 passed, 1 skipped, **1 failure**: `websocket_service_test.dart → onConnected fires after every connect` |

The single shared failure is **pre-existing and unrelated**: `git diff --stat` shows both
`shared/lib/src/network/websocket_service.dart` and its test unmodified, the case drives a real
`dart:io` socket with manual reconnects, and it passed 1 of 3 isolated runs (failed the other 2, plus
the full-suite runs). It is worth its own `[ws]`-tagged flake fix — the pattern to look at is the
`connected >= 2` gate racing the second `connect` against the previous socket's teardown.

On-device (cannot be verified here, flagged rather than assumed): the **Navigate** handoff and the
haptics need a real Android device; the `/safety` push from `/trip` is worth one manual pass. The
merged release manifest should be inspected for the two new `<queries>` intents.

### Baselines will drift (owner: `[ui]_ui_regression_and_mocked_suite.md`)

`--fail-on-change` compares against the 6 stored baselines, and several driver stories render changed
screens: `driver-home-mock` / `driver-home-online-mock` (dev tile removed, availability error row),
`driver-profile-mock` (phone field gone), `driver-settings-mock` (server row moved under
`Diagnostics`), `driver-trip-mock` (Navigate button, "Complete trip"), `driver-vehicle-mock` (new
copy — its story's `expect` string was updated with this pass, the baseline itself was not). Re-record
those baselines in the same run that lands this pass; a red `--fail-on-change` here is expected, not a
regression.
