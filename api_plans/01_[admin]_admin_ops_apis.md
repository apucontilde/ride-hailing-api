---
tag: admin
status: open
depends_on: ["landed centralized object authorization (api_plans/STATUS.md [auth])", "landed observability/audit (api_plans/STATUS.md [ops])"]
---

# API: Admin/ops APIs for rides, payments, users, and audits

## Goal

Give support and operations explicit, least-privilege tools instead of sharing rider/driver tokens
or omitting operational endpoints entirely.

## Scope

- Define admin/support roles and scopes through the centralized authorization plan (`admin`,
  `support`, `ops_finance` as needed; no broad `is_admin` shortcut in handlers).
- Add internal/admin route group (separate from `/api/v1/rider` and `/api/v1/driver`) with:
  - ride lookup/list/inspect (filter by status/region/date; safe rider/driver summary; no full PII
    leakage), and carefully scoped intervention actions (cancel, reassign/force status only if
    explicitly authorized and audited);
  - payment/attempt/ledger/webhook/refund/reconciliation inspection and authorized refund/chargeback
    actions backed by the payment domain model;
  - user lookup/status/verification support with PII minimization and audited access;
  - audit-log search and export;
  - feature-flag/rollout configuration endpoints if operations will manage `region_features` via API
    (otherwise document DB/CLI-only administration).
- Every admin read/mutation is authorized by policy and written to the audit log; list endpoints use
  cursor pagination and bounded filters. High-risk actions require explicit confirmation/reason and
  idempotency keys.
- Return stable DTOs (never expose internal SQL/provider secrets); include a machine-readable action
  reference and public-safe outcome fields.

## Implementation / tests

- Add admin route group/middleware, policy permissions, audit integration, and OpenAPI/client
  schemas. Add tests for unauthenticated → 401, rider/driver → 403/404, support read-only vs admin
  mutation, cross-tenant access denial, and every high-risk action's audit record.
- Add an integration test for audit search authorization and cursor pagination.

## Acceptance criteria

- No admin capability is reachable through ordinary rider/driver tokens; all privileged reads and
  writes are audited with actor/resource/outcome.
- Admin payment/ride/user tools use the payment domain, authorization policy, and outbox/audit
  plans rather than bypassing them.
