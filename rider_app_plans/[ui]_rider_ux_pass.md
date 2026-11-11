---
tag: ui
depends_on: []
status: open
---

# [ui] Rider UX pass — spacing, buttons, and honest states

**Status: implemented and verified on the Windows SDK (2026-11-10).** `dart analyze` clean for
`rider_app` / `driver_app` / `shared`; `flutter test` → rider **476**, driver **434** green; shared
**205 (+1 skipped)** with the pre-existing real-socket flake (STATUS bug #34 — untouched by this pass).
The rider Home islands geometry and its frozen keys/strings are intact (the suites assert them).
Landed rows and known-bug closures still need the adversarial pass before they are condensed into
STATUS.

## Why

Audit of the whole rider surface (layout/spacing/typography inventory, the new Home islands build, and
a per-screen async-state + provider + unused-capability sweep). The findings clustered into three
groups: **margin/inset defects that were visibly wrong on a device**, **button vocabulary drift**
(raw Material buttons and two different heights/radii for the same emphasis level), and **states that
lied or went silent** (raw exceptions on screen, failures that rendered nothing, and one spinner that
could never end).

## Changes

### Layout & margins

| # | Change | Where |
| --- | --- | --- |
| 1 | Auth forms were non-scrollable centred `Column`s: the keyboard (or a short screen) turned them into render-overflow stripes. All three are now `SafeArea > Center > SingleChildScrollView`, which keeps the centred look and scrolls only when the viewport shrinks. Every bare `24/16/12/8` in them snapped to `AppSpacing`. | `rider_app/lib/features/auth/presentation/login_screen.dart`, `register_screen.dart`, `forgot_password_screen.dart` |
| 2 | **Home-indicator insets.** Explicit padding on a scroll view disables the automatic bottom inset, so three lists and one bottom-anchored sheet ran under the gesture bar; the booking drawer's max-size measurement now counts the same inset, or its tail would sit below the fold at max. | `home_screen.dart` (`_scheduleSheetMaxMeasure`, drawer scroll padding), `active_ride_screen.dart` (driver sheet), `profile_screen.dart`, `settings_screen.dart`, `security_screen.dart` |
| 3 | `security_screen` body padding `lg` → `xl` so the three section screens share one rhythm. | `security_screen.dart` |
| 4 | The Home island's geometry depends on chrome whose parts were bare literals (`8 + 48 + 8`, `72`); they are now `_toggleSize` / `_fabInset` / `AppSpacing` so a toggle-size change cannot silently desync the island/FAB non-overlap guarantees. Values unchanged — the geometry tests still pass. | `home_screen.dart` (`_islandChrome`, `_fabVisible`) |
| 5 | The active-ride sheet's off-token `20` padding snapped to `AppSpacing.xl` (the shared rating sheet's value). | `active_ride_screen.dart` |
| 6 | Large-text-scale robustness: `maxLines`/`overflow` on the history row's status, vehicle and address texts, on the search result title, and `Flexible` around the vehicle label. | `history_screen.dart`, `location_search_screen.dart` |

### Buttons & typography (the shared vocabulary)

| # | Change | Where |
| --- | --- | --- |
| 7 | **AppBar titles** were Material's 22/w400 `titleLarge` on every screen in both apps, an outlier against the 18/w600 `AppTextStyles.title` used by every section heading. Pinned once in the theme. | `shared/lib/src/theme/app_theme.dart` (`appBarTheme.titleTextStyle`) |
| 8 | **Secondary buttons** were Material's 40 dp / stadium outlined default while primary was 48 dp / radius 12, so a stacked secondary sat visibly shorter and rounder than the danger button under it (rider active-ride sheet, driver trip screen, driver offer sheet). A shared `outlinedButtonTheme` pins height 48 and radius `AppRadii.md`; width stays contextual. | `shared/lib/src/theme/app_theme.dart` |
| 9 | Raw `ElevatedButton` replaced with the shared `AppButton` as the forgot-password success screen's only exit; forgot-password's `headlineSmall` (24/w400) heading swapped to the title token; the matching screen's only exit ("Cancel request") moved from a 40 dp text button to the 48 dp outlined variant. | `forgot_password_screen.dart`, `driver_matching_screen.dart` |
| 10 | Off-token type sizes in the fare breakdown (`fare` shrunk to 15, `caption` shrunk to 11, `caption` + hand-added w600) snapped to `fare` / `caption` / `label`, so the breakdown's Total matches the trip screen's 16 pt. | `ride_estimate_options.dart` |
| 11 | The stop-list drag handle — the only way to reorder — wrapped in a 48 dp target instead of a bare 24 dp icon. | `stop_list.dart` |
| 12 | Destructive confirmations tinted destructively (rider cancel-ride dialog, SOS confirm) instead of a plain text button / primary `FilledButton`. | `active_ride_screen.dart`, `security_screen.dart` |
| 13 | The rider's Settings no longer shows the raw server URL in release builds — a `Diagnostics` section behind `diagnosticsRowEnabledProvider` (`kDebugMode`), mirroring the driver. | `settings_screen.dart` |

### Honest states

| # | Change | Where |
| --- | --- | --- |
| 14 | **Location search printed `Error: $e`** (the transport exception, URL and all) with no retry. Now `AppErrorState(apiErrorMessage(...), onRetry: invalidate)`, and its empty states use `AppEmptyState`. | `location_search_screen.dart` |
| 15 | **History failures with rows on screen were invisible** (the error branch is guarded on an empty list), so a failed refresh/load-more showed a silently stale list. One inline `AppErrorRow` with Retry now leads the list. | `history_screen.dart` |
| 16 | **The profile screen could spin forever**: `ProfileNotifier` only mirrors the session cache, so a `/rider/me` read that failed at bootstrap left a bare spinner with nothing to press. The null-profile state now keeps the spinner *and* offers "Try again" (re-reads `/rider/me` and re-syncs). | `profile_screen.dart` |
| 17 | **The matching screen could spin forever**: `CurrentRideNotifier` silently stopped after its 60-attempt cap (~5 min) with the ride still `pending`, which was indistinguishable from "still searching". New `CurrentRideState.pollingExhausted` + a `Still no driver` view offering "Keep searching" (re-arms the poll) or Home. | `current_ride_provider.dart`, `driver_matching_screen.dart` |
| 18 | Four providers rendered `e.toString()` into user-visible surfaces (history banner, booking snackbar, change-destination snackbar, the rating sheet's error line) — now `apiErrorMessage(e, <fallback>)` everywhere, so a transport failure reads as a message, never as a stack trace. | `history_provider.dart`, `home_provider.dart`, `change_destination_provider.dart`, `ride_provider.dart` |
| 19 | **Hard-coded `$` in the ride-history fare** replaced with `formatMoney(fare, currency: fareCurrency)`; `RideSummary` now parses `fare_currency`, so a non-USD region renders its own currency and an absent field prints a bare amount rather than inventing a symbol. The tile also maps the wire status (`completed` → `Completed`) instead of printing the machine string. | `ride_summary.dart`, `history_screen.dart` |
| 20 | The nearby-drivers chip's provider is `autoDispose`: it is keyed on the pickup centre and was never invalidated, so a kept entry aged (a stale count for an old centre) and the cache grew with every centre visited. | `home_provider.dart` |

## Not changed (deliberate)

- **Frozen Home seams verified intact**: `home-map`, `home-island`, `destination-clear-button`,
  `confirm-ride-button`, `estimate-card-<vehicleType>`, `add-stop-button`, and the strings
  `Add a pickup location to see prices` / `Finding prices…` / `Could not fetch prices` /
  `Confirm <displayName>`. No geometry invariant was weakened (the three adversarial counter-example
  tests still pass).
- **Deferred backlog** (recorded, not done): the driver marker does not rotate to the driver's
  `heading` (parsed, unused) and the camera is yanked to each fix with no follow toggle; history rows
  are still inert, so a past ride's `GET /rides/:id/receipt` (real, already used in the live flow) is
  unreachable from the list; `ActiveRideScreen` watches `rideStatusProvider` at the root, so every
  position fix rebuilds the whole map + sheet (the file already uses `select` elsewhere); there is no
  connection indicator and the rider's socket opts out of the keep-alive heartbeat the driver uses;
  `navigationRouteProvider`/`RouteArgs` are defined but unused; dark theme, a11y semantics and
  es-CR localization remain open.
- Backend-side gaps recorded as bugs below (no rider UI can honestly fix them).

## Verification

```bash
cd /c/Users/Ricardo/repos/ride-hailing-api        # Git Bash, Windows SDK 3.47.7
make flutter-analyze    # rider + driver + shared: No issues found
make flutter-test       # rider 476, driver 434, shared 205 (+1 skipped) / bug #34 flake
```

Measured 2026-11-10 on the Windows SDK (WSL cannot boot here; the FVM 3.47.3 re-run remains the
outstanding authoritative gate). The rider count is unchanged (476): this pass modified existing
suites' expectations (history fare/status, `showPhone`-adjacent rider fixture none) rather than adding
new files. Driver 434 is unchanged but is the real proof that the two shared theme changes are
non-breaking; it also exercises the new 48 dp outlined height on the trip/offer screens.

Not verifiable here: how the 48 dp secondary buttons and the home-indicator insets look on a real
device, and the e2e story baselines (`.tmp/ui/baselines/` is local-only) will need a re-record for
the screens whose pixels moved — at minimum `rider-home-mock`, `rider-profile-mock`,
`rider-settings-mock`, `rider-history-mock`, `rider-active-ride-mock`, `rider-driver-matching-mock`.
