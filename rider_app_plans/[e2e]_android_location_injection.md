---
tag: e2e
depends_on: ["Maestro Android flows + e2eserver harness (STATUS.md, landed)", "documented adb emulator location injection (AGENTS.md fact 1)"]
status: open
---

# Plan: Automated Android location injection for the Maestro suite + two-emulator runs

> **Owner:** `rider-planner` (test-harness work consumed by both apps; the `driver-core.yaml`
> half is owned by `driver-planner` and referenced here, not duplicated). **Unnumbered** — it
> depends only on landed capability (the Maestro flows, `cmd/e2eserver`, `e2e/maestro/api.js`,
> and the committed testID contract), not on any open plan. Tag `e2e` is new.
>
> **Related but independent:** `api_plans/[tooling]_ridetool_trip_stage_companion.md` (deferred)
> drives ride stages over HTTP; this plan drives device location and does not depend on it.

## Motivation

The Android suite (`e2e/maestro/{rider,driver}-core.yaml`, run by `npm run test:android` →
`maestro test ...`, `e2e/package.json:10`) uses Maestro's `setLocation` to inject a fix on the
single emulator under test (`rider-core.yaml:27,49,57`, `driver-core.yaml:26,55,80`) and keeps
the counterpart role as an HTTP script (`e2e/maestro/api.js:116-133`).

That gives two gaps:

1. **Manual/exploratory testing on Android has no location automation.** Moving a device in the
   emulator UI (or issuing raw `adb emu geo fix` by hand) is the only way to trigger
   `accepted → driver_arrived` (the server geofence, `internal/service/arrival.go:82`) and the
   driver-approach ETA/map screens.
2. **Only one live app UI can be exercised per flow.** A fix is device-wide, so both roles on
   one emulator share a position; the companion is HTTP-only (`api.js`), so the counterpart app's
   own screens are never driven during the other flow (the flows note this explicitly at
   `rider-core.yaml:20-21,128`, `driver-core.yaml:9-10`).

The Android emulator console through adb solves both: `adb -s <serial> emu geo fix <lng> <lat>`
sets the emulator GPS hardware provider transparently for any app, with no mock-location app or
`appops` grant. It is emulator-only and **longitude-first**; fixes are device-wide.

## Current state (verified)

- `e2e/package.json:10` — `test:android` runs both Maestro flows on one emulator.
- `e2e/maestro/README.md:43-66` — one-emulator instructions; `setLocation` + `api.js` companion.
- `e2e/maestro/api.js` has HTTP helpers only (login/create-user/driver-online/create-ride/
  accept-current/advance-current/receipt); Maestro `runScript` is GraalJS with `http` only and
  **cannot shell out to adb**.
- App location loops are foreground-only and throttle stationary fixes — flows already nudge
  coordinates to force a new emission (`driver-core.yaml:54-57`, `rider-core.yaml:102-109`).
- Strict geo repo drops driver positions older than 30 s (`e2e/maestro/rider-core.yaml:102`,
  `driver_app_plans/STATUS.md` bug #18).
- AGENTS.md fact 1: Android gates run only on native Windows with `Pixel_6_API_33`; Maestro
  2.13.0 on PATH; web gates from WSL need `cmd.exe /c pushd ...`.
- `adb` lives at `%LOCALAPPDATA%\Android\Sdk\platform-tools\adb.exe` on this host (not guaranteed
  on PATH).

## Deliverables

### D1. `scripts/android-geo.ps1` — the one adb location primitive

A PowerShell helper that wraps `adb -s <serial> emu geo fix <lng> <lat>` and is the only place
that knows the argument order and the adb path.

- Parameters:
  - `-Serial <serial>` or `-Role rider|driver` (resolved from env `ANDROID_SERIAL_RIDER` /
    `ANDROID_SERIAL_DRIVER`, defaults `emulator-5554` / `emulator-5556`);
  - `-Lat`, `-Lng` for a single fix;
  - `-NudgeMeters` (default ~5 m) — offsets the point so a fresh fix is emitted (stationary
    fixes are throttled);
  - `-MoveFrom <lat,lng> -DurationMs <ms> -Steps <n>` — interpolated walk (great-circle lerp) so
    a driver approaches the pickup;
  - `-DurationSec <s>` — keep refreshing fixes (default 10 s interval) so a position never ages
    past the 30 s dispatch/geo freshness window;
  - `-Discover` — print `adb devices -l` with `emu avd name` per emulator, so AVD ↔ serial is
    explicit instead of guessed;
  - `-DryRun` — print the `adb` commands without executing (used by verification).
- Locates `adb`: `ADB` env → PATH → `%LOCALAPPDATA%\Android\Sdk\platform-tools\adb.exe`; clear
  error otherwise.
- Pre-flight: device present in `adb devices`, state `device`, and (for emulators) `emu avd name`
  succeeds; fails loudly instead of silently no-oping.
- Never passes lat/lng in the wrong order: builds `geo fix "$Lng" "$Lat"` explicitly.
- Works from WSL via a documented `pwsh`/`powershell.exe` invocation (AGENTS.md fact 1) — no
  bash-only adb wrapper.

### D2. Two-emulator configuration and discovery

- Document a second AVD alongside `Pixel_6_API_33` (e.g. `Pixel_6_API_33_Driver` on
  `emulator-5556`) — same API level and APK build, distinct serial per role.
- Add a resolver (in D1 `-Discover` + a small `scripts/android-devices.ps1` or a function in D1):
  maps `rider`/`driver` to serials from env vars first, then `adb devices`, then defaults; fails
  when role mapping resolves to the same serial for both roles when `-RequireDistinct` is asked
  by the two-emulator runner.
- Update `e2e/maestro/README.md`: prerequisites, how to boot two AVDs, install rider APK on the
  rider serial and driver APK on the driver serial (or both APKs on both), and the env-var
  contract.

### D3. Host-side location driver for the counterpart app during Maestro runs

Maestro's `setLocation` stays for the role the Maestro process drives (single device; keep the
flows self-contained and unchanged in semantics). The counterpart's emulator is moved by a
host-side loop:

- `scripts/android-geo-track.ps1` (or a mode of D1) takes `-Role driver|rider -Serial <s>`
  and a stage script, polling the real API as the sync signal:
  - while the ride is `accepted`: interpolate the driver emulator from its last fix to the ride
    pickup (`GET /api/v1/driver/rides/current` → pickup lat/lng);
  - the geofence flips the ride to `driver_arrived`; stop (or hold at pickup with `-DurationSec`
    refresh);
  - optional `-ThenComplete` drives `in_progress`/`completed` through the same status writes
    `api.js` uses, for driverless-rider flows.
- The script is credential-driven (`-Email`/`-Password` or env), reuses the same login/HTTP
  shapes as `e2e/maestro/api.js`, and is **not** imported by the app or server.
- The loop refreshes fixes at ≤10 s so the strict geo repo's 30 s freshness window never drops
  the driver.
- Deterministic timing: `-SpeedMps` or `-DurationMs` controls approach; tests only assert the
  resulting server status via existing polling helpers (`extendedWaitUntil` on screen testIDs).

### D4. Suite wiring

- Keep `npm run test:android` as the existing single-emulator gate (2/2 flows, unchanged).
- Add a two-emulator runner, e.g. `scripts/android-two-emulator.ps1` (npm script
  `test:android:pair` at root, or `e2e/package.json` addition), which:
  1. resolves distinct rider/driver serials and fails early if not two emulators;
  2. starts `go run ./cmd/e2eserver -addr :8099` if not already listening (same as the README);
  3. launches the driver-core companion on the driver emulator (Maestro `--device <driverSerial>`
     — verify the 2.13.0 flag spelling before wiring) alongside the rider flow on the rider
     emulator, or runs the counterpart role via D3's track loop where a full driver UI is not
     needed;
  4. runs `android-geo-track` for the non-Maestro side during the trip;
  5. tears down both jobs and surfaces per-flow logs/exit codes.
- Do **not** add a new Maestro JS dependency or try to call adb from `runScript` (GraalJS has no
  process API); location injection stays host-side.
- Keep the committed testID contract as the only locator source; no flow selector changes
  unless a new screen state needs one (update `design/specs/e2e-contract.md` first).

### D5. Documentation and verification

- Update `e2e/maestro/README.md` with: two-AVD setup, env vars, `android-geo.ps1` examples
  (including the lng-first warning), the 30 s freshness + nudge guidance, and
  `test:android:pair`.
- Add a short note in `AGENTS.md` fact 1 pointing at `scripts/android-geo.ps1` (one line; do not
  change the existing Android gate rules).
- Verification:
  - `npm run verify` (web/static) stays green — no app code change is required;
  - `npm run test:android` stays 2/2 green on `Pixel_6_API_33`;
  - `scripts/android-geo.ps1 -DryRun` produces the expected lng-first argv with no device;
  - a manual two-emulator run reaches `driver_arrived` from the host-injected driver fix and
    shows `rider-trip`/driver trip stage on both devices;
  - on failure, the runner prints the actual `adb devices -l` and the last fix per role.

## Decisions (proposed, adjust on pick-up)

- **D1: adb emulator console (`emu geo fix`), not a mock-location app.** No `appops`, no app
  changes, works on any AVD; physical devices are explicitly out of scope.
- **D2: one GPS per emulator ⇒ two AVDs for two live UIs.** The existing single-emulator +
  HTTP-companion mode remains valid and is the default gate.
- **D3: PowerShell scripts, not Go in `cmd/`.** Location injection is the test harness's job;
  `cmd/ridetool` (deferred) is API-side and may later shell out to the same primitive if it
  wants a `geo` command. No new Go package is introduced here.
- **D4: host-side stage sync via the ride API**, not via shared files or a new test-only
  endpoint; the server's real `driver_arrived` geofence remains the only way arrival happens.
- **D5: foreground-only limitation is accepted** (driver background tracking is a separate open
  plan, `02_[expo]_background_tracking.md`); the track script assumes the app is foregrounded
  while it injects.

## Acceptance criteria

- `scripts/android-geo.ps1` can set, nudge, interpolate and hold a fix on a named emulator with
  `-DryRun` covered and `adb` discovery working on native Windows.
- Two-emulator runner works end-to-end without manual `adb` commands; single-emulator
  `npm run test:android` is unchanged.
- Location injection is documented in `e2e/maestro/README.md`; no app/server production code
  changes; `make test`, `npm run lint`, `npm run verify` stay green.
- `rider_app_plans/STATUS.md` updated on landing via the plan-management skill after
  `antagonistic-reviewer` confirms the evidence.

## Non-goals

- iOS simulators, physical Android devices, mock-location apps.
- Changing app location logic, throttling, or background tracking.
- Fully autonomous multi-device Maestro synchronization (current Maestro has no cross-device
  messaging); the host-side orchestrator is the synchronization point.
