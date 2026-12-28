---
tag: contract
status: open
depends_on: []
---

# API: Contract completeness, error registry, idempotency, and cursor pagination — remaining (partial)

**Landed (api_plans/STATUS.md `[contract]`):** real annotated DTOs/operations with reconciled
typed Swagger (117 ops / 147 client schemas), versioned error registry shared by handlers/client/
guide/OpenAPI, centralized required-idempotency classification (15 required money/state routes +
documented optional admin routes, 422 missing/malformed key, replay preserved), shared opaque
cursor codec and handler parser, promotions migrated to shared cursor, cancellation + admin/audit
contract sync, generated-client gates green (`npm run api:check`).

## Remaining scope

- Complete the phased OpenAPI 3.1 document migration (nullable/enums/oneOf/examples) with client
  generator/overlays at feature parity while keeping `api:check` green; Swagger 2.0 remains the
  generator input today.
- Enforce same-user + route + key **different-payload** conflict detection returning
  `409 IDEMPOTENCY_KEY_REUSED` (registered/documented now, fingerprint check not yet implemented)
  and add DB-backed concurrent-retry/replay/conflict tests proving no duplicate side effects.
- Migrate remaining high-volume page-based lists (ride history, ratings, and admin list helpers
  where practical) onto the shared `internal/cursor` contract with `limit`/`cursor`/`next_cursor`/
  `has_more` and stable `(created_at DESC, id DESC)` ordering; keep documented compatibility
  during transition where clients still need page params.

## Acceptance criteria for remainder

- OpenAPI 3.1 at parity (or explicitly recorded phased migration with no synthesized/untyped
  operations), idempotency conflict semantics tested at middleware + DB level, and all high-volume
  list endpoints use the shared cursor contract with boundary/opaque-cursor tests.
