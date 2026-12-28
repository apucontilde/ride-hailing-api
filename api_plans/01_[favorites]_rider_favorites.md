---
tag: favorites
status: open
depends_on: ["landed [errors] HTTP contract (api_plans/STATUS.md)", "[auth]_object_authorization.md"]
---

# API: Rider favorites / saved places (contract + DB-test remainder)

## Status: partial — backend CRUD landed 2026-12-28

Landed: migration `033` (idempotent evolution of the `007` table), rider-scoped
`FavoriteRepo` list/create/delete, strict handler validation/404/409 mapping, router wiring, mock,
and API tests — see `api_plans/STATUS.md` `[favorites]`, `internal/repository/favorite_repo.go`,
`internal/handler/favorites.go`, `tests/favorites_test.go`.

## Remaining scope

- Add real Swagger annotations and explicit request/response DTOs for `GET/POST
  /api/v1/rider/favorites` and `DELETE /api/v1/rider/favorites/:id` (the generated operations are
  currently untyped/bare: `getRiderFavorites` returns `unknown`, `postRiderFavorites` takes no
  body), regenerate `docs/swagger.{json,yaml}` + `packages/api-client`, and verify `npm run api:check`.
- Add a DB-backed integration test exercising `FavoriteRepo` SQL (list ordering, partial unique
  duplicate conflict, rider-scoped delete/404) so production SQL is not only mock-covered.
- Keep rider scoping/404/409 behavior and strict body binding unchanged; optional rename via PUT
  remains out of scope unless product asks.
- Update `rider_app_plans/[favorites]_rider_favorites.md` once the typed client is available so
  its dependency points at landed capabilities.

## Acceptance criteria

- Favorites operations are typed in the generated client and documented in the guide;
  `npm run api:check` passes.
- DB-backed repository tests pin production SQL behavior; all existing API tests stay green.
