---
tag: payments
status: open
depends_on: ["[payments]_ride_payment_lifecycle.md", "landed [errors] HTTP contract (api_plans/STATUS.md)"]
---

# API: Payment money safety and attempts (stage 01)

## Goal

Close open API issues **#27, #28, #40**: make payment processing atomic and idempotent, serialize
payment-method update/delete against completion, and add DB-backed integration tests for the real
SQL paths. This is the foundation for the later security, contract, and cleanup stages.

## Decisions

- Payment processing uses a durable `payment_attempts` record with a **CAS state machine**:
  `pending → processing → paid | failed`.
- The provider call is made **outside** any long-running DB transaction. An attempt is claimed and
  its stable provider idempotency key is persisted **before** calling the provider; retry/recovery of
  a non-terminal attempt reuses that key and never creates a second concurrent attempt.
- `PaymentProcessor` receives a `context.Context` deadline (config `PAYMENT_CHARGE_TIMEOUT`, sane
  default) plus an attempt/charge request carrying the stable idempotency key:
  `Charge(ctx context.Context, req ChargeRequest) (ChargeResult, error)`.
- Completion remains non-blocking for ride state: a decline is recorded as `failed` without undoing
  completion or the driver earnings credit. Persistence failures remain 5xx (failed write never
  answers success).
- Public failure values are fixed codes, not raw provider errors; raw errors are logged server-side
  only (full enum validation lands in stage 02).
- Explicit retry creates a new attempt (`POST /rides/:id/payment/attempts` is finalized in stage 03;
  stage 01 can keep the current public route path while wiring it to the attempt service).

## Schema

Add the next append-only migration (for example `028_payment_attempts.up.sql`; `.down.sql` is
documentation only). Do not edit applied migrations `025`/`027`.

`payment_attempts`:

- `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`
- `ride_id UUID NOT NULL REFERENCES rides(id) ON DELETE CASCADE`
- `rider_id UUID NOT NULL REFERENCES users(id)`
- `payment_method_id UUID REFERENCES rider_payment_methods(id) ON DELETE SET NULL`
- `status TEXT NOT NULL CHECK (status IN ('pending','processing','paid','failed'))`
- `amount_cents BIGINT NOT NULL CHECK (amount_cents > 0)` and `currency TEXT NOT NULL` (integer
  cents at the payment-domain boundary; convert the ride's major-unit fare once at the boundary;
  do not persist new float money columns)
- `provider_idempotency_key TEXT NOT NULL UNIQUE`
- `provider_charge_id TEXT NOT NULL DEFAULT ''`
- `failure_code TEXT NOT NULL DEFAULT ''`
- `failure_detail TEXT NOT NULL DEFAULT ''` (server-only/audit; never serialized to the rider)
- `created_at`, `started_at`, `finished_at` timestamps (`finished_at` nullable)
- Partial unique index `ON payment_attempts(ride_id) WHERE status IN ('pending','processing')` so
  at most one active attempt exists per ride.
- Index on `(ride_id, created_at DESC)` for history/read paths.

## Scope boundary (parallelization)

- **Owns:** payment-attempt schema/model/repository, payment CAS/locking, provider seam, and DB-backed
  integration tests for these paths.
- **Does not change:** public route names (`PUT /rides/:id/payment-method` and
  `POST /rides/:id/payment/retry` stay wired to the new service until stage 03), OpenAPI/generated
  client, `RIDER_API_GUIDE.md`, or app code.
- **Do not edit:** `api_plans/` status/plan docs (stage 04 reconciles them); do not revert unrelated
  worktree changes.
- **Ledger/currency follow-up:** durable payments, immutable ledger entries, integer-cents
  accounting, refunds/webhooks, and reconciliation are owned by `05_[payments]_payment_domain_model.md`;
  stage 01 remains the attempt/CAS safety foundation and must keep payment logic in a payment-domain
  seam outside ride transition branching, passing integer `amount_cents`/currency on attempts.
- **Architecture context:** read `05_[payments]_payment_domain_model.md`, `[auth]_object_authorization.md`,
  `[consistency]_conditional_transitions_and_outbox.md`, `[contract]_openapi_errors_and_idempotency.md`,
  and `[ops]_observability_and_audit.md` before implementing; do not implement their full scope in
  stage 01, but do not block their seams (authorization checks on handlers, conditional writes,
  outbox-ready events, structured errors).

## Implementation

1. **Model/repository**: add `PaymentAttempt` model + repository with:
   - `CreateOrClaimAttempt` / `ClaimAttempt` using a ride row lock and/or conditional SQL; return an
     existing active attempt only when it is safe to reuse its idempotency key, otherwise a typed
     `ErrPaymentAttemptInProgress` (mapped to `409 CONFLICT`).
   - `FinalizeAttempt` that updates the attempt terminal status + `provider_charge_id`/`failure_code`,
     and updates `rides.payment_status` **conditionally** so an old attempt cannot overwrite a later
     payment-method reset or a different attempt.
   - `FindAttemptsByRide`/latest-attempt helper if needed for retry/recovery.
2. **Method update locking (#28)**: replace read-then-write `UpdatePaymentMethod` with a transaction
   that `SELECT ... FOR UPDATE` locks the ride row, checks rider ownership + allowed status, rejects
   while an attempt is `pending`/`processing`, verifies method ownership, and updates the ride +
   clears payment outcome in one transaction. `UpdateRidePaymentMethod` must be conditional/typed,
   not an unconditional `WHERE id=$2`.
3. **Delete locking (#28)**: wrap `DeletePaymentMethod` in a transaction; lock the owned
   `rider_payment_methods` row `FOR UPDATE`, check in-use references, then delete. In-use predicate:
   any active ride (`pending`, `accepted`, `driver_arrived`, `in_progress`) **or** any ride with
   `payment_status IN ('pending','failed')` referencing the method. Return `409 CONFLICT` when in
   use.
4. **Completion atomicity (#27)**: make the completion status write conditional on the expected prior
   status where payment processing is triggered (or otherwise guarantee only one caller can claim
   the completion attempt). Create/claim the payment attempt before calling the provider. On
   provider success/failure, finalize the attempt and conditionally update the ride. Do not hold a
   DB transaction across the provider call.
5. **Provider seam**: replace `PaymentProcessor.Charge(ride, methodID) error` with a context-aware
   request/result interface. Keep production default `nil` (honest `pending`); tests inject fakes.
   Define typed provider failure reason (`PaymentFailureError`/result failure code) and map unknown
   errors to a generic safe code while logging the raw error.
6. **Mocks/tests**: update `MockRideRepo` and add attempt-repo mocks; make
   `MockRideRepo.UpdateRidePaymentStatus` consume `SetFailNext` so persistence-failure branches are
   testable. Add DB-backed integration tests (`-tags=integration`) for:
   - migration/schema/unique partial index behavior;
   - two concurrent attempt claims → exactly one provider call;
   - concurrent retry/completion and method-change-vs-attempt finalization;
   - expired/processing attempt reuse (same idempotency key) and persistence failure;
   - delete-vs-link race and delete while in-use.

## Acceptance criteria

- Concurrent retries/completions cannot invoke two provider charges for one active attempt.
- A provider success followed by a DB failure cannot be silently re-charged with a new key; recovery
  reuses the existing attempt/key or returns conflict.
- Method update/delete are serialized with ride completion and payment attempts.
- `go test -count=1 ./...`, `go vet ./...`, and `make test-integration` (when Postgres is available)
  pass; new integration tests fail without the real schema.

## Verification

```bash
gofmt -w internal tests && go vet ./...
go test -count=1 ./...
make lint
# with Postgres:
make test-integration
```
