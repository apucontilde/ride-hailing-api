---
tag: ops
status: open
depends_on: ["landed [errors] HTTP contract (api_plans/STATUS.md)"]
---

# API: Observability, tracing, metrics, and sensitive-action audit logs

## Goal

Make production behavior diagnosable and security-sensitive changes attributable without leaking
PII/payment secrets.

## Observability

- Standardize structured logs (JSON in production) with request id, user/role id (non-sensitive),
  route, status, latency, and error code; preserve existing cause logging (`c.Error`) and ensure
  all new payment/outbox/authorization paths log actionable causes without secrets.
- Add OpenTelemetry-compatible tracing across HTTP → service → repository/dispatch → external
  payment/push/provider calls, with context propagation into workers/outbox; sample safely and
  exclude sensitive bodies/secrets.
- Add metrics for request rate/errors/latency, fare/routing/payment attempt outcomes, webhook
  processing, dispatch offer outcomes, outbox lag/failures, rate-limit/store failures, and
  WebSocket presence; expose a metrics endpoint gated by deployment config and document alert
  thresholds/runbooks.
- Centralize redaction policy (authorization headers, passwords/tokens, card fields, provider
  secrets) and test it for logs/spans/metrics labels.

## Audit logs

- Add an append-only `audit_logs` table/stream for sensitive actions: payment-method add/delete/
  link/unlink, payment attempt/refund/dispute/chargeback actions, admin/support reads and mutations,
  account deletion, auth token revocation, and pricing/feature-flag changes.
- Each row records actor id/role, action, resource type/id, timestamp, request id, outcome, safe
  metadata (no PAN/CVV/provider secrets), and is written transactionally with the action where
  correctness requires it (or through the outbox plan for best-effort integration events).
- Provide admin/audit query APIs with strict authorization and cursor pagination; cap retention/
  redaction per compliance policy.
- Add tests for audit write failures (must not silently corrupt primary writes per chosen
  transaction/outbox semantics), redaction, and query authorization.

## Acceptance criteria

- A payment or admin failure can be traced across logs/metrics/traces by request id without exposing
  card data or secrets.
- Sensitive actions produce durable, queryable audit entries with actor/resource/outcome; alerts
  cover failed webhooks, unresolved payment attempts, outbox lag, and store outages.
- Verification: `go test -count=1 ./...`, `make lint`, and integration tests for audit/outbox
  behavior.
