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
| `helpers.ts` | Contract-based selectors, account setup, geolocation pinning, honesty and money assertions |
| `specs/rider-core.spec.ts` | Rider loop + estimate/error honesty states |
| `specs/driver-core.spec.ts` | Driver loop + unknown-ETA honesty state |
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
no 5xx switch and its offer builder has no `eta_seconds = 300` switch. For those two
cases only, `installFixtureScenario()` uses the committed shapes from
`packages/test-kit`:

- `estimate`: API geometry with `is_estimate: true` → explicit banner, no Retry.
- `outage`: API error message + Retry and **no polyline at all**.
- `unknown-eta`: rewrites `eta_seconds` on the live `/ws` offer → `ETA unavailable`,
  never `300`.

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
- `eta_seconds === 300` renders `ETA unavailable`, never a number or countdown.
- Money comes from the API's currency and units (major units for rides/receipts,
  integer cents for driver earnings); no hardcoded `$` and no whole-dollar rounding.
- The OpenFreeMap vector style keeps visible provider/data attribution; browser checks verify the
  MapLibre canvas uses its required layout CSS.
