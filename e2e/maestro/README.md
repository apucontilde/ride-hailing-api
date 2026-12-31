# Maestro emulator flows

Two Android flows mirror the Expo-web specs using the **same committed testIDs** from
`design/specs/e2e-contract.md`: `rider-core.yaml` and `driver-core.yaml`. They use real
`cmd/e2eserver` state and WebSocket events; `api.js` only seeds accounts and drives the
counterpart role (no registration screen exists in the contract).

No EAS. Both apps are installed from this Windows host with local Expo builds.

## Prerequisites

- Android emulator(s) running, with Maestro CLI (`maestro` 2.13.0) on PATH.
- Go available; the API is built and started by the commands below.
- Ports `8099` free on the host (or pass a different `-ApiBase` / use an existing server).
- `adb` from the Android SDK. `scripts/android-geo.ps1` locates it in this order:
  `-Adb <path>` -> `ADB` env var -> `PATH` -> `%LOCALAPPDATA%\Android\Sdk\platform-tools\adb.exe`.
- Android gates run on the **native Windows host** only (AGENTS.md fact 1). From WSL use
  `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/...` or
  `cmd.exe /c "pushd \\wsl.localhost\Ubuntu-22.04\home\ricardo\repos\ride-hailing-api && <cmd>"`.
  There is no bash-only adb wrapper.

## 1. Start the API (host)

```powershell
cd C:\Users\Ricardo\repos\ride-hailing-api
go run ./cmd/e2eserver -addr :8099
```

## 2. Install both apps on the emulator

Run each block in its own PowerShell terminal from the repo root. `10.0.2.2` is the
Android emulator's alias for the Windows host; the default `127.0.0.1` would point at
the emulator itself.

```powershell
cd C:\Users\Ricardo\repos\ride-hailing-api\apps\rider
$env:EXPO_PUBLIC_API_BASE_URL = "http://10.0.2.2:8099"
npx expo run:android
```

```powershell
cd C:\Users\Ricardo\repos\ride-hailing-api\apps\driver
$env:EXPO_PUBLIC_API_BASE_URL = "http://10.0.2.2:8099"
npx expo run:android
```

If you prefer `adb reverse tcp:8099 tcp:8099`, use `http://127.0.0.1:8099` instead.

For two emulators, build the local release APKs once per app
(`npx expo run:android --variant release` after
`npx expo prebuild --platform android`, per AGENTS.md fact 1; delete the stale
`android/app/build/generated/assets/createBundleReleaseJsAndAssets/index.android.bundle`
before rebuilding) and install explicitly by serial. The APKs inline
`EXPO_PUBLIC_API_BASE_URL=http://10.0.2.2:8099`:

```powershell
adb -s emulator-5554 install -r apps\rider\android\app\build\outputs\apk\release\app-release.apk
adb -s emulator-5556 install -r apps\driver\android\app\build\outputs\apk\release\app-release.apk
# or put both APKs on both emulators if you want to swap roles
adb -s emulator-5556 install -r apps\rider\android\app\build\outputs\apk\release\app-release.apk
adb -s emulator-5554 install -r apps\driver\android\app\build\outputs\apk\release\app-release.apk
```

## 3. Run the flows (single-emulator gate, unchanged)

From the repo root:

```powershell
npm run test:android
```

or from `e2e/`:

```powershell
cd C:\Users\Ricardo\repos\ride-hailing-api\e2e
npm run test:android
```

Both commands run:

```powershell
maestro test maestro/rider-core.yaml maestro/driver-core.yaml
```

This stays the existing 2/2 single-emulator gate. Each flow launches with
`location: allow`, calls `setLocation`, checks visible MapLibre / OpenStreetMap attribution,
and asserts the same honesty rule as the web specs: `300` is never shown as a countdown.
Do not change this gate's command to run two devices.

## 4. Android location injection: `scripts/android-geo.ps1`

The emulator console takes **longitude first**:

```text
adb -s <serial> emu geo fix <longitude> <latitude>
```

Never swap the inputs: `lat 40.7128, lng -74.006` is
`adb -s emulator-5554 emu geo fix -74.006 40.7128`. `scripts/android-geo.ps1` is the
single wrapper that builds this argv; use it instead of raw `adb emu geo fix` so the
order and adb path are always right. It is emulator-only (no mock-location app, no
`appops` grant) and fixes are device-wide. Physical devices and iOS are out of scope.

### Targeting a device

- `-Serial <serial>` selects one emulator explicitly.
- `-Role rider|driver` resolves `ANDROID_SERIAL_RIDER` / `ANDROID_SERIAL_DRIVER` first,
  then ready devices from `adb devices -l` (preferring `emulator-5554` / `emulator-5556`),
  then defaults `emulator-5554` (rider) / `emulator-5556` (driver). Default role: rider.
- `-Discover` prints `adb devices -l`, the `adb -s <serial> emu avd name` result per
  emulator, and the role -> serial mapping. `scripts/android-devices.ps1` exposes the
  same resolver directly (`-RequireDistinct`, `-RequirePresent`, `-DryRun`).
- Pre-flight fails loudly if the serial is missing, not in state `device`, or (for
  `emulator-*`) `emu avd name` fails. It never silently no-ops.

### Commands

```powershell
# Pin an exact position once
pwsh -File scripts/android-geo.ps1 set -Role rider -Lat 40.7128 -Lng -74.006

# Move 5-8 m from the point to force a fresh emission (stationary fixes are throttled)
pwsh -File scripts/android-geo.ps1 nudge -Role rider -Lat 40.7128 -Lng -74.006 -NudgeMeters 8

# Interpolated approach (great-circle lerp): 5 s over 20 steps by default
pwsh -File scripts/android-geo.ps1 move -Role driver -MoveFrom "40.7168,-74.006" -Lat 40.7128 -Lng -74.006 -DurationMs 5000 -Steps 20
pwsh -File scripts/android-geo.ps1 move -Role driver -MoveFrom "40.7168,-74.006" -MoveTo "40.7128,-74.006" -SpeedMps 4

# Keep refreshing every 10 s for 30 s (alternates +/- NudgeMeters around the point)
pwsh -File scripts/android-geo.ps1 hold -Role driver -Lat 40.7128 -Lng -74.006 -DurationSec 30
# set/nudge/move also accept -DurationSec to hold after the initial fix/walk

# Discover AVD <-> serial and the role mapping
pwsh -File scripts/android-geo.ps1 -Discover
pwsh -File scripts/android-devices.ps1 -Discover -RequireDistinct -RequirePresent

# Validate arguments and print lng-first argv without adb/device
pwsh -File scripts/android-geo.ps1 set -Role rider -Lat 40.7128 -Lng -74.006 -DryRun
```

- `-NudgeMeters` defaults to 5 m; `-Bearing` defaults to 0 (north).
- `-IntervalSec` defaults to 10 s and must be `<= 10`. The strict geo repo drops driver
  positions older than 30 s (`driver_app_plans/STATUS.md` bug #18), and apps throttle
  stationary fixes; use `nudge`/`hold` or `-DurationSec` so a fresh emission lands inside
  that window.
- `-SpeedMps` overrides `-DurationMs` for `move`; steps are auto-increased so no fix gap
  exceeds `-IntervalSec`.
- Coordinates are validated (finite, lat -90..90, lng -180..180); invalid input exits
  non-zero instead of clamping.
- From WSL:

  ```bash
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/android-geo.ps1 -Discover
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/android-geo.ps1 set -Role rider -Lat 40.7128 -Lng -74.006
  ```

### 30 s freshness and nudge guidance

The driver app publishes only while foregrounded and the server drops driver positions
older than 30 s. A stationary `adb emu geo fix` with identical coordinates does not force a
new app emission. For manual/long-running tests:

1. use `nudge` to move a few metres and trigger an emission;
2. use `hold -DurationSec <s>` (or pass `-DurationSec` to `set`/`nudge`/`move`) to refresh
   every 10 s;
3. keep the driver app foregrounded on the emulator during the approach/arrival window.

## 5. Two-emulator configuration

One GPS provider exists per emulator, so two live app UIs need two AVDs.

1. Create a second AVD alongside `Pixel_6_API_33`, same API level and system image, e.g.
   `Pixel_6_API_33_Driver`:

   ```powershell
   avdmanager create avd -n Pixel_6_API_33_Driver -k "system-images;android-33;google_apis;x86_64" -d pixel_6
   ```

2. Boot both AVDs on distinct console ports (the port determines the adb serial:
   port 5554 -> `emulator-5554`, port 5556 -> `emulator-5556`):

   ```powershell
   emulator -avd Pixel_6_API_33 -port 5554
   emulator -avd Pixel_6_API_33_Driver -port 5556
   ```

3. Confirm the mapping:

   ```powershell
   pwsh -File scripts/android-devices.ps1 -Discover -RequireDistinct -RequirePresent
   ```

4. Install the rider APK on the rider serial and the driver APK on the driver serial (or
   both APKs on both), as shown in section 2.

Environment contract (highest priority first):

| Setting | Purpose |
| --- | --- |
| `-RiderSerial` / `-DriverSerial` | explicit runner/device overrides |
| `ANDROID_SERIAL_RIDER` / `ANDROID_SERIAL_DRIVER` | host environment overrides for role -> serial |
| `adb devices` ready emulators | fallback (prefers `emulator-5554` / `emulator-5556`) |
| defaults | `emulator-5554` (rider), `emulator-5556` (driver) |
| `ADB` | optional adb executable/dir override |
| `API_BASE` (track script) | API origin fallback when `-ApiBase` is omitted |

## 6. Host-side track loop: `scripts/android-geo-track.ps1`

Maestro's `setLocation` remains for the device Maestro drives. The counterpart emulator is
moved by this host-side loop (GraalJS `runScript` has no process API; location injection is
never called from inside a flow). It is host test tooling only and is not imported by the
app or server.

```powershell
pwsh -File scripts/android-geo-track.ps1 `
  -Role driver -Email <driver-email> -Password <driver-password> `
  -ApiBase http://127.0.0.1:8099 -SpeedMps 6 -ThenComplete
```

- Credentials: `-Email`/`-Password` or `ANDROID_GEO_TRACK_EMAIL` /
  `ANDROID_GEO_TRACK_PASSWORD` (fallback `E2E_DRIVER_EMAIL`/`E2E_DRIVER_PASSWORD`,
  `E2E_RIDER_EMAIL`/`E2E_RIDER_PASSWORD`, `E2E_PASSWORD`). Credentials/tokens are never
  logged or written to the state file.
- Sync signal is the real API (same login/HTTP shapes as `e2e/maestro/api.js`):
  `POST /api/v1/auth/login`, poll `GET /api/v1/driver/rides/current`, then while the ride is
  `accepted` interpolate the driver emulator from its last fix to the ride pickup with
  `adb -s <serial> emu geo fix <lng> <lat>` (longitude first).
- The server's proximity geofence flips the ride to `driver_arrived` when the foreground
  driver app emits the injected fix. The script then stops, or holds at pickup with
  `-DurationSec <s>`. `-ThenComplete` (driver role) writes `in_progress` then `completed`
  through `PUT /api/v1/driver/rides/:id/status`, the same writes `api.js` uses.
- Timing: `-SpeedMps` or `-DurationMs` controls the approach; `-Steps` defaults to 20 and
  refreshes are capped at `-IntervalSec` (default 10 s, must be `<= 10`) so the strict 30 s
  freshness window never drops the driver. `-StartLat`/`-StartLng` set the last fix
  explicitly; otherwise the script reuses its state file, then the driver's last server
  location, then a point 120 m north of the pickup.
- The token-free `-StateFile` (default `%TEMP%\ride-hailing-android-geo-<role>.json`) holds
  `role`, `serial`, `status`, `rideId`, `lastLat`, `lastLng`, `updatedAt`, `error` for the
  runner's failure report.
- Foreground loop limitation: keep the counterpart app foregrounded while the loop injects
  (driver background tracking on Android is landed in `driver_app_plans/STATUS.md` `[expo]`).
  `rider` role holds the rider emulator at the ride pickup while active; `-ThenComplete` is
  driver-only.
- `-DryRun` validates and prints the planned API/adb steps without credentials, adb or API.

## 7. Two-emulator runner: `npm run test:android:pair`

From the repo root:

```powershell
npm run test:android:pair
```

or directly (equivalent to the root script):

```powershell
pwsh -File scripts/android-two-emulator.ps1
```

What it does:

1. Resolves distinct rider/driver serials (runner args -> env -> `adb devices` -> defaults)
   and fails early with the actual `adb devices -l` unless two ready `emulator-*` devices
   are present.
2. Reuses a listening API at `-ApiBase` (`http://127.0.0.1:8099`) or starts
   `go run ./cmd/e2eserver -addr :8099` and waits for `/health`; it stops the API on exit
   only if it started it (`-NoStartApi` forbids starting one).
3. Launches `maestro --device <riderSerial> test maestro/rider-core.yaml` on the rider
   emulator and, by default, `maestro --device <driverSerial> test maestro/driver-core.yaml`
   on the driver emulator concurrently (Maestro 2.13.0 requires the global `--device` flag
   before `test`). The two existing flows are self-contained: each seeds its own accounts
   and drives its own ride, so this exercises both live app UIs at once.
   `-DriverSide track` replaces the driver flow with `scripts/android-geo-track.ps1` on the
   driver emulator (or rider emulator with `-TrackRole rider`) for flows that use
   host-known accounts; `-DriverSide none` runs only the rider flow.
4. Captures per-job stdout/stderr logs in `-LogDir` (default a fresh
   `%TEMP%\ride-hailing-android-pair-<timestamp>`), writes token-free track state under
   `-StateDir` (default `<LogDir>\state`), tears down remaining jobs (and a runner-started
   API) on completion/timeout, and prints each job's serial, exit code and log paths.
5. On any failure prints the actual `adb devices -l`, the last host-injected fix per role
   from the state files, and log tails. A flow that uses Maestro `setLocation` has no host
   state file and is reported as such.

Useful options:

```powershell
pwsh -File scripts/android-two-emulator.ps1 -DryRun        # serials + planned commands only
pwsh -File scripts/android-two-emulator.ps1 -DriverSide none -RiderFlow maestro/rider-core.yaml
pwsh -File scripts/android-two-emulator.ps1 -DriverSide track -RiderFlow maestro/my-flow.yaml -TrackEmail <email> -TrackPassword <password>
pwsh -File scripts/android-two-emulator.ps1 -RiderSerial emulator-5554 -DriverSerial emulator-5556 -LogDir .tmp\pair-logs
```

`-DryRun` never starts the API, adb, Maestro or a track loop and masks passwords.
`-TimeoutSec` (default 600) bounds the jobs; a failing job tears the other down.

## 8. Host checklist (manual paired ride on two emulators)

Use this checklist on the native Windows host to verify a real paired ride; it is the
on-device residual check for the scripts above:

1. Start the API (`go run ./cmd/e2eserver -addr :8099`), boot `Pixel_6_API_33` on
   `emulator-5554` and `Pixel_6_API_33_Driver` on `emulator-5556`, and install the rider
   APK on 5554 and driver APK on 5556 (section 2).
2. Verify discovery:
   `pwsh -File scripts/android-devices.ps1 -Discover -RequireDistinct -RequirePresent`.
3. Create one rider and one promoted driver account on the running `e2eserver` (for
   example with the API register/promote calls from `api.js`); keep the email/password
   for the track loop.
4. Foreground the driver app on `emulator-5556`: log in, allow location, tap
   `driver-online-toggle` (map/testIDs from the contract). Foreground the rider app on
   `emulator-5554`: log in, search `E2E`, select `rider-place-result-11111111-1111-4111-8111-111111111111`,
   pick `rider-tier-sedan`, open `rider-request`, review the confirmation sheet and submit
   `rider-request-confirm-submit`.
5. After the driver accepts the offer (`driver-trip` visible), run the host track loop
   from the repo root, keeping both apps foregrounded:

   ```powershell
   pwsh -File scripts/android-geo-track.ps1 -Role driver -Serial emulator-5556 `
     -Email <driver-email> -Password <driver-password> `
     -SpeedMps 6 -DurationSec 20
   ```

   The loop injects `adb -s emulator-5556 emu geo fix <lng> <lat>` fixes toward the ride
   pickup; the foreground driver app emits them, the server geofence flips the ride to
   `driver_arrived`, and both devices show the trip/arrived stage. Without `-ThenComplete`
   tap `driver-trip-start` / `driver-trip-complete` on the driver device; with
   `-ThenComplete` the loop writes `in_progress` then `completed` for driverless-rider
   flows and both devices reach the receipt.
6. Single-emulator regression: run `npm run test:android` on `Pixel_6_API_33` and confirm
   2/2 flows stay green. Two-emulator smoke: run `npm run test:android:pair` and confirm
   both jobs exit 0 (or use the failure report: `adb devices -l`, last fix per role, logs).

## 9. Script checks (no emulator required)

```powershell
pwsh -NoProfile -File scripts/android-geo-tests.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/android-geo-tests.ps1
pwsh -File scripts/android-geo.ps1 set -Role rider -Lat 40.7128 -Lng -74.006 -DryRun
pwsh -File scripts/android-devices.ps1 -DryRun
maestro check-syntax e2e/maestro/rider-core.yaml e2e/maestro/driver-core.yaml
```

`scripts/android-geo-tests.ps1` covers coordinate math, validation, lng-first argv,
serial resolution, dry-run CLI output, password redaction and error handling without an
emulator, adb device or API server. Flow selectors remain the committed testIDs in
`design/specs/e2e-contract.md`; no selector changes are required by this tooling.
