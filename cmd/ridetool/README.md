# `ridetool` — dev companion for a live ride

`go run ./cmd/ridetool` drives a trip forward through the **real public API** so
an app under test stays honest: there is no dev/force status endpoint, no fake
arrival route, and every transition is confirmed by re-reading the ride from the
server. If the server did not actually move the ride, `ridetool` reports the
failure and exits non-zero.

## Exact one-liner: advance a live trip to completed

```sh
go run ./cmd/ridetool step --email driver1@test.com --password SecurePass1 --to completed
```

`SecurePass1` is the local `scripts/seed.sql` dev password for the seeded test
accounts (`driver1@test.com`, `rider1@test.com`, …). The CLI never defaults a
password or token; always pass credentials via flags or environment variables
and use the password from your local seed docs.

### Environment-based usage (no secrets on the command line)

```sh
export RIDETOOL_API=http://localhost:8080
export RIDETOOL_EMAIL=driver1@test.com
export RIDETOOL_PASSWORD='...'
go run ./cmd/ridetool step --to completed
```

Or reuse a token instead of logging in (`--token` / `RIDETOOL_TOKEN`):

```sh
export RIDETOOL_API=http://localhost:8080
export RIDETOOL_TOKEN='...'
go run ./cmd/ridetool status
```

PowerShell:

```powershell
$env:RIDETOOL_API = 'http://localhost:8080'
$env:RIDETOOL_EMAIL = 'driver1@test.com'
$env:RIDETOOL_PASSWORD = '...'
go run ./cmd/ridetool step --to completed
```

## Common flags

| Flag | Env | Meaning |
| --- | --- | --- |
| `--api` | `RIDETOOL_API` | API base URL, default `http://localhost:8080` |
| `--email` | `RIDETOOL_EMAIL` | Account email |
| `--password` | `RIDETOOL_PASSWORD` | Account password |
| `--token` | `RIDETOOL_TOKEN` | Existing access token (skips login) |

Role-specific aliases are accepted where relevant: `--driver-email`,
`--driver-password`, `--driver`, `--rider-email`, `--rider-password`, `--rider`.
Role-specific env fallbacks (`RIDETOOL_DRIVER_EMAIL`, `RIDETOOL_RIDER_EMAIL`, etc.)
are also accepted before the generic `RIDETOOL_*` values.

Tokens and passwords are never printed. Backend errors are printed with their
HTTP status, `error.code`, and public `error.message`, and the process exits
non-zero.

## Commands

Flags follow the command. Two-word command forms (`driver online`, `ride request`)
and their short forms (`online`, `request`) are both accepted.

### `step` — advance a live driver trip

```sh
# one real edge from the driver's current ride
go run ./cmd/ridetool step --email driver1@test.com --password "$RIDETOOL_PASSWORD"

# walk up to a target (accepted | driver_arrived | in_progress | completed)
go run ./cmd/ridetool step --email driver1@test.com --password "$RIDETOOL_PASSWORD" --to completed

# target a specific ride id (required if the ride is terminal; /current hides those)
go run ./cmd/ridetool step --ride <ride-id> --token "$RIDETOOL_TOKEN" --to in_progress

# tune the geofence wait (default 30s)
go run ./cmd/ridetool step --to driver_arrived --timeout 60s
```

Edges are performed exactly as the server defines them:

- `pending → accepted`: `POST /api/v1/driver/rides/:id/accept` as the driver.
- `accepted → driver_arrived`: **geofence only**. `ridetool` repeatedly pushes a
  real `PUT /api/v1/geo/driver/location` fix at the ride's pickup
  (`heading: 0, speed: 0`) and polls `GET /api/v1/driver/rides/:id` until the
  server advances it (actor `system`). It never calls a fake arrival endpoint; if
  the geofence does not fire within `--timeout` it fails honestly.
- `driver_arrived → in_progress`: `PUT /api/v1/driver/rides/:id/status`
  `{"status":"in_progress"}`.
- `in_progress → completed`: `PUT /api/v1/driver/rides/:id/status`
  `{"status":"completed"}`.

Each confirmed transition prints as `from → to (actor)`, e.g.:

```text
pending → accepted (driver)
accepted → driver_arrived (system)
driver_arrived → in_progress (driver)
in_progress → completed (driver)
```

Terminal rides (`completed`, `cancelled`, `no_driver_available`) never receive a
write. A `completed` ride is a successful no-op (already at/past target);
`cancelled` and `no_driver_available` cannot reach a forward target and exit
non-zero with a clear message. If the driver has no current ride, pass `--ride`
or wait for an offer.

### `drive` — autonomous loop to `completed`

Same logic as `step --to completed`; prints each transition. Optional
`--delay <duration>` pauses between transitions (default zero).

```sh
go run ./cmd/ridetool drive --email driver1@test.com --password "$RIDETOOL_PASSWORD"
go run ./cmd/ridetool drive --token "$RIDETOOL_TOKEN" --delay 250ms
```

For a live ride already `accepted` (or later), `drive` reaches `completed`. If
you are starting *before* dispatch, the driver must already be online with a
WebSocket open and a fresh position, or the server will not offer the ride to
that driver — use `driver online` (below) and keep it running while the rider
requests.

### `driver online` — online + location + optional held WebSocket

```sh
# go online at San José downtown (default) and hold the driver WS until Ctrl+C
go run ./cmd/ridetool driver online --email driver1@test.com --password "$RIDETOOL_PASSWORD"

# choose the position
go run ./cmd/ridetool driver online --token "$RIDETOOL_TOKEN" --at 9.9333,-84.0833

# just set online + push location and exit (no socket hold)
go run ./cmd/ridetool driver online --token "$RIDETOOL_TOKEN" --no-hold
go run ./cmd/ridetool driver online --token "$RIDETOOL_TOKEN" --once
```

It calls `PUT /api/v1/driver/me/status` `{"status":"online"}`, then
`PUT /api/v1/geo/driver/location` at `--at  lat,lng` (default
`9.9281,-84.0907`). With `--hold` (the default) it opens
`/ws?access_token=...`, sends an app-level `{"type":"ping"}` frame every 10s,
and re-pushes the same location fix on that interval so the driver stays fresh
for dispatch (the server expires a stale position after ~30s) until Ctrl+C. The
token is only sent in the query string, never printed.

### `ride request` — create a ride as the rider

```sh
go run ./cmd/ridetool ride request \
  --email rider1@test.com --password "$RIDETOOL_PASSWORD" \
  --from 9.9333,-84.0833 --to 9.936,-84.05 \
  --pickup-address "Sabana Park" --dropoff-address "UCR" \
  --vehicle-type sedan
```

Pushes the rider location at `--from` (`PUT /api/v1/geo/rider/location`) and
creates the ride with `POST /api/v1/rides` using the current contract fields
(`pickup_lat`, `pickup_lng`, `dropoff_lat`, `dropoff_lng`, `pickup_address`,
`dropoff_address`, `vehicle_type`). Defaults: addresses `Ridertool Pickup` /
`Ridertool Destination`, vehicle type `sedan`. Prints `ride <id>: <status>`.

### `status` — inspect current or given ride

```sh
go run ./cmd/ridetool status --email rider1@test.com --password "$RIDETOOL_PASSWORD"
go run ./cmd/ridetool status --token "$RIDETOOL_TOKEN"
go run ./cmd/ridetool status --token "$RIDETOOL_TOKEN" --role driver --ride <ride-id>
```

Role is inferred from login (or probed from the token) unless `--role` is
given. Without `--ride` it uses the role's `/current` endpoint. A `ride: null`
answer prints `no current ride (<role>)` and exits 0; use `--ride` for terminal
rides (completed/cancelled) because `/current` only returns active rides.

### `cancel` — cancel through the real endpoint

```sh
go run ./cmd/ridetool cancel --as rider --token "$RIDETOOL_TOKEN"
go run ./cmd/ridetool cancel --as driver --ride <ride-id> --token "$RIDETOOL_TOKEN"
```

`--as` is required (`rider` or `driver`). Without `--ride` it loads the current
ride for that role. Rider uses `POST /api/v1/rides/:id/cancel`; driver uses
`POST /api/v1/driver/rides/:id/cancel`, both with the explicit body
`{"reason_code":"other"}`. Backend errors (404/409/422/500) surface with the
API's public message and a non-zero exit. Repeat cancels of an already
cancelled ride are a no-op.

## Notes

- Public API only: no backend change, no `ENABLE_DEV_TOOLS`, no `/api/v1/dev/*`
  and no arrival shortcut.
- The arrival edge requires the server geofence to be enabled (global
  `FEATURE_ARRIVAL_GEOFENCE_ENABLED`, default on) and the authenticated driver to
  own the ride. Check that flag and the `GEOFENCE_*` radius/accept knobs if
  `step` times out while pushing pickup fixes; when the flag is off, advance
  arrival through `PUT /api/v1/driver/rides/:id/status`.
- Credentials are never defaulted in code. Seeded local accounts live in
  `scripts/seed.sql`; pass their password via flags/env.
