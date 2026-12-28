---
tag: payments
status: open
depends_on: ["landed payment stages 01–04 (api_plans/STATUS.md [payments])"]
---

# API: Payment domain model, ledger, webhooks, and reconciliation (stage 05)

## Goal

Move payments out of ride-transition fields into a first-class, auditable payment domain. Stages
01–04 establish atomic attempts and a coherent API; this plan makes payments production-grade.

## Domain model

- **Payment** — one logical obligation for a ride (or cancellation fee / tip), with
  `amount_cents BIGINT NOT NULL`, `currency TEXT NOT NULL`, `status` and explicit lifecycle
  timestamps. Amounts are integer minor units everywhere in persistence/domain code; only API
  presenters convert to major units for display.
- **PaymentAttempt** — existing hardened attempts point at a payment; persist provider,
  provider idempotency key, provider charge/event id, failure code, and attempt driver.
- **PaymentLedgerEntry** — append-only immutable accounting rows (`payment_id`, `ride_id`,
  `entry_type` = authorization/capture/refund/chargeback/fee/tip/adjustment, signed integer
  `amount_cents`, currency, provider reference, idempotency key, created_at, actor). Never update or
  delete ledger rows; corrections are compensating entries.
- **Refund / Dispute / Chargeback** records link to payments and provider events; partial refunds
  are supported. Chargebacks can reverse ledger captures without mutating history.
- **WebhookEvent** — verified provider callback log keyed by provider event id (unique), payload
  hash, signature/timestamp validation, received/processed timestamps, retry/error state.
- **ReconciliationRecord** — provider settlement/batch lines matched to attempts/ledger entries;
  unmatched/mismatched outcomes are actionable and observable.
- **Cancellation fee / tip** records use the same ledger and idempotency rules. Tips remain
  accounting-only until a provider integration explicitly charges them.

## Failure and lifecycle policy

Make these states unambiguous and test them:

- **After completion payment fails:** completion remains final; the payment/ride status becomes
  `failed`; an explicit retry creates a new attempt (stage 01/03 behavior); driver earnings are not
  silently reversed (adjustments go through the ledger).
- **Rider has no payment method:** completion records `pending` with no method / no attempt
  (or an explicit non-chargeable state if chosen in the final decision); the rider can attach a
  method and create an attempt later. It must not fabricate `paid`.
- **Payment method deleted:** active/processing attempts are protected; historical attempts keep a
  method snapshot (type/brand/last4) so deletion does not erase payment history. Attempt FKs use
  `ON DELETE SET NULL` only after snapshotting.
- **Provider timeout/unknown outcome:** attempt remains recoverable using the same provider
  idempotency key; never start a second charge for an unresolved attempt.

## APIs and tooling

- Add rider-owned read endpoints for payment/attempt/ledger status (for example
  `GET /api/v1/payments/:id` and an additive ride payment summary), with centralized authorization
  from `[auth]_object_authorization.md`.
- Add provider webhook endpoint(s) with raw-body signature verification, timestamp/replay checks,
  unique provider event idempotency, and no authentication shortcut that exposes tenant data.
- Add refund/chargeback/dispute operations through admin/ops authorization; public riders see only
  their own outcomes. Keep all writes idempotent and ledger-backed.
- Receipts read ledger-derived totals; never compute accounting from floats or mutate the final
  charge in place.
- Add reconciliation command/job and admin reporting hooks; structured metrics/alerts for failed
  webhooks, unmatched settlements, and unresolved processing attempts.

## Schema / implementation

- Add append-only migrations for payments, payment attempts linkage, ledger, refunds/disputes,
  webhook events, reconciliation, and cancellation-fee/tip linkage. Backfill existing ride payment
  columns/attempts before removing or deprecating duplicate fields (unreleased migrations must stay
  append-only).
- Introduce a payment service/repository boundary independent of `RideService`; ride completion
  emits/records a payment obligation through a transactional boundary (with the outbox plan for
  notifications).
- Persist integer cents in every new column; convert legacy float fares once at the migration
  boundary with documented rounding and tests. Do not add new float money columns.
- Provider adapter interface: authorize/capture/refund/void/webhook verification/status lookup,
  with explicit context deadlines and idempotency keys; fake adapters for tests.

## Verification / acceptance

- Migration + DB integration tests for ledger immutability, partial refunds/chargebacks, unique
  webhook idempotency, reconciliation mismatch detection, and integer-cent rounding boundaries.
- Contract tests: unauthorized payment reads are 404/denied, webhook signatures are required,
  duplicate events do not double-apply ledger entries, and failed payments never become paid.
- `go test -count=1 ./...`, `make test-integration`, `make lint`, `npm run api:check` green after
  contract/client regeneration.

## Open decisions to confirm before implementation

- Provider/vendor selection and settlement/reconciliation file formats.
- Whether cancellation fees are automatic or driver-discretionary and which states trigger them.
- Whether tips are ever charged or remain accounting-only.
