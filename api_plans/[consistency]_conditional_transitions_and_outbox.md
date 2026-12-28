---
tag: consistency
status: open
depends_on: ["landed [errors] HTTP contract (api_plans/STATUS.md)"]
---

# API: Conditional state transitions, optimistic concurrency, and outbox events

## Goal

Make read-then-write races the exception rather than the pattern, and replace best-effort
post-commit event writes with a reliable outbox for notifications/audit where cross-process
delivery matters.

## Conditional transitions

- Establish one repository pattern: state transitions use an expected-state conditional update
  (`UPDATE ... WHERE id=$1 AND status=$expected RETURNING ...`), return a typed conflict when zero
  rows are affected, and never rely on a stale in-memory status.
- Apply to every ride transition (`pending → accepted → driver_arrived → in_progress → completed`,
  `cancelled`, `no_driver_available`), dispatch accept/decline, destination/cancel mutations, and
  payment-attempt/method mutations from the payment plans. Preserve the `no_driver_available`
  no-timestamp-column SQL form required by the landed bug #26 fix and the canonical
  `[rides]_cancel_accept_race.md` contract for accept/cancel (that plan remains the detailed owner
  of the cancel/accept race; this plan supplies the shared write pattern and outbox).
- Use unique constraints/idempotency keys alongside conditional writes where a client retry must be
  safe; map conflicts to `409 CONFLICT` (or the existing documented status code) with safe public
  messages and logged causes.
- Keep multi-row invariants inside a transaction and lock in a fixed order (`ride` before child
  rows) to avoid deadlocks; do not hold transactions across network calls (provider/route/push).

## Optimistic concurrency

- For rider/driver edits (profile/preferences/payment method/destination) support an expected
  version (`updated_at` timestamps or an explicit `version` integer) where lost updates are
  possible; return `409` on stale writes and document the contract. Do not require clients to send
  versions for append-only events.
- Add DB integration tests for concurrent transitions: only one winner succeeds and one receives a
  deterministic conflict, with no duplicate events/notifications.

## Outbox / reliable events

- Add an append-only `outbox_events` table (aggregate type/id, event type, payload JSON, created_at,
  available_at, attempts, last_error, processed_at, dedup key) written inside the same transaction
  as the authoritative state change.
- A relay worker (or in-process ticker + shared claim SQL) publishes `ride.updated`, push
  notifications, audit events, and payment webhook side effects with retry/backoff, leasing, and
  at-least-once delivery; consumers must be idempotent. Keep WS/ETA live paths direct where latency
  requires it, but do not silently drop important domain events.
- Preserve current invariants: ancillary event failure must never fail an otherwise committed
  transition unless the event is part of the core transactional contract; failed delivery is
  observable/metricized, not silently swallowed.

## Acceptance criteria

- No service path transitions a ride with an unconditional `UPDATE` without an expected-state/version
  guard; DB-backed race tests prove exactly one winner and one conflict.
- Outbox relay is crash-safe (claim/lease/retry), idempotent, and leaves no duplicate side effects;
  migrations/tests cover the outbox schema and worker claim query.
- `[rides]_cancel_accept_race.md` implementation uses this pattern and remains green.
