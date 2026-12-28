---
tag: legacy
depends_on: []
status: open
---

# API: clean up dormant/legacy schema compatibility

Covers owner-selected legacy schema items:
1. dormant `region_features` table from migration 032 (global-only flags now);
2. legacy table-evolution compatibility from migrations 016/033/042 (legacy promotion columns/inert
   empty-region rows, rider_favorites legacy columns, ride_stops legacy compatibility).

## 1. Remove dormant `region_features` schema

- Audit `internal/database/migrations/032_region_features.up.sql` and references; add an
  append-only migration that drops the dormant table/objects (or explicitly records why any object
  cannot be dropped) after confirming no code/test/seed reads it. Remove stale docs/comments that
  imply per-region overrides are supported; keep global-only feature flag contract intact.
- Add migration/integration coverage on fresh and evolved schemas; never edit historical
  migrations.

## 2. Legacy table-evolution cleanup (016/033/042)

- Audit retained legacy columns/rows:
  - `promotions`: legacy float/discount columns and legacy rows with empty `region_id` (currently
    inert); migrate/backfill or archive valid legacy rows, define handling for unconvertible rows,
    then append cleanup migration(s) only after data verification; remove legacy-column handling
    from `internal/model/promotion.go`/`internal/repository/promotion_repo.go`/tests and seeds.
  - `rider_favorites` (033 evolution): confirm all legacy rows/columns are canonical or backfill;
    remove legacy compatibility comments/tests that only assert old table shape.
  - `ride_stops` (016 compatibility): verify legacy rides without stop rows and any synthesis/
    compatibility paths; backfill where required and remove legacy fallback logic from ride
    repository/handler/tests.
- Preserve append-only migration rules (add new guarded migration(s); down files documentation
  only) and keep fresh-DB + evolved-DB paths green.

## Acceptance / verification

- No runtime code depends on dormant `region_features` or legacy promotion/favorite/stop columns;
  data audit/backfill/archive steps are documented and tested.
- New migration(s) apply cleanly to fresh and evolved schemas; integration tests cover both.
- `go test -count=1 ./...`, `go vet ./...`, `golangci-lint`, targeted Postgres integration tests,
  and `api:check` stay green.
