# @ride-hailing/test-kit

Deterministic MSW handlers, typed fixtures and Playwright helpers for the Expo
POC. Every response comes from one framework-free resolver
(`src/msw/resolver.ts`), so a Vitest unit test, a Storybook render and a
Playwright flow exercise the **same** status codes and bodies. No live Go API,
Postgres or Redis is needed.

## Usage

```ts
// Node / Vitest
import { createMockServer } from '@ride-hailing/test-kit/msw/server';
const { server, state } = createMockServer({ scenario: 'happy' });
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterAll(() => server.close());

// Browser / Storybook
import { createMockWorker } from '@ride-hailing/test-kit/msw/browser';
const { worker } = createMockWorker({ scenario: 'estimate-route' });

// Playwright — page.route() bridge (MSW cannot intercept browser traffic here)
import { installMockApi } from '@ride-hailing/test-kit/playwright';
const state = await installMockApi(page, { scenario: 'happy' });
```

Handlers are generated from `OPERATIONS` in `@ride-hailing/api-client`, so they
always match the exact registered paths (including `{id}` placeholders). Any
request with no explicit handler returns a loud `500`
`{"error":{"code":"INTERNAL","message":"unmocked request: ..."}}` — never a
silent fallback that could let a UI draw a client-side route.

## Scenarios

| Scenario | What it exercises |
| --- | --- |
| `happy` | road-following route, 3 priced estimates, full pending → driver_arrived loop |
| `estimate-route` | **200** `is_estimate: true` + straight polyline and flagged estimates |
| `unknown-eta` | `eta_seconds: 300` sentinel (must render as unknown, not 5 min) |
| `outage` | 5xx error envelopes on `/navigation/route` and `/estimates/price` |
| `validation` | 422 field errors on ride creation and withdrawal |
| `no-driver` | `no_driver_available` terminal status |
| `offer-expired` | WebSocket offer with no subsequent accept (timer-driven UI) |
| `unauthorized` | 401 envelopes on protected routes; public auth routes still work |

The mock owns the driver-arrival transition: a location write within 80 m of
the pickup moves `accepted → driver_arrived`. Tests must not press an "arrived"
button (the real server owns this transition). `state.requestCount` allows
assertions about polling behaviour.

## Skip-list endpoints

These are served as **stubs** on purpose, so no screen can grow a dependency on
functionality that does not exist: rider payment methods, ride tip, promotions,
places geocode/details, geo isochrone, heatmap, auth social/verify-email/
verify-phone, device-tokens, driver rides queue and driver `:id/rider`.

## Money fidelity

- Rides and estimates: **major units**; always render with the returned
  `fare_currency` / `currency` (fixtures use `USD`).
- Receipts: **integer minor units** in `receipt.breakdown`, scaled by the
  declared `minor_unit_exponent` (USD/EUR 2, JPY 0, KWD 3, ...). Tips are
  integer `amount_cents` and cancellation fees are integer `fee_cents` /
  `cancellation_fee_cents`; there are no legacy float mirrors.
- Driver earnings and withdrawals: **integer cents** (`4500` = 45.00). Never
  run them through the major-unit formatter without `centsToMajor`.

Extra fields the spec does not declare (e.g. `id` on `ModelRider`/`ModelDriver`)
are deliberately absent from typed fixtures; the generated Zod schemas use
`.catchall(z.unknown())`, so additive wire fields still validate.
