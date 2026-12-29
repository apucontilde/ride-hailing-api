---
tag: vehicles
depends_on: ["landed [consistency] optimistic concurrency + outbox (api_plans/STATUS.md)", "landed [contract] OpenAPI 3.1 + idempotency registry (api_plans/STATUS.md)", "landed [dispatch] driver vehicle snapshot in offers (api_plans/STATUS.md)"]
status: open
---

# API: driver vehicle details (replace `/driver/me/vehicle` stubs)

> **Unnumbered chain head.** Its prerequisites are landed capabilities, so it names no
> open plan. The driver-app half is
> `driver_app_plans/01_[vehicles]_driver_vehicle_menu.md`.

## Goal

Give an authenticated driver a real way to read and save their current vehicle details through
`GET/PUT /api/v1/driver/me/vehicle`, replacing the two placeholder routes.

Current state:
- `internal/router/router.go` wires `GET /api/v1/driver/me/vehicle` and
  `PUT /api/v1/driver/me/vehicle` to `PlatformHandler.StubPayment`, which returns
  `200 {"status":"stub","message":"Payment integration pending"}` (`internal/handler/platform.go`).
  No app calls these routes today.
- `driver_vehicles` already exists in migration `004_create_profiles.up.sql` with
  `id`, `driver_id`, `make`, `model`, `color`, `year`, `plate_number`, `vehicle_type`
  (CHECK enum: `sedan`, `suv`, `hatchback`, `van`, `premium`, `motorcycle`, `bicycle`),
  `is_active`, `created_at`, `updated_at`. It has no optimistic-concurrency `version` and no
  uniqueness rule for active rows.
- `model.DriverVehicle` (`internal/model/user.go`) models the row (without version today).
  `repo.RideRepo.FindVehicleByDriverID` (`internal/repository/ride_repo.go:941`) reads the newest
  active row and dispatch includes its make/model/color/plate in the offer/rider vehicle info
  (`internal/service/dispatch.go`, `internal/websocket/messages.go` `VehicleInfo`).
- Seeded drivers each have one active vehicle (`scripts/seed.sql`); there is no driver-scoped
  vehicle repository/handler/service or write API.

## Locked product decisions

1. **One active/current vehicle per driver for this slice.** `GET` returns the driver's active
   vehicle (the same row dispatch uses) or `null`; `PUT` updates that active row or inserts the
   first one. Multiple saved vehicles / switching vehicles is out of scope.
2. **Vehicle details are self-service driver data.** Only the authenticated driver (role
   `driver`, own JWT subject) can read/write their own vehicle. Another driver's row/id is not
   addressable; no admin endpoint is added in this plan.
3. **Safe, explicit fields only.** The request accepts `make`, `model`, `color`, `year`,
   `plate_number`, `vehicle_type`, and optional `expected_version`; it rejects unknown fields
   (including `id`, `driver_id`, `is_active`, `version`, timestamps) with `422` so callers cannot
   set server-owned state.
4. **Allowed regardless of online status.** A save changes the active vehicle used by
   *subsequent* offers and driver-info snapshots; existing rides are not rewritten. There is no
   online/offline gate in this slice (the driver app may open Vehicle from the menu on any
   authenticated stage).
5. **Existing dispatch/offer contract stays intact:** `FindVehicleByDriverID` continues to
   return the active row; only additive `version` handling is introduced so dispatch keeps
   working unchanged.

## Schema, model, and repository

- Add the next free numbered migration after `047_*` (currently `048`; coordinate the actual
  number with `api_plans/[payments]_rider_default_payment_method.md`, which also appends a
  migration — never reuse a prefix):
  - `ALTER TABLE driver_vehicles ADD COLUMN IF NOT EXISTS version BIGINT NOT NULL DEFAULT 1;`
  - `CREATE UNIQUE INDEX ux_driver_vehicles_one_active ON driver_vehicles(driver_id) WHERE is_active;`
  - Fresh-start schema policy: append-only migration; no legacy backfill data transformation.
    Seed rows already have one active vehicle per driver, and no production database exists;
    the partial unique index enforces the invariant going forward. Document the conflict
    failure if a pre-existing local database has duplicate active rows (operator must resolve
    the dirty local rows before migrating).
- `model.DriverVehicle` gains `Version int64 \`db:"version" json:"version"\`` (updates
  `SELECT *` scanning in `FindVehicleByDriverID`). Existing make/model/color/year/plate/type
  JSON fields remain; the new `version` field is additive.
- Add a dedicated `DriverVehicleRepository` + `DriverVehicleRepo` (new
  `internal/repository/driver_vehicle_repo.go`) with:
  - `FindActiveByDriverID(driverID string) (*model.DriverVehicle, error)` — returns
    `(nil, repository.ErrNotFound)` or a typed not-found when the driver has no active vehicle;
  - `UpsertActive(driverID string, input model.DriverVehicle, expectedVersion *int64) (*model.DriverVehicle, error)`
    — atomic active-vehicle update/insert with optimistic concurrency.
  - Wire it in `internal/router/router.go` (new `WithDriverVehicleRepository` option or the
    existing DB-wiring path, matching the payment-method repository pattern), with a mock/stub
    for DB-less unit tests.
- `RideRepo.FindVehicleByDriverID` remains the single read path used by dispatch; keep its
  `WHERE driver_id = $1 AND is_active = true ORDER BY created_at DESC LIMIT 1` until the
  partial-unique invariant makes at most one row, and ensure its scan works with the new
  `version` column.

## Transaction and concurrency contract

`UpsertActive` runs one transaction:

1. Lock the driver row (`SELECT user_id FROM drivers WHERE user_id = $1 FOR UPDATE`) to
   serialize concurrent vehicle writes for that driver (and prevent duplicate first-insert
   races); a missing driver profile answers not found (`404` at the handler via
   `FindDriverByID`/repo).
2. Read the active vehicle (`is_active = TRUE`) if present.
3. **Existing active row:** expected version = supplied `expected_version` when present;
   otherwise use the freshly loaded row's `version` so even an omission is still guarded against
   a read-modify-write race. Update the mutable fields, `updated_at = NOW()`, and
   `version = version + 1` guarded by `WHERE id = $1 AND driver_id = $2 AND version = $expected`.
   A zero-row update returns `repository.ErrStaleVersion` → `409 CONFLICT` with the documented
   public message `vehicle details were modified; refresh and retry`.
4. **No active row:** if the caller supplied a non-nil `expected_version` other than the
   “no vehicle” baseline (document the accepted baseline: omit for first create; reject a
   non-zero expectation), return a stale/conflict response rather than silently creating. Insert
   an active row with `version = 1`, returning the full row. The partial unique index is the
   final guard against concurrent first inserts.
5. Return the full `model.DriverVehicle` in the envelope. All failures use `wrapDB` and the
   standard error envelope; repository causes stay server-side.

`GET` is read-only and returns `(nil, ErrNotFound)` cleanly as `{"vehicle": null}`, not a 500.

## HTTP contract

Keep the existing route paths (driver group with `authMw` + `RequireRole("driver")`):

- `GET /api/v1/driver/me/vehicle`
  - Success `200`:
    ```json
    {
      "vehicle": {
        "id": "…", "driver_id": "…", "make": "Toyota", "model": "Camry",
        "color": "Blanco", "year": 2020, "plate_number": "BCC123",
        "vehicle_type": "sedan", "is_active": true,
        "created_at": "…", "updated_at": "…", "version": 1
      }
    }
    ```
    When the driver has no active vehicle: `200 {"vehicle": null}` (the app renders its setup
    empty state; do not 404 an optional profile sub-resource).
  - Auth: driver self only (`requireSelfUser` / `authz` self check); unauthenticated `401`,
    non-driver `403`, missing driver record `404`; repository outage `500 INTERNAL`.
- `PUT /api/v1/driver/me/vehicle`
  - Strict JSON body (reject unknown fields; malformed JSON is `400 BAD_REQUEST`):
    ```json
    {
      "make": "Toyota", "model": "Camry", "color": "Blanco", "year": 2020,
      "plate_number": "BCC123", "vehicle_type": "sedan", "expected_version": 1
    }
    ```
    `expected_version` is optional (and also accepted through the shared
    `X-Expected-Version` / `If-Match` parsing path used by driver profile).
  - Validation (`422 VALIDATION_ERROR` naming the public field): trim `make`, `model`, `color`,
    `plate_number` and require non-empty; cap each text field at 64 runes; reject control
    characters; `year` is an integer in `1980 .. current UTC year + 1`; `vehicle_type` is one of
    `sedan`, `suv`, `hatchback`, `van`, `premium`, `motorcycle`, `bicycle`.
  - Success `200` returns `{"vehicle": {...}}` with the updated/created row (including the
    incrementing `version`) and `X-Entity-Version` header; repeating the same update after
    reading the returned version succeeds, while a stale version returns `409 CONFLICT` with
    public message `vehicle details were modified; refresh and retry` and cause attached.
  - No `Idempotency-Key` is required: `PUT` is naturally upsert/idempotent and
    `expected_version` provides CAS protection (same class as `PUT /driver/me`). If the
    idempotency registry requires classification for the route, record it as optional without
    changing existing routes.
- Remove `GET/PUT /driver/me/vehicle` from `StubPayment`; leave the unrelated driver document
  stubs untouched.

## Contract sync and docs

- Replace stub route annotations with real swag annotations/DTOs (`DriverVehicleResponse`,
  `PutDriverVehicleRequest`) and regenerate `docs/openapi.{json,yaml}` via `swag init` +
  `cmd/openapi`; regenerate the generated TypeScript client with `npm run api:generate`; update
  `RIDER_API_GUIDE.md` with the vehicle contract, validation, null-vehicle behavior, and stale
  version conflict; keep `npm run api:check` green. Never hand-edit generated output.
- Update route-authz/API contract tests that enumerate the driver routes or stub handlers.

## Tests and acceptance criteria

- Handler/service unit tests:
  - `GET` returns `{"vehicle": null}` with no row and the full safe vehicle with a row;
  - `PUT` validates every field boundary (`year`, enum, blank/long/control text, unknown field)
    with `422`/`400` envelopes; `401`/`403`/`404` behavior;
  - stale `expected_version` → `409 CONFLICT` with the documented message; repeated save after
    version refresh succeeds; response includes `version` + `X-Entity-Version`.
- DB-backed integration tests:
  - first `PUT` inserts one active row with version 1; second `PUT` updates the same row (no
    duplicate) and increments version; forged/stale expected version conflicts;
  - concurrent first saves and concurrent updates serialize with one active row and no unique
    index violation;
  - partial unique index rejects a direct second active insert/update;
  - `RideRepo.FindVehicleByDriverID`/dispatch still read the updated active make/model/color/plate
    and the new `version` scan is clean.
- Update mocks/fixtures implementing repositories or scanning `driver_vehicles`; run
  `make test`, `gofmt -w <files> && go vet ./...`, `make lint`, DB-backed integration tests, and
  `npm run api:check`.
- Acceptance: the driver app can read `null` or current details, save all required vehicle
  fields, see authoritative saved values/version, and resolve stale conflicts without the API
  returning stub responses or exposing write access to server-owned fields.

## Out of scope

- Multiple vehicles per driver, vehicle switching/deactivation history, VIN decode/external
  vehicle registry, document/insurance/registration upload or verification, admin vehicle
  management, and changing existing ride/dispatch projection semantics beyond additive
  `version`.
