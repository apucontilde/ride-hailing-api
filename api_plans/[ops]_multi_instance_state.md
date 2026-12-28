---
tag: ops
status: open
depends_on: ["landed [errors] HTTP contract (api_plans/STATUS.md)"]
---

# API: Multi-instance shared state (rate limits, locks, presence, idempotency leases)

## Goal

Keep correctness and fair rate limiting when the API runs as more than one replica. Today the
WebSocket hub, rate limiter, and caches are in-process and Redis is intentionally not a dependency;
that is valid for a single instance but becomes a scaling correctness gap at 2+ replicas.

## Scope / design decisions

- Introduce a small `state` abstraction for shared coordination (rate limits, idempotency in-flight
  locks, outbox/payment-attempt leases, WebSocket presence/fan-out) with explicit capability
  requirements. Prefer a Postgres-backed implementation first (advisory locks / tables / `LISTEN
  NOTIFY`) because Postgres is already the system of record; make Redis/external store optional only
  if measured scale requires it, and never add it as a hidden hard dependency.
- **Rate limiting:** distributed sliding/fixed window with per-user/IP/route limits; preserve
  existing 429 contract and retry headers; fail-closed or documented fail-open policy on state-store
  outage; add multi-instance integration tests.
- **Locks/leases:** payment attempts, outbox relay, and any single-writer job use DB leases or
  advisory locks so replicas cannot double-process. Define lease timeout/heartbeat and recovery.
- **WebSocket presence:** when a user is connected to another replica, message delivery/push
  suppression must not rely on local hub presence alone; add a shared presence registry or
  pub/sub fan-out (Postgres `LISTEN/NOTIFY` first; document the trigger for Redis).
- **Sessions:** JWT access + Postgres refresh/revocation already share DB state; keep no server-side
  JWT session cache so revocation stays fail-closed. Document that this is intentional.

## Implementation / tests

- Add config for instance identity/state backend with safe defaults; keep single-node in-memory
  implementation as the default where behavior is equivalent, but ensure critical locks use shared
  state or are explicitly single-instance-only with a documented guard/fail-fast when replicas > 1.
- Integration tests run two instances sharing Postgres: rate limit counters, lock/lease exclusion,
  cross-instance presence/push suppression, and failover lease expiry.
- Add metrics/alerts for store outages, lease contention, and fallback behavior.

## Acceptance criteria

- Two API replicas cannot double-process a payment attempt/outbox job or double-count an
  unshared rate-limit window incorrectly.
- WebSocket/push dedup remains correct across replicas, and an explicit documented switch records
  whether the deployment is single- or multi-instance.
- No hidden Redis dependency is introduced; if optional Redis is added, the Postgres path remains
  supported and tested.
