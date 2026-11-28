# Maestro emulator flows

Two Android flows mirror the Expo-web specs using the **same committed testIDs** from
`design/specs/e2e-contract.md`: `rider-core.yaml` and `driver-core.yaml`. They use real
`cmd/e2eserver` state and WebSocket events; `api.js` only seeds accounts and drives the
counterpart role (no registration screen exists in the contract).

No EAS. Both apps are installed from this Windows host with local Expo builds.

## Prerequisites

- Android emulator running, with Maestro CLI (`maestro`) on PATH.
- Go available; the API is built and started by the command below.
- Ports `8099` free on the host.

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

## 3. Run the flows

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

Each flow launches with `location: allow`, calls `setLocation`, checks visible MapLibre /
OpenStreetMap attribution, and asserts the same honesty rule as the web specs: `300` is
never shown as a countdown.
