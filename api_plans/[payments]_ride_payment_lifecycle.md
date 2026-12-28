---
tag: payments
status: open
depends_on: ["landed [errors] HTTP contract (api_plans/STATUS.md)", "[payments]_rider_payment_methods.md"]
---

# API: Ride payment lifecycle

> **Under hardening:** the pre-release follow-up chain `01_[payments]_payment_money_safety.md` →
> `02_[payments]_payment_security_correctness.md` → `03_[payments]_payment_contract_sync.md` →
> `04_[payments]_payment_cleanup_rollout.md` replaces the route shapes below with
> `PUT /rides/:id/payment` and `POST /rides/:id/payment/attempts` (see stage 03) and closes the
> open payment issues listed in `api_plans/STATUS.md` #27–#42.

## Goal

Make the ride model actually use the rider-owned `PaymentMethod` rows: link a method explicitly when
a ride is requested, let the rider change it while the ride is still open (or after a failed
payment), and record payment attempts honestly — no fake charge provider, no fabricated `paid`.

## Contract

- `POST /api/v1/rides` accepts additive optional `payment_method_id` (UUID):
  - omitted/empty/null keeps the backwards-compatible no-method ride (`payment_method_id: null`);
  - a malformed UUID is `422 VALIDATION_ERROR`;
  - a missing or other-rider-owned id is `404 NOT_FOUND "payment method not found"` (same rule as
    tipping; never leak whether another rider owns the id).
  - new rides start with `payment_status: "pending"`.
- Ride JSON (`model.Ride`) is additive and always carries:
  - `payment_method_id` (nullable UUID),
  - `payment_status` (`pending` | `paid` | `failed`),
  - `payment_paid_at`, `payment_failed_at`, `payment_failure_reason`.
- `PUT /api/v1/rides/:id/payment-method` with `{"payment_method_id":"<uuid>"}`:
  - rider-owned ride only (missing/other rider answer `404 NOT_FOUND`);
  - allowed while `status ∈ {pending, accepted, driver_arrived, in_progress}`, and on any ride whose
    `payment_status == "failed"` (so a declined completion can be recovered);
  - completed/cancelled rides without a failed payment answer `409 CONFLICT`;
  - malformed/missing id `422 VALIDATION_ERROR`; foreign/unknown id `404 NOT_FOUND`;
  - success resets the lifecycle to `pending` and clears paid/failed timestamps and failure reason.
- `POST /api/v1/rides/:id/payment/retry` (rider, completed ride only):
  - already-paid or non-completed rides answer `409 CONFLICT "payment cannot be retried"`;
  - a ride without a payment method answers `409 CONFLICT`;
  - with no external processor configured it answers `503 PAYMENT_UNAVAILABLE` — never a fake
    success;
  - otherwise the optional `service.PaymentProcessor` charge seam is invoked once: success writes
    `paid` + `payment_paid_at`; a decline writes `failed` + public-safe `payment_failure_reason` and
    is returned on the ride (the endpoint itself is the recorded outcome).
- On the `completed` transition, if a processor is configured and the ride has a payment method, the
  same charge seam runs after the final fare is known. A decline records `failed` without undoing
  completion or the driver earnings credit; the completion response/broadcast carries the outcome
  (`websocket.RideUpdateData.payment_status`). A failure to *persist* the outcome is treated like a
  failed write and answers 5xx.
- Default production wiring has `PaymentProcessor == nil`: no charge is attempted and rides stay
  `pending` honestly until a provider is introduced.
- `DELETE /api/v1/rider/payment-methods/:id` answers `409 CONFLICT` when the method backs an active
  ride (`pending`/`accepted`/`driver_arrived`/`in_progress`) or an unresolved `failed` payment;
  completed/cancelled rides keep history through `ON DELETE SET NULL`.

## Schema / implementation

- Migration **027** adds `rides.payment_method_id UUID REFERENCES rider_payment_methods(id) ON DELETE
  SET NULL`, `payment_status TEXT NOT NULL DEFAULT 'pending' CHECK (payment_status IN
  ('pending','paid','failed'))`, `payment_paid_at`, `payment_failed_at`,
  `payment_failure_reason TEXT NOT NULL DEFAULT ''`, plus an index on `payment_method_id`.
- `PaymentMethodRepository.FindByRiderAndID` is the ownership check; `RideRepository` gains
  `UpdateRidePaymentMethod` (atomic reset to pending) and `UpdateRidePaymentStatus` (fixed SQL
  switch per status).
- `service.RideService` owns validation/state rules (`UpdatePaymentMethod`, `RetryPayment`,
  `processPayment`); `handler.RideHandler` maps errors to the standard envelope; `router` wires the
  repository and optional processor via `WithPaymentProcessor`.
- Tests: `tests/ride_payment_test.go` covers create linking/ownership/validation, update rules,
  delete conflict, completion failure recording, retry success/already-paid, and no-processor 503.

## Verification

```bash
gofmt -w internal tests && go vet ./...
go test -count=1 ./...
make lint
npm run api:check
# DB-backed: make test-integration
```
