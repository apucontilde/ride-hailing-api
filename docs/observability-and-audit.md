# Observability, tracing, metrics, and audit logs

Implements the landed `[ops]` observability + audit capability (`api_plans/STATUS.md`)
with no external metrics/tracing service dependency (stdlib-only `internal/observability`).

## Configuration

| Env | Default | Meaning |
| --- | --- | --- |
| `LOG_FORMAT` | `text` | `text` preserves the local `[LEVEL] msg key=value` format; `json` emits one JSON object per record (recommended in production). Invalid values fall back to `text`. |
| `TRACE_SAMPLE_RATIO` | `0.1` | Root-trace sampling ratio `[0,1]`. Parent-based sampling honors an upstream W3C `traceparent` sampled flag. Invalid/out-of-range values fall back to the default. |
| `METRICS_ENABLED` | `false` | Registers `GET /metrics` (in-process Prometheus text exposition). |
| `METRICS_TOKEN` | empty | When set and metrics are enabled, `GET /metrics` requires `Authorization: Bearer <token>` (constant-time comparison). |

`X-Request-ID` is generated when absent and returned on the response; it is
attached to every structured log line, error log, span, audit row and metrics
request label (no raw path/query; only the Gin route template).

## Structured logging and redaction

One centralized redaction policy lives in `internal/observability/redaction.go`
and is applied to every structured log field/message, span attribute/event,
error-cause log, debug body/query masking, audit metadata, and metric label.
It masks:

- `Authorization`/`Cookie` headers and `Bearer`/`Basic` credentials,
- passwords, refresh/reset/access tokens, secrets, API keys, provider secrets
  (`sk_`/`pk_`/`rk_`/`whsec_`/etc.),
- card fields (PAN/PAN-shaped 13–19 digit values, CVV/CVC/security code, card
  number) while preserving safe metadata (`brand`, `last4`).

The request logger logs `method`, `route` (route template, never raw path),
`status`, `latency_ms`, `request_id`, `trace_id`, non-sensitive `user_id`/`role`,
and `error_code` (set by handlers via the shared `fail` envelope, or derived
from status for middleware aborts). It never logs request/response bodies or
query strings. `ErrorLogger` preserves the raw `c.Error` cause (redacted) for
server-side failures. `DEBUG_LOGGING=true` remains the opt-in body logger and
uses the same redaction policy.

## Tracing

W3C Trace Context compatible (`traceparent` accepted on incoming HTTP requests,
`TraceContext` propagated on Go contexts):
HTTP middleware → handler/service → repository/dispatch → external payment/push
provider decorators → transactional outbox producer → relay worker
(`outbox.dispatch`, seeded from `outbox_events.traceparent`, migration 045).
Spans carry sanitized attributes only; unsampled spans still carry a valid
`trace_id` for log/metric correlation.

`SpanObserver` is the exporter seam (`LogSpanObserver` or a future OTLP
exporter; opt-in `LogSpans`). Residual: no external OTel SDK/OTLP exporter is
shipped; push spans start from the background push service context (no parent
HTTP span), and repository calls are covered by the surrounding service/HTTP
span rather than per-query spans.

## Metrics (`GET /metrics`)

In-process registry with Prometheus text format; labels are sanitized/truncated
via the redaction policy. Core metrics:

| Metric | Labels | Use |
| --- | --- | --- |
| `http_requests_total` | `method,route,status` | Request rate/status |
| `http_request_errors_total` | `method,route,status,error_code` | Error rate/codes |
| `http_request_duration_seconds` (hist) | `method,route` | Latency |
| `fare_estimate_outcomes_total` | `vehicle_type,outcome` | Fare estimate priced/estimate/error |
| `routing_route_outcomes_total` | `outcome` | route/estimate/error/empty |
| `routing_itinerary_outcomes_total` | `outcome` | route/estimate/error/empty — one per `GetItineraryRoute` call (POST `/navigation/route` and itinerary pricing), in addition to per-leg `routing_route_outcomes_total` |
| `payment_events_total`, `payment_event_count_total` | `kind,provider,outcome` | Webhooks, ops-report alerts, reconciliation |
| `payment_attempt_outcomes_total` | `outcome` | Configured processor charge outcomes |
| `payment_provider_operations_total` | `operation,outcome` | Provider adapter operations |
| `webhook` events | via `payment_events_total{kind="webhook_failed"|"webhook_rejected"}` | Webhook processing |
| `dispatch_offer_outcomes_total` | `outcome` | Dispatch offer terminal outcomes |
| `outbox_events_total` | `event_type,aggregate_type,outcome` | Relay outcomes |
| `outbox_failures_total` | `event_type,outcome` | Retried/dead/lease/finalize failures |
| `outbox_event_lag_seconds` (hist) | `outcome` | Outbox lag at outcome time |
| `state_events_total` | `component,op,outcome` | Shared-store/presence/lock events |
| `rate_limit_store_failures_total`, `rate_limit_fail_open_total`, `rate_limit_fail_closed_total`, `rate_limit_limited_total` | — | Rate-limit store outages/policy |
| `ws_connections` | `role` | Local WebSocket presence gauge |
| `push_deliveries_total` | `platform,outcome` | Push provider delivery |
| `audit_write_failures_total` | — | Audit persistence failures |

### Suggested alert thresholds / runbooks

- **HTTP errors/latency:** page when 5xx ratio (`http_request_errors_total` /
  `http_requests_total`) > 1% for 5m or p95 `http_request_duration_seconds` >
  3s for 10m; warn > 1s. Runbook: group by `route`/`error_code`, grep logs by
  `request_id`, follow `trace_id` across payment/outbox spans.
- **Failed webhooks:** warn any `payment_events_total{kind="webhook_rejected"}`
  (signature/timestamp/secret misconfig); page `webhook_failed` rate > 0 for 5m.
  Check `X-Payment-Signature`/`X-Payment-Timestamp`, `PAYMENT_WEBHOOK_SECRET`,
  and provider status; replaying the same provider event id is idempotent.
- **Unresolved payment attempts / failures:** page when
  `payment_events_total{kind="ops_report_alert"}` fires or
  `/api/v1/admin/payments/ops-report` reports unresolved processing attempts >
  0 for 10m; warn when `payment_attempt_outcomes_total{outcome="error"}` ratio
  > 5% for 5m or `payment_provider_operations_total{outcome="failed"}` rises.
  Inspect the payment attempt/ledger (no card/provider secrets in logs).
- **Outbox lag/failures:** page on `outbox_events_total{outcome="dead_lettered"}`
  increase > 0 or `outbox_failures_total{outcome="finalize_failed"}` increase;
  warn p95 `outbox_event_lag_seconds` > 30s or max > 60s. Check relay worker
  liveness, database leases (`outbox_events` pending/processing), dispatcher
  error logs; dead letters require an operator re-drive decision.
- **Store outages:** page `rate_limit_store_failures_total` /
  `state_events_total{outcome="store_error"}` increase or
  `rate_limit_fail_closed_total` > 0 (503s). Check `STATE_BACKEND=postgres`
  (only `memory`/`postgres` are accepted; retired aliases fail startup)
  database health; `RATE_LIMIT_FAIL_OPEN` policy is deliberate and observable.
- **Rate limiting:** warn sustained `rate_limit_limited_total` spike per route.
- **Dispatch:** page `dispatch_offer_outcomes_total{outcome="search_failed"}` or
  `terminal_write_failed` increase; warn no-candidate ratio.
- **Routing:** warn `routing_route_outcomes_total{outcome="error"}` ratio > 1%
  and `routing_itinerary_outcomes_total{outcome="error"}` ratio > 1%; per-leg
  observations still exist for every itinerary leg, so compare the itinerary
  count against the sum of leg observations when diagnosing a failure
  or estimate-share spike (routing datasource/coverage data gap).
- **Fare:** page `fare_estimate_outcomes_total{outcome="error"}` increase (fare
  card/currency/tax config errors fail closed).
- **WebSocket presence:** alert on sharp `ws_connections` drop/outage correlated
  with `state_events_total{component="websocket",outcome="store_error"}`.
- **Audit durability:** page any `audit_write_failures_total` increase; the
  primary action may have succeeded (see semantics below) — investigate audit
  DB connectivity and reconcile from action-specific logs/outbox.

## Audit logs

`audit_logs` (migration 029) is append-only; migration 045 adds a database
trigger rejecting `UPDATE`/`DELETE` and filter indexes. Rows record actor
id/role/scope, action, resource type/id, request id, outcome
(`success|denied|failure|system`), and sanitized safe metadata (no PAN/CVV/
provider secrets).

Hooked sensitive actions:

- auth token revocation (`POST /api/v1/auth/logout` → `auth.token.revoke`),
- account deletion (`DELETE /api/v1/rider/me` → `account.delete`),
- payment-method add/delete/default
  (`payment_method.create`/`payment_method.delete`/`payment_method.default`)
  and ride payment selection link/cash (`payment_method.link` for a saved
  method id / `payment_method.cash` for explicit Cash selection),
- Cash receipt confirmation
  (`POST /api/v1/driver/rides/:id/payment/received` → transactional
  `payment.cash_received` audit row and matching `payment.cash_received`
  outbox event committed in the same database transaction),
- payment gateway webhooks (`payment.webhook.receive`),
- payment attempt creation (`payment_attempt.create`),
- admin payment refund/dispute/resolve/reconciliation/ops-report reads
  (`payment.refund.create`, `payment.dispute.create`,
  `payment.dispute.resolve`, `payment.reconciliation.run`,
  `payment.ops_report.read`) and scoped admin/support payment reads
  (`payment.read`),
- audit query reads/denials (`audit_log.read`).

Residual: there is no HTTP admin mutation route for pricing or feature-flag
changes in this repo yet (the scoped admin/support operations APIs landed in
`api_plans/STATUS.md` `[admin]`; pricing/feature-flag mutation routes remain out of scope);
`service.AuditService` is the ready seam for those future handlers to record
`fare_rate.*` / `feature_flag.*` actions transactionally (`RecordTx`) or via
best-effort hooks.

### Write-failure semantics

Handler hooks use `recordAudit` (best-effort after the primary action commits):
a failed audit insert **never** rolls back or rewrites a successful primary
response, but it is **never silent** — the failure is attached as `c.Error`
(rendered by `ErrorLogger`), increments `audit_write_failures_total`, and is
logged with `request_id`. `service.AuditService.RecordTx` remains the seam for
future correctness-critical actions that must commit/rollback with their
transaction, and outbox `audit.event` delivery is available for best-effort
integration events. This choice is pinned by tests.

### Query API

`GET /api/v1/admin/audit-logs` requires an authenticated admin/support actor
with the explicit `audit:read` scope (`authz.CanReadAuditLogs`; granted by
default to admin/support actors, denied to riders/drivers even with a stray
scope). Query params: `actor_id`, `action`, `resource_type`, `resource_id`,
`request_id`, `outcome`, `from`/`to` (RFC3339), `cursor` (opaque keyset
pagination on `(created_at, id)`), `limit` (default 50, max 200).
Malformed filters/cursor → 422 `VALIDATION_ERROR`; repository failure → 500
without leaking the DB cause.

**Contract sync:** Swagger annotations/DTOs, `docs/openapi.{json,yaml}`, the
generated `packages/api-client`, and `RIDER_API_GUIDE.md` are synced for the
`GET /api/v1/admin/audit-logs` query API (`AuditLogListResponse`, query params,
401/403/422/500); `npm run api:check` is the gate.

### Retention / compliance

The DB trigger blocks application-level deletion. Retention/redaction is an
explicit privileged operator/compliance procedure (controlled maintenance
migration disabling the trigger or partitioned archive/drop), not an HTTP or
repository operation; no automated retention job is added in this stage.
