---
tag: cancel
depends_on: ["[cancel]_cancellation_big_picture.md"]
status: open
---

# API: Cancellation reasons, fee preview, and fee settlement (stage 01)

**Chain position:** 01 after [`[cancel]_cancellation_big_picture.md`]([cancel]_cancellation_big_picture.md).
**Already landed foundation:** migration `046_cancellation_fees_and_reasons`, canonical reason
catalog, versioned region/currency fee policies (default free/no seeded policies), optional cancel
body `{reason_code, note|detail}` + validation, atomic lock/snapshot/CAS cancel + pending
`cancellation_fee` payment obligation + immutable fee ledger entry (only when fee > 0) +
transactional outbox, idempotent repeat cancel, additive ride/history/receipt cancellation fields
(`receipt.cancellation` + owner-rider ledger payment), policy-neutral admin service/repo hooks,
and existing `/api/v1/admin/cancellation-reasons*` + `/api/v1/admin/cancellation-fee-policies*`
admin APIs. See `api_plans/STATUS.md [rides]`/`[admin]`.

## Goal

Complete the API side so apps can fetch an accurate pre-cancel fee/reason offer and so nonzero
cancellation fees actually settle through the configured payment processor with honest pending/
failed/retry behavior, without weakening the landed atomic/idempotent cancel contract.

## Scope

### 1. Read-only cancellation options/preview endpoint

Add role-aware preview mounted for both apps (same handler, no side effects, `Cache-Control:
no-store`; authz via centralized `internal/authz` ride participant policy, foreign ride hidden as
404):

- `GET /api/v1/rides/:id/cancellation-options` (rider owner)
- `GET /api/v1/driver/rides/:id/cancellation-options` (assigned driver)

Proposed response (additive DTO; all money integer minor units in ride/region currency):

```json
{
  "ride_id": "uuid",
  "status": "accepted",
  "actor": "rider",
  "as_of": "2026-12-28T15:00:00Z",
  "currency": "USD",
  "options": [
    {
      "reason_code": "rider_changed_plan",
      "label": "Rider changed plans",
      "fault_party": "rider",
      "chargeable": true,
      "fee_cents": 300,
      "currency": "USD",
      "waiver_reason": "",
      "free_cancel_until": "2026-12-28T15:02:00Z",
      "wait_threshold_until": null,
      "policy_code": "rider_late_cancel"
    }
  ]
}
```

- `options` contains only active/effective reasons applicable to the caller actor and current
  ride status, each evaluated against the effective region/currency policy at `as_of` using the
  exact same model code as cancel commit (no duplicate fee formula in handler).
- `waiver_reason` is the existing public model value (`no_policy`, `free_window`, `min_fare`,
  `driver_arrived_wait`, `fault_not_canceller`, `zero_fee`, etc. — expose stable public strings);
  `chargeable=false, fee_cents=0` when waived/free.
- `free_cancel_until` is the policy deadline when relevant (server clock); `wait_threshold_until`
  is when an arrived-wait fee would begin if relevant (or null). Apps must display server-provided
  copy/currency and never compute fee totals; countdown display uses `as_of`/deadline.
- For non-cancellable states return `200` with `options: []` and `cancellable: false` (or
  documented `409`? choose `200` empty list for read-only UI stability) and ensure cancel endpoints
  still return `409` on mutation. For refunded/terminal cancelled rides return `200` with
  `cancellable: false`, existing reason/fee snapshot if useful.
- Unknown/malformed id `422`; foreign/unknown ride `404`; unauthenticated `401`; role mismatch
  hidden per authz; never include payment method/provider/PII.

### 2. Cancellation-fee processor attempts/retry/late failure

- Extend the payment-domain attempt seam to charge the `cancellation_fee` payment obligation of a
  cancelled ride using the same idempotency key/CAS/stale-reclaim/timeout policy as ride-fare
  attempts (provider call outside transaction, never inside cancel tx). Verify/extend DB uniqueness
  so one active attempt per payment/kind is enforced without colliding with any ride-fare attempt
  on the same ride; add migration `047_*` only if schema/index/column is needed (keep append-only/
  self-healing).
- Add explicit rider-only retry/attempt endpoint:
  - `POST /api/v1/rides/:id/cancellation-fee/attempts` — required `Idempotency-Key`; rider owner;
    body optional/empty; requires a nonzero `cancellation_fee` obligation in a retryable state
    (`pending`/`failed`) and a payment method; returns `200` with updated `receipt.cancellation`
    summary (or `409` if active attempt/already paid/not chargeable, `422` validation, `503
    PAYMENT_UNAVAILABLE` when no processor configured with existing public non-retryable code).
  - With a configured processor, a cancel that creates a nonzero fee obligation should attempt
    capture after the cancel commit (in-request or bounded background path consistent with existing
    completion payment handling); attempt/outcome persistence failure must surface honestly
    without undoing cancellation, and nil processor/method leaves `pending`.
  - On success, payment status `paid`/ledger capture follows existing payment-domain semantics;
    decline records `failed` + fixed public failure code (`providerFailureCode`) without undoing
    cancel or duplicating the fee ledger row; late success webhook/recovery cannot overwrite a
    terminal failed attempt; recovery reuses the same attempt/provider idempotency key.
- Driver responses continue to omit cancellation-fee payment detail (reason/fee snapshot only);
  owner-rider receipt/history exposes status/totals + retry capability.
- Optional admin visibility: ensure admin payment list/detail filters/projections include
  `kind=cancellation_fee` rows/attempts (likely already generic; add tests/filter if missing).

### 3. Rollout/flag decision

- Do **not** add a feature flag unless product chooses it in the big-picture open decisions. Default
  behavior stays free because no fee policies are seeded; reason catalog remains available.
- If a global-only `FEATURE_CANCELLATION_FEES_ENABLED` flag is approved later, follow the
  global-only pattern used by promotions and gate only charging (preview can display free).

### 4. Contract, authorization, docs, observability

- Add annotations/DTOs + regenerate OpenAPI 3.1 `docs/swagger.{json,yaml}` via
  `swag init -g cmd/server/main.go --parseInternal --parseDependency --output docs --outputTypes
  json --quiet` + `go run ./cmd/openapi docs/swagger.json` (converts Swagger 2.0 input to OpenAPI
  3.1.0); regenerate client with `npm run api:generate`; update overlays/check-generated/contract
  tests; `npm run api:check` green.
- Update `RIDER_API_GUIDE.md` (cancel/preview/fee attempts/receipt/history/admin filters) and
  `api_plans/STATUS.md [rides]`; extend `internal/apicontract` idempotency registry for the new
  required mutation route and error registry docs if new public codes (avoid new codes where
  existing fixed set suffices).
- Authz policy/tests for preview/retry: rider owner vs foreign rider hidden 404, assigned driver
  preview allowed/retry denied, driver projections strip payment data, admin/support read rules.
- Metrics/traces: preview requests/outcomes, cancellation fee attempt outcome, retry/recovery,
  failure codes; reuse existing temp/metrics hooks with low-cardinality labels only (no ids/notes).
- Ensure preview/cancel/fee attempt respect audit/redaction invariants; admin mutations already
  audited.

## Tests / acceptance

- Unit/table tests: preview option filtering by actor/status/effective policy/region/currency,
  fee preview equals actual cancel assessment under same clock (including free window, arrived
  wait, min-fare/cap, fault party), waiver reasons, non-cancellable empty options; DTO money
  integer-only.
- Handler tests: preview authz/404/422/200/empty-options/no-store; new fee attempt endpoint
  idempotency required/validation/409/503/200; receipt/history projections rider vs driver.
- DB-backed integration: cancel + nonzero fee creates one pending obligation/ledger + outbox,
  repeat cancel no duplicate; configured fake processor success/decline/retry/late-webhook/CAS
  stale recovery reuses attempt key, one active attempt per payment; concurrent cancel/retry
  exactly-once; no policy/free reason creates no payment/ledger row; admin list/detail includes
  cancellation-fee payment safely.
- OpenAPI/client gate: `go test -count=1 ./...`, `go vet ./...`, lint, integration tests,
  `npm run api:generate`, `npm run api:check`, `npm run test:unit`.

## Out of scope / handoff

- App cancel sheets, receipt/history UX and copy live in rider `02_` and driver `03_` plans.
- Admin catalog/policy HTTP exposure is already in `01_[admin]_admin_ops_apis` (landed in
  `api_plans/STATUS.md [admin]`); add only preview/simulation ops endpoints if later requested.
- Production vendor selection/settlement file formats and global fee rollout policy remain
  production decisions (see production-readiness list).
