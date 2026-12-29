---
tag: rides
depends_on: ["landed ordered ride stops (STATUS.md [rides])", "global arrival geofence capability (STATUS.md [arrival])"]
status: open
---

# Rides: server-authoritative pending/passed stop progress

Define which ordered ride stops are still pending so rider on-trip and driver
post-accept maps can show only pending stops (plus destination) without guessing
progress from client GPS.

## Contract (locked)

- **Persisted model (new migration `048_ride_stop_progress.up.sql`, fresh-start
  schema; `.down.sql` documentation only; migration order locked 2026-12-29:
  048 stops, 049 payments, 050 vehicles):**
  - `ride_stops.status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN
    ('pending','passed'))`
  - `ride_stops.passed_at TIMESTAMPTZ` nullable with
    `CHECK ((status = 'passed') = (passed_at IS NOT NULL))`.
  - Destination sentinel (`kind='destination'`) is never part of pass
    progression and stays `status='pending'` / `passed_at IS NULL`; clients use
    `kind` to exclude it from stop markers/progress.
- **Progression trigger (locked):**
  - Primary authority: explicit driver action
    `POST /api/v1/driver/rides/:id/stops/:sequence/pass` — assigned driver only,
    ride must be `in_progress`, only the next pending intermediate stop in
    `sequence` order may transition `pending → passed`; CAS/conditional update
    sets `passed_at=NOW()`; repeat on already-passed same stop is idempotent 200;
    wrong driver/foreign ride hidden 404, non-in_progress/invalid sequence/
    out-of-order 409 `CONFLICT`, malformed 400/422; **`Idempotency-Key` is
    required** on this mutation (registered as required in
    `internal/apicontract/idempotency.go`; missing key 400; replay returns the
    stored response without re-running handler/audit/WS side effects).
  - Geofence assist is in scope (locked 2026-12-29): behind existing global
    `FEATURE_ARRIVAL_GEOFENCE_ENABLED`, using the existing arrival radius/
    debounce/hysteresis env values, auto-pass the next pending stop near the
    driver's live fix **only when a fresh valid fix exists**; the manual action
    always remains available and no device fix is ever required (preserves the
    driver “device fix is never required” invariant). Geofence-off/far/stale fix
    leaves status unchanged.
- **REST/WS contract (additive; update swagger/OpenAPI/generated client, WS
  types in `packages/api-client/src/ws.ts`, `RIDER_API_GUIDE.md`):**
  - Every ride-stop payload (`GET /rides/current`, `GET /rides/:id`,
    `POST /rides`, `PUT /rides/:id/destination`, history stops map, admin detail)
    adds `status` (`pending|passed`) and `passed_at` (RFC3339 or omitted/null).
  - Concrete WS frame `ride.stop_progress`:
    `{"type":"ride.stop_progress","ride_id":"...","stop_id":"...",
    "sequence":N,"status":"passed","passed_at":"RFC3339"}` broadcast to rider
    and assigned driver; stop progress updates only `ride_stops` and **does not
    bump `rides.version`** (destination/payment optimistic concurrency stays on
    the ride row version); `GET /rides/current` reconnect restore remains
    authoritative. Do not overload `ride.updated` for stop progress.
- **State-machine edges:** stop progress only while `in_progress`; `pending` /
  `accepted` / `driver_arrived` keep all pending; destination change preserves
  existing intermediate statuses; completion with pending stops marks nothing
  auto-passed (document choice: remaining stops stay `pending` unless explicitly
  passed; destination stays pending); cancel/no_driver leaves statuses as-is;
  concurrent action/geofence collision uses CAS (one winner, other idempotent/
  conflict); repeat action on passed stop idempotent.
- **Offer interaction:** `api_plans/[offer]_driver_offer_snapshot.md` keeps
  `stops_count` = total intermediate stops at offer time and exposes no stop
  coordinates/progress pre-accept; stop progress fields appear only after
  accept via ride detail/current.

## Tests / verification

- Migration/constraint tests (fresh schema, checks); atomic transition tests
  (next-pending-only, repeat idempotent, out-of-order/terminal/non-assigned
  rejected, geofence assist + manual fallback, geofence off); required
  `Idempotency-Key` tests (missing key 400, replay returns stored response
  without duplicate audit/WS); WS contract tests for `ride.stop_progress` frame
  and no `rides.version` bump; additive stop fields in
  current/detail/create/destination/history/admin responses;
  completed/cancelled/destination-change edge tests; `go test -count=1 ./...`,
  live-DB `make test-integration`, `npm run api:check`, `make lint`.
