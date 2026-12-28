---
tag: tips
status: open
depends_on: ["landed [errors] HTTP contract (api_plans/STATUS.md)", "[payments]_rider_payment_methods.md"]
---

# API: Rider tip on a completed ride

## Goal

Replace the `POST /api/v1/rides/:id/tip` payment-integration stub with a recorded, idempotent tip
on a completed ride. This is an accounting record only; no external charge/payout provider is
introduced (the payment-method work is a separate prerequisite for future charging).

## Contract

- `POST /api/v1/rides/:id/tip` body `{"amount":12.5,"payment_method_id":"<optional uuid>"}` where
  `amount` is a positive finite major-unit amount in the ride's fare currency (capped at a
  documented sane maximum, default 10000 major units) and `payment_method_id`, when present, must
  belong to the calling rider. Reject missing/invalid amounts with `422 VALIDATION_ERROR`.
- Rider-only and owner-only: a missing/other rider's ride is `404 NOT_FOUND`; a ride not in
  `completed` is `409 CONFLICT`; an already tipped ride with a different idempotency key returns the
  stored tip (idempotent read-modify-write) rather than double-charging. Honor the existing
  `Idempotency-Key` middleware/header.
- Response `200 {"tip": {"id","ride_id","amount","currency","created_at"}}`; a failed write never
  answers success.
- `GET /api/v1/rides/:id/receipt` may include an additive `tip_amount` only; it must not silently
  alter the stored final charge. No fake payment provider is called.

## Schema / implementation

- The persisted tip is ledger/accounting-only and is expected to migrate into the payment ledger
  model (`05_[payments]_payment_domain_model.md`) with integer cents; tipping is opt-in through
  `[features]_opt_in_feature_flags.md` (feature key `tips`).
- Migration 025/026 adds `ride_tips (id UUID PK, ride_id UUID UNIQUE NOT NULL REFERENCES rides(id)
  ON DELETE CASCADE, rider_id UUID NOT NULL REFERENCES users(id), payment_method_id UUID NULL
  REFERENCES rider_payment_methods(id) ON DELETE SET NULL, amount DOUBLE PRECISION NOT NULL CHECK
  (amount > 0), currency TEXT NOT NULL DEFAULT 'USD', created_at TIMESTAMPTZ NOT NULL DEFAULT
  NOW())`; the unique ride id makes double-tip impossible at the database level.
- Repository/service validates ownership/status/amount in a transaction; handler maps not-found/
  conflict/write failures through the standard `fail`/`respondRepo` envelope.
- Keep the route in `internal/router/router.go`; add tests for validation, ownership, non-completed
  rides, idempotent retry, and write-failure 500.

## Verification

```bash
gofmt -w internal && go vet ./...
go test -count=1 ./...
make lint
# DB-backed: make test-integration
```
