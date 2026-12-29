---
tag: cache
depends_on: ["landed API HTTP cache semantics (api_plans/STATUS.md [cache])"]
status: open
---

# Shared client + Rider: conditional GET requests (ETag / 304)

## Goal

Consume the API's `Cache-Control: private, no-cache` + strong `ETag` contract safely: send
`If-None-Match` on the supported per-user GETs, treat a bodyless `304 Not Modified` as “keep the
current verified data”, and avoid redundant payload transfer without serving stale cross-user
data or turning 304 into an error. This plan owns the shared `@ride-hailing/api-client` /
`@poc/core` transport support plus rider adoption; driver adoption is the dependent stage
`driver_app_plans/01_[cache]_driver_conditional_requests.md`.

## Backend contract (landed)

- `GET /api/v1/rides/history`, `/api/v1/driver/rides/history`,
  `/api/v1/rider/me`, `/api/v1/driver/me`, `/api/v1/driver/me/earnings`,
  `/api/v1/rider/ratings`, `/api/v1/driver/ratings`, `/api/v1/rides/:id`,
  `/api/v1/rides/:id/receipt`, and `/api/v1/driver/rides/:id` (except `current`/`history`/
  `queue`) return `Cache-Control: private, no-cache` + a strong quoted SHA-256 `ETag`.
- A matching `If-None-Match` (exact, weak `W/`, list, or `*`) returns `304` with no body and the
  same `ETag`/`Cache-Control`; changed content returns `200` + new `ETag`. Errors stay `no-store`
  without a validator.
- Auth paths, `GET /rides/current`, geo/ETA/realtime/state routes, and mutations remain
  `no-store`; never send `If-None-Match` to them and never cache their responses.
- CORS exposes `ETag`/`Cache-Control` and permits `If-None-Match`; the generated client must
  handle `304` before response validation (a 304 has no JSON body).

## Shared transport / runtime scope

- `packages/api-client/src/client.ts` (`ApiClientBase`): add an opt-in conditional-GET path
  (e.g. `mode: 'conditional'` or a distinct metadata-aware method) that:
  - attaches `If-None-Match` from a caller-supplied/stored ETag;
  - reads `ETag`/`Cache-Control` from `200` responses, stores the validated parsed body under a
    caller-provided cache key, and returns both data and metadata where needed;
  - recognizes `304` as a successful “use cached value” outcome (never throws `ApiError` for it)
    and returns the cached parsed representation plus the revalidated ETag;
  - does not cache `no-store`/error responses and falls back to a normal `200` when no cached
    representation exists or the server requires a full response.
- `packages/core/src/api.ts` (or the shared API facade): provide a small per-session ETag/body
  store keyed by authenticated user/session + operation + concrete URL/query, cleared on sign-out
  and account switch; never persist sensitive payloads to disk by default. A `401` refresh/retry
  must re-run the request with the same conditional headers and resolve `304` after retry.
- Keep existing generated operation descriptors/types unchanged unless a non-breaking optional
  call argument is needed; no hand-edited generated code.

## Rider adoption

- **Profile (`GET /rider/me`)**: cache/validate the profile representation; on `304` keep the
  current profile/version without clearing fields or showing a spinner; explicit refresh still
  revalidates. On `200` replace data/version normally; on error keep the last confirmed data only
  if the existing screen policy allows, otherwise show the error/retry.
- **History and ratings** (`GET /rides/history`, `/rider/ratings`): use keyed conditional GETs
  per `(cursor, limit)`/query. A `304` for the current page preserves existing rows, cursor
  metadata, and scroll/selection; a `200` updates that page. Refresh/retry resets pagination
  through the existing stale-response guards; never mix a 304 cached page with a different
  session/user.
- **Ride detail and receipt (`GET /rides/:id`, `/rides/:id/receipt`)**: cache per ride id; a
  `304` on receipt/detail refresh keeps the rendered values/receipt selection without flashing
  loading; a `200` replaces them. Keep completion error/Retry behavior and never cache a
  receipt across riders.
- **Ratings list UI** does not exist today; any future list must use the same conditional helper
  if it consumes `GET /rider/ratings`.
- Preserve existing UI states/selectors; no new visual baselines unless loading/error composition
  changes (review intentionally). Add pure tests for cache keys, 304 handling, 401-refresh retry,
  sign-out clearing, and cross-user isolation.
- Coordinate with the two-app polling/WebSocket follow-up recorded in `api_plans/STATUS.md`
  deferred follow-ups: do not add conditional caching to `GET /rides/current`, geo/ETA, or other
  `no-store` realtime routes.

## Tests / verification

- Shared client unit tests with fake fetch: first response stores ETag; second sends
  `If-None-Match` and maps `304` to the cached parsed body; changed ETag on 200 replaces the
  cache; missing/malformed 304 cache fails closed without inventing data; `no-store`/errors not
  cached; 401 refresh retry preserves conditional semantics; cache clears on logout/user switch.
- Rider tests for profile/history/ratings/receipt 304 behavior, pagination preservation,
  stale-request guards, and error/retry paths; adapt test-kit mocks to return ETag and 304 when
  requested.
- `npm run lint`, `npm run test:unit`, `npm run design:parity`, `npm run visual:baselines`
  (only if compositions change), `npm run build:apps`, `npm run api:check`.
