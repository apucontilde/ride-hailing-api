# Rider API Guide

This guide lists the currently exposed API surface. It is rider-focused, but it also includes shared platform, driver, and websocket endpoints because the backend exposes them today.

## Conventions

- Base API URL: `http://<host>:8080/api/v1`
- Public non-API endpoints: `GET /health`, `GET /health/ready`, `GET /ws`
- Auth header for protected routes: `Authorization: Bearer <access_token>`
- Error shape:

```json
{ "error": { "code": "UNAUTHORIZED", "message": "..." } }
```

## Errors

Every non-2xx response body is the same envelope:

```json
{ "error": { "code": "<CODE>", "message": "<string>" } }
```

- `message` is **user-facing** and safe to render verbatim. It never contains SQL, driver
  text, Go identifiers, or internal hints.
- The canonical contract is the OpenAPI 3.1 document `docs/swagger.json` / `docs/swagger.yaml`
  (the filenames are kept for tooling compatibility). The versioned error-code registry is
  `x-error-registry` in `docs/swagger.json`,
  generated from `internal/apicontract/registry.go`, embedded in the generated TypeScript
  client (`@ride-hailing/api-client` `ERROR_REGISTRY`), and mirrored in the table below. Every
  emitted code must be registered before use; `ApiError.isRetryable` follows the registry's
  `retryable` flag instead of assuming every 5xx is retryable.

| Code | HTTP | Retryable? | Public message shape | Meaning / typical causes |
|---|---|---|---|---|
| `BAD_REQUEST` | 400 | no | contextual | Body could not be decoded (malformed JSON, wrong content type, malformed webhook payload). |
| `VALIDATION_ERROR` | 422 | no | field-labeled | Fixable validation problem: missing/invalid field, malformed id/limit/cursor, invalid query parameter, invalid cancellation reason, missing/malformed `Idempotency-Key`, or a domain validation rule. |
| `UNAUTHORIZED` | 401 | no | contextual | Credentials missing, invalid, expired, or failed login/social/webhook signature. |
| `FORBIDDEN` | 403 | no | contextual | Authenticated, but role/account/scope cannot perform the action. |
| `NOT_FOUND` | 404 | no | contextual | Resource does not exist or is hidden from the caller (foreign objects are hidden as 404; also used when the tips feature flag is disabled). |
| `CONFLICT` | 409 | no | contextual | Conflicts with existing state (duplicate account, locked ride/payment state, active attempt/offer, stale `expected_version`, in-flight duplicate key). |
| `IDEMPOTENCY_KEY_REUSED` | 409 | no | contextual | Same user reused an `Idempotency-Key` for a different route or non-equivalent request payload (registered conflict code for the idempotency policy). |
| `RATE_LIMITED` | 429 | yes | fixed | Rate limit exceeded; respect `Retry-After` and retry the same keyed request. |
| `RATE_LIMIT_UNAVAILABLE` | 503 | yes | fixed | Shared rate-limit store failed closed; request was not processed and may be retried. |
| `PAYMENT_UNAVAILABLE` | 503 | **no** | fixed | No payment processor/webhook verifier configured. Non-retryable despite 503; retrying cannot fix a server configuration gap. |
| `INTERNAL` | 500 | yes | contextual | Our failure. `message` names the failed operation; the cause is logged with the request id. |

- The v1 envelope is `{"error":{"code","message"}}`; code-specific metadata schemas (currently an
  empty object schema for every registered code) are carried in `x-error-registry` so future
  additive metadata can be typed without changing the envelope. `message` is always public text;
  never `err.Error()`, SQL, provider/raw card data, or Go identifiers.
- 4xx means **the caller can fix it by changing something**; 5xx means **we are broken**. A
  client must not retry a 4xx and must not treat a registered retryable 5xx as final — with the
  explicit exception of `PAYMENT_UNAVAILABLE` (503), `CONFLICT`/`VALIDATION_ERROR` etc.
  A backend failure is **never** a 4xx (the route endpoints answer 5xx or 200 + `is_estimate`).
- A route returned with `200` and `is_estimate: true` is **not** an error — it is a
  straight-line estimate for coordinates outside every imported routing region.
- A write that fails answers 5xx, never the endpoint's success code (including the batch
  location endpoint, where one rejected item fails the whole request).
- Audit rows and the idempotency store are best-effort and invisible: a failure writing them is
  logged and the response is unchanged.

## Optimistic concurrency (versions)

Mutable aggregates carry an additive integer `version` field and stale writes fail with
`409 CONFLICT` instead of silently overwriting newer state:

- Ride JSON carries `version` (starts at `1`; bumped by guarded ride mutations, including status
  transitions, destination changes and payment-method changes).
- Rider and driver profile JSON carry `version`; the profile rows and the backing user row increment
  on each successful write.
- `GET`/`PUT /api/v1/rider/me/preferences` return `version` (omitted while no preferences row exists;
  the first save starts at `1`).

Versioned writes accept the expected version in any of these places (first present wins: body field,
then `X-Expected-Version`, then `If-Match`, then query):

| Where | Form |
|---|---|
| JSON body | `"expected_version": 3` (on the profile/status/destination/payment bodies) |
| Header | `X-Expected-Version: 3` |
| Header | `If-Match: "3"`, `W/"3"`, or `version="3"` (weak prefix, quotes and `version=` are optional) |
| Query | `?expected_version=3` |

- `*` (or an absent value) means "no client-supplied expectation"; an explicit negative body value
  or malformed header/query value is `422 VALIDATION_ERROR`.
- If the supplied version does not match the stored row, the server answers `409 CONFLICT` with a
  refresh-and-retry message (`rider profile was modified; refresh and retry`,
  `driver profile was modified; refresh and retry`, `preferences were modified; refresh and retry`,
  or the ride destination/payment conflict message). Re-read the entity and retry with the new
  `version`; do not loop blindly.
- When the client omits the expectation, profile and ride writes still guard the write with the
  version the server loaded during that request, so a concurrent modification can still surface as
  `409`. Preferences `PUT` without an expectation is an unconditional replace (it still increments
  `version`).
- A successful versioned write echoes the new `version` in the JSON body and, on
  `GET/PUT /api/v1/rider/me`, `PUT /api/v1/rider/me/status`, `PUT /api/v1/driver/me`,
  `GET/PUT /api/v1/rider/me/preferences`, `PUT /api/v1/rides/:id/destination` and
  `PUT /api/v1/rides/:id/payment`, also in the `X-Entity-Version` response header (omitted when the
  version is `0`). Other entity responses carry `version` in the body only.

## Idempotency-Key policy

Money/state mutations require an `Idempotency-Key` header (`1..255` visible ASCII characters,
no whitespace/control characters). Missing or malformed keys are rejected before the handler
runs with `422 VALIDATION_ERROR` (`"Idempotency-Key header is required"` / `"Invalid
Idempotency-Key"`) and the standard error envelope. The router enforces the requirement centrally
from `x-idempotency-registry` / `internal/apicontract`; headers are also declared per operation
in the OpenAPI 3.1 document and the generated `OPERATIONS` descriptor sets
`idempotencyKeyRequired: true`.

Required routes (15):

| Method | Path |
|---|---|
| POST | `/api/v1/rides` |
| POST | `/api/v1/rides/:id/cancel` |
| POST | `/api/v1/rides/:id/rate` |
| POST | `/api/v1/rides/:id/tip` |
| PUT | `/api/v1/rides/:id/destination` |
| PUT | `/api/v1/rides/:id/payment` |
| POST | `/api/v1/rides/:id/payment/attempts` |
| POST | `/api/v1/driver/rides/:id/accept` |
| POST | `/api/v1/driver/rides/:id/decline` |
| POST | `/api/v1/driver/rides/:id/cancel` |
| PUT | `/api/v1/driver/rides/:id/status` |
| POST | `/api/v1/driver/rides/:id/rate` |
| POST | `/api/v1/rider/payment-methods` |
| DELETE | `/api/v1/rider/payment-methods/:id` |
| POST | `/api/v1/driver/earnings/withdraw` |

Replay semantics: keys are scoped by `(user_id, key)` and every stored response is bound to a
canonical request fingerprint (HTTP method, matched route, concrete path, canonical query string
and normalized JSON body — key order/whitespace-insensitive; non-JSON bodies are compared as exact
bytes). A stored successful (`200`/`201`) response replays the original status, body and
`Content-Type` without re-running the handler only when the fingerprint matches. Failed responses
are not stored, so a retry after a 4xx/5xx re-runs the handler. Stored responses are honored for 24
hours (`idempotencyKeyTTL`); in-flight duplicates on a `STATE_BACKEND=postgres` deployment receive
deterministic `409 CONFLICT` `"request already in progress"` while the 60-second lease is held.
Reusing the same key for another route, concrete path, query or payload — or a legacy stored row
with no fingerprint — answers `409 IDEMPOTENCY_KEY_REUSED` and never re-runs the handler; use a
fresh `Idempotency-Key` for a new logical operation (promotion/detail services enforce their own
key-conflict checks). Optional-key routes (e.g. `POST /api/v1/promotions/apply` and admin
writes/ops hooks, which accept the key from the header or a body `idempotency_key` field and require
an operator reason) keep their historical behavior when no header is sent. Store failures are
best-effort/audited and never change a successful response.

## Cursor pagination

High-volume lists use the standard opaque keyset contract (OpenAPI extension
`x-cursor-pagination`, helper packages `internal/cursor` and `internal/handler/cursor.go`):

- Query: `limit` (optional positive integer; values above the endpoint maximum are clamped;
  invalid/non-positive → `422 VALIDATION_ERROR` `"Invalid limit"`) and `cursor` (optional opaque
  `next_cursor`; malformed/oversized/wrong-resource cursor → `422 VALIDATION_ERROR` `"Invalid
  cursor"`).
- Response metadata: `next_cursor` is omitted on the final page (`has_more` is additive on new
  cursor endpoints via `cursor.Page`); clients treat cursors as opaque and must not construct
  or parse them.
- Ordering is stable `(created_at DESC, id DESC)`; the cursor encodes the last row's UTC
  RFC3339Nano timestamp and id as base64url (`created_at|id`).
- Existing implementations: `GET /api/v1/promotions` (default 20, max 50),
  `GET /api/v1/admin/audit-logs` (default 50, max 200), and the admin payments/users/rides/
  promotions lists are cursor-paginated with `next_cursor`.
- **Current migration gap (no permanent exception):** rider/driver ride history and submitted
  ratings still expose `page`/`per_page`/`total`/`total_pages` until
  `api_plans/[cursor]_page_lists_to_cursor.md` lands. That plan hard-cuts them over to the shared
  cursor contract above (removing `page`/`per_page` and page metadata) and updates both apps.
  New list endpoints must use the shared cursor contract; no endpoint may add page-based
  pagination.

## Public Endpoints

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/health` | No | Liveness check, returns `{ "status": "ok" }` |
| GET | `/health/ready` | No | Readiness check, includes database status |
| GET | `/api/v1/version` | No | Returns app version, commit, and global opt-in feature capabilities (`features.<name>.enabled`; flags are global-only) |

## Auth

| Method | Path | Auth | Notes |
|---|---|---|---|
| POST | `/api/v1/auth/register` | No | Creates a rider account and rider profile |
| POST | `/api/v1/auth/login` | No | Returns access and refresh tokens |
| POST | `/api/v1/auth/refresh` | No | Rotates refresh token and returns a new pair |
| POST | `/api/v1/auth/logout` | Yes | Revokes the refresh token in the body |
| POST | `/api/v1/auth/forgot-password` | No | Returns a reset token when the email exists |
| POST | `/api/v1/auth/reset-password` | No | Resets password with a reset token |
| POST | `/api/v1/auth/verify-email` | Yes | Accepts a code and marks email verified |
| POST | `/api/v1/auth/verify-phone` | Yes | Accepts a code and marks phone verified |
| POST | `/api/v1/auth/social` | No | Verifies a configured provider token and returns the same tokens/user as login; riders only; `403 FORBIDDEN` for a non-rider account or an unverified provider email that would link an existing rider; `401 UNAUTHORIZED` for an invalid/expired/wrong-audience token; `503 INTERNAL` when the provider is unconfigured |

Verification codes are single-use, expire after `AUTH_VERIFICATION_CODE_TTL` (default `10m`), are
stored hash-only, and are consumed after `AUTH_VERIFICATION_MAX_ATTEMPTS` wrong guesses (default `5`);
wrong/expired/reused codes answer `400 BAD_REQUEST`. `AUTH_DEV_ISSUE_CODES=true` enables the explicit
Go-only dev/test issuance hook (no HTTP route returns raw codes; `DEBUG_LOGGING` is unrelated).

Social providers are configured via `SOCIAL_PROVIDERS` plus per-provider
`SOCIAL_<PROVIDER>_ISSUER`, `_AUDIENCE` (required), `_JWKS_URL` (HTTPS; OIDC JWKS) and `_ALGORITHMS`
(`RS256`/`ES256`). Provider env names are normalized uppercase with non-alphanumerics → `_` (for
example `apple-id` → `SOCIAL_APPLE_ID_*`); duplicate/colliding names, missing fields, invalid URLs and
unsupported algorithms fail closed at startup. Only the explicitly named `dev` provider may use
`SOCIAL_DEV_HMAC_SECRET` with `HS256`/`HS384`/`HS512` for local/test tokens. An existing rider is only
linked by email when the provider asserts `email_verified=true`.

### Auth payloads

Register:

```json
{
  "email": "rider@example.com",
  "phone": "+5511999999999",
  "password": "SecurePass1"
}
```

Login:

```json
{
  "email": "rider@example.com",
  "password": "SecurePass1"
}
```

Refresh/logout:

```json
{ "refresh_token": "..." }
```

Forgot password:

```json
{ "email": "rider@example.com" }
```

Reset password:

```json
{
  "token": "...",
  "new_password": "NewSecure1"
}
```

Verify email/phone:

```json
{ "code": "123456" }
```

## Rider Endpoints

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/api/v1/rider/me` | Yes, role rider | Returns sanitized user plus rider profile |
| PUT | `/api/v1/rider/me` | Yes, role rider | Updates rider profile; phone is optional |
| PUT | `/api/v1/rider/me/status` | Yes, role rider | Updates rider status |
| DELETE | `/api/v1/rider/me` | Yes, role rider | Soft-deletes the account |
| GET | `/api/v1/rider/me/preferences` | Yes, role rider | Persisted JSONB preferences (defaults to `{}`) |
| PUT | `/api/v1/rider/me/preferences` | Yes, role rider | Persisted JSON object (max 16 KiB) |
| GET | `/api/v1/rider/ratings` | Yes, role rider | Paginated ratings the rider submitted |
| GET | `/api/v1/rider/favorites` | Yes, role rider | Persisted saved places for the authenticated rider, newest first |
| POST | `/api/v1/rider/favorites` | Yes, role rider | Saves a place (`name`, `lat`/`lng` required); `201 Created`; duplicate place `409` |
| DELETE | `/api/v1/rider/favorites/:id` | Yes, role rider | Deletes an owned saved place; foreign/unknown id `404` |
| GET | `/api/v1/rider/payment-methods` | Yes, role rider | Persisted non-sensitive payment-method metadata (newest first) |
| POST | `/api/v1/rider/payment-methods` | Yes, role rider | Adds card/wallet display metadata (no PAN/CVV); `201 Created` |
| DELETE | `/api/v1/rider/payment-methods/:id` | Yes, role rider | Deletes an owned method; `409 CONFLICT` when in use by an active/failed ride |

### Payment methods

`GET /api/v1/rider/payment-methods` returns the authenticated rider's methods, newest first:

```json
{
  "payment_methods": [
    {
      "id": "…",
      "method_type": "card",
      "brand": "visa",
      "last4": "4242",
      "exp_month": 12,
      "exp_year": 2030,
      "created_at": "2026-12-28T00:00:00Z"
    }
  ]
}
```

`POST /api/v1/rider/payment-methods` accepts only safe display metadata — full PAN/CVV/provider
secrets are not accepted (unknown fields such as `card_number`/`cvv` are rejected `422`):

```json
{
  "method_type": "card",
  "brand": "visa",
  "last4": "4242",
  "exp_month": 12,
  "exp_year": 2030
}
```

- `method_type` is required (`card` or `wallet`). For `card`, `last4` must be exactly 4 digits and
  `exp_month`/`exp_year` must be present and not expired (current month or later, UTC). Wallet
  metadata is optional but any provided value is validated.
- Success is `201 Created` with `{ "message": "payment method added", "payment_method": { … } }`.
- Malformed JSON is `400 BAD_REQUEST`; validation failures are `422 VALIDATION_ERROR` naming the
  public field.
- `DELETE /api/v1/rider/payment-methods/:id` returns `200 { "message": "payment method deleted" }`.
  Another rider's id and an unknown id are both `404 NOT_FOUND`; a malformed id is `422`; a method
  referenced by an active ride or a pending/failed payment is `409 CONFLICT`.
- Write failures are `500 INTERNAL` with an operation message; they never answer success.

### Favorites

`GET /api/v1/rider/favorites` returns the authenticated rider's saved places, newest first
(`created_at DESC, id DESC`), scoped to the rider (`rider_id` is server-owned and never serialized):

```json
{
  "favorites": [
    {
      "id": "…",
      "name": "Home",
      "lat": 9.93,
      "lng": -84.08,
      "address": "1 Main St",
      "provider": "google",
      "place_id": "place-1",
      "created_at": "2026-12-28T00:00:00Z",
      "updated_at": "2026-12-28T00:00:00Z"
    }
  ]
}
```

`POST /api/v1/rider/favorites` requires `name`, `lat` and `lng`; `address`, `provider` and
`place_id` are optional (`place_id` may be omitted or `null`). Unknown fields — including
`rider_id` — are rejected:

```json
{
  "name": "Home",
  "address": "1 Main St",
  "lat": 9.93,
  "lng": -84.08,
  "provider": "google",
  "place_id": "place-1"
}
```

- Success is `201 Created` with `{ "message": "favorite saved", "favorite": { … } }`, where
  `favorite` echoes the persisted row (including `id`, `created_at` and `updated_at`).
- `name` is required and limited to 80 characters; `address` ≤ 500, `provider` ≤ 64 and
  `place_id` ≤ 255 characters. `lat` must be −90..90 and `lng` −180..180; zero coordinates are
  valid.
- Saving the same `(rider, provider, place_id)` twice answers `409 CONFLICT`
  (`favorite already exists`); the same place for another rider or under a different provider is
  distinct. Free-form favorites without `place_id` are not deduplicated.
- Malformed JSON is `400 BAD_REQUEST`; validation failures are `422 VALIDATION_ERROR` naming the
  public field.
- `DELETE /api/v1/rider/favorites/:id` returns `200 { "message": "favorite deleted" }`. Another
  rider's id and an unknown id are both `404 NOT_FOUND`; a malformed id is `422`.
- Write failures are `500 INTERNAL` with an operation message; they never answer success. The
  empty list is `{"favorites":[]}`, never `null`.

### Rider profile examples

Update profile:

```json
{
  "first_name": "John",
  "last_name": "Doe",
  "photo_url": "https://...",
  "phone": "+5511999999999"
}
```

Update status:

```json
{ "status": "active" }
```

Both profile and status writes accept an optional `expected_version` in the body (or
`X-Expected-Version`/`If-Match`/query); a stale value returns `409 CONFLICT`, and the response
carries the new `rider.version` and `X-Entity-Version`. Driver profile/status writes accept the same
`expected_version` forms and return `driver.version`; `PUT /api/v1/driver/me` also sets
`X-Entity-Version`.

Preferences (`GET`/`PUT /api/v1/rider/me/preferences`) are a rider-scoped opaque JSON object
(default `{}`). `PUT` takes any JSON object up to 16 KiB and returns
`{ "preferences": { … }, "version": 2 }` (`version` is omitted while no row exists; the response
also carries `X-Entity-Version`):

```json
{ "theme": "dark", "notifications": { "push": true } }
```

Send `expected_version` (header/query — the body is the preferences object itself) to guard the
write; a stale value is `409 CONFLICT` (see `## Optimistic concurrency (versions)`). Malformed JSON
is `400 BAD_REQUEST`; a non-object, over-16-KiB body, or malformed expected version is
`422 VALIDATION_ERROR`; a read/write failure is `500 INTERNAL`.

## Driver Endpoints

| Method | Path | Auth | Notes |
|---|---|---|---|
| POST | `/api/v1/driver/register` | Yes | Promotes the current user to driver and creates a driver profile |
| GET | `/api/v1/driver/me` | Yes, role driver | Returns driver profile |
| PUT | `/api/v1/driver/me` | Yes, role driver | Updates driver profile |
| PUT | `/api/v1/driver/me/status` | Yes, role driver | Updates driver status |
| GET | `/api/v1/driver/me/documents` | Yes, role driver | Stub |
| POST | `/api/v1/driver/me/documents` | Yes, role driver | Stub |
| GET | `/api/v1/driver/me/vehicle` | Yes, role driver | Stub |
| PUT | `/api/v1/driver/me/vehicle` | Yes, role driver | Stub |
| GET | `/api/v1/driver/me/earnings` | Yes, role driver | Ledger summary in cents (see `## Driver Earnings`) |
| GET | `/api/v1/driver/ratings` | Yes, role driver | Paginated ratings the driver submitted |
| POST | `/api/v1/driver/earnings/withdraw` | Yes, role driver | Records a pending withdrawal debit in cents (see `## Driver Earnings`) |

## Driver Earnings

Two endpoints over the driver earnings ledger (a completed ride credits the
driver's ledger once, net of the payout commission — see the final-charge note
below). Two rules shape every field here:

- **All money fields are integer cents** (`*_cents`): `1250` = 12.50. This is
  the documented exception to the ride JSON's major-units rule — convert once
  at render time (`cents / 100.0`).
- **The ledger IS the wallet**: there is no balance column. `available` is
  computed from the rows themselves, so credit and debit cannot drift apart.

### `GET /api/v1/driver/me/earnings`

Returns the summary; a driver with no earnings gets a zeroed `200`, never a
`404`. Month buckets are `YYYY-MM` in **UTC**, newest first.

```json
{
  "earnings": {
    "available_cents": 4500,
    "pending_cents": 0,
    "withdrawn_cents": 3000,
    "lifetime_cents": 10000,
    "currency": "USD",
    "month_total_cents": 4500,
    "month_trips": 3,
    "completed_trips": 4,
    "months": [{ "month": "2026-09", "total_cents": 4500, "trips": 3 }]
  }
}
```

- `available_cents` — withdrawable now: available credits plus every counted
  withdrawal debit (pending **and** paid, which are negative). Only a `failed`
  or `reversed` withdrawal restores the balance.
- `pending_cents` — credits not yet finalized (empty until tip/adjustment
  flows exist).
- `withdrawn_cents` — total already withdrawn (pending + paid).
- `lifetime_cents` / `month_total_cents` — gross credits (a withdrawal never
  reduces lifetime earnings).

### `POST /api/v1/driver/earnings/withdraw`

`Idempotency-Key` is **required** on this money mutation (missing/malformed →
`422 VALIDATION_ERROR`). Replaying the same key returns the first withdrawal instead of
debiting twice (the ledger also enforces dedup even if replay middleware is bypassed).

```json
{ "amount_cents": 2000 }
```

```json
{
  "withdrawal": {
    "id": "...", "kind": "withdrawal", "amount_cents": -2000,
    "status": "pending", "currency": "USD", "created_at": "..."
  },
  "earnings": { "available_cents": 2500, "withdrawn_cents": 2000, "...": "..." }
}
```

- A withdrawal is a **recorded ledger debit, not a bank transfer** — no
  external payout provider is wired; a later ops/provider step moves
  `pending` → `paid`. The amount is a NEGATIVE debit on the ledger.
- Success `200`; malformed body `400`; `amount_cents` missing, `<= 0`, or
  below the configured minimum (`PAYOUT_MIN_WITHDRAW_CENTS`, default 500)
  → `422 VALIDATION_ERROR`; more than the available balance → `409 CONFLICT`
  with message `insufficient balance`; a failed write → `500 INTERNAL` (a
  failed money write never answers success).


## Driver Ride Endpoints

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/api/v1/driver/rides/current` | Yes, role driver | Returns the driver current ride or null |
| GET | `/api/v1/driver/rides/history` | Yes, role driver | Paginated history |
| GET | `/api/v1/driver/rides/queue` | Yes, role driver | Stub |
| GET | `/api/v1/driver/rides/:id` | Yes, role driver | Returns ride by ID |
| GET | `/api/v1/driver/rides/:id/rider` | Yes, role driver | Stub |
| POST | `/api/v1/driver/rides/:id/accept` | Yes, role driver | Accepts a dispatched ride |
| POST | `/api/v1/driver/rides/:id/decline` | Yes, role driver | Declines the active offer (`200 {"status":"declined"}`; `404 NOT_FOUND` when no active offer) |
| PUT | `/api/v1/driver/rides/:id/status` | Yes, role driver | Advances ride status |
| POST | `/api/v1/driver/rides/:id/cancel` | Yes, role driver | Cancels ride when allowed |
| POST | `/api/v1/driver/rides/:id/rate` | Yes, role driver | Rates the rider |

## Ride Endpoints

| Method | Path | Auth | Notes |
|---|---|---|---|
| POST | `/api/v1/rides` | Yes, role rider | Creates a ride, idempotent with `Idempotency-Key` |
| GET | `/api/v1/rides/current` | Yes | Returns the current ride plus its `stops`, or `ride: null` |
| GET | `/api/v1/rides/history` | Yes | Paginated history for rider or driver, plus each ride's `stops` |
| GET | `/api/v1/rides/:id` | Yes | Returns ride by ID |
| GET | `/api/v1/rides/:id/receipt` | Yes | Returns fare breakdown |
| POST | `/api/v1/rides/:id/cancel` | Yes | Cancels ride when state allows it; requires `Idempotency-Key`; optional `{reason_code, note}` body, fee/reason snapshot returned and on receipt |
| POST | `/api/v1/rides/:id/rate` | Yes | Rates the other party |
| POST | `/api/v1/rides/:id/tip` | Yes, role rider | Records an idempotent tip on a completed ride (`201` first create / `200` replay; opt-in feature flag) |
| PUT | `/api/v1/rides/:id/destination` | Yes, role rider | Changes the destination of a ride that is still open |
| PUT | `/api/v1/rides/:id/payment` | Yes, role rider | Links/changes a rider-owned payment method, or unlinks it with `payment_method_id: null`; `409 CONFLICT` when locked |
| POST | `/api/v1/rides/:id/payment/attempts` | Yes, role rider | Creates/claims a payment attempt for a completed non-paid ride; `200` ride outcome; `409 CONFLICT` or `503 PAYMENT_UNAVAILABLE` |

### Create ride body

```json
{
  "pickup_lat": -23.5505,
  "pickup_lng": -46.6333,
  "dropoff_lat": -23.561,
  "dropoff_lng": -46.656,
  "pickup_address": "Av. Paulista, 1000",
  "dropoff_address": "Rua Augusta, 500",
  "vehicle_type": "sedan",
  "payment_method_id": "<optional rider-owned payment method uuid>",
  "stops": [
    { "lat": -23.5555, "lng": -46.6444, "address": "Shopping Paulista" }
  ]
}
```

`vehicle_type` defaults to `sedan`. `payment_method_id` is optional/nullable; when present it must
belong to the authenticated rider (`404 NOT_FOUND` otherwise), and `null`/omitted means no linked
method. Rides carry additive `payment_method_id`, `payment_status` (`pending`/`paid`/`failed`),
`payment_paid_at`, `payment_failed_at`, and `payment_failure_reason` fields.
`payment_failure_reason` is a public-safe code (e.g. `card_declined` or `payment_failed`), never raw
provider text. A nil charge processor leaves completed rides honestly `pending`.

### Ride payment lifecycle

The public payment routes are intentionally small and there is **no default payment method**:

- **`PUT /api/v1/rides/:id/payment`** — rider only.
  ```json
  { "payment_method_id": "<rider-owned payment method uuid>", "expected_version": 2 }
  ```
  Send `{ "payment_method_id": null }` to **unlink** the method. `payment_method_id` is required
  in the body (missing or malformed → `422 VALIDATION_ERROR`); `expected_version` is optional
  (also accepted as `X-Expected-Version`/`If-Match`/query). Allowed while the ride is open
  (`pending`, `accepted`, `driver_arrived`, `in_progress`) or completed and not already paid
  (`pending`/`failed`); closed/paid/cancelled rides, `no_driver_available`, or a stale
  `expected_version` answer `409 CONFLICT`. A foreign/unknown method is `404 NOT_FOUND`; an active
  payment attempt also blocks the change with `409 CONFLICT`. The response is
  `200 { "ride": { … } }` (with `ride.version` and `X-Entity-Version`) with the payment lifecycle
  reset to `pending` and prior failure fields cleared. The old
  `PUT /api/v1/rides/:id/payment-method` route is removed (404).

- **`POST /api/v1/rides/:id/payment/attempts`** — rider only; no request body required. Creates and
  claims a new durable attempt for a completed non-paid ride that has a payment method. The
  required `Idempotency-Key` header is honored (missing/malformed → `422 VALIDATION_ERROR`). Success is `200 { "ride": { … } }` carrying the
  outcome: `payment_status: "paid"` after a processor success, or `payment_status: "failed"` plus
  the public `payment_failure_reason` on a decline — a decline is returned on the ride, never as a
  fake success. `409 CONFLICT` means the ride is not completed, already paid, has no method, or
  already has an active attempt; `503 PAYMENT_UNAVAILABLE` means no processor is configured
  (**non-retryable**); write failures answer `500 INTERNAL`. Invalid ride id is `422`. The old
  `POST /api/v1/rides/:id/payment/retry` route is removed (404).

No new WebSocket events are emitted for payment-method changes or payment attempts — the HTTP
response is authoritative. Completion `ride.updated` events carry additive `payment_status` (see
`## WebSocket`).

### Tips

`POST /api/v1/rides/:id/tip` records an accounting-only, immutable one-tip-per-ride record on a
completed ride; no external charge or payout provider is called. Tips are **opt-in and default
off** (`FEATURE_TIPS_ENABLED=false`, global-only; `GET /api/v1/version` exposes
`features.tips.enabled`). When disabled the endpoint answers `404 NOT_FOUND` before any write.

Body:

```json
{ "amount": 5.0, "payment_method_id": "<optional rider-owned uuid>" }
```

- `amount` is required, finite, `> 0`, and at most `10000`. An optional `payment_method_id` must
  belong to the rider (`404 NOT_FOUND` otherwise).
- A first successful call answers **`201 Created`** `{ "tip": { … } }`; an idempotent replay (a
  second tip on the same ride, with any `Idempotency-Key`/amount) answers **`200 OK`** with the
  stored tip. `Idempotency-Key` is **required** on this money mutation (missing/malformed →
  `422 VALIDATION_ERROR`).
- Invalid ride id/body fields → `422 VALIDATION_ERROR`; malformed JSON → `400 BAD_REQUEST`; a
  non-completed ride → `409 CONFLICT`; another rider's ride, unknown ride, or unknown/foreign
  payment method → `404 NOT_FOUND`; riders only (`403 FORBIDDEN` for drivers); write failure →
  `500 INTERNAL` with `"failed to record tip"`.

### Multi-stop rides

`stops` is **optional and additive**: a body without it behaves exactly as before,
so an older client keeps working unchanged.

- The array **is** the visit order. Do not send a sequence number — it is derived
  from the array position and returned as `sequence` (1-based).
- `lat` and `lng` are both required on every stop. `0` is a valid coordinate, so
  an absent coordinate is a `422`, not a default.
- `kind` is optional and defaults to `stop`; the only accepted value is `stop`
  (or omitted). A client stop with `kind: "destination"` is rejected as a `422`
  — the final destination is defined solely by the top-level `dropoff_lat`/
  `dropoff_lng`/`dropoff_address`.
- The ride's own `dropoff_lat`/`dropoff_lng`/`dropoff_address` are **always**
  appended as the final `destination` stop, so `stops` always ends in exactly one
  destination and the ride's `dropoff_*` scalars can never disagree with it.
- `stops` are the intermediate waypoints only; the pickup point is never a stop
  (it stays in the `pickup_*` fields).

`POST /api/v1/rides` and `GET /api/v1/rides/:id` answer with `stops` next to
`ride`:

```json
{
  "ride": { "id": "…", "status": "pending", "…": "unchanged" },
  "stops": [
    { "id": "…", "ride_id": "…", "sequence": 1, "kind": "stop",
      "lat": -23.5555, "lng": -46.6444, "address": "Shopping Paulista" },
    { "id": "…", "ride_id": "…", "sequence": 2, "kind": "destination",
      "lat": -23.561, "lng": -46.656, "address": "Rua Augusta, 500" }
  ]
}
```

`stops` is always an array, never `null`. For a ride created before multi-stop,
or one with no intermediate stops, it holds only the destination.

A rejected itinerary is a `422 VALIDATION_ERROR` naming the offending stop, e.g.
`"stop 2: the final destination is set by dropoff_lat/dropoff_lng/dropoff_address, not by a stop"`.

Every ride read carries its itinerary, so the same ride never looks
multi-stop in one response and single-leg in another:

| Endpoint | Where `stops` appears |
|---|---|
| `POST /api/v1/rides` | sibling of `ride` |
| `GET /api/v1/rides/:id` | sibling of `ride` |
| `PUT /api/v1/rides/:id/destination` | sibling of `ride` |
| `GET /api/v1/rides/current` | sibling of `ride`, `[]` when `ride` is `null` |
| `GET /api/v1/rides/history` | sibling **map** of ride id → itinerary, fetched in one query |

For history, `rides` is still the flat array it always was; the itineraries come
alongside it keyed by ride id:

```json
{
  "rides": [ { "id": "…", "…": "unchanged" } ],
  "total": 1, "page": 1, "per_page": 20, "total_pages": 1,
  "stops": { "…ride id…": [ { "sequence": 1, "kind": "destination", "…": "…" } ] }
}
```

`GET /api/v1/rides/:id/receipt` is unchanged: it is a fare breakdown, not an
itinerary.

### Change destination

`PUT /api/v1/rides/:id/destination` — rider only, and only the rider who owns the
ride.

```json
{ "lat": -23.57, "lng": -46.66, "address": "Vila Madalena", "expected_version": 2 }
```

Both `lat` and `lng` are required; `address` is optional and omitted means empty;
`expected_version` is optional (also accepted as `X-Expected-Version`/`If-Match`/query). A stale
version answers `409 CONFLICT`.

The response is the same `{ "ride": …, "stops": […] }` envelope as above, with the
destination stop moved to the new coordinates and the new `ride.version` (also echoed in
`X-Entity-Version`).

What it does **not** do:

- It does not change the ride status. Allowed while `pending`, `accepted`,
  `driver_arrived` or `in_progress`; afterwards it is a `409 CONFLICT`.
- It does not reprice the ride. The booking-time estimate is the quote the
  completion recompute starts from; a destination change alone never moves
  `total_fare` (see *Final charge on completion* below).
- It does not re-route. Route cost stays in meters and the routing contract is
  frozen, so **re-request `GET /api/v1/navigation/route`** for the new leg.

Someone else's ride answers `404` (not `403`, so ride existence is not confirmed),
and an unknown ride answers `404` too. A database outage answers `500`, never a
`4xx` — see `## Errors`.

Both parties then receive a `ride.updated` websocket message carrying the new
dropoff with `status` unchanged.

### Ride status flow

`pending -> accepted -> driver_arrived -> in_progress -> completed`

`cancelled` is allowed from `pending`, `accepted`, or `driver_arrived`.

### Cancellation reasons and fees

`POST /api/v1/rides/:id/cancel` (rider owner) and `POST /api/v1/driver/rides/:id/cancel` (assigned
driver) accept an **optional** JSON body; an absent/empty body keeps the legacy behavior
(`reason_code` defaults safely to `other`).

```json
{ "reason_code": "rider_changed_plan", "note": "plans changed" }
```

- `reason_code` is validated against the persisted cancellation-reason catalog: unknown/inactive/
  not-effective/not-allowed reasons → `422 VALIDATION_ERROR` (`"Invalid cancellation reason"` or
  `"Cancellation reason does not apply to this ride"`), with no ride mutation or event. `note`
  (or the accepted alias `detail`) is optional and capped at 500 characters
  (`422` `"Cancellation note must be 500 characters or fewer"`). Malformed JSON → `400 BAD_REQUEST`;
  body over 64 KiB → `422 VALIDATION_ERROR`; missing/foreign/terminal ride → `404`/`409` as before;
  `500 INTERNAL` is the fail-closed policy/ledger failure.
- The booked cancellation snapshot is additive on the ride JSON (and every ride read/history):
  `cancelled_by`, `cancellation_reason_code`, `cancellation_reason_label`, `cancellation_note`,
  `cancellation_fee_cents` (authoritative integer minor units; legacy `cancellation_fee` stays a
  major-unit mirror), `cancellation_currency`, `cancellation_fee_policy_id` (nullable),
  `cancellation_fee_waiver_reason` and `cancellation_assessed_at` (nullable). Waiver values
  include `no_policy`, `status_not_chargeable`, `not_liable`, `free_window`, `driver_arrived_wait`,
  `below_min_fare`, `zero_fee`.
- Repeated cancels of an already-cancelled ride stay `200` with the current ride and write no
  second event. The mutation requires `Idempotency-Key`.
- `GET /api/v1/rides/:id/receipt` includes additive `receipt.cancellation`
  (`{cancelled_by, reason_code, reason_label?, note?, fee_cents, currency, waiver_reason?, payment?}`)
  for cancelled rides / rides with a cancellation snapshot; `fee_cents`/`currency` are always
  present when the section exists. `payment` is the ledger-derived `cancellation_fee` obligation
  summary and is **owner-rider only** — driver receipts see the reason/fee but never payment detail.

The `accepted -> driver_arrived` edge is **server-owned** (proximity arrival geofence): while the
ride is `accepted`, every driver location fix measures the straight-line distance to the pickup,
and the server advances the ride automatically once the driver is inside the arrival radius
(default 80 m). Both parties then receive the `ride.updated {status: "driver_arrived"}` broadcast —
the driver app no longer calls a notify endpoint.
`PUT /api/v1/driver/rides/:id/status {status: "driver_arrived"}` stays available as a manual
override. There is **no** `POST /api/v1/driver/rides/:id/notify-arrival` route any more; it was
removed.

On ride creation, the backend also sends a `ride.updated` websocket event with `status: pending` and starts dispatching nearby drivers.

### Fare receipt, minor-unit breakdown and the booked-card snapshot

`GET /api/v1/rides/:id/receipt` returns the fare breakdown for one ride. The legacy
fields (`base_fare`, `distance_fare`, `time_fare`, `total`, `tip_amount`) remain **major currency
units** on the JSON boundary. The additive `breakdown` object is the exact **integer minor-unit**
accounting surface, scaled by its `minor_unit_exponent` (`major = minor / 10^minor_unit_exponent`).

```json
{
  "receipt": {
    "base_fare": 2.5,
    "distance_fare": 3.1,
    "time_fare": 0.9,
    "surge_multiplier": 1.0,
    "total": 6.5,
    "region_id": "cr-sj",
    "currency": "USD",
    "grade_uplift_pct": 0.0,
    "tip_amount": 5.0,
    "breakdown": {
      "currency": "USD",
      "minor_unit_exponent": 2,
      "base_fare_minor": 250,
      "distance_fare_minor": 310,
      "time_fare_minor": 90,
      "subtotal_minor": 650,
      "tax_minor": 0,
      "tax_added_minor": 0,
      "tax_included_minor": 0,
      "fees_minor": 0,
      "discount_minor": 0,
      "total_minor": 650,
      "tip_minor": 500,
      "grand_total_minor": 1150,
      "lines": []
    }
  }
}
```

`breakdown` is **additive and always present**. All `*_minor` fields are non-negative integers in
the receipt currency's minor units; `minor_unit_exponent` is the currency's declared exponent (USD
and EUR 2, JPY/KRW 0, KWD/BHD/OMR 3, CLF/UYW 4). It reconciles exactly:

- `base_fare_minor + distance_fare_minor + time_fare_minor == subtotal_minor`
- `tax_minor == tax_added_minor + tax_included_minor` — `tax_included_minor` is tax already inside
  the subtotal (inclusive tax), never added to the total a second time
- `subtotal_minor + tax_added_minor + fees_minor - discount_minor == total_minor`
- `total_minor + tip_minor == grand_total_minor`
- `lines` lists one entry per evaluated tax/fee rule (`[]` when there are none); `tax` lines sum to
  `tax_minor` and `fee` lines sum to `fees_minor`. Each line carries `code`, `kind` (`tax`/`fee`),
  `currency`, `rate_type` (`percentage_bps`/`fixed_minor`), `rate_bps`, `fixed_minor`, `taxable_base`
  (`subtotal`/`base`/`distance`/`time`), `inclusive`, `rounding_mode` (`half_up`) and `amount_minor`;
  `rule_id`, `name` and `jurisdiction` are omitted when empty.

Breakdown sources and failure rules:

- A ride booked since migration 043 returns the stored booked/final breakdown snapshot; tax/fee
  rules are versioned and effective-dated, and completion recomputes against the **booked** rules,
  never a later rule change.
- A **legacy** ride with no stored breakdown derives a reconciling breakdown once at the receipt
  boundary from its legacy fields with zero tax/fees and `lines: []`; if it also predates
  `fare_currency`, the currency falls back to USD. The legacy major-unit fields stay unchanged.
- `tip_minor` is converted once from the recorded major-unit tip and folded into
  `grand_total_minor` only (never into `total_minor`). The driver-safe projection omits `tip_amount`,
  so `tip_minor` is `0` and `grand_total_minor == total_minor`.
- Currency mismatch fails closed: a stored breakdown whose currency differs from the ride/receipt
  currency, or any unsupported currency code, answers `500 INTERNAL` with `"failed to build ride
  fare breakdown"` — there is no FX conversion. A breakdown load/reconciliation failure is also
  `500 INTERNAL`.

`region_id`, `currency`, `grade_uplift_pct`, `tip_amount` and `breakdown` are **additive fields**.
`region_id`
and `currency` are empty for a ride booked before the region pricing engine landed
(those columns are `NULL`). `grade_uplift_pct` is the climb uplift **applied to the
charged distance leg**: the booked value until the ride completes, then the value
recomputed on the actual distance — so it always reconciles with the `distance_fare`
next to it. The booked value is retained only as audit metadata and is never exposed.
`tip_amount` is an optional pointer field: it is present only when a tip was recorded on the ride
and is **omitted** when there is no tip. A tip never changes the stored final charge, and the
driver-safe receipt projection omits `tip_amount`.

Every ride object also carries that snapshot, so a client does not need the receipt
endpoint to know what priced a ride:

| Field | Meaning |
|---|---|
| `fare_region_id` | the pricing region that priced the ride (`null` for a legacy ride) |
| `fare_rate_id` | the exact rate-card row id used, so the final recompute prices against the booked card, not the current one |
| `fare_currency` | the card's ISO-4217 currency |
| `grade_uplift_pct` | the climb uplift applied to the charged distance leg (the booked value before completion, the recomputed final one after; `null` for a legacy ride) |

A region with **no active card** is a server configuration error: `POST /api/v1/rides`
answers `500 INTERNAL` rather than falling back to another region's tariff. `FARE_CURRENCY`
is the deployment-wide expected currency (see `## Currency and minor-unit precision`) and must
match the region's, the rate card's and every tax/fee rule's currency; a mismatch fails closed.

### Final charge on completion

Product decision (2026-10-06): **the recomputed actual replaces the quote, with no
tolerance or cap in either direction**, and the final charge is the only one shown.

When a ride reaches `completed`, the server recomputes the fare from the recorded
actuals — `actual_distance_m` (the driven trace) and `actual_duration_s` (the status
timestamps) — against the **booked** card (`fare_rate_id`), never a freshly resolved one.
The components are exactly those of the booking formula: base and per-km/per-min rates
from the booked card, the capped climb uplift re-derived from the booked raw ascent on the
*actual* distance, and the **booked** conditions multiplier (demand × supply is fixed at
booking, so the result is deterministic). An actual above the quote charges more; an
actual below charges less.

- The pre-completion money columns hold the **quote**. On completion they are overwritten
  with the **final** charge and the quote is copied into audit-only `quoted_*` columns.
  `grade_uplift_pct` follows the same split: the booked uplift is copied into the
  audit-only `quoted_grade_uplift_pct` and `grade_uplift_pct` becomes the uplift
  **actually applied to the final distance leg**, so it reconciles with the charged
  `distance_fare`.
- Every read path — the ride JSON's `total_fare` (and its component fields), the receipt,
  and driver ride history — therefore returns the **final** charge after completion with
  no new field to learn. The quote is retained for audit and is **not** exposed on the
  wire.
- On the `completed` `ride.updated` websocket message the `fare` object carries the final
  charge alongside the additive actuals, plus `currency`, `region_id` and the applied
  `grade_uplift_pct`.
- **Fallback:** if there is no usable actual (a `NULL` `actual_distance_m`, e.g. no trace),
  the booked quote is charged unchanged — the server never fabricates a recompute.
- **Idempotency:** completion is once-only (the status machine rejects
  `completed -> completed`) and the finalization UPDATE is guarded, so retrying a
  completion never moves a finalized fare.
- **Driver earnings credit:** after the final fare is persisted, the driver's
  earnings ledger is credited **once** with the final total converted to integer
  cents and net of the payout commission (`PAYOUT_COMMISSION_RATE`, default 0).
  If that credit fails the completion answers `500` — a failed money write never
  answers success (see `## Driver Earnings`).

### Submitted ratings

`GET /api/v1/rider/ratings` and `GET /api/v1/driver/ratings` return the
authenticated user's own submitted ratings (newest first), scoped to their role.
Pagination is `page`/`per_page` (1-based, `per_page` max 50). `ride_id` is the
key the apps use to mark a ride as already rated.

```json
{
  "ratings": [
    { "id": "…", "ride_id": "…", "rater_role": "rider", "score": 5, "comment": "Smooth", "created_at": "2026-09-30T12:00:00Z" }
  ],
  "total": 1,
  "page": 1,
  "per_page": 20,
  "total_pages": 1
}
```

A repository failure answers `500 INTERNAL` with `"failed to load ratings"`.

## Geo Endpoints

| Method | Path | Auth | Notes |
|---|---|---|---|
| PUT | `/api/v1/geo/driver/location` | Yes, role driver | Upserts driver location, streams `driver.location` to the active rider (with the proximity fields below), and auto-advances an `accepted` ride once inside the arrive radius |
| PUT | `/api/v1/geo/driver/location/batch` | Yes, role driver | Batch location upsert; the proximity geofence runs on the **final** fix only |
| PUT | `/api/v1/geo/rider/location` | Yes, role rider | Upserts rider location |
| GET | `/api/v1/geo/nearby-drivers` | Yes | Returns nearby drivers |
| GET | `/api/v1/geo/eta` | Yes | Route-based ETA `{eta_seconds, distance_meters}` (same handler as `estimates/eta`) |
| GET | `/api/v1/geo/isochrone` | Yes | Stub |

Nearby drivers query:

```text
GET /api/v1/geo/nearby-drivers?lat=-23.5505&lng=-46.6333&radius=5000&limit=20
```

## Navigation, Places, Estimates, Promotions

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/api/v1/navigation/route` | Yes | Returns route polyline, distance, and duration |
| GET | `/api/v1/places/autocomplete` | Yes | Real PostGIS + full-text search over OSM-seeded places |
| GET | `/api/v1/places/geocode` | Yes | Real reverse-geocode over the PostGIS place table (`{place: …}`; `place: null` when none is within the radius) |
| GET | `/api/v1/places/details` | Yes | Real place lookup by UUID (`?id=…`; `404 NOT_FOUND` when unknown, `422` for missing/malformed id) |
| POST | `/api/v1/estimates/price` | Yes | Real fare engine over the ordered itinerary `pickup → stops → dropoff` (base + distance + time + surge); additive `legs` + `is_estimate` |
| GET | `/api/v1/estimates/eta` | Yes | Route-based ETA `{eta_seconds, distance_meters}` |
| GET | `/api/v1/promotions` | Yes, rider | Region-aware available promotions, cursor-paginated (`promotions`, `next_cursor`) |
| POST | `/api/v1/promotions/apply` | Yes, rider | Validate/evaluate a promo code or redeem it idempotently against a ride; integer-cent `discount_cents` |

### Promotions

Promotions are persisted region-aware records (migration `042`). Every promotion is scoped to
exactly one `region_id` and one ISO-4217 `currency`; there is **no cross-region or cross-currency
fallback**. All money is **integer cents** (`discount_cents`, `min_fare_cents`,
`max_discount_cents`, `base_fare_cents`, `final_fare_cents`); percentage discounts use
`discount_type: "percentage_bps"` with basis points (`10000 = 100%`, half-up rounding), while
fixed discounts use `discount_type: "fixed_cents"`.

`GET /api/v1/promotions` accepts optional `region_id`, `vehicle_type`, `cursor` and `limit`
(default 20, max 50). It lists only active, effective promotions that still have global/per-rider
redemptions left and whose rider/vehicle rules match the caller.

`POST /api/v1/promotions/apply` body:

```json
{
  "code": "WELCOME10",
  "region_id": "cr-sj",
  "currency": "USD",
  "vehicle_type": "sedan",
  "fare_cents": 1250,
  "ride_id": "optional open ride UUID"
}
```

- With no `ride_id`, `fare_cents` (plus region/currency context) evaluates a quote and returns
  `{message, redeemed:false, promotion, base_fare_cents, discount_cents, final_fare_cents, currency}`
  without consuming a redemption.
- With `ride_id`, the server re-loads the rider's open ride under a row lock, evaluates the
  promotion against the ride's authoritative region/currency/vehicle/fare and commits one
  `promotion_redemptions` row, the ride's integer fare-breakdown discount/total update, the
  usage increment, and a `promotion.redeemed` outbox event atomically. The optional
  `Idempotency-Key` header replays the first redemption; the same ride can never hold two
  promotions or be discounted twice. Only one redemption is allowed per ride (no stacking).
  Completion recompute and receipts preserve the booked integer `discount_minor` snapshot
  (clamping only if actuals fall below the discount), and `receipt.total` stays reconciled with
  `receipt.breakdown.total_minor`. `/api/v1/estimates/price` remains undiscounted (no promo input
  yet); use the quote evaluation above until a pre-booking promo contract is added.
- Errors use the standard envelope: unknown code/foreign or missing ride `404 NOT_FOUND`;
  inactive/archived/expired/not-yet-effective/region/currency/vehicle/min-fare/new-rider/limit/
  exhausted/already-applied/idempotency-key conflict `409 CONFLICT`; malformed input, missing
  `fare_cents`/`region_id`, or bad cursor `422 VALIDATION_ERROR`. Payload never exposes raw SQL or
  internal failure detail.

Redemptions are explicit ledger rows (`discount_cents`, `fare_cents`, `currency`, `status`). The
quote evaluation response exposes the explicit integer-cent discount breakdown; ride redemption
updates only the ride's explicit breakdown/`total_fare` snapshot and emits the breakdown in the
redemption record/outbox event, never silently folded into unrelated wire shapes.

### Navigation query

```text
GET /api/v1/navigation/route?from_lat=...&from_lng=...&to_lat=...&to_lng=...
```

Response shape:

```json
{
  "polyline": [{ "lat": 0, "lng": 0 }],
  "total_distance_m": 1234,
  "total_duration_s": 112,
  "total_ascent_m": 85,
  "total_descent_m": 40,
  "elevation_aware": true,
  "is_estimate": false
}
```

The three elevation fields are **additive and always present** (the apps ignore unknown keys):
`total_ascent_m` and `total_descent_m` are raw metres of climb/descent along the route, and
`elevation_aware` says whether the native engine actually used elevation on this response. The
**fail-flat contract**: when `elevation_aware` is `false` (elevation off, or the region's
coverage is missing/below the gate), `total_ascent_m` and `total_descent_m` are `0` **and must
not be trusted** as "the route is flat" — the route was simply computed without elevation.
`total_distance_m` and `total_duration_s` are unaffected by this feature.

`is_estimate` is `true` when the pickup/dropoff fall outside every imported routing region
(`ROUTING_SNAP_RADIUS_M` gate); the polyline is then the straight line between the pins and
the distance is the haversine of it.

**A route failure is always a `5xx`, never a `4xx`.** Two different situations are
deliberately kept apart: a gap in the imported road data — no imported region covers the
pins, or they are further than `ROUTING_SNAP_RADIUS_M` from any road — answers `200`
with `is_estimate: true` and a straight polyline, while a failure of the routing layer
itself (no road network imported, datasource or database unreachable) answers
`500 INTERNAL` with `"failed to calculate route"`. ⚠️ Only the 5xx half of that split is
pinned by a regression test today (`TestRouteCalculationFailureIs500Not4xx`,
`tests/error_contract_test.go:171`); the `is_estimate` half has a known defect under
repair, so an uncovered pin can currently surface as a `5xx` instead of an estimate. A
client must therefore treat `is_estimate` as a per-response flag it checks, not as a
promise the API makes for every out-of-coverage pin — and must still handle a `5xx` as
"no road route available".

The reason for the 5xx-not-4xx rule is the clients: a route outage misreported as a `4xx` is
indistinguishable from a legitimate client error. The Expo apps render the API geometry only:
`packages/mapkit/src/route.ts` (`routeStateFromResponse`) maps any failed request to
`{status:'error'}` with **no** polyline; an `is_estimate` answer keeps the API polyline, dashed and
behind a visible banner. `apps/rider/src/features/map/route.ts` and `apps/driver/src/features/trip/useDriverRoute.ts`
adapt the generated client's response to that state machine. The old Flutter clients (which drew
synthesized straight lines) were hard-deleted 2026-11-28; git history is the archive.

### Price estimates

`POST /api/v1/estimates/price` prices the ordered itinerary
`pickup → stops… → dropoff` and returns one estimate per vehicle class in
`{ "estimates": [ … ] }`. The fare amounts are **major currency units on this
JSON boundary**; the engine keeps integer minor units internally (scaled by the
currency's declared exponent) and rounds once, half-up, on the final total.

> **The `GET` route is removed** (hard cutover, no alias and no `Deprecation`
> header). A stale `GET /api/v1/estimates/price` answers **404**; only `POST`
> answers. The change lands in the same wave as the rider app.

Request body (the same coordinate/stops field names as `POST /rides`, so the two
cannot drift):

```json
{
  "pickup_lat": 9.9333,
  "pickup_lng": -84.0833,
  "dropoff_lat": 9.9400,
  "dropoff_lng": -84.1000,
  "vehicle_type": "sedan",
  "stops": [
    { "lat": 9.9350, "lng": -84.0900, "address": "optional" }
  ]
}
```

- `pickup_*`/`dropoff_*` are required and range-checked.
- `stops` is optional and ordered (array position **is** the visit order). Its
  element shape is the create-ride `stopRequest` (`lat`/`lng`/`address`); an
  absent coordinate is a `422` naming the stop, and a `kind` other than `"stop"`
  (or omitted) is rejected exactly as on create.
- `vehicle_type` is optional; omitted means all of `sedan|suv|luxury`; anything
  else is `422`.
- Both create and estimate enforce the **shared stop cap** `RIDE_MAX_STOPS`
  (default **8**, configurable). Above it → `422 VALIDATION_ERROR` with the
  human message `"a trip can have at most 8 stops"`. This is a **behavior change
  on `POST /rides`** too: more than 8 intermediate stops now gets a 422.
- A malformed body is `400 BAD_REQUEST`.

Response (additive only — every pre-existing field keeps its meaning):

```json
{
  "estimates": [
    {
      "vehicle_type": "sedan",
      "base_fare": 2.5,
      "distance_rate": 1.5,
      "time_rate": 0.4,
      "distance_fare": 3.71,
      "time_fare": 0.9,
      "surge_multiplier": 1.0,
      "total": 7.11,
      "region_id": "cr-sj",
      "currency": "USD",
      "demand_multiplier": 1.0,
      "supply_multiplier": 1.0,
      "grade_uplift_pct": 0.0,
      "is_estimate": false,
      "legs": [
        { "distance_m": 1650, "duration_s": 150, "distance_fare": 2.47, "time_fare": 0.60 },
        { "distance_m": 820,  "duration_s": 75,  "distance_fare": 1.24, "time_fare": 0.30 }
      ]
    }
  ]
}
```

`region_id`, `currency`, `demand_multiplier`, `supply_multiplier`,
`grade_uplift_pct`, `is_estimate` and `legs` are **additive**: an older client
ignores them. `region_id` names the pricing region that was used and `currency`
its ISO-4217 code. `surge_multiplier` is the unified conditions multiplier =
`demand_multiplier × supply_multiplier`, floored at `1.0` (pricing never
discounts below the authored tariff) and capped by `FARE_MAX_MULTIPLIER`
(default `3.0`). `grade_uplift_pct` is the climb uplift applied to the summed
distance leg.

`is_estimate` is `true` when the itinerary did not follow roads (a pin outside
every region, or a mixed/cross-region itinerary) and the price is over a
straight-line estimate; the default region's card then prices it.

`legs` is the **additive per-leg breakdown**, one entry per leg (`stops + 1`,
always at least one; the no-stop request yields a single leg equal to the whole
trip). Per the pricing model there is exactly **one** base fare, **one**
conditions multiplier and **one** grade uplift per estimate; the per-leg
`distance_fare`/`time_fare` are informational and **exclude** the base and the
multiplier, so `Σ legs.distance_fare == distance_fare`,
`Σ legs.time_fare == time_fare`, and
`total == round((base_fare + Σ legs.distance_fare + Σ legs.time_fare) × surge_multiplier)`.
A client must render `total`; the legs are **not** independently quotable and
there is **no per-leg rounding** (one half-up round on the trip total). The
per-leg breakdown is on this estimate response only, never on the booking
create/receipt payload.

Two rules a client must honour:

- **A region with no active rate card is a server configuration error** — the endpoint
  answers `500 INTERNAL` with `"failed to compute estimate"`, never a `4xx` and never
  another region's price. Treat it as an outage, not as a fixable request error.
- **`FARE_CURRENCY` is the deployment-wide expected currency** (`USD` by default). Every
  priced region's `currency`, active rate card's currency and tax/fee rule's currency must
  equal it; a mismatch is the same configuration error. Render the returned `currency` rather
  than assuming one, and use the currency's minor-unit exponent rather than assuming two
  decimals.

### Currency and minor-unit precision

Fare money is accounted in **integer minor units** with an explicit ISO-4217 currency; major-unit
values on the JSON boundary are derived once from the integer amount using the currency's declared
exponent. Supported codes are an explicit closed table (`internal/model/fare_money.go`):

- **0 decimals** — BIF, CLP, DJF, GNF, ISK, JPY, KMF, KRW, PYG, RWF, UGX, UYI, VND, VUV, XAF, XOF, XPF
- **2 decimals** — the common currencies (USD, EUR, GBP, CRC, MXN, BRL, …)
- **3 decimals** — BHD, IQD, JOD, KWD, LYD, OMR, TND
- **4 decimals** — CLF, UYW

`FARE_CURRENCY` is trimmed and uppercased (`eur` → `EUR`); an unset/blank value defaults to USD. Any
other code is **unsupported and fails closed**: config records the error and pricing refuses with a
configuration error (`500`), never an implicit 2-decimal assumption and never an FX conversion.
Receipts expose `receipt.breakdown.minor_unit_exponent` for exact rendering:
`major = minor / 10^exponent`.

## Platform and Utility

| Method | Path | Auth | Notes |
|---|---|---|---|
| POST | `/api/v1/sos` | Yes | Creates an SOS response payload, but it is not persisted |
| POST | `/api/v1/feedback` | Yes | Persists the feedback and echoes it, including the client `type` |
| POST | `/api/v1/devices` (alias `/api/v1/device-tokens`) | Yes | Upserts a push device token; a token is globally unique and moves to the account that registers it last |
| DELETE | `/api/v1/devices/:token` (alias `/api/v1/device-tokens/:token`) | Yes | Deactivates the caller's own token; idempotent |
| GET | `/api/v1/heatmap` | Yes | Stub |
| GET | `/api/v1/drivers/:id/location` | Yes | Returns current driver location |
| GET | `/api/v1/version` | No | App version metadata plus global opt-in `features` capabilities (`tips`, `pgrouting`, `promotions`; each `{enabled}`) |

### Feedback body

```json
{
  "type": "app_issue",
  "message": "The app crashed on the trip screen",
  "ride_id": "optional-ride-uuid"
}
```

`type` is optional (a client that omits it stores `""`). The response echoes the persisted row:

```json
{ "message": "feedback submitted", "feedback": { "id": "…", "type": "app_issue", "message": "…", "created_at": "…" } }
```

### Device body

```json
{
  "token": "device-token",
  "platform": "ios"
}
```

`platform` must be `ios`, `android`, or `web` (anything else is a 422). A device token identifies one install, so it is globally unique: registering a token that another account already holds **reassigns** it, and the previous account stops receiving its notifications. A push is only sent to a backgrounded client; a connected WebSocket still gets `ride.updated` live.

### SOS body

```json
{
  "lat": -23.5505,
  "lng": -46.6333
}
```

## Observability and Audit

Operational/admin surface (not rider-facing). Full configuration, metric
catalogue, alert runbooks and retention notes live in
`docs/observability-and-audit.md`.

### `GET /api/v1/admin/audit-logs`

Auth: `Authorization: Bearer <access_token>`; the caller must be an admin/support
actor carrying the explicit `audit:read` scope (`authz.CanReadAuditLogs`).
Riders and drivers — even with a stray scope — receive `403 FORBIDDEN`; missing
or invalid credentials receive `401 UNAUTHORIZED`.

Returns the append-only audit stream newest first, one cursor-paginated page at
a time. Every query filter is optional, exact-match and AND-combined:

| Query | Meaning |
|---|---|
| `actor_id` | Actor user id (`actor_id: null` rows are system actions) |
| `action` | Action name, e.g. `payment.refund.create` or `audit_log.read` |
| `resource_type` | Resource type, e.g. `payment` or `audit_log` |
| `resource_id` | Resource id |
| `request_id` | `X-Request-ID` of the audited request |
| `outcome` | Closed set: `success`, `denied`, `failure`, `system` |
| `from` / `to` | RFC3339 bounds on `created_at` (`from` inclusive, `to` exclusive; `to` must be after `from`) |
| `cursor` | Opaque `next_cursor` returned by the previous page |
| `limit` | Page size, default `50`, max `200` (larger values are clamped) |

Response `200`:

```json
{
  "entries": [
    {
      "id": "…",
      "actor_id": "…",
      "actor_role": "admin",
      "actor_scope": "audit:read",
      "action": "payment.refund.create",
      "resource_type": "payment",
      "resource_id": "…",
      "request_id": "…",
      "outcome": "success",
      "metadata": { "amount_cents": 100 },
      "created_at": "2026-12-28T00:00:00Z"
    }
  ],
  "next_cursor": "opaque-cursor"
}
```

- `entries` is always an array (possibly empty). `metadata` is always a sanitized
  JSON object: secret/card-shaped keys and values are redacted to `[REDACTED]`,
  never PAN/CVV/provider secrets.
- `actor_id` is `null` for system actions; `outcome` is the closed set
  `success | denied | failure | system`.
- `next_cursor` is omitted on the last page; pass it back as `?cursor=` for the
  next page. Keyset pagination on `(created_at, id)` is stable across inserts.
- Errors use the standard envelope: malformed `outcome`, non-positive or
  non-integer `limit`, non-RFC3339 `from`/`to`, `to <= from`, or a malformed
  `cursor` → `422 VALIDATION_ERROR`; missing/invalid credentials → `401
  UNAUTHORIZED`; non-admin/non-support or missing `audit:read` → `403 FORBIDDEN`;
  repository failure → `500 INTERNAL` without leaking the DB cause.

Audit writes are best-effort after the primary action commits: a failed audit
insert never rolls back or rewrites a successful primary response, but it is
never silent — the failure is logged and attached to the request error log with
`request_id` and increments `audit_write_failures_total`. The audit query itself
is audited (`audit_log.read` with `success`/`denied`/`failure`), recording the
calling actor and `request_id`.

### Observability env (`/metrics`, logs, traces)

- `LOG_FORMAT=text` (default) keeps the local `[LEVEL] msg key=value` shape;
  `LOG_FORMAT=json` emits one JSON object per log record (recommended in
  production). Invalid values fall back to `text`.
- `TRACE_SAMPLE_RATIO` (default `0.1`) bounds root-trace sampling in `[0,1]`;
  upstream W3C `traceparent` sampled decisions are honored. `X-Request-ID` is
  generated when absent and attached to logs, spans, audit rows and metric
  request labels (route template only, never raw path/query).
- `GET /metrics` (in-process Prometheus text exposition) is registered only when
  `METRICS_ENABLED=true` (default `false`). When enabled, a non-empty
  `METRICS_TOKEN` requires `Authorization: Bearer <token>` (constant-time
  comparison), otherwise `401 UNAUTHORIZED` in the standard error envelope.
- See `docs/observability-and-audit.md` for metric names/labels, tracing
  propagation, structured-log redaction and alert thresholds/runbooks.

## Admin and Support Operations

All routes below live under `/api/v1/admin`, require an authenticated JWT, enforce explicit
`internal/authz` scopes, and write audit rows for reads, mutations, denials and failures. Support
defaults to read scopes; admin has read+write. High-risk mutations require a non-empty `reason`
and an `Idempotency-Key` (header or body `idempotency_key`) and are idempotent/replayable; list
endpoints are bounded and cursor-paginated (`limit`, opaque `cursor`, `next_cursor`).

- **Rides:** `GET /admin/rides` (status/region/rider/driver/date filters), `GET /admin/rides/:id`
  (safe summaries/stops), `POST /admin/rides/:id/cancel`, `POST /admin/rides/:id/status`
  (`rides:read`/`rides:write`; admin override uses the atomic cancellation/state-machine/outbox
  paths).
- **Payments/ops:** `GET /admin/payments`, `GET /admin/payments/:id`,
  `GET /admin/payment-webhooks`, `GET /admin/payment-reconciliations`, plus existing
  `GET /admin/payments/ops-report`, `POST /admin/payments/reconciliation`,
  `POST /admin/payments/:id/refunds`, `POST /admin/payments/:id/disputes`,
  `PATCH /admin/payments/:id/disputes/:disputeId` (`payments:read`/`payments:write`; safe
  projections omit provider refs/failure detail/signatures/internal errors).
- **Users:** `GET /admin/users`, `GET /admin/users/:id` (masked contact fields/verification
  flags), `PATCH /admin/users/:id/status`, `PATCH /admin/users/:id/verification`
  (`users:read`/`users:write`, reason+idempotency, optional `expected_version` CAS, self-suspend
  blocked; never returns password hash/tokens/raw PII).
- **Audits:** `GET /admin/audit-logs` and `GET /admin/audit-logs/export` (CSV, `X-Next-Cursor`;
  `audit:read`).
- **Features:** `GET /admin/features` (`features:read`, admin/support) lists global feature-flag
  defaults (`features.<name>.enabled`). Flags are global-only; per-region override routes are
  removed (will be revisited later).
- **Catalog:** `GET/POST/PUT/archive` under `/admin/promotions`, `/admin/cancellation-reasons`
  (including `/versions`), and `/admin/cancellation-fee-policies`
  (`promotions:read|write`, `cancellations:read|write`; policy-neutral service hooks).

Rider/driver tokens are denied; foreign/unknown resources return hidden `404`; support writes are
denied even with stray scopes. Admin/support accounts are provisioned through existing JWT
role-claim/database rows (no account-provisioning API yet). Full schemas are in the OpenAPI 3.1
document and generated client.

## WebSocket

Endpoint: `GET /ws`

Auth: Bearer token required before upgrade.

### Client -> server messages

| Type | Notes |
|---|---|
| `ping` | Server replies with `{ "type": "pong" }` |
| `ride.accept` | Driver only; used to accept a dispatched offer |
| `ride.decline` | Driver only; used to decline a dispatched offer |

### Server -> client messages

| Type | Notes |
|---|---|
| `ride.offer` | Sent to connected drivers during dispatch |
| `ride.updated` | Sent on ride create, accept, cancel, status changes (including the automatic proximity `accepted -> driver_arrived`), completion, and a destination change. Completion carries additive `payment_status` (`pending`/`paid`/`failed`); payment-method changes and payment attempts do **not** emit a new event (HTTP response only) |
| `driver.location` | Sent to the rider during an active ride; carries the additive proximity fields below while the ride is `accepted` |
| `pong` | Reply to `ping` |

**Proximity arrival fields on `driver.location`** (additive; omitted when there is no `accepted`
active ride for the caller, so the legacy shape is unchanged otherwise):

| Field | Type | Meaning |
|---|---|---|
| `near_pickup` | bool | `true` once the driver has crossed into the nearby radius (default 300 m); stays `true` until the driver is past nearby + hysteresis (default 30 m), then clears. Omitted while `false` |
| `distance_to_pickup_m` | number | Straight-line (haversine) metres from the driver fix to the ride pickup. Omitted when `0` |

A backgrounded rider (no live `/ws` socket) instead gets a `ride.nearby` push the first time the
driver crosses into the nearby radius, and the usual `driver_arrived` push on arrival. Nearby is
advisory only: it **never** changes `ride.status`, which stays `accepted` until the arrive gate.

## Current Behavior Notes

- `POST /api/v1/auth/social` verifies a configured provider token; with no provider configured it answers `503 INTERNAL` ("social login is not configured") and it never promotes/links a non-rider account.
- `POST /api/v1/rides/:id/tip`, `GET/POST/DELETE /api/v1/rider/favorites*`, `GET/POST/DELETE /api/v1/rider/payment-methods*`, `GET/PUT /api/v1/rider/me/preferences`, `GET/POST /api/v1/rides/:id/payment*`, `GET/POST /api/v1/promotions*`, `GET /api/v1/places/*` and `GET /api/v1/rides/:id/receipt` are real persisted endpoints; they are not stubs.
- Remaining stub endpoints: `GET /api/v1/geo/isochrone`, `GET/POST /api/v1/driver/me/documents`, `GET/PUT /api/v1/driver/me/vehicle`, `GET /api/v1/heatmap`, and the placeholder driver queue/rider-info responses (`/api/v1/driver/rides/queue`, `/api/v1/driver/rides/:id/rider`).
- `POST /api/v1/rides` calculates fare using the current fare service, including distance, time, and surge heuristics. Payment fields are additive and `payment_status` is an accounting state (`pending`/`paid`/`failed`); with no processor configured, completed rides stay honestly `pending` and `POST /api/v1/rides/:id/payment/attempts` answers `503 PAYMENT_UNAVAILABLE` (non-retryable).
- Feature flags are **global-only** for now (on or off for every region together; per-region `region_features` overrides are not supported and will be revisited later). Tips/pgRouting/promotions are opt-in and default off (`FEATURE_TIPS_ENABLED=false`, `FEATURE_PGROUTING_ENABLED=false`, `FEATURE_PROMOTIONS_ENABLED=false`); check `GET /api/v1/version` `features.<name>.enabled` before showing capability UI. Disabled tips and promotions (`GET/POST /api/v1/promotions*`, `/api/v1/admin/promotions*`) answer `404 NOT_FOUND`.
- `POST /api/v1/driver/rides/:id/accept` and websocket `ride.accept` share one accept funnel: only the currently offered driver with an active parked offer may accept (no force-assign); no active offer → `404`, non-pending/already accepted → `409`, malformed ride id → `422`. Declines/expiries/cancellations close the offer with `ride.offer_closed`; failed accept emits `ride.accept_failed` with a public code.
- If dispatch finds no driver, the ride can move to `no_driver_available`.
- Driver arrival is automatic and server-owned: the `PUT /api/v1/geo/driver/location` hot path advances an `accepted` ride to `driver_arrived` when the driver is inside the arrive radius (env `GEOFENCE_*`, default 80 m), and emits the nearby fields on `driver.location`. Acceptance also evaluates proximity once from the last `driver_positions` fix when it is SQL-side fresh (`GEOFENCE_ACCEPT_FIX_MAX_AGE_S`, default `60`; unset/empty → `60`, garbage/non-finite/`<=0` disables accept-time evaluation); arrive-only, no nearby-state mutation, and lost races never fail the accept. `POST /api/v1/driver/rides/:id/notify-arrival` was removed; `PUT /api/v1/driver/rides/:id/status` stays as the manual override.
- Backgrounded push is best-effort: `POST /api/v1/devices` registers the token, and ride status changes (`driver_arrived`, `in_progress`, `completed`, `cancelled`) are pushed only when the rider has no live `/ws` socket. A push that cannot be delivered is logged and never fails the ride transition. With no provider credentials configured the default is a log-and-continue no-op.

## Recommended Rider Flow

1. Register or login.
2. Connect to `GET /ws` with the access token.
3. Update rider location if needed.
4. Request a ride with `POST /api/v1/rides` (optionally linking a `payment_method_id`).
5. Wait for `ride.updated` and `driver.location` websocket events.
6. Track the ride with `GET /api/v1/rides/current` or `GET /api/v1/rides/:id`; change or unlink the payment method before/while recovering payment with `PUT /api/v1/rides/:id/payment` and retry with `POST /api/v1/rides/:id/payment/attempts`.
7. Rate the ride after completion.
8. Optionally record a tip with `POST /api/v1/rides/:id/tip` when the `tips` feature is enabled.
