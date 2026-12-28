---
tag: preferences
status: open
depends_on: ["landed [errors] HTTP contract (api_plans/STATUS.md)"]
---

# API: Rider preferences

## Goal

Replace the `StubPayment` responses at `GET/PUT /api/v1/rider/me/preferences` with a rider-scoped
JSON preferences object persisted in Postgres. The API defines no domain-specific fields yet; the
object is opaque JSON owned by the rider.

## Contract

- `GET /api/v1/rider/me/preferences` → `200 {"preferences": {...}}`; a rider with no row gets `{}`.
- `PUT /api/v1/rider/me/preferences` accepts a JSON object body (`{}` allowed) and returns
  `200 {"preferences": {...}}` with the normalized stored object. Reject non-object bodies, invalid
  JSON, and payloads over 16 KiB with `400 BAD_REQUEST`/`422 VALIDATION_ERROR`.
- Persist the object as JSONB, upserting by rider id; reads/writes are scoped to the authenticated
  user and never return another rider's data.
- Update the response schema in `docs/swagger` generation only through the normal `cmd/openapi` /
  `npm run api:generate` workflow, not by hand-editing generated output.

## Schema / implementation

- Migration 025/026 adds `rider_preferences (user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE
  CASCADE, preferences JSONB NOT NULL DEFAULT '{}'::jsonb, created_at TIMESTAMPTZ NOT NULL DEFAULT
  NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`.
- Repository method `Get`/`Upsert` with `ON CONFLICT (user_id) DO UPDATE`; a missing row on GET is a
  normal empty object, not 404.
- Register real handlers in `router.SetupWithRepos`; keep an injectable repository option for
  db-less tests and update any repository test fakes/interfaces.

## Verification

```bash
gofmt -w internal && go vet ./...
go test -count=1 ./...
make lint
# DB-backed: make test-integration
```
