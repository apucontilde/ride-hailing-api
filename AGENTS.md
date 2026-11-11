# AGENTS.md — ride-hailing-api

Operating rules for agents working in this repo. Read before changing anything.

## Repo layout

- **Go API** at repo root: `cmd/{server,e2eserver,elevtool,openapi}` (entry `cmd/server`),
  `internal/{config,middleware,handler,repository,service,router,routing,websocket,model,database}`.
- **Flutter monorepo (Melos 8 pub workspace)**: `pubspec.yaml` + three packages — `rider_app/` and
  `driver_app/` (Riverpod + flutter_map 7 + Dio + go_router) and `shared/` (`ride_hailing_shared`)
  with the code both apps use (models, ApiClient, AuthStorage, AppAuthController, WebSocketService,
  AppTheme, Validators, LocationHelper) plus the shared UI core from the `[nav]` chain
  (`AppSidebar`/`AppNav*`, `AppSettings*`, `AppProfile*`, `performAppSignOut`).
- **Core-file re-export convention**: both apps keep their historical import paths
  (`lib/core/api/api_client.dart`, ...) as thin shims that re-export from `shared/` or define the
  app-local provider wiring shared classes to `ApiConfig.baseUrl` (`apiClientProvider`,
  `webSocketServiceProvider`, `authProvider`, `driverProfileProvider`). Do **not** move files out, and
  do not mint a shim for a new symbol: import it straight from the unfiltered barrel
  `package:ride_hailing_shared/ride_hailing_shared.dart` (the barrel still gains one `export` line per
  new shared file).
- **Plans**: three domains — `api_plans/`, `rider_app_plans/`, `driver_app_plans/` — each with one
  **`STATUS.md`** (landed capabilities with `file:line` evidence, known bugs, open-plan index,
  invariants, verification). **Read the domain's `STATUS.md` before implementing or debugging a
  behavior.** Landed plans are condensed in and their files deleted (git history is the archive).
  Number a plan `<NN>_` **only** when its `depends_on` names another *open* plan (stage `NN` of a
  chain); otherwise `[<tag>]_<slug>.md` (independent, including a chain head). Full convention:
  `skills/plan-management/SKILL.md`. Domains are owned by `api-planner` / `rider-planner` /
  `driver-planner`; every landing claim is adversarially verified by `antagonistic-reviewer` first.
- **Agent roles + skills**: `agents/` holds the four role definitions that own the domains above
  (`api-planner`, `rider-planner`, `driver-planner`, `antagonistic-reviewer`); `skills/` holds the
  reference docs they cite (`plan-management`, `rider-map`, `road-routing`). They are **plain repo
  markdown** — the plan workflow is described by the files themselves, not by any external tool.
- **Docs**: `RIDER_API_GUIDE.md`, `RIDER_APP_API_PLAN.md`, `DRIVER_APP_PLAN.md`, `USER_STORIES.md`,
  `data-population-plan.md`, `places_search.md`.

## Quick commands

| Task | Command |
| --- | --- |
| Start API (port 8080, live-reload) | `make run` (= `DEBUG_LOGGING=true go run ./cmd/server`) |
| Whole local stack (Docker + API + both apps) | `scripts/dev-all.sh` |
| Unit tests (no DB needed) | `go test -count=1 ./...` |
| Integration tests (DB-backed) | `make test-integration` |
| Routing benchmarks (routing pkg only) | `make benchmark` |
| Lint (Go) | `make lint` (golangci-lint v2; see fact 2) |
| Docker PostGIS (Redis NOT used) | `docker compose up -d` |
| Windows native PG16 + PostGIS (no Docker) | `pwsh -File scripts/setup-windows.ps1` (see fact 9) |
| Re-seed places | `make seed` |
| Seed region pricing (required per region) | `make seed-fares` (override `SEED_FARES_REGION`/`SEED_FARES_TIMEZONE`/`FARE_CURRENCY`) |
| Import road network | `make import-osm` (or `make import-osm-force`) |
| Backfill elevation (after `import-osm`) | `make import-elevation` |
| Download/extract SJ OSM | `make download-osm` |
| Flutter bootstrap / analyze / test | `make flutter-bootstrap` / `make flutter-analyze` / `make flutter-test` (= `dart run melos …`; both platforms — see fact 1) |

Server config is env-driven (`internal/config/config.go`): `SERVER_PORT` (8080),
`DB_HOST/DB_PORT/DB_USER/DB_PASSWORD/DB_NAME` (`ridehail`/`ridehail_pass`/`ridehailing` @
localhost:5432), `DEBUG_LOGGING`. `REDIS_HOST/REDIS_PORT` exist as config fields but are
**dead**: nothing constructs a Redis client, so no Redis server is needed (see fact 9).
There is no `.env` loader — set the variables in the shell.
Routing/region: `ROUTING_ENGINE` (`native` — the intentional permanent default, see fact 3),
`ROUTING_SNAP_RADIUS_M` (**50000** m default: a pin farther than that from any road is not covered
and gets a 200 `is_estimate`; `0` is the documented always-snap opt-in),
`ROUTING_DEFAULT_REGION` (defaults to the `default_region=TRUE` row),
`ROUTING_MAX_REGIONS_IN_MEMORY` (0 = keep all). Per-datasource pools read `routing_datasources` rows
and take each city DB's password from `DATASOURCE_<ID>_PASSWORD` (id uppercased, `-`→`_`) or
`~/.pgpass` — never the row; `ROUTING_DATASOURCE_SSLMODE`/`ROUTING_DATASOURCE_MAX_CONNS` tune them.
Elevation (`[elevation]`, default **on** for the native engine at the measured operating point;
unset/empty also means on, garbage fails closed to off): `ROUTING_ELEVATION` (`on`/`off`),
`ROUTING_ASCENT_WEIGHT` **12**, `ROUTING_DESCENT_WEIGHT` 0.3, `ROUTING_MAX_GRADE` 0.15,
`ROUTING_ELEV_DEADBAND_M` **3.8** (calibrated, gate G6), `ROUTING_ELEV_MIN_COVERAGE` 0.99. The
ship point is the Stage-2 N=2000 sweep (median ascent 0.9314, 168/2000 qualifying, G3/G4 inside
ceilings, real-graph hot path 1.34×); it is a product decision with the accepted G1 risk that
flat-invariance is uncertified on this import. Inert with `ROUTING_ENGINE=pgrouting` (warned at
boot).
Containers: `ride-hailing-db` (`pgrouting/pgrouting:16-3.5-4.0`), `ride-hailing-redis` (`redis:7-alpine`
— orphaned, never contacted; see fact 9).

Pricing (`api_plans [fare]`): `FARE_CURRENCY` (**USD** default) and `FARE_MAX_MULTIPLIER`
(**3.0** default) cap the unified `conditions_multiplier` (region-local demand × driver supply,
floored at 1.0). Rate cards live in `fare_rates` (integer **cents**, `per_km_cents` includes fuel),
region attributes (currency + IANA timezone) in `fare_regions`; `RouteInfo.RegionID` is the resolved
region the price is keyed to (empty on estimates/legacy → the `default_region=TRUE` row). **No
cross-region fallback**: a region with no active card fails closed (5xx), so `make seed-fares` is a
required per-region deploy step. Money is cents internally, major units on the ride JSON boundary.

## Environment facts agents MUST know

1. **Flutter/Dart toolchain is per-platform; Melos 8 never needs installing.**
   - **Native Windows** (run make from Git Bash — recipes are POSIX sh, `SHELL` is pinned to
     `sh.exe`): `I:\flutter` (Flutter 3.47.7 / Dart 3.13.5) is the SDK and is on PATH —
     `flutter`/`dart` work directly. New-machine prerequisite: `scoop install make`
     (`winget install ezwinports.make` also works).
   - **WSL**: `export PATH=~/fvm/default/bin:$PATH` (Flutter 3.47.3 / Dart 3.13.3). Never use
     the Windows SDK from WSL — `/mnt/i/flutter` has CRLF shell scripts (`$'\r': command not
     found`).
   - **Melos**: `dart run melos <cmd>` from the repo root on both platforms — melos ^8.7.0 is a
     root `dev_dependency` (resolves 8.9.0), so no activation is needed and the version is pinned
     to the tree; `make flutter-bootstrap|analyze|test` wrap exactly that. Global activations
     exist (`%LOCALAPPDATA%\Pub\Cache\bin\melos.bat` on Windows — dir not on PATH — and
     `~/.pub-cache/bin/melos` in WSL) but lag the pin (8.7.0) — prefer `dart run melos`.
   - **Windows GUI targets** (`flutter run -d windows` / `-d chrome`) run natively from Windows.
     From WSL they need the UNC path mapped first:
     `cmd.exe /c "pushd \\wsl.localhost\Ubuntu-22.04\home\ricardo\repos\ride-hailing-api && <cmd>"`.
   - Keep `pubspec.lock` at repo root only.
2. **`golangci-lint` IS available** — v2.14.0 at `~/go/bin/golangci-lint` (WSL), so `make lint`
   works there; native Windows has **v1.64.8** (`%USERPROFILE%\go\bin\golangci-lint.exe`) which
   cannot read the v2 config — upgrade first with
   `go install github.com/golangci/golangci-lint/v2/cmd/golangci-lint@v2.14.0` (Go 1.25 is
   installed; replaces the v1 binary in place). `.golangci.yml` is **schema version 2**
   (`linters.default: none` + `linters.enable`,
   `govet.enable: [shadow]`, `gofmt` under `formatters`); validate edits with
   `golangci-lint config verify`. Keep the tree lint-clean. `make lint` caps output at
   `max-same-issues: 3` / `max-issues-per-linter: 50` — add `--max-same-issues 0
   --max-issues-per-linter 0` when auditing. `go test -race ./tests/` has **pre-existing** races in
   `testutil.MockRideRepo`, so `TestNoOfferWhenDriverSocketIsDown` and
   `TestNoOfferWhenDriverNeverPushedLocation` fail under `-race`; `make test` does not use `-race`.
3. **pgRouting IS available** (api_plans `[routing]`): DB image `pgrouting/pgrouting:16-3.5-4.0`
   (PostGIS 3.5.2 + pgRouting 4.0.1); migration 012 converges old volumes. Routing still runs on the
   Go engine by default (`internal/routing`, A* over an in-memory graph). **`native` is the
   intentional PERMANENT default — this is decided, not pending a gate** (bug #1 closed;
   `api_plans/STATUS.md` → `[routing]` decisions holds the numbers). Re-measured 2026-09-29 on
   the shared 400×400 lattice workset: `hop` native **1,375 ns/op** vs pgRouting
   **224,359,399 ns/op** (~163,000× faster); `corner` native 244 ms vs pgRouting 264 ms — i.e.
   pgRouting is not even faster on the long path. The `pgr_dijkstra` path **is** wired
   (`internal/repository/pgrouting_repo.go`; factory at `internal/router/router.go:32`) and is
   opt-in with `ROUTING_ENGINE=pgrouting` for parity/validation work and as the fallback target
   when the extension is absent; its 8-col output shape matters when tuning. The old
   `postgis/postgis:16-3.4-alpine` image has NO pgRouting — what migration 012 fixes.
4. **Migrations** (`internal/database/migrate.go`): only `migrations/*.up.sql` are embedded and
   executed (alphabetical; version = numeric prefix before the first `_`); `.down.sql` is
   documentation only. Startup applies pending migrations.
5. **Road graph is cached in-process.** After `make import-osm` (or any change to
   `road_network_*_pgr`) restart the API or the route endpoint serves the old graph. Same after any
   elevation backfill: the graph holds `EleM` values loaded at boot, and `make import-osm` never
   writes `elevation_m`, so a re-import yields zero elevation coverage by construction. Since the
   elevation flip this is no longer a no-op: a re-import without a following `make import-elevation`
   silently yields **flat routing on the default path** (coverage 0 → the runtime gate degrades to
   flat), where pre-flip it changed nothing.
6. **`scripts/init-pgrouting.sh`** is idempotent and control-file-guarded (numeric PG version dir,
   skips unpackaged extensions, PostGIS before pgRouting). Re-run:
   `docker exec -i ride-hailing-db sh -s < scripts/init-pgrouting.sh` (it's a shell script, not
   `psql -f`). Runs only on first boot of an empty volume; reused volumes converge via migration 012.
7. **Tests use mocks, not the live DB.** `tests/` boots via `testutil.NewTestServerE()` with mock
   repos (`MockNavigationRepo` returns 5000 m / 454 s) and `db=nil`, so `go test ./...` passes without
   Docker. Filter gin noise with `grep -E "^(--- FAIL|ok|FAIL)"`.
8. **HTTP error contract** (api_plans `[errors]`): handlers answer
   `{"error":{"code":...,"message":...}}` via `internal/handler/respond.go`
   (`fail`/`respondRepo`/`bindJSON`). Repo errors → 404 `NOT_FOUND` / 409 `CONFLICT` / 500 `INTERNAL`;
   validation → 422 `VALIDATION_ERROR` with human field names; malformed bodies → 400 `BAD_REQUEST`.
   `message` is public (Flutter renders it verbatim) — never put `err.Error()` there; attach it as the
   cause. See `RIDER_API_GUIDE.md` `## Errors`.
9. **Redis is not a dependency.** No `go-redis` in `go.mod`, no client, no import, no connection
   anywhere — `RedisHost`/`RedisPort` (`internal/config/config.go:20-21,300-301`) are set from env and
   never read, `docker-compose.yml`'s `redis` service is orphaned, and `/health/ready` hardcodes
   `checks["redis"]="not_configured"` (`internal/handler/health.go:56`). Rate limiting is in-memory
   (`internal/middleware/ratelimit.go`), websockets are an in-process hub
   (`internal/websocket/hub.go`), sessions are JWT + a Postgres table, and supply/demand is
   PostGIS + `fare_demand_windows`. **For a Docker-free local run use
   `pwsh -File scripts/setup-windows.ps1`** (fact: it provisions the native PG16 at
   `C:\Program Files\PostgreSQL\16` — PostGIS via StackBuilder is the one manual prerequisite, since
   `osm2pgrouting` has no Windows build the road import is skipped and routing answers 200
   `is_estimate`). The app role **must be a SUPERUSER**: migration 012 does an unconditional
   `DROP EXTENSION IF EXISTS pgrouting CASCADE` then `CREATE EXTENSION pgrouting`, and `pgrouting` is
   NOT a trusted extension — the OSGeo PostGIS bundle ships it, so a plain owner fails the first boot
   with `permission denied to create extension "pgrouting"` (42501). That matches docker-compose.yml's
   `POSTGRES_USER: ridehail`, which the Postgres image likewise creates as a superuser.
   `DB_HOST` must be `localhost`, not the config default `0.0.0.0`.

## Routing endpoint contract

`GET /api/v1/navigation/route` — Bearer auth required. `from_lat`, `from_lng`, `to_lat`, `to_lng`
are **mandatory and validated** (missing/non-numeric → 422). Success (200):

```json
{"polyline":[{"lat":9.9333,"lng":-84.0833},"...road-following..."],"total_distance_m":2094,"total_duration_s":190}
```

Polyline endpoints are pinned to the pickup/dropoff coords. Distance = A* edge costs (edge `cost` =
road length in meters); duration = distance / 11 m/s. No route → 500.

⚠️ The rider fallback is **not** 500-only:
`rider_app/lib/features/home/presentation/home_screen.dart:157` is `error: (_, _) => Polyline(...)` — it
draws a pickup→dropoff straight line on **every** error status and discards the exception. A
misclassified 4xx silently renders a confident, road-less route. Never classify an outage as 4xx;
answer 5xx, or 200 with `is_estimate: true`.

Since `[routing]` stages 05–06, routing is **region-scoped** and **multi-city**: both pins must snap to
the SAME `routing_regions` row (snap-first over candidates ordered by bbox-center distance, defaulting
to `ROUTING_DEFAULT_REGION` or the `default_region=TRUE` row). Pins outside every region → 200 with
`"is_estimate": true`, the straight haversine polyline, and its `total_distance_m`/`total_duration_s`
(= /11) (coverage gated by `ROUTING_SNAP_RADIUS_M`; default 50000 m, so a pin >50 km from any road
answers an estimate; `0` restores always-snap, where any pin resolves into the nearest imported
region). Cross-region trips are also estimates (intercity deferred). Each region
may name a `datasource` (own Postgres); one pool per datasource and one lazily built, evictable native
graph per region, so a down datasource degrades only its own regions — never a 500 for other cities.
Same-DB regions (`datasource` NULL) behave as stage 05.

## Conventions

- Go: `gofmt`; small focused packages; table-driven tests next to the code (e.g.
  `internal/routing/routing_test.go`). `make test` AND `make lint` must stay green. Do not `//nolint`
  or weaken `.golangci.yml`; handle the error (propagate, or log when best-effort/audit-only).
- Dart: keep the re-export-shim structure intact (never move app files into `shared/`; only ADD).
  Shared owns the pure core plus the `[nav]` sidebar/settings/profile UI; `shared/test/` has widget
  suites and `shared/pubspec.yaml` sets `uses-material-design: true`. Shared classes are parametrized
  (`ApiClient(baseUrl:)`, `WebSocketService(baseUrl:, wsPath:)`, `AppAuthController` takes endpoints +
  subclass hooks); each app wires its own `ApiConfig`. `make flutter-analyze` / `make flutter-test`
  must stay green.
- Commits: short conventional messages (`feat:`/`fix:`/`docs:`). When behavior changes, update the
  domain's `STATUS.md` (condense the landed plan, record any new known bug) via the
  `plan-management` skill and the domain planner agent.
