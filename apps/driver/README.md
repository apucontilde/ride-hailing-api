# Driver app — manual developer guide

Expo 54 + TypeScript + React 19 / React Native 0.81 driver app for the ride-hailing POC.
Its definition of done is the **thin loop**: sign in → go online (publish location) →
offer with countdown → explicit Accept/Pass → trip stages → receipt/fare breakdown →
earnings and rate rider. Full parity with the retired Flutter app is out of scope; git
history is the archive.

Shared runtime and UI live in `packages/` (`@poc/core`, `@poc/ui`, `@poc/tokens`,
`@poc/mapkit`, `@ride-hailing/api-client`). App-specific composition belongs in
`apps/driver/src/`; never add an app-local shim for a package symbol.

## Prerequisites

- Node ≥ 20 and npm at the repo root. Install once: `npm ci` (single root lockfile).
- Go for the local API: `go run ./cmd/e2eserver -addr :8099` boots the real router,
  dispatch and WebSocket hub on in-memory repos — no Postgres, no Redis.
- Playwright uses the installed **Edge** channel. Android verification requires native
  Windows, the `Pixel_6_API_33` emulator (`emulator-5554`) and Maestro 2.13.0 on PATH;
  WSL can run web/static gates only.

## Run on web

Three terminals, from the repo root (PowerShell; in bash drop `$env:` and prefix with
`EXPO_PUBLIC_API_BASE_URL=...`):

```powershell
# 1. API — skip if 8099 is already listening
go run ./cmd/e2eserver -addr :8099

# 2. Rider companion (the driver needs a real ride to accept)
npm --prefix apps/rider run web -- --port 8092

# 3. Driver
npm --prefix apps/driver run web -- --port 8091
```

Open **http://127.0.0.1:8091** for the driver, **http://127.0.0.1:8092** for the rider.
Separate origins are intentional: each role owns its own session storage. The API origin
defaults to `http://127.0.0.1:8099`; `EXPO_PUBLIC_API_BASE_URL` is read when Expo starts,
so restart the app after changing it. To point at the DB-backed API (`make run`, port
8080) set `$env:EXPO_PUBLIC_API_BASE_URL = 'http://127.0.0.1:8080'` before starting Expo.

No sign-out button exists: web sessions are stored at `poc.session.v1` in localStorage per
origin (native uses SecureStore). Clear site data to switch accounts.

## Make accounts by hand

There is no registration screen. The rider and driver are ordinary accounts; the driver
must then be promoted (`curl.exe` on PowerShell, `curl` in bash):

```powershell
curl.exe -sS -X POST http://127.0.0.1:8099/api/v1/auth/register -H "Content-Type: application/json" -d '{"email":"manual.rider@example.com","phone":"+15550000001","password":"SecurePass1"}'
curl.exe -sS -X POST http://127.0.0.1:8099/api/v1/auth/register -H "Content-Type: application/json" -d '{"email":"manual.driver@example.com","phone":"+15550000002","password":"SecurePass1"}'

# Login returns access_token; copy it into the next call.
curl.exe -sS -X POST http://127.0.0.1:8099/api/v1/auth/login -H "Content-Type: application/json" -d '{"email":"manual.driver@example.com","password":"SecurePass1"}'
curl.exe -sS -X POST http://127.0.0.1:8099/api/v1/driver/register -H "Authorization: Bearer <PASTE_ACCESS_TOKEN>" -H "Content-Type: application/json" -d '{}'
```

Log in again in the UI after promotion: the JWT issued before the role change is stale and
`GET /driver/me` would answer 403.

To create a ride for the driver without driving the rider UI, log in as the rider, copy its
`access_token`, then (with the rider's fix at the pickup):

```powershell
curl.exe -sS -X PUT http://127.0.0.1:8099/api/v1/geo/rider/location -H "Authorization: Bearer <RIDER_TOKEN>" -H "Content-Type: application/json" -d '{"lat":40.7128,"lng":-74.006}'
curl.exe -sS -X POST http://127.0.0.1:8099/api/v1/rides -H "Authorization: Bearer <RIDER_TOKEN>" -H "Content-Type: application/json" -d '{"pickup_lat":40.7128,"pickup_lng":-74.006,"dropoff_lat":40.758,"dropoff_lng":-73.9855,"pickup_address":"E2E Pickup","dropoff_address":"E2E Destination Plaza","vehicle_type":"sedan"}'
```

## Walk the loop manually

1. Grant location permission to **both** origins. The e2eserver's geo repo is strict: pin
   the driver at `40.713, -74.006` and the rider at `40.7128, -74.006` (Chrome DevTools →
   *Sensors*). Denying permission means no fixes and therefore no offers.
2. Sign in as the driver, then tap **Go online**. A stationary fix is not re-emitted, so
   nudge the pinned location a few metres (`40.71281, -74.00601`) to publish a fresh
   position. The status chip shows the WebSocket state; dispatch only offers to drivers
   registered in the hub **and** carrying a recent position.
3. Have the rider confirm a ride. The offer sheet appears with an API-derived countdown;
   tap **Accept** or **Pass** explicitly. Expiry is the only automatic dismissal. Accept is
   WS-first with an HTTP fallback.
4. Enroute: keep publishing location fixes. When `GET /api/v1/version` reports
   `features.arrival_geofence.enabled: true`, move the fix onto the pickup to let the
   **server geofence** emit `driver_arrived`; a `near_pickup` frame is advisory only and
   there is no arrived button. When the global capability is off/missing, near-pickup copy
   is hidden and the explicit **Mark arrived** action (`driver-trip-mark-arrived`) calls
   `PUT /api/v1/driver/rides/:id/status {driver_arrived}`; **Start trip** then continues.
5. Tap **Start trip**, then **Complete**. The receipt shows the final fare breakdown and
   the earnings ledger. Rate the rider from the receipt screen.

## Build

```bash
npm run build:apps          # both web exports -> apps/*/dist
```

For one app only, from `apps/driver/`: `npx expo export --platform web --output-dir dist`.
`dist/` is static; serve with `npx http-server dist -p 8091 -c-1`. Playwright serves the
export, so rebuild after source changes.

## Test

From the repo root:

```bash
npm run lint                 # ESLint + workspace-boundary + raw-color rules
npm run test:unit            # Vitest: stage transitions, offer countdown, honesty
npm run design:parity
npm run verify               # full gate incl. 5 Playwright tests (both roles)
npm run build:apps && npm test  # web E2E alone; Playwright starts API + static servers
go test -count=1 ./...
```

Playwright starts its own e2eserver on 8099 and reuses an existing one outside CI. Stop
manual Expo dev servers on 8091/8092 first: outside CI Playwright also reuses anything on
those ports, and the gate is meant to exercise the static exports.
Selectors are the literal `testID`s locked in `design/specs/e2e-contract.md` (React Native
Web renders them as `[data-testid]`); update that contract first before renaming any.
`npm run storybook` (port 6006) and `npm run visual:baselines` guard the shared UI in both
rider and driver token modes — 44 baselines are part of the gate.

Android release + Maestro (native Windows only, from `apps/driver/`):

```powershell
$env:EXPO_PUBLIC_API_BASE_URL = 'http://10.0.2.2:8099'
npx expo prebuild --platform android   # applies ../../plugins/withCleartextTraffic.js
Remove-Item android/app/build/generated/assets/createBundleReleaseJsAndAssets/index.android.bundle -ErrorAction SilentlyContinue
npx expo run:android --variant release
```

Then, from the repo root with the emulator and host e2eserver running: `npm run test:android`
(both Maestro flows, `clearState: true`). Do not hand-edit `android/`; the committed
plugin is the source of the cleartext config. No EAS, no store signing, no iOS verification.

## Rules that will trip you up

- **Arrival is server-owned.** Only an authoritative server status (`ride.updated
  {driver_arrived}` or the explicit flag-disabled manual status response) advances the stage;
  `near_pickup` never mutates it and GPS never synthesizes arrival. The manual
  `driver-trip-mark-arrived` action exists only when the global
  `features.arrival_geofence.enabled` capability is off and is never an optimistic jump.
  See `apps/driver/src/core/stage.ts` and `design/specs/flows.md`.
- **Offer sheet is explicit-dismissal only** (Accept / Pass / expiry). Never dismiss on
  scrim, drag or back. The countdown comes from the API deadline; `eta_seconds === 300`
  renders `ETA unavailable`, never `300` or `05:00`.
- **Background location on Android is landed** (bug #18 closed): coupled background-location +
  foreground-service task, first-run notice with settings deep-link, offline stop and resume
  re-publish — see `driver_app_plans/STATUS.md` `[expo]`. If background permission is denied the
  app stays foreground-only and publishing stops when backgrounded. An online driver with no
  fresh fix is invisible to dispatch by design.
- **Route honesty:** error ⇒ Retry with **no line**; `is_estimate` ⇒ API geometry dashed
  behind a banner; ride/estimate money comes from API major units and currency, receipts
  from integer minor units in `receipt.breakdown` (currency + `minor_unit_exponent`), and
  earnings from integer cents in `GET /driver/me/earnings` (never a client-side sum).
- **Map has two adapters:** `src/features/trip/MapView.web.tsx` (MapLibre GL JS) and
  `MapView.native.tsx` (MapLibre React Native); mirror shared changes in both.
- **No raw design values** in screens — use `@poc/tokens` / `@poc/mapkit` / `@poc/ui`
  barrels. ESLint rejects hex/`rgb`/`hsl`/named/numeric/template color literals.
- **HTTP boundary:** all calls go through the generated client in `packages/api-client`.
  Never hand-edit `src/generated`; run `npm run api:generate` / `npm run api:check` after
  an OpenAPI change. Go API contract changes need a separate `api_plans` plan.
- **History pagination:** `GET /driver/rides/history` is cursor-only (`limit`/`cursor` with
  `has_more`/`next_cursor`; legacy `page`/`per_page` answer 422). The Past trips sheet uses an
  explicit **Load more** action, appends deduped pages, and never constructs or parses cursors.
- **Plan workflow:** behavior changes land via `driver_app_plans/STATUS.md` and
  `skills/plan-management/SKILL.md`. Look C · Neutral Utility is locked; do not recreate
  `design/options/` or Flutter files.
