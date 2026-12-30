---
tag: payments
depends_on:
  - "landed payment lifecycle + payment domain ledger + driver earnings ledger (api_plans/STATUS.md)"
status: open
---

# API: Cash ("pay driver directly") payment method + driver payment-received confirmation + earnings split

> **Status: OPEN — chain head (owner decisions 2026-12-29; review decisions resolved 2026-12-30).**
> This is the unnumbered `payments` chain head; the rider and driver app plans depend on it. Product
> intent: a rider can choose **Cash** (or explicitly select it as default), rider and driver settle
> directly, and the platform does **nothing** with the money except record that the driver confirmed
> receipt.
>
> **Review revision (2026-12-29, decisions resolved 2026-12-30):** contract, transaction,
> migration, projection, earnings, wire/client, and test findings from adversarial review are
> applied below. Nothing is landed until implemented, adversarially reviewed, and condensed into
> `api_plans/STATUS.md`.

## Owner decisions (2026-12-29 — do not re-litigate)

- **Terminology:** UI label **"Cash"**, supporting copy **"Pay the driver directly. The app only
  records that payment was received."** Internal/API key is `cash`. Do not show or introduce
  "self-settled" in UI, API fields, plan copy, or selectors.
- **Default:** a rider's server-confirmed default saved card still wins; when there is no saved
  default, **Cash** is the default. "No payment method" is removed as a product concept. Cash is
  always selectable, including when a saved default card exists.
- **No synthetic saved-method row:** Cash is not stored in `rider_payment_methods` and does not
  participate in the rider's default-method flag.
- **States:** one pending state. A cash ride is `payment_status = pending` from request through
  completion until the assigned driver confirms receipt; confirmation moves it to
  `payment_status = paid` (UI "Payment received"/confirmed). There is no rider confirmation step
  and no "pending confirmation" second state beyond pending awaiting the driver.
- **Confirmation actor:** the assigned driver confirms receipt (from the completion window or
  later from Trip History). No processor/provider/charge attempt exists for cash.
- **Earnings:** cash earnings are recorded for reporting and shown as pending vs confirmed, but
  are **excluded from the withdrawable balance** (the driver already holds the cash).

## Resolved owner decisions (2026-12-30)

1. **Completed-ride payment method changes:** **no payment-method switch after completion** (any
   card/wallet/Cash transition). Keep card/wallet recovery before completion; update
   `RidePaymentMethodChangeAllowed`/authz/repo/mocks/tests/docs accordingly.
2. **Legacy method column:** use `NOT NULL DEFAULT 'cash'` **with mandatory local DB reset**;
   migration guards against silently mislabeling existing non-fresh rows (fail fast with reset
   message). Every new explicit create/update writes `cash`/`card`/`wallet` snapshot.
3. **Rollout/default resolution:** **explicit Cash only** — create/update requests must explicitly
   supply saved `payment_method_id` or `payment_method_type:'cash'`; omitted/null/both/invalid are
   `422`. The rider app resolves its saved default card else Cash from `GET /payment-methods` and
   sends the explicit choice; no server implicit default lookup is required.
4. **Zero-fare / missing obligation/earning:** confirmation ensures/validates the `ride_fare`
   obligation from locked final fare inside its tx; zero-net-fare Cash marks paid with no
   ledger/earning row; missing/prior-credit-failure returns retryable 5xx, never partial `paid`.
5. **Earnings formulas:** `cash_total_cents = cash_pending_cents + cash_confirmed_cents` (exclude
   reversed/adjustments); `confirmed` status restricted to `kind='ride_earning' AND
   settlement_type='cash'`; `available_cents`/withdraw platform-only; `pending_cents` platform-only;
   month/lifetime include platform+cash with docs.
6. **Audit/outbox/adjacent obligations:** confirmation tx uses `OutboxService.EnqueueTx` +
   `AuditService.RecordTx` (fully atomic, event `payment.cash_received` aggregate payment/ride,
   deterministic dedup key); admin Cash refunds/disputes rejected `409`; Cash tips/cancellation-fee
   obligations are not created and remain card/platform-only (no Cash retry).
7. **Validation matrix:** explicit `payment_method_type` case/whitespace strict; `"cash"` only
   valid type on create/update (saved methods are `payment_method_id` UUID); empty/null/unknown/both/
   neither → `422 VALIDATION_ERROR` with public field names; `PUT payment_method_id:null` is
   invalid (never Cash); custom `UnmarshalJSON` presence-tracks both fields; audit action
   distinguishes Cash selection from unlink.
8. **Confirmation response/versioning:** `200 {"ride": driverSafeRide, "stops": …}` (existing
   `RideResponse` envelope), bump `rides.version` + echo `X-Entity-Version` on transition; replay
   returns current ride/version idempotently without bump; optional `expected_version` follows
   existing guarded-write convention.
9. **Receipt method source:** add additive `payment_method_type` to rider `RideReceiptPayment`
   (completed receipt payment summary) so rider receipt surfaces drive Cash labels/status from the
   API receipt payload; driver receipt remains without rider payment summary.
10. **Non-completed/legacy UI, prompt/total/copy, stories/E2E** are app-plan decisions resolved in
    `rider_app_plans/01_[payments]_rider_request_cash_payment_picker.md` and
    `driver_app_plans/01_[payments]_driver_payment_received_history_earnings.md`.

## Contract

### 1. Payment-method representation and migration 051

- Add `internal/database/migrations/051_cash_direct_payment_received.up.sql` (fresh-start append-only;
  `.down.sql` documentation only; next after `050`).
- Add `rides.payment_method_type TEXT NOT NULL DEFAULT 'cash' CHECK (payment_method_type IN
  ('cash','card','wallet'))`. Add `CHECK (payment_method_type <> 'cash' OR payment_method_id IS NULL)`
  so Cash never carries a saved method id. **Guard local DBs:** migration 051 runs a prerequisite
  check that fails with an explicit reset instruction if existing `rides` rows would be silently
  relabeled (e.g. any existing non-fresh row/method-id data under the old schema); document that
  local/dev DBs must be reset before applying this fresh-start migration. Every new/create/update
  path explicitly snapshots `cash`/`card`/`wallet` (saved method row actual type), so deleting a
  saved method later (`ON DELETE SET NULL`) cannot rewrite history.
- Add additive `payment_method_type` to ride JSON (`internal/model/ride.go`) and `rideColumns`
  explicit SELECT list (`ride_repo.go:22-39`), `CreateRide` INSERT (`:169-184`), all `RETURNING *`
  scans. Admin `AdminRideListItem` stays coordinate-free; for payment type, keep admin
  projection explicit/documented (add additive type to admin detail only if admin UI needs it;
  do not silently drop model field from JSON contract).
- Driver-safe projection (`driverSafeRide`/`driverSafeRides` `handler/ride.go:395-412`): expose
  `payment_status`, `payment_paid_at`, `payment_method_type`, and existing public
  `payment_failure_reason` code behavior (public failure code remains allowed; keep stripping
  method id/brand/last4/provider/failure detail). Deliberately expose `pending` + `cash` to assigned
  driver so confirmation UI works; update `DriverPaymentStatus`/policy comments/tests if used for
  visibility. Ensure every driver ride path uses the projection (current/detail/history/cancel/
  status/pass-stop).
- No new WS payment frame (preserve “no payment WS broadcasts”); clients converge from response
  and conditional GET reads (ride detail/history/receipt/earnings). Routing plan separately adds
  snapped coordinates to WS `PlaceInfo` (not payment fields).

### 2. Request / change payment method (`POST /api/v1/rides`, `PUT /api/v1/rides/:id/payment`)

- **Explicit Cash only (resolved):**
  - `POST /api/v1/rides` must supply exactly one of optional saved `payment_method_id` (owned saved
    UUID; foreign/unknown hidden `404 NOT_FOUND`) **or** `payment_method_type: 'cash'`. Omitted
    both, both supplied, empty/whitespace/null/unknown type, or invalid UUID → `422
    VALIDATION_ERROR` with public field names. Do **not** add server default lookup; rider resolves
    saved default card else Cash client-side from `GET /payment-methods` and sends the explicit
    choice. Saved method snapshots that row's actual `card`/`wallet` type into
    `rides.payment_method_type`.
  - `PUT /api/v1/rides/:id/payment` must supply exactly one of saved UUID or
    `payment_method_type:'cash'`; `payment_method_id:null`, omitted, both, invalid type/empty →
    `422`. Use custom `UnmarshalJSON` presence tracking (`handler/ride.go:104-142,609-613`).
  - **No payment-method switch after completion (resolved):** reject any method change on a
    completed ride (`409 CONFLICT` public message) in `RidePaymentMethodChangeAllowed`/service/
    repo/authz/mocks; remove/disable related completed-ride recovery tests/docs. Active/pre-completion
    version/lock/attempt rules stay unchanged; switching updates snapshot in same locked write and
    audit action distinguishes Cash selection (not `unlink`).
- `POST /rides/:id/payment/attempts` is saved-method/card-only: Cash rejected with fixed public
  `409 CONFLICT` message (e.g. `Cash rides are paid directly to the driver; card payment attempts are not allowed.`),
  no attempt/provider/ledger/fake paid. Document exact code/message in handler tests +
  `RIDER_API_GUIDE.md`; enforce in direct `chargeAttempt`, `RetryPayment`, `CreatePaymentAttempt`
  whenever `payment_method_type='cash'` even if a method id exists.
- Idempotency fingerprint hashes normalized JSON bodies
  (`middleware/idempotency_fingerprint.go:20-78`); add replay/conflict tests for new fields.
- `EnsurePaymentRequest` (`repository/payment_domain_repo.go:19-27`) has no method type; extend
  request/SQL to carry/persist locked ride `payment_method_type` snapshot, preserve card snapshot
  when saved method row deleted, and update method-change sync (`ride_repo.go:904-918`) to write
  `method_type='cash'`/clear brand/last4 for Cash (pre-completion only). Define Cash shape in
  `PaymentPublicView.Method` (`handler/payment_domain.go:219-240`; avoid empty brand/last4 object).

### 3. Completion obligation (Cash)

- In `PaymentService.ProcessCompletionPayment` (`service/payment.go`), ensure `ride_fare` obligation
  for completed Cash ride with `method_type='cash'`, `payment_method_id IS NULL`, `provider=''`,
  amount/currency from final fare, status `pending`; never call `chargeAttempt`/provider for Cash
  even with adapter configured. `rides.payment_status` stays pending; no `payment_attempts` row.
  Branch charging/eligibility on `payment_method_type` first, not method id alone.
- Handle resolved zero/missing cases: completion commits ride then payment processing; ensure
  obligation inside confirmation tx if missing; zero-net-fare marks paid without ledger/earning row;
  prior completion-credit failure returns retryable 5xx, never partial paid. Add
  completion-vs-confirmation race and failed-completion recovery tests; completion must credit Cash
  with `settlement_type='cash'`, `status='pending'` (not platform available).

### 4. Driver payment-received confirmation endpoint

- Route `POST /api/v1/driver/rides/:id/payment/received` in driver group
  (`internal/router/router.go:594-621`) with `idempotencyMw`; register required in
  `internal/apicontract/idempotency.go` (`IdempotencyPolicyVersion` bumped from `1.2`; swagger
  `@Param Idempotency-Key true`; missing key centralized `422 VALIDATION_ERROR`).
- Authorization: assigned driver only; foreign/non-assigned hidden `404 NOT_FOUND` via new
  `RideActionConfirmCashReceived` policy (hidden pattern, not 403); add authz/route-manifest tests
  (`authz/policy_test.go`, `route_authz_test.go`).
- Outcomes: completed + cash + pending → confirm; already-paid cash → idempotent `200` current
  driver-safe state/version without duplicate ledger/earning/audit/outbox; non-cash/non-completed →
  `409 CONFLICT` public-safe message; malformed/unknown id → `422 VALIDATION_ERROR` / `404`;
  non-pending/failed/processing/cancelled states defined; reject non-cash first.
- **Atomic transaction seam:** add owning repository method (e.g.
  `PaymentDomainRepository.ConfirmCashReceived`) running one main-DB tx across ride, `ride_fare`
  payment, `driver_earnings`/ledger/outbox/audit; fixed lock order ride → ride_fare payment →
  driver earning, verified against method-change/webhook/refund locks with deadlock regression.
  CAS `payments.status pending→paid`, set `rides.payment_status='paid'` +
  `payment_paid_at` shared timestamp; append exactly one capture ledger entry (positive amount,
  ride currency, actor driver id, deterministic idempotency key per payment/ride); move cash earning
  `pending→confirmed`; `EnqueueTx` (`payment.cash_received`, aggregate payment/ride, dedup key) +
  `RecordTx` audit. Any write failure rolls back whole tx and answers 5xx; no partial paid/earning.
  Already-paid replay verifies ledger/earning consistency; ensure obligation per resolved zero-fare
decision.
- Response per resolved decision: `200 {"ride": driverSafeRide, "stops": …}`, bump `rides.version`,
  `X-Entity-Version`. No new WS payment frame. Outbox event audit/accounting only.
- Rider reads reflect ledger capture after confirmation; before confirmation stay pending with no
  capture/net amount; add additive `payment_method_type` to `RideReceiptPayment` (completed receipt
  payment summary) so rider labels/status derive from receipt payload; open (not-yet-completed)
  rides have no payment obligation (`GET /rides/:id/payment` 404 until completion) — document
  completed-vs-open behavior.

### 5. Driver earnings integration

- Migration 051 adds `settlement_type TEXT NOT NULL DEFAULT 'platform' CHECK (settlement_type IN
  ('platform','cash'))`; replace unnamed status CHECK from 024 with named constraint adding
  `confirmed` restricted to `kind='ride_earning' AND settlement_type='cash'`; fresh-schema assertions.
- Completion: platform rides keep `settlement_type='platform'`, `status='available'`; Cash rides
  insert computed net credit (`PAYOUT_COMMISSION_RATE` unchanged) with `settlement_type='cash'`,
  `status='pending'`; partial unique index `ride_id WHERE kind='ride_earning'` stays exactly-once
  guard; update `CreditRideEarning` signature/repo/mock lockstep (current 3-arg call no-ops
  `<=0`; confirmation handles missing/zero/already-confirmed/failed/reversed as defined).
- Summary/withdraw exact formulas (resolved): `available_cents` and withdrawal in-lock predicate
  count platform credits only (`availableBalanceExpr`); Cash excluded all statuses; `pending_cents`
  platform-pending only; add server-computed `cash_pending_cents`, `cash_confirmed_cents`,
  `cash_total_cents` (= pending+confirmed, no reversed/adjustments); `lifetime_cents`/month buckets
  include platform+cash (document cash inclusion; update stale `available = lifetime − withdrawn`
  and `PendingCents` comments `earnings_repo.go:61-84`, `model/earnings.go:41-60`); new additive
  fields on `GET /driver/me/earnings` and withdrawal `earnings` response; update model JSON/swagger
  descriptions, `RIDER_API_GUIDE.md`, mocks (`tests/testutil/mock_earnings_repo.go`) lockstep.

## Implementation touchpoints

- Migrations: `internal/database/migrations/051_cash_direct_payment_received.{up,down}.sql`.
- Models/repos/services: `internal/model/{ride,payment,earnings}.go`,
  `internal/repository/{ride_repo,payment_domain_repo,payment_method_repo,earnings_repo}.go`
  (`rideColumns`, `CreateRide`, `ensurePaymentTx`, `UpdateRidePaymentMethodForRider`,
  `ConfirmCashReceived`, `CreditRideEarning`, summary/withdraw), `internal/service/{ride,payment,dispatch,outbox,audit}.go`,
  `internal/authz/policy.go`, `internal/handler/{ride,earnings,payment_domain,admin_rides}.go`,
  `internal/router/router.go`, `internal/apicontract/idempotency.go` (required entry + version bump),
  `internal/model/payment_attempt.go` / `RidePaymentMethodChangeAllowed` completed-switch rule.
- Contract/docs: swagger DTOs/annotations + `internal/handler/responses.go` comments, regenerate
  canonical OpenAPI 3.1 (`swag init` + `cmd/openapi`) and client (`npm run api:generate`), update
  `packages/api-client/src/generation/overlays.mjs` (explicit Cash request schema/nullable payment
  fields) + contract tests, `RIDER_API_GUIDE.md`, `AGENTS.md` if route/env contract changes,
  `api_plans/STATUS.md` landed/decision rows (supersede old null unlink/no-default/no-payment-WS
  rows), `docs/production-readiness.md`.
- Mocks/test harness: `tests/testutil/{mock_repos,mock_rider_services,mock_payment_domain,mock_earnings_repo,mock_navigation_repo}.go`,
  `cmd/e2eserver/main.go` (wire mock payment domain/earnings/confirm support for app E2E),
  `internal/repository/testdb_integration_test.go` / hand-rolled DDL
  (`consistency_integration_test.go:88`), `fresh_schema_integration_test.go`.
- Integration DB tests skip silently without Postgres (AGENTS fact 7): run live Postgres for proof.

## Tests / verification

- Handler/service unit: explicit-only validation matrix (omitted/null/both/empty/invalid/both
  fields create+PUT, malformed id 422, unknown 404, strict unknown fields), saved method snapshot
  card/wallet, completed-ride switch always 409, Cash rejection on `/payment/attempts`, charging
  guard with provider configured, confirmation authz hidden 404/forbidden, non-cash/non-completed
  409, malformed 422, completed-pending success, already-paid replay one ledger/earning/audit,
  missing idempotency key 422, driver-safe projection exposes pending Cash type/status and hides
  id/brand/last4/provider/detail while keeping public failure code, receipt payment method type,
  earnings fields/withdraw formulas/zero/partial.
- DB-backed integration (`go test -tags=integration` live Postgres): fresh schema migration 051
  columns/checks/named constraints/legacy reset guard; confirmation tx atomicity/rollback each
  write step; lock order/deadlock vs method-change/webhook/refund; one capture ledger on replay;
  concurrent two confirmations different keys; completion-vs-confirm race; missing/zero obligation/
  earning resolved cases; withdrawal in-lock recheck excludes Cash; history rows carry payment
  status/type; method-change completed rejection; admin/outbox/audit expectations.
- Contract gates: `make test`, `make lint`, `go vet ./...`, `npm run api:check`,
  `npm run api:generate` freshness, contract schema tests, `make test-integration` live DB,
  `git diff --check`.
- Docs/status: update `RIDER_API_GUIDE.md` error/request/earnings/receipt sections,
  `api_plans/STATUS.md` invariants/decisions, `docs/production-readiness.md` payment rollout.

## Out of scope

- No rider-facing confirmation/approval step; no payment provider/cash processing; no
  proof-of-photo/dispute workflow; no app UI changes here. Admin Cash refunds/disputes rejected
  `409`; Cash tips/cancellation-fee obligations not created (card/platform-only) — explicit
  resolved decisions above.
