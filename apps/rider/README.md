# Rider app — manual developer guide

Expo 54 + TypeScript + React 19 / React Native 0.81 rider app for the ride-hailing POC.
Its definition of done is the **thin loop**: sign in → live quote → request → matching →
active trip with live driver marker → receipt and rating. Full parity with the retired
Flutter app is explicitly out of scope; git history is the archive.

Shared runtime and UI live in `packages/` (`@poc/core`, `@poc/ui`, `@poc/tokens`,
`@poc/mapkit`, `@ride-hailing/api-client`). Keep app-specific composition in
`apps/rider/src/` and never add an app-local shim for a package symbol.

## Prerequisites

- Node ≥ 20 and npm at the repo root. Install once: `npm ci` (single root lockfile).
- Go (any supported version in this repo) for the local API: `go run ./cmd/e2eserver -addr :8099`
  runs the real router/handlers/WebSocket hub on in-memory repos — **no Postgres, no Redis**.
- Playwright web tests use the installed **Edge** channel (`channel: 'msedge'`).
- Android verification is native-Windows-only (`Pixel_6_API_33` emulator, `emulator-5554`,
  Maestro 2.13.0 on PATH). WSL can run all web/static gates but cannot close emulator gates.

## Run on web

Three terminals, from the repo root (PowerShell; in bash drop the `$env:` line and prefix
the command with `EXPO_PUBLIC_API_BASE_URL=...`):

```powershell
# 1. API — skip this if something is already listening on 8099
go run ./cmd/e2eserver -addr :8099

# 2. Rider
npm --prefix apps/rider run web -- --port 8092

# 3. Driver companion (the rider loop needs a real accepting driver)
npm --prefix apps/driver run web -- --port 8091
```

Open **http://127.0.0.1:8092** for the rider and **http://127.0.0.1:8091** for the driver.
The two origins are deliberate: each app owns its own session storage. The API origin defaults
to `http://127.0.0.1:8099`; `EXPO_PUBLIC_API_BASE_URL` is read at process start, so restart
Expo after changing it. To use the real DB-backed API (`make run`, port 8080) instead:

```powershell
$env:EXPO_PUBLIC_API_BASE_URL = 'http://127.0.0.1:8080'
npm --prefix apps/rider run web -- --port 8092
```

There is no sign-out button. Web sessions are stored under `poc.session.v1` in localStorage
per origin; clear site data (or that key) to sign in as someone else. Native uses SecureStore.

## Make accounts by hand

The POC has no registration screen. Create a rider and a driver through the API (`curl.exe`
on PowerShell, `curl` in bash):

```powershell
curl.exe -sS -X POST http://127.0.0.1:8099/api/v1/auth/register -H "Content-Type: application/json" -d '{"email":"manual.rider@example.com","phone":"+15550000001","password":"SecurePass1"}'
curl.exe -sS -X POST http://127.0.0.1:8099/api/v1/auth/register -H "Content-Type: application/json" -d '{"email":"manual.driver@example.com","phone":"+15550000002","password":"SecurePass1"}'
```

Promote the driver (log in first, copy `access_token` from the response, then **log in again**
in the UI — promotion changes the server role but not the already-issued JWT):

```powershell
curl.exe -sS -X POST http://127.0.0.1:8099/api/v1/auth/login -H "Content-Type: application/json" -d '{"email":"manual.driver@example.com","password":"SecurePass1"}'
curl.exe -sS -X POST http://127.0.0.1:8099/api/v1/driver/register -H "Authorization: Bearer <PASTE_ACCESS_TOKEN>" -H "Content-Type: application/json" -d '{}'
```

`cmd/e2eserver` seeds places named `E2E Destination Plaza`, `E2E Transit Center` and
`E2E Museum`, so typing `E2E` in the rider's place search returns results.

## Walk the loop manually

1. Grant location permission to **both** origins. The e2eserver's geo repo is strict (no
   invented nearby drivers), so pin realistic fixes: rider `40.7128, -74.006`, driver
   `40.713, -74.006`. Chrome DevTools → *Sensors* can set geolocation. The app's default
   pickup/dropoff already use the NYC coordinates, so a quote appears without searching.
2. In the driver app, sign in and tap **Go online**. Nudge the fix a few metres
   (e.g. `40.71281, -74.00601`) so a fresh position reaches dispatch; an online driver with
   no fresh fix is invisible to dispatch. Keep the driver socket connected (the WS status
   chip on the online screen shows the connection).
3. In the rider app, sign in, optionally search a place, choose a price tier, then tap
   **Confirm ride**, review the confirmation sheet and tap **Request ride**. The server offers
   the ride only to the connected, positioned driver.
4. In the driver app, **Accept** the offer. When `GET /api/v1/version` reports
   `features.arrival_geofence.enabled: true`, move the driver fix onto the pickup to trigger
   the server geofence (`driver_arrived`). When that global capability is off/missing, the
   driver uses the explicit manual arrival action instead. The rider never has a client-side
   arrival button and only renders authoritative server statuses.
5. Driver starts and completes the trip; the rider sees status and driver-marker updates,
   then the receipt. Rate the driver and tap **Done**.

## Build

```bash
npm run build:apps          # npx expo export --platform web for both apps -> apps/*/dist
```

For one app only, from `apps/rider/`: `npx expo export --platform web --output-dir dist`.
`dist/` is static; serve it with `npx http-server dist -p 8092 -c-1`. Delete/rebuild `dist/`
after source changes — Playwright serves the export, not the dev server.

## Test

From the repo root:

```bash
npm run lint                 # ESLint + workspace-boundary + raw-color rules
npm run test:unit            # Vitest: rider state, route, places, formatting
npm run design:parity        # rider/driver primitive parity
npm run verify               # full gate: api:check, tokens, design, lint, unit,
                             # visual baselines, web build, 5 Playwright tests
npm run build:apps && npm test  # web E2E alone (Playwright starts API + both static servers)
go test -count=1 ./...       # Go API is unchanged but must stay green
```

`npm run verify` starts its own `cmd/e2eserver` on 8099 and reuses an existing one when not
running in CI. Stop manual Expo dev servers on 8091/8092 first: outside CI Playwright also
reuses anything already on those ports, and the gate is meant to exercise the static exports.
The committed Playwright selectors are exactly the `testID`s in
`design/specs/e2e-contract.md` (rendered as `[data-testid]`); a selector rename must update
that contract first. Optional UI exploration: `npm run storybook` (port 6006), and
`npm run visual:baselines` after any shared UI change (44 dual-mode baselines are the gate).

Android release + Maestro (native Windows only, from `apps/rider/`):

```powershell
$env:EXPO_PUBLIC_API_BASE_URL = 'http://10.0.2.2:8099'
npx expo prebuild --platform android   # applies ../../plugins/withCleartextTraffic.js
Remove-Item android/app/build/generated/assets/createBundleReleaseJsAndAssets/index.android.bundle -ErrorAction SilentlyContinue
npx expo run:android --variant release
```

Then, from the repo root with the emulator running and e2eserver up on host port 8099:
`npm run test:android` (both Maestro flows, `clearState: true`). Do not hand-edit `android/`;
the committed plugin is the source of the cleartext config. No EAS, no store signing, no iOS
verification in this POC.

## Rules that will trip you up

- **Route honesty:** error ⇒ no polyline at all (no client straight line) plus the API error
  message and **Retry**; `is_estimate` ⇒ API geometry dashed behind
  `Estimated · not fully road-routed`; `eta_seconds === 300` (or missing) ⇒ `ETA unavailable`.
  See `skills/rider-map/SKILL.md` and `design/specs/flows.md`.
- **Map has two adapters:** `src/features/map/MapView.web.tsx` (MapLibre GL JS) and
  `MapView.native.tsx` (MapLibre React Native). Shared behavior changes must be made in both.
  On Android the driver marker also needs the sibling accessibility anchor because GL
  `<Marker>` children do not appear in the view hierarchy.
- **Money** uses the API's currency: rides/estimates are major units, receipts are
  integer minor units via `receipt.breakdown` (currency + `minor_unit_exponent`), and
  tips are integer `amount_cents`. Never hardcode a symbol or round to whole units.
  `vehicle_type` is a price tier only — dispatch ignores it.
- **No raw design values** in screens: use `@poc/tokens` / `@poc/mapkit` and the `@poc/ui`
  barrels. ESLint rejects hex/`rgb`/`hsl`/named/numeric/template color literals.
- **HTTP boundary:** all requests go through the generated client in `packages/api-client`.
  Never hand-edit `src/generated`; after an OpenAPI change run `npm run api:generate` and
  `npm run api:check`. Contract changes to the Go API need a separate `api_plans` plan.
- **History pagination:** `GET /rides/history` is cursor-only (`limit`/`cursor` with
  `has_more`/`next_cursor`; legacy `page`/`per_page` answer 422). The list uses an explicit
  **Load more** action, appends deduped pages, and never constructs or parses cursors.
- **Plan workflow:** behavior changes are recorded in `rider_app_plans/STATUS.md` through
  `skills/plan-management/SKILL.md`; new work needs a plan (the only open one is the
  driver-owned background-tracking stage). Look C · Neutral Utility is locked; do not
  recreate `design/options/` or Flutter files.
