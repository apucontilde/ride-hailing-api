---
tag: places
status: open
depends_on: ["landed [errors] HTTP contract (api_plans/STATUS.md)"]
---

# API: Place details

## Goal

Replace the `GET /api/v1/places/details?id=` `{"place":null}` stub with a real lookup by place id
from the seeded `places` table.

## Contract

- `GET /api/v1/places/details?id=<uuid>` requires a non-empty id; missing/blank/malformed id is
  `422 VALIDATION_ERROR` (or `404` if a syntactically valid UUID does not match — follow the
  existing places/error convention).
- Success `200 {"place": {"id","name","category","address","lat","lng"}}`; an unknown id is
  `404 NOT_FOUND` with the standard public error envelope. Database outage is `500 INTERNAL`.
- The handler is authenticated and uses the existing `PlacesRepository`; no client-supplied
  coordinates are trusted for the lookup.

## Implementation

- Add `FindPlaceByID(id string) (*model.Place, error)` to `PlacesRepository`/`PlacesRepo`, using the
  existing `places` table and `ST_X`/`ST_Y` projections. Map `sql.ErrNoRows` through `wrapDB` to
  `ErrNotFound`.
- Update `tests/testutil.MockPlacesRepo` and any other places fakes to implement the method and
  preserve seeded IDs (mock `BulkInsert`/`Seed` can derive an id where needed).
- Update `PlatformHandler.PlacesDetails` with `id` query validation and `respondRepo`; keep the
  existing route in `router.go`.
- Add handler tests (missing id, found, not found, repository failure) under `tests/` or package
  handler tests.

## Verification

```bash
gofmt -w internal tests && go vet ./...
go test -count=1 ./...
make lint
# DB-backed: make test-integration
```
