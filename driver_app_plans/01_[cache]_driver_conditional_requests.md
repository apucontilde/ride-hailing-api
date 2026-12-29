---
tag: cache
depends_on: ["rider_app_plans/[cache]_conditional_requests.md", "landed API HTTP cache semantics (api_plans/STATUS.md [cache])"]
status: open
---

# Driver: conditional GET requests (ETag / 304)

## Goal

Adopt the API's `private, no-cache` + strong `ETag` contract on the driver's supported per-user
GETs after the shared conditional-request support lands in
`rider_app_plans/[cache]_conditional_requests.md`. A `304 Not Modified` must be a normal
revalidation outcome that preserves the current rendered data, never a user-visible error or a
loading flash.

## Backend contract (landed)

- Conditional GET support covers `GET /api/v1/driver/rides/history`,
  `GET /api/v1/driver/me`, `GET /api/v1/driver/me/earnings`,
  `GET /api/v1/driver/ratings`, `GET /api/v1/driver/rides/:id` and
  `GET /api/v1/rides/:id/receipt` (the receipt endpoint is shared with the rider flow; drivers
  receive the driver-safe projection). Matching `If-None-Match` returns bodyless `304` with the
  same validator; changed content returns `200` + new `ETag`.
- `GET /api/v1/driver/rides/current`, geo/ETA/realtime/status routes and all mutations stay
  `no-store`; never send validators to them or cache their responses.
- CORS exposes `ETag`/`Cache-Control` and permits `If-None-Match`.

## Implementation scope

- Consume the opt-in conditional helper/store from
  `packages/api-client`/`@poc/core`; do not duplicate transport/fetch logic in the driver app.
- **Driver profile (`GET/driver/me`)**: cache/validate the profile; on `304` retain current
  profile + version without resetting the screen; on `200` replace data/version.
- **Past trips (`GET /driver/rides/history`)**: key conditional GETs by `(cursor, limit)`/query;
  a `304` for the current page preserves existing rows, cursor metadata and selected receipt
  sheet; a `200` updates the page. Refresh/retry resets pagination through the existing
  generation/stale guards; never share cache entries across sessions/users.
- **Earnings (`GET/driver/me/earnings`)**: revalidate on refresh; on `304` keep current integer
  cents/currency and month buckets; on `200` replace them. Preserve withdraw confirmation and
  idempotency behavior.
- **Ride detail and receipt (`GET/driver/rides/:id`, `/rides/:id/receipt`)**: cache per ride id;
  `304` keeps the current trip/receipt rendering without flicker; `200` replaces it. Driver
  receipt projection contains no rider payment summary and must never gain one from a cache
  mix-up.
- Preserve existing selectors and error/retry behavior; no new visual baselines unless loading/
  error compositions change. Adapt driver test-kit mocks to emit ETags and answer conditional
  requests with 304.

## Tests / verification

- Driver unit tests through the shared helper: first 200 stores ETag, conditional refresh 304
  keeps rows/receipt/profile/earnings, changed 200 updates, logout/user switch clears cache,
  error paths remain retryable, no validators on `/driver/rides/current` or `no-store` routes.
- Test pagination + 304 interaction (preserve loaded pages and receipt selection; stale responses
  ignored; no cross-user reuse).
- `npm run lint`, `npm run test:unit`, `npm run design:parity`, `npm run visual:baselines`
  (only if compositions change), `npm run build:apps`, `npm run api:check`; Android Maestro gates
  remain Windows-host only per `AGENTS.md` fact 1.
