---
tag: cursor
depends_on: ["landed shared cursor contract (api_plans/STATUS.md [contract])", "landed OpenAPI 3.1 contract/client pipeline (api_plans/STATUS.md [contract])"]
status: open
---

# API: migrate all page-based lists to the shared cursor contract

**Decision (owner):** there is **no permanent legacy page-based exception**. Every list endpoint
must use the shared opaque keyset contract (`limit`/`cursor`/`next_cursor`/`has_more`, stable
`(created_at DESC, id DESC)` ordering). The remaining page-based endpoints are migrated now with a
**hard cutover** — `page`/`per_page` and `total`/`page`/`per_page`/`total_pages` are removed, not
kept as aliases or dual fields.

**Dependency chain:** this API plan is the independent chain head; apps depend on it:
- Rider: [`../rider_app_plans/01_[cursor]_rider_page_lists_to_cursor.md`](../rider_app_plans/01_[cursor]_rider_page_lists_to_cursor.md)
- Driver: [`../driver_app_plans/02_[cursor]_driver_page_lists_to_cursor.md`](../driver_app_plans/02_[cursor]_driver_page_lists_to_cursor.md)

## Current state / inventory

Only four routes still use page-based pagination:

| Route | Handler | Current repository query | Current response DTO |
| --- | --- | --- | --- |
| `GET /api/v1/rides/history` | `RideHandler.GetRideHistory` (`internal/handler/ride.go`) | `FindRidesByRider(riderID, limit, offset)` | `RideListResponse` (`internal/handler/responses.go`) |
| `GET /api/v1/driver/rides/history` | same handler (`role=driver`) | `FindRidesByDriver(driverID, limit, offset)` | `RideListResponse` |
| `GET /api/v1/rider/ratings` | `RideHandler.GetRatings` (`internal/handler/ride.go`) | `FindRatingsByRater(riderID, "rider", rideID, limit, offset)` | `RatingListResponse` |
| `GET /api/v1/driver/ratings` | same handler (`role=driver`) | `FindRatingsByRater(driverID, "driver", rideID, limit, offset)` | `RatingListResponse` |

Already on shared cursor: promotions (`GET /api/v1/promotions`, admin promotions/rides/users/
payments/webhooks/reconciliations) and admin audit logs/export. Shared code:
`internal/cursor/cursor.go`, `internal/handler/cursor.go`, `internal/apicontract/cursor.go`.

The current contract still advertises a legacy page exception in
`internal/apicontract/cursor.go` (`legacy_pages`), `RIDER_API_GUIDE.md`, and `api_plans/STATUS.md
[contract]`; all three are removed/updated by this plan.

## Target contract

### Query parameters (all four routes)

- `limit`: optional positive integer, default `20`, max `50`; values above `50` are clamped using
  `cursor.ParseLimit`; non-integer/zero/negative → `422 VALIDATION_ERROR` `"Invalid limit"`.
- `cursor`: optional opaque value returned as the previous page's `next_cursor`; malformed/
  oversized/invalid → `422 VALIDATION_ERROR` `"Invalid cursor"`.
- `ride_id` on the ratings routes remains an optional UUID existence filter; invalid UUID stays
  `422 VALIDATION_ERROR` `"invalid ride_id"`. It composes with `limit`/`cursor`.
- **Hard cutover guard:** if `page` or `per_page` is supplied (even alongside valid cursor params),
  answer `422 VALIDATION_ERROR` with a clear public message (e.g. `"Use limit and cursor for
  pagination"`) before querying. This prevents a stale page client from silently receiving page 1.
- No implicit or explicit `page`/`per_page` compatibility window, no `next_cursor` fallback from
  page numbers, and no dual response fields.

### Response envelopes

- `RideListResponse` (both history routes): keep `rides` flat array and `stops` sibling map keyed
  by ride id (same batched `FindStopsByRideIDs` behavior and driver-safe projection); replace
  `total`/`page`/`per_page`/`total_pages` with `cursor.Page`-style `next_cursor` (omitted on final
  page) and `has_more` (always present). Empty page returns `rides: []` (never null) and `stops: {}`.
- `RatingListResponse` (both ratings routes): keep `ratings` array (`[]` not null, never exposing
  `ratee_id`); replace `total`/`page`/`per_page`/`total_pages` with `next_cursor`/`has_more`.
- One shared pagination contract for all list endpoints; `x-cursor-pagination.legacy_pages` is
  removed and `CursorPaginationContractVersion` is bumped (`1.0` → `1.1`) because the advertised
  contract changes.

### Keyset semantics

- Ordering is strictly `(created_at DESC, id DESC)` for rides and ratings. The keyset predicate
  uses `(created_at, id) < ($cursor_created_at, $cursor_id::uuid)` (or equivalent row-value
  comparison) and fetches `limit + 1` rows to determine `has_more` without a `COUNT(*)` query.
- `next_cursor = cursor.Encode(lastRow.CreatedAt, lastRow.ID)` only when the extra row exists;
  final page has `has_more=false` and omits `next_cursor`.
- Opaque cursor ID validation must accept the resource IDs used by these endpoints (UUIDs for
  rides/ratings); decode invalid IDs/format to `422 VALIDATION_ERROR` `"Invalid cursor"` without
  leaking SQL/parser detail. Existing `internal/cursor` validation stays the single source.
- Ties on identical `created_at` must not duplicate/skip rows across pages; integration coverage
  inserts equal timestamps and verifies the id tiebreaker.

## Implementation map

### Contract / OpenAPI / docs

- `internal/apicontract/cursor.go`: remove `legacy_pages`; bump
  `CursorPaginationContractVersion` to `1.1`; update `internal/handler/cursor.go` comment to remove
  the legacy exception wording.
- `internal/handler/responses.go`: rewrite `RideListResponse` and `RatingListResponse` DTOs and
  comments; add `next_cursor`/`has_more` fields (prefer embedding `cursor.Page` or matching JSON
  tags exactly); keep `stops` map documentation. Update swagger annotations in
  `internal/handler/ride.go`: remove `page`/`per_page` params, add `limit`/`cursor` params (with
  descriptions/default/max), update failure docs for `422` invalid limit/cursor and legacy param
  guard; update `Rider_API_GUIDE.md` cursor section (remove legacy exception; document history/
  ratings as cursor contract), endpoint tables, examples, and history `stops` example.
- Regenerate `docs/swagger.{json,yaml}` through the canonical pipeline
  (`swag init ...` + `go run ./cmd/openapi docs/swagger.json`) and regenerate the client with
  `npm run api:generate`; `npm run api:check` must stay green. Update
  `packages/api-client/src/generation/overlays.mjs` only if the new DTO nullable/required metadata
  needs adjustment; no hand-editing generated output.
- Update `api_plans/STATUS.md [contract]` and `docs/production-readiness.md`/README wording to
  remove “legacy page endpoints stay page-based”; on landing condense this plan into `[contract]`
  and delete the plan file.

### Handlers / repositories / mocks

- `internal/handler/ride.go`:
  - `GetRideHistory`: replace page/perPage parsing with `parseCursorQuery(c, 20, 50)` plus legacy
    `page`/`per_page` rejection; pass `limit` and decoded cursor key to repository; build `stops`
    map for returned rides; build `next_cursor`/`has_more` from repository result; preserve
    driver-safe projection and role scoping.
  - `GetRatings`: same cursor parsing/rejection; keep `ride_id` UUID validation and role scoping;
    return `ratings` + cursor metadata.
- `internal/handler/cursor.go`: add a small helper/testable check for forbidden legacy pagination
  params (used by both handlers) and update comments; reuse `parseCursorQuery` 422 envelopes.
- `internal/repository/ride_repo.go`: update `RideRepository` signatures and `RideRepo` queries for
  `FindRidesByRider`, `FindRidesByDriver`, `FindRatingsByRater` to accept cursor position + limit
  (or a typed filter) and return rows + `hasMore`/next position; remove `COUNT(*)`/`OFFSET` for
  these lists. Keep `FindStopsByRideIDs` unchanged. Update interface comments.
- Update all stubs/mocks: `tests/testutil/mock_repos.go` (`FindRidesByRider`, `FindRidesByDriver`,
  `FindRatingsByRater`; implement deterministic keyset filtering, limit+1 has_more, and stable
  tie ordering), `internal/service/{destination_test.go,dispatch_test.go}` stubs,
  `internal/repository/cancellation_integration_test.go`, any other compile sites found by
  `go test ./...`.

### Tests / verification

- Update existing page-based assertions:
  - `tests/ratings_test.go`: role scoping, `ride_id` filter, repo failure `500`, invalid
    `ride_id`; replace `TestRatingsPaginationAndClamp` with cursor tests (limit default/clamp/
    invalid, cursor pages, final page, invalid cursor, tie ordering).
  - `tests/ride_lifecycle_test.go` `TestRideHistoryPagination` → cursor pagination; assert
    `next_cursor`/`has_more` and no page fields.
  - `tests/multi_stop_test.go`: history request with `limit`/`cursor`; keep batched `stops` check on
    cursor page; `tests/cancel_fees_reasons_test.go` history read works with new envelope.
  - `tests/contract_idempotency_test.go`, `tests/http_cache_test.go` paths unchanged; adjust any
    fixture body parsing.
  - `packages/test-kit/src/fixtures/rides.ts` (`rideListResponse` remove page fields, add
    `has_more`/optional `next_cursor`) and `packages/test-kit/src/msw/resolver.ts` ratings/history
    stubs return cursor envelopes; update test-kit tests.
  - `packages/api-client/test/contract.test.ts` add schema/descriptor assertions for cursor
    params and response shapes.
- Add a DB-backed repository integration test (`internal/repository/ratings_integration_test.go`
  and/or `ride_repo_integration_test.go`) covering two pages without overlap/duplicates, equal
  timestamps ordered by id, final page omits cursor/has_more false, and invalid cursor fails
  closed.
- Run `go test -count=1 ./...`, `go vet ./...`, `golangci-lint` (0 issues), targeted integration
  tests against live Postgres, `npm run api:generate && npm run api:check`, and relevant Expo
  unit/build gates after app plans land.

## Acceptance criteria

- All four routes accept only `limit`/`cursor`, reject `page`/`per_page` with `422
  VALIDATION_ERROR`, and return `next_cursor`/`has_more` with no legacy pagination fields.
- No `page`/`per_page`/`total_pages` query or response contract remains on any list endpoint;
  `x-cursor-pagination` has no `legacy_pages`; OpenAPI/client/tests/docs are in sync.
- Keyset pagination is stable under equal timestamps, produces no duplicates/gaps, and preserves
  existing authz, driver-safe projections, `stops`, and `ride_id` behavior.
- `api:check`, Go tests/vet/lint, targeted DB integration tests, and app gates pass.
