---
tag: favorites
status: open
depends_on: ["landed [errors] HTTP contract (api_plans/STATUS.md)", "[auth]_object_authorization.md"]
---

# API: Rider favorites / saved places

## Goal

Replace the rider favorites `StubPayment` routes with persisted rider-scoped saved places.

## Scope

- Schema (append-only migration): `rider_favorites` (`id` UUID, `rider_id` FK to riders/users
  cascade, label/name, address, lat/lng, place/provider id optional, created_at/updated_at,
  unique per rider + place/provider when present). Rider-scoped queries only; no cross-rider reads.
- Routes: `GET /api/v1/rider/favorites`, `POST /api/v1/rider/favorites`, `DELETE
  /api/v1/rider/favorites/:id` (and optional rename via PUT if product approves). Validate
  coordinates/labels/length/IP limits; `404` for foreign/unknown ids; `409` for duplicate favorite
  where a uniqueness constraint applies.
- Use centralized authorization policy and strict request binding (no unknown fields); add
  idempotency semantics for create where retries are expected. Add cursor pagination if lists grow.
- OpenAPI annotations/response DTOs and generated client through the contract plan; tests cover
  ownership, duplicate/delete idempotency, validation, and write-failure 500. Update
  `rider_app_plans/[favorites]_rider_favorites.md` dependency from stub to this API plan.

## Acceptance criteria

- All three existing favorite routes are persisted and rider-scoped; no stub response remains.
- Cross-rider access cannot read/delete another rider's favorite; tests and `api:check` pass.
