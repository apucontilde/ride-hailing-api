---
tag: contract
status: open
depends_on: ["landed [errors] HTTP contract (api_plans/STATUS.md)"]
---

# API: Contract completeness, error registry, idempotency, and cursor pagination

## Goal

Make the API contract a reliable product boundary across Go, OpenAPI, generated clients, and
guides; standardize mutation idempotency and replace page-number pagination where scale demands it.

## Contract completeness

- Require real Swagger/OpenAPI annotations and explicit request/response DTOs for every handler;
  remove stale `Stub*` annotations and synthesized/untyped operations from the reconciliation
  pipeline. Every route must document method, parameters/body, success schema/status, and all error
  statuses.
- Keep the generated pipeline authoritative: `swag init` + `cmd/openapi` reconciliation +
  `docs/swagger.json`/`.yaml` + `npm run api:generate` + `npm run api:check`; fail CI on generated
  drift or missing response schemas.
- Add role-specific response schemas where fields differ (for example driver vs rider payment
  metadata); keep additive fields nullable/enum-typed correctly.
- **OpenAPI 3.1 migration:** evaluate/replace the Swagger 2.0 document with OpenAPI 3.1
  (`nullable`, enums, `oneOf`, examples) while updating the client generator/overlays; keep
  `api:check` and generated output as the gate. If migration is phased, keep the old contract green
  until 3.1 reaches feature parity.

## Error discipline

- Maintain one versioned error-code registry (code, HTTP status, retryability, user-facing message
  shape) shared by handlers, the generated client, and `RIDER_API_GUIDE.md`.
  `PAYMENT_UNAVAILABLE`, validation/conflict codes, and future domain errors must be registered
  before use; `ApiError.isRetryable` must follow the registry instead of assuming every 5xx is
  retryable.
- Standardize 404-vs-403-vs-409-vs-422 behavior across resource routes and document which failures
  are retryable. Every internal cause is logged; no raw error text is public.

## Idempotency policy

- Require `Idempotency-Key` on every money/state mutation: ride create/cancel, accept/decline where
  retryable, destination change, payment attempts/method changes, tips, withdrawals, and other
  non-idempotent POST/PUT actions.
- Define replay semantics precisely: same user + route + key + equivalent body returns the original
  status/body; same key with a different request payload returns `409 IDEMPOTENCY_KEY_REUSED`; an
  in-flight duplicate returns a deterministic `409`/replay per policy; keys expire with documented
  TTL. DB/integration tests prove no duplicate side effects under concurrent retries.
- Audit every new mutating handler against the policy; the router should enforce the requirement
  centrally rather than relying on individual handlers.

## Cursor pagination

- Add a standard cursor-pagination contract for high-volume lists (ride history, payments,
  ratings, admin lists): `limit` + opaque `cursor`, response metadata `next_cursor`/`has_more`, stable
  ordering by `(created_at DESC, id DESC)`. Preserve existing page-based endpoints only where
  clients still need them during an unreleased transition; document defaults/max limits and test
  boundary/opaque cursor validation.

## Acceptance criteria

- No synthesized/untyped route remains; contract tests and generated client cover every new
  request/response shape.
- Idempotency-key enforcement and replay/conflict semantics are tested at middleware and DB level.
- Cursor pagination is documented and tested for all new/high-volume list endpoints; error registry
  drives retryability behavior.
