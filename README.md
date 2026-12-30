# ride-hailing-api

Go + Gin ride-hailing backend with PostGIS spatial queries, pgRouting navigation, and companion Expo + TypeScript rider/driver POC apps.

## Stack

- **Go 1.25 + Gin** — HTTP framework, middleware, routing
- **PostgreSQL 16 + PostGIS 3.5** — geospatial storage, nearest-driver queries, road network routing (pgRouting is optional: the default routing engine is Go-native)
- **JWT (HS256) + bcrypt** — auth tokens, password hashing
- **WebSocket (gorilla/websocket)** — real-time driver communication
- **Expo 54 + TypeScript** — rider/driver POC apps at `apps/rider/` and `apps/driver/`, shared packages at `packages/`, E2E at `e2e/`

## Architecture

```
cmd/server/main.go → internal/router/router.go
                          ├── middleware (auth, rate-limit, idempotency, debug logging)
                          ├── authz (central actor/object authorization policy)
                          ├── features (opt-in global tips/pgRouting/promotions flags + /version)
                          ├── handler (health, auth, rider, driver, ride, geo, platform, favorites)
                          ├── service (auth, fare, navigation, ride, dispatch, payment, arrival)
                          ├── repository (users, rides, geo, routing, fares, payments, favorites, audit/outbox)
                          ├── websocket (offers/accept funnel, ride updates, driver location)
                          └── model + internal/database (migrations)

cmd/{server,e2eserver,elevtool,faretool,openapi,ridetool}
packages/{api-client,core,tokens,theme,ui,mapkit,test-kit} + apps/{rider,driver} + e2e/
```

## Goals

- PostGIS geospatial queries, native in-process A* routing by default, and global opt-in pgRouting.
- One auth system with role-based and object-level authorization; server-owned ride/dispatch transitions.
- Real-time rider/driver communication over WebSockets, honest payment accounting, and a generated client contract.

## Running tests

```bash
# Unit/mock suite — no database needed
go test -count=1 ./...

# DB-backed integration tests — requires a running Postgres with PostGIS
go test -count=1 -tags=integration ./internal/repository ./internal/service ./tests

# Go lint (golangci-lint v2)
make lint

# Expo/web gates (Node >=20, npm ci first)
npm run lint && npm run test:unit && npm run api:check
npm run design:parity && npm run visual:baselines
npm run build:apps && npm test
```

> `go test -race ./tests/` has known pre-existing races in `testutil.MockRideRepo`; do not treat those
> as new regressions. Integration-tag tests skip silently when Postgres is absent, so a DB-less run
> is not proof the integration gate passed.

## Running the server

```bash
# Start PostgreSQL (Docker path) and seed the required region fare card
docker compose up -d
make seed-fares

# Start the API server (applies pending migrations at boot)
go run ./cmd/server
```

> Docker is one way to get PostgreSQL; on Windows use [Windows, no Docker](#windows-no-docker).
> **Redis is not needed on either path**: the API has no Redis client, import, or connection.

### State backend

`STATE_BACKEND` accepts only explicit `memory` (default when unset/empty, single instance with
in-process rate limits/WS presence) or `postgres` (shared rate limits, idempotency leases, WS presence
and `LISTEN/NOTIFY` fan-out through the existing Postgres database). Any other value fails startup
config validation instead of silently falling back. Migrate environments still using the retired
aliases: `shared` → `postgres`; `single` / `single-instance` → `memory` or unset.

## Feature flags and optional capabilities

Capabilities are discovered from `GET /api/v1/version` (apps must not hardcode them). Opt-in flags are
**default-off**; the arrival geofence is a **default-on** global flag:

All flags are **global-only** for now (on or off for every region together; per-region overrides are not supported and will be revisited later):

- `FEATURE_TIPS_ENABLED=false` — accounting-only tips; disabled tips return `404`.
- `FEATURE_PGROUTING_ENABLED=false` — global pgRouting opt-in where the extension exists; native A* remains default/fallback.
- `FEATURE_PROMOTIONS_ENABLED=false` — promotions rider/admin APIs (list/apply/catalog); disabled routes return `404`.
- `FEATURE_ARRIVAL_GEOFENCE_ENABLED=true` (default ON) — server-owned proximity arrival geofence
  and additive `driver.location` proximity fields; unset/empty means on, explicit booleans/`on`/
  `off` are accepted, and malformed values fail closed to off. When off there is no automatic
  `accepted -> driver_arrived`, `driver.location` keeps the legacy shape, and
  `PUT /api/v1/driver/rides/:id/status` remains the manual arrival fallback. Radius/debounce env
  tuning (`GEOFENCE_NEARBY_RADIUS_M`, `GEOFENCE_ARRIVE_RADIUS_M`, `GEOFENCE_HYSTERESIS_M`,
  `GEOFENCE_MIN_MOVE_M`, `GEOFENCE_ACCEPT_FIX_MAX_AGE_S`) is unchanged; the legacy
  `GEOFENCE_ENABLED` toggle is retired.

## Contract workflow and dev companion

After changing HTTP routes or DTOs, update annotations/DTOs and run the normal pipeline — never
hand-edit generated files:

```bash
# swag parses the annotations to a temp (Swagger 2.0) doc, then cmd/openapi converts it to OpenAPI 3.1.0
tmp="$(mktemp -d)"
swag init -g cmd/server/main.go --parseInternal --parseDependency --output "$tmp" --outputTypes json --quiet
go run ./cmd/openapi "$tmp/swagger.json" docs/openapi.json
rm -rf "$tmp"
npm run api:generate && npm run api:check
```

`cmd/ridetool` is a public-API-only dev companion for moving a live trip forward (real offers/geofence,
no fake endpoints). See [`cmd/ridetool/README.md`](cmd/ridetool/README.md):

```bash
go run ./cmd/ridetool status --email driver1@test.com --password SecurePass1
go run ./cmd/ridetool step --email driver1@test.com --password SecurePass1 --to completed
```

## Guide

```bash
make build      # compile binary
make run        # run server (migrations apply at boot)
make test       # unit/mock tests
make test-integration # DB-backed tests
make seed       # seed test data (requires running DB)
make seed-fares # required per-region fare card
```

## Current capabilities and remaining work

**Landed:** auth/JWT sessions with hardened verification + OIDC/JWKS social login; places
autocomplete/geocode/details; dispatch + offer/accept race safety; accept-time proximity arrival;
cancellation reason catalog + versioned fee policies (pending fee ledger, configured-processor
charging remains partial); native A* routing + opt-in pgRouting; versioned regional fares, actuals
recompute, tax/fee/currency minor-unit precision + receipt breakdown, driver earnings/withdraw
ledger; payment-method metadata, preferences, favorites, tips (accounting-only/opt-in), durable
payment attempts/CAS and recovery, payment-domain ledger/webhooks/refunds/disputes/reconciliation;
rider promotions list/apply/evaluate with idempotent ledger redemptions and ride/receipt discount
reconciliation (pre-booking promo-code quote/booking contract is deferred); scoped admin/support ops
APIs (rides/payments/users/audits/feature flags/catalog); versioned optimistic concurrency +
transactional outbox relay;
error registry + required idempotency keys + cursor helpers; structured logs/tracing/metrics +
append-only audit logs; global feature flags; in-process immutable routing/fare read caches;
HTTP cache-control/ETag semantics; gzip compression + connection-pool budget; optional Postgres
multi-instance shared state (no Redis); shared UI/map/locator/rating primitives; Expo rider/driver
thin loops plus profile/history/safety/feedback/rating/payments/favorites/places/details screens,
rider promotions UI, driver vehicle menu, rider account verification/social UI, screen-level
a11y/200% text gates, and verified Android driver background tracking; `cmd/ridetool`,
`cmd/payrecon`, `cmd/calibtool`.

**Contract landed:** canonical OpenAPI 3.1.0 `docs/openapi.{json,yaml}` + generated client/Zod
contract, versioned error registry, required-idempotency registry, request-fingerprint
`409 IDEMPOTENCY_KEY_REUSED` conflicts with legacy-row invalidation, and shared cursor for all
list endpoints (promotions/admin plus rider/driver history and ratings; no page-based exception).

**Remaining / deferred:** real payment processor/vendor settlement formats and configured-processor
cancellation-fee attempts; pre-booking promo code on estimates/creation; elevation duration-model
calibration (blocked on real probe data), Valle Central region import (needs confirmed basin
polygon), production push provider, driver documents (vehicle setup/editing is landed),
heatmap/isochrone/driver queue/rider-info stubs, CI/CD. Authoritative plan state lives in
[`api_plans/STATUS.md`](api_plans/STATUS.md), [`rider_app_plans/STATUS.md`](rider_app_plans/STATUS.md),
and [`driver_app_plans/STATUS.md`](driver_app_plans/STATUS.md); production rollout items are tracked
in [`docs/production-readiness.md`](docs/production-readiness.md).

**Docs map:** [`AGENTS.md`](AGENTS.md) (operating rules/env facts), [`RIDER_API_GUIDE.md`](RIDER_API_GUIDE.md)
(HTTP/WS contract), [`docs/production-readiness.md`](docs/production-readiness.md) (production
checklist), `design/specs/` (design + E2E selector contract), `cmd/ridetool/README.md`.

## Windows, no Docker

The API runs directly on Windows against a native PostgreSQL. One script does
everything; a native PG 16 install already lives at
`C:\Program Files\PostgreSQL\16`.

```powershell
pwsh -File scripts/setup-windows.ps1 -Check          # preflight only, changes nothing
pwsh -File scripts/setup-windows.ps1                 # provision + migrate + seed fares
pwsh -File scripts/setup-windows.ps1 -SeedTestData   # also load scripts/seed.sql
pwsh -File scripts/setup-windows.ps1 -KeepRunning    # ...and leave the API up
```

The port is **auto-detected** from the instance's own `data\postgresql.conf`
(not assumed to be 5432 — a foreign install moves off 5432 when it is taken);
override with `-DbPort <n>`. `-StartService` starts the
`postgresql-x64-<major>` service if it is stopped, and needs an elevated shell.

The script is idempotent and does, in order:

1. **Preflight** — finds `psql.exe`/`pg_isready.exe`, checks the server is
   answering, and checks PostGIS is installed.
2. **Adds PostGIS** — it is the *one* hard requirement (migration
   `006_create_geo.up.sql` runs `CREATE EXTENSION postgis`, and the schema uses
   `GEOGRAPHY(Point,4326)` + GIST indexes). If it is missing the script prints
   both install routes and stops: StackBuilder
   (`C:\Program Files\PostgreSQL\16\bin\stackbuilder.exe` → *Spatial Extensions*
   → **PostGIS 3.5 Bundle for PG16**), or download
   `postgis-bundle-pg16-3.5.*x64.zip` from
   <https://download.osgeo.org/postgis/windows/pg16/> and re-run with
   `-PostGISZip <path>`.
3. **Creates role/database** — `ridehail` / `ridehailing` (matching the config
   defaults) if absent. PostGIS is the hard requirement; the default native routing
   path does not need the `pgrouting` extension, and migrations never create/drop it.
   The local convenience role is still created as superuser so an optional
   pgRouting-enabled region can install the extension explicitly if desired.
4. **Applies migrations** by booting the server once (there is no separate
   migrate CLI; the runner is embedded and runs at boot), waits for
   `/health/ready`, then stops it. The first boot also seeds places from
   `data/places.geojson`.
5. **Seeds the region fare card** with `cmd/faretool` — a region with no active
   card fails closed with a 5xx by design.

Then start it yourself:

```powershell
$env:DB_HOST='localhost'; $env:DB_PORT='5433'; $env:DB_USER='ridehail'
$env:DB_PASSWORD='ridehail_pass'; $env:DB_NAME='ridehailing'; $env:DEBUG_LOGGING='true'
go run ./cmd/server
```

(Use the port the script detected — the example assumes 5433, where a PG 16
install lands when something else already owns 5432.)

There is **no `.env` loader** — the Go config reads `os.Getenv` only, so the
variables must be set in the shell. Note `DB_HOST` must be a *reachable host*
(`localhost`): the code default `0.0.0.0` is a listen address, not a client
target.

### What works, and what degrades without a road network

The script does **not** import the road network: `scripts/import-road-network.sh`
needs `osm2pgrouting`, which has no Windows build. That degrades gracefully:

| Feature | Without road data |
| --- | --- |
| `/health`, auth, places, dispatch, websockets | fully working |
| `POST /rides/estimate`, final fare | priced (against the straight-line distance) |
| `GET /navigation/route` | HTTP **200** + `"is_estimate": true` — a straight-line haversine polyline, no road following |
| `FEATURE_PGROUTING_ENABLED=true` | unavailable (no pgRouting on Windows); the default `native` engine needs no extension |

Migrations `011`/`013` still create the region registry (seeding `cr` and
`cr-sj` with `cr-sj` as `default_region`), which is what lets estimate pricing
resolve a region. To get real road-following routes later, restore an existing
import (`pg_dump`/`pg_restore` from a Docker volume) or run the import under
WSL; see [Geographic data (OSM) refresh](#geographic-data-osm-refresh).

## Geographic data (OSM) refresh

Places and the road network come from an OSM extract of Costa Rica
([Geofabrik](https://download.geofabrik.de/central-america/costa-rica-latest.osm.pbf)).
Use this runbook to refresh either. All inputs default to `data/san-jose.*`
and fall back to the whole-country `data/costa-rica-latest.osm.pbf`; pass a
path or `OSM_INPUT=<path>` to choose any other extract.

Prerequisites: a PostgreSQL 16 + PostGIS server — `docker compose up -d`, or the
native Windows setup in [Windows, no Docker](#windows-no-docker) — plus `osmium`,
`osmconvert`, `osm2pgrouting`, `psql` on PATH. (Redis is not part of this.)

### 1. Download data

```bash
make download-osm            # whole Costa Rica extract → data/costa-rica-latest.osm.pbf
make download-osm-san-jose   # same, but also clips the San José bbox → data/san-jose.osm.pbf
```

### 2. Rebuild places (POIs + addresses → GeoJSON)

```bash
cp data/places.geojson data/places-backup.geojson          # keep the old set
make export-places OSM_INPUT=data/costa-rica-latest.osm.pbf
# → rewrites data/places.geojson
```

`osmium tags-filter` is a streaming filter (low memory), but `osmium export`
assembles polygon geometries while keeping a node-location index in RAM — on a
memory-tight WSL box the whole-country run can die with `Killed`/OOM.
`export-places.sh` already uses `--index-type=sparse_file_array`, so memory
stays flat; the trouble is usually the WSL2 cap, not the tool.

**If it dies with `Killed` / OOM:**

1. **Give WSL2 more RAM.** This repo's WSL sets `memory=4GB` in
   `C:\Users\Ricardo\.wslconfig` (host has 16 GB). Raise it and add swap, then
   restart WSL (`wsl --shutdown` from PowerShell; running terminals lose state):

   ```ini
   [wsl2]
   memory=12GB
   swap=8GB
   processors=2
   ```

   Confirm with `free -h` in a new WSL window.

2. **Run the export natively in Windows** (bypasses the WSL cap; the same files
   are shared at `C:\Users\Ricardo\repos\ride-hailing-api\data\`). Grab the
   official osmium Windows build
   (`osmium-tool-*-x86_64-pc-windows-msvc.zip` from the osmcode GitHub releases),
   then from PowerShell:

   ```powershell
   osmium tags-filter data\costa-rica-latest.osm.pbf `
     nwr/name nwr/amenity nwr/shop nwr/tourism nwr/office nwr/leisure nwr/place nwr/addr:housenumber `
     -o data\places-filtered.osm.pbf --overwrite
   osmium export data\places-filtered.osm.pbf -o data\places.geojson --overwrite `
     --attributes=type,id --geometry-types=point,polygon --index-type=sparse_file_array
   Remove-Item data\places-filtered.osm.pbf
   ```

3. **Shrink the per-run footprint** (works in both places): batch by region —
   `osmium extract -b <lon,lat,lon,lat>` each area to its own pbf, export each,
   then merge:

   ```bash
   make export-places OSM_INPUT=data/san-jose.osm.pbf              # per region...
   jq -s '{type:"FeatureCollection",features:(map(.features)|add)}' \
     data/places-*.geojson > data/places.geojson                   # ...then combine
   ```

   When all you need is the San José metro, skip the whole-country write-up
   entirely — the default `make export-places` already uses
   `data/san-jose.osm.pbf`.

### 3. Re-import the road network

```bash
# Whole country (~2× San José; the pbf is expanded to a multi-GB XML first —
# expect a long import and keep disk headroom in data/)
make import-osm-force OSM_INPUT=data/costa-rica-latest.osm.pbf

# San José only:
make import-osm-force
```

This truncates and repopulates `road_edges`/`road_vertices` (migration 008)
and `road_network_vertices_pgr`/`road_network_edges_pgr` (migration 011).

### 4. Reload the API-side data

```bash
psql "$DATABASE_URL" -c "TRUNCATE places RESTART IDENTITY CASCADE;"  # seeder skips non-empty tables
make run                                                             # re-seeds places + serves the new graph
```

`SeedPlaces` runs on startup (`PLACES_SEED_ON_START=true` by default) and is
skipped when the `places` table is non-empty — hence the truncate. The road
graph is loaded lazily from PostGIS on the first `/navigation/route` call and
cached in-process, so a restart is required after any network import.

### 5. Verify

```bash
psql "$DATABASE_URL" -Atc "
  SELECT 'places', COUNT(*) FROM places
  UNION ALL SELECT 'edges_008', COUNT(*) FROM road_edges
  UNION ALL SELECT 'edges_011', COUNT(*) FROM road_network_edges_pgr
  UNION ALL SELECT 'vertices',  COUNT(*) FROM road_network_vertices_pgr;"

curl -s -H "Authorization: Bearer <token>" \
  "http://localhost:8080/api/v1/navigation/route?from_lat=9.9281&from_lng=-84.0907&to_lat=10.8055&to_lng=-85.4542"
```

A `200` with a road-following polyline (San José → Liberia) confirms the
country-wide graph; a `500`/straight-line fallback means it didn't load.

## Deferred and future directions

- **Payments:** payment ledger/webhooks/refunds/disputes/reconciliation and admin operator hooks
  are landed; external vendor adapter selection, vendor settlement formats and automatic
  cancellation-fee charging remain open. Production stays honestly `pending` with no configured
  processor.
- **Rider/driver extras still open:** pre-booking promo-code quote/booking integration is deferred
  (owner decision, 2026-12-29; rider promotions list/apply/evaluate UI is landed), analytics
  screens, CI/CD; routing/elevation data items remain gated on confirmed basin input / real
  calibration traces.
- **Platform remaining:** production push provider, external OTel/OTLP exporter, and admin/support
  account provisioning (existing JWT role/database rows only).
- See the domain `STATUS.md` files for authoritative open plans, evidence, and known bugs; see
  [`docs/production-readiness.md`](docs/production-readiness.md) for the production launch checklist.
