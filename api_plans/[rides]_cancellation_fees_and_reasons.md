---
tag: rides
status: open
depends_on: ["landed payment domain/ledger (api_plans/STATUS.md [payments])"]
---

# API: Cancellation fees and explicit cancellation reasons — remaining processor settlement (partial)

**Landed (api_plans/STATUS.md `[rides]`):** migration 046 reason catalog + versioned
region/currency fee policies (default free, no seeded fees), optional cancel body
`reason_code`/`note` with validation, atomic lock+reason/policy snapshot+CAS cancel+pending
`cancellation_fee` payment obligation+immutable fee ledger entry when fee > 0+outbox event,
idempotent repeat cancel with no double assessment, ride/history cancellation fields,
owner-rider receipt `cancellation` summary + ledger payment totals (drivers omit payment
detail), policy-neutral admin service/repo hooks, unit/handler/DB integration tests.

## Remaining scope

- Wire configured-processor `Authorize`/`Capture`/retry/late-failure behavior for a nonzero
  `cancellation_fee` obligation through the existing payment domain attempts/ledger seams while
  preserving honest `pending` when no processor/method is configured and never reporting `paid`
  without processor success; late payment failure follows the existing fixed public failure-code
  and explicit retry-attempt policy (no double assessment, no fee ledger duplication).
- Admin catalog/policy HTTP exposure and its scoped audit hooks are owned by
  `01_[admin]_admin_ops_apis.md`.

## Acceptance criteria for remainder

- A nonzero cancellation fee charges/attempts through the configured processor with idempotent
  recovery and ledger reconciliation; nil processor stays pending; tests cover success/decline/
  retry/late-failure without duplicate charge or ledger rows.
