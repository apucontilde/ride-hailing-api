# e2e — Expo thin-loop suites

This directory owns the end-to-end harness for the **Expo POC** rider and driver apps.
It replaces the old Flutter-web semantics harness: there is no canvas, no
`flt-semantics`, no UI-story JSON and no screenshot-story checker here.

Both suites drive the same product loop:

- **Web (Playwright, Edge):** login → quote/request → matching → active trip →
  receipt/earnings/rate.
- **Android (Maestro emulator):** the same stages through the same committed
  `testID`s.

The source of truth for every selector is
[`design/specs/e2e-contract.md`](../design/specs/e2e-contract.md). `helpers.ts` turns those
IDs into `[data-testid="…"]` locators; the Maestro flows use the same literal IDs via
`id:`. Do not locate screens by visual text unless the contract explicitly names a
visible label (map attribution, `ETA unavailable`, the estimate caption and Retry).

## Layout

| Path | What it is |
| --- | --- |
| `playwright.config.ts` | Serves `apps/driver/dist` on `:8091`, `apps/rider/dist` on `:8092`, and boots `go run ./cmd/e2eserver -addr :8099` |
| `helpers.ts` | Contract-based selectors, account setup, geolocation pinning/re-exports, honesty and money assertions |
| `web-geo.ts` | Shared browser-geolocation helpers: `pinLocation`, `nudgePosition`, `moveLocation`, `holdLocation`, `openRolePair`, per-page CDP override |
| `web-geo.mjs` | Manual CDP CLI for injecting location into a running Edge/Chrome (`list`/`set`/`nudge`/`move`/`hold`, `--dry-run`) |
| `specs/rider-core.spec.ts` | Rider loop + estimate/error honesty states |
| `specs/driver-core.spec.ts` | Driver loop + unknown-ETA honesty state |
| `specs/web-two-apps.spec.ts` | Both live web UIs in one real ride with injected approach geolocation |
| `maestro/` | Android flows, shared API setup script and [run instructions](maestro/README.md) |

Rider and driver are intentionally served from **different origins**. Sharing an origin
would let one role's session token overwrite the other's and turn a cross-role bug into
a false pass.

## Web prerequisites

- Microsoft Edge installed (`channel: 'msedge'`); no bundled Chromium is used.
- Go toolchain: the config builds and starts `cmd/e2eserver` itself. Nothing needs to be
  running first, and no database is required (the API uses strict in-memory repos).
- Expo web exports at `apps/rider/dist` and `apps/driver/dist`, produced by the root
  build script **before** Playwright runs. This config only serves them; it never builds.
- Dependencies from `e2e/package-lock.json` already installed. Do not add a package for
  a selector or a flow; report the need instead.

## Web commands

From the repo root:

```bash
npm run build:apps    # npx expo export --platform web for both apps
npm test              # -> npm --prefix e2e test
```

From `e2e/`:

```bash
npx playwright test --list                       # enumerate specs; starts no servers
npx playwright test specs/rider-core.spec.ts     # one spec
npx playwright test --headed                     # watch Edge
npm test
```

Trace, screenshot and video are retained **on failure only**, in `e2e/test-results/`.
`workers: 1` is deliberate: `cmd/e2eserver` holds in-memory state.

The suite is TypeScript-clean; there is no separate npm script for it (run this from
the repo root, since the path is relative to the root):

```bash
npx tsc --noEmit -p e2e/tsconfig.json
```

## Web location injection

On web there is no device GPS: both apps read `navigator.geolocation`, which the browser
mocks per page/context. The harness only moves that mocked fix; it never fabricates
app or server state.

### Shared Playwright helpers (`web-geo.ts`, re-exported from `helpers.ts`)

- `pinLocation(context, position, { origin?, accuracy? })` — grants geolocation for the
  origin and pins `{ latitude, longitude }` via Playwright `setGeolocation`.
- `nudgePosition(context, meters, { from?, bearingDeg?, origin?, accuracy? })` — moves
  from the last pinned position (or explicit `from`) by a great-circle offset.
- `moveLocation(context, from, to, { durationMs?, steps?, signal?, origin?, accuracy? })`
  — great-circle interpolation that calls `setGeolocation` at every step (driver
  approach, rider pickup pin, etc.).
- `holdLocation(context, position, { intervalMs?, durationMs?, signal?, jitterMeters? })`
  — periodic nudged refresh so a long test never leaves a stale driver position (the
  server freshness window is 30 s).
- `openRolePair(browser, { rider, driver, viewport?, locale? })` — two **independent**
  Playwright contexts (rider on `:8092`, driver on `:8091`), each with its own
  geolocation, permission grant and viewport. Independent contexts keep session tokens
  isolated and let each role move separately.
- `pinPageLocation(page, position, options)` — optional per-page CDP override via
  `page.context().newCDPSession(page)` → `Emulation.setGeolocationOverride`, for two
  tabs sharing one browser context that need different positions. Chromium/Edge only.

All positions are validated (finite, latitude -90..90, longitude -180..180). Bad input
throws instead of silently clamping to a different place. `specs/web-two-apps.spec.ts`
uses `openRolePair`, `holdLocation`, `moveLocation` and `nudgePosition` to drive a real
ride through both UIs (rider quote/request → driver offer/accept → approach → server
geofence arrival → start → complete → both receipts).

### Secure-context rule

`navigator.geolocation` requires a secure context. `http://localhost:8091` and
`http://127.0.0.1:8092` qualify; a plain-HTTP LAN-IP origin does not. For a LAN-IP
origin, serve HTTPS or start Edge/Chrome with
`--unsafely-treat-insecure-origin-as-secure=http://<lan-ip>:8092` (and `:8091`). This is
out of scope for the test harness and is only a manual workaround.

### Manual CLI: `e2e/web-geo.mjs`

Reuses the repo's Playwright dependency (no extra package). It attaches through
`chromium.connectOverCDP` to an Edge/Chrome started with remote debugging:

```powershell
# Start Edge once for the whole manual session (use separate profiles for two roles)
& "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" `
  --remote-debugging-port=9222 --user-data-dir="$env:TEMP\edge-geo-profile" `
  http://localhost:8092
```

From the repo root:

```powershell
node e2e/web-geo.mjs list
node e2e/web-geo.mjs set --lat 40.7128 --lng -74.006 --match localhost:8092 --keep-alive
node e2e/web-geo.mjs nudge --meters 80 --bearing 180 --match localhost:8091 --keep-alive
node e2e/web-geo.mjs move --from 40.7168,-74.006 --to 40.7128,-74.006 --duration 5s --match localhost:8091
node e2e/web-geo.mjs hold --from 40.7128,-74.006 --interval 3s --duration 30s --match localhost:8091
node e2e/web-geo.mjs list --dry-run
```

- `--match <url-substring>` selects one page (`localhost:8092` rider, `localhost:8091`
  driver). If multiple pages are open without a match, or a match is ambiguous, it lists
  the pages and exits non-zero. `list` shows every open page.
- `set`/`nudge`/`move`/`hold` grant geolocation for the matched page's origin and report
  the current override read back from `navigator.geolocation`. `--accuracy <m>` is
  accepted (default 10 m).
- `move` accepts `--duration <ms>` (or `5s`) and `--steps <n>`; `hold` accepts
  `--interval`, `--duration`, `--jitter`.
- `--dry-run` validates arguments and prints the CDP actions without launching or
  attaching to a browser, e.g. `node e2e/web-geo.mjs list --dry-run`.
- CDP geolocation overrides are scoped to the attached CDP session: when the CLI
  disconnects, the override is released. Pass `--keep-alive` to keep the session attached
  after the command until `Ctrl+C`, or use `hold` for the duration of the manual test.
- `--launch` (with optional `--profile <dir>`, `--url <url>`, `--channel
  msedge|chrome|chromium`) starts its own Playwright persistent browser instead of
  attaching to a running one; that browser closes when the CLI exits.
- Run `node e2e/web-geo.mjs --help` for all flags and examples.

### Zero-script fallback: DevTools Sensors

If you do not want to use the CLI, Edge/Chrome can spoof one tab's location by hand:

1. Open the app on `http://localhost:8092` (rider) or `http://localhost:8091` (driver).
2. Open DevTools (`F12`) → `More tools` → `Sensors` → `Location` → `Other`.
3. Enter latitude/longitude (for example `40.7128` / `-74.006`) and apply it. If the
   app still shows the old fix, change a digit slightly to force a new emission.
4. This is **per window/tab**: use two windows (or two browser profiles) for rider and
   driver. Repeat the Sensors step in the second window.

## Android commands

See [`maestro/README.md`](maestro/README.md) for the exact Windows-host commands
(`npx expo run:android` per app, then `maestro test`). No EAS is involved. The root
wrapper is:

```bash
npm run test:android
```

## Real server vs fixtures

The core loops use real auth, places, rides, dispatch and WebSocket events from
`cmd/e2eserver`. A UI spec never passes by mocking the whole API.

Two honesty states are otherwise unreachable because the server's navigation mock has
no 5xx switch, and the driver offer card consumes a contract-driven WS `ride.offer`
snapshot. For those cases only, `installFixtureScenario()` uses committed shapes from
`packages/test-kit` plus a deterministic offer snapshot:

- `estimate`: API geometry with `is_estimate: true` → explicit banner, no Retry.
- `outage`: API error message + Retry and **no polyline at all**.
- `unknown-eta`: injects the offer snapshot without route ETA fields → the offer ETA rows
  hide (never `ETA unavailable` or `300`); legacy `ride.updated` still carries the 300
  sentinel for route/trip honesty.
- `offer-snapshot`: injects the full locked `ride.offer` snapshot (expiry, areas,
  distances, ETAs, stops, server payout) for card rendering/privacy assertions.
- `offer-missing`: strips all offer snapshot fields → absent rows collapse with no
  unavailable placeholders.

Every other request is passed through to the real server. The reason is documented at
the top of each spec so a future reader does not mistake the fixture for a fake success.

## Adding a selector

1. Add the stable `testID` and its meaning to `design/specs/e2e-contract.md` **first**.
2. Use `tid(page, 'the-id')` in a Playwright spec and `id: the-id` in a Maestro flow.
   Generated families use `tidPrefix(page, 'rider-tier-')` / regex IDs such as
   `rider-place-result-.*`.
3. If the element is a new honesty or money state, add an assertion in `helpers.ts` so
   both roles share the same rule.
4. Do not add a Flutter semantics helper, a UI-story JSON, or an app-local shim. This
   directory must not reference any of them.

## Honesty invariants checked here

- `is_estimate: true` is a **success** state: API geometry under an explicit banner.
- Any error/5xx shows the API message and Retry, and draws **no** geometry.
- `eta_seconds === 300` renders `ETA unavailable` on route/trip honesty surfaces, never a number;
  the driver offer card ignores legacy `eta_seconds` and hides absent/unknown ETA rows.
- Money comes from the API's currency and units (major units for rides/estimates,
  integer minor units in `receipt.breakdown` for receipts, integer cents for driver
  earnings); no hardcoded `$` and no whole-dollar rounding.
- The OpenFreeMap vector style keeps visible provider/data attribution; browser checks verify the
  MapLibre canvas uses its required layout CSS.
