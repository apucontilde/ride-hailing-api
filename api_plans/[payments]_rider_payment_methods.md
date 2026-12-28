---
tag: payments
status: open
depends_on: ["landed [errors] HTTP contract (api_plans/STATUS.md)"]
---

# API: Rider payment methods

## Goal

Replace the `StubPayment` responses at `GET/POST/DELETE /api/v1/rider/payment-methods` with
persisted, rider-scoped, non-sensitive payment-method metadata. No external charge provider is
introduced here; the rider app must never assume a charge happened.

## Contract

- `GET /api/v1/rider/payment-methods` → `200 {"payment_methods": [PaymentMethod...]}` scoped to the
  authenticated rider (newest first). Empty list is `[]`, never `null`.
- `POST /api/v1/rider/payment-methods` body:
  `{"method_type":"card"|"wallet","brand":"visa","last4":"4242","exp_month":12,"exp_year":2028}`.
  - `method_type` required; `brand` optional (trimmed, max 32); `last4` exactly 4 digits for card;
    `exp_month` 1..12 and `exp_year` current year or later for card; wallet methods accept optional
    brand/last4/expiry.
  - Never accept/store/serialize a full PAN, CVV, or provider secret. Reject unknown fields or
    malformed values with `422 VALIDATION_ERROR` naming the public field.
- `DELETE /api/v1/rider/payment-methods/:id` → `200 {"message":"payment method deleted"}` when the
  row belongs to the caller; another rider's id and an unknown id both answer `404 NOT_FOUND`. A
  method still backing an active ride or an unresolved failed payment answers `409 CONFLICT` rather
  than silently unlinking the ride.
- Responses use `id`, `method_type`, `brand`, `last4`, `exp_month`, `exp_year`, `created_at`
  (UUIDs/JSON strings). No card network tokenization or charging is in scope.

## Schema / implementation

- Migration 025 creates `rider_payment_methods (id UUID PK DEFAULT gen_random_uuid(), rider_id UUID
  NOT NULL REFERENCES riders(user_id) ON DELETE CASCADE, method_type TEXT NOT NULL CHECK
  (method_type IN ('card','wallet')), brand TEXT NOT NULL DEFAULT '', last4 TEXT NOT NULL DEFAULT '',
  exp_month INTEGER, exp_year INTEGER, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())` plus an
  index on `(rider_id, created_at DESC)`.
- Repository methods are rider-scoped on every query; handlers live with the existing rider/platform
  handlers, wired through `router.SetupWithRepos` with an injectable option for db-less tests.
- Error mapping follows `handler.fail`/`respondRepo`: validation 422, missing 404, repository/write
  failure 500 with a public operation-specific message; never leak driver text.

## Ride linkage

Ride creation links these methods through `payment_method_id`, and the payment lifecycle/update/
failed-payment rules live in `[payments]_ride_payment_lifecycle.md` (migration 027).

## Verification

```bash
gofmt -w internal && go vet ./...
go test -count=1 ./...
make lint
# DB-backed: make test-integration
```
