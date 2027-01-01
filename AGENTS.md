# AGENTS.md — ride-hailing-api

Operating rules for agents working in this repo. Read before changing anything.

## Repo layout

- **Go API** at repo root: `cmd/{server,e2eserver,elevtool,faretool,openapi,ridetool}` (entry `cmd/server`),
  plus `cmd/ridetool` (dev companion CLI to move a live trip through the public API; see
  `cmd/ridetool/README.md`),
  `internal/{config,middleware,handler,repository,service,router,routing,websocket,model,database,authz,features}`.
- **Expo + TypeScript npm workspace**: `apps/rider/` and `apps/driver/` (Expo 54, React 19,
  React Native 0.81) plus `packages/` — `api-client` (generated from `docs/openapi.json`), `core`
  (API/WS/auth runtime), `tokens`, `theme`, `ui` (role-agnostic components + Storybook), `mapkit`
  (shared MapLibre style contract), `test-kit`. `e2e/` holds Playwright (web) + Maestro (Android).
  `design/specs/` and `design/wireframes/` are the approved design gate; `plugins/` holds the
  Android cleartext dev plugin. Flutter was hard-deleted on 2026-11-28 (git history is the archive).
- **Shared-code convention**: pure runtime and UI primitives live in `packages/`, never in an app.
  Import new shared symbols straight from the package barrel; do **not** create app-local shims.
  App-specific composition stays under `apps/*/src/features/`. The generated client is the only
  HTTP boundary; regenerate with `npm run api:generate` and check with `npm run api:check` instead of
  hand-editing it.
- **Plans**: three domains — `api_plans/`, `rider_app_plans/`, `driver_app_plans/` — each with one
  **`STATUS.md`** (landed capabilities with `file:line` evidence, known bugs, open-plan index,
  invariants, verification). **Read the domain's `STATUS.md` before implementing or debugging a
  behavior.** Landed plans are condensed in and their files deleted (git history is the archive).
  Number a plan `<NN>_` **only** when its `depends_on` names another *open* plan (stage `NN` of a
  chain); otherwise `[<tag>]_<slug>.md` (independent, including a chain head). The one exception is
  an owner-locked stage label retained after its head lands: keep the `NN_` name, point `depends_on`
  at the landed capability, and record the exception in `STATUS.md`. Full convention:
  `skills/plan-management/SKILL.md`. Domains are owned by `api-planner` / `rider-planner` /
  `driver-planner`; every landing claim is adversarially verified by `antagonistic-reviewer` first.
- **Agent roles + skills**: `agents/` holds the four role definitions that own the domains above
  (`api-planner`, `rider-planner`, `driver-planner`, `antagonistic-reviewer`); `skills/` holds the
  reference docs they cite (`plan-management`, `rider-map`, `road-routing`). They are **plain repo
  markdown** — the plan workflow is described by the files themselves, not by any external tool.
- **Docs**: `RIDER_API_GUIDE.md` (API contract), `design/specs/` (approved design language, flows,
  E2E selector contract), `docs/production-readiness.md` (standalone production checklist linked
  from the domain `STATUS.md` files), `USER_STORIES.md` (historical API story audit — its Flutter
  app-tier columns are retired), `data-population-plan.md`, `places_search.md`. `RIDER_APP_API_PLAN.md` and
  `DRIVER_APP_PLAN.md` were retired with the Flutter tree; git history is the archive.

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
| Expo verify (tokens, lint, web E2E) | `npm run verify` (= `build:apps` + `verify` pipeline; see fact 1) |
| Expo unit / visual / design gates | `npm run test:unit` / `npm run visual:baselines` / `npm run design:parity` |
| Android emulator (Windows host) | `npm run test:android` (= Maestro flows against local release APKs; see fact 1) |
| Advance a live trip (dev CLI) | `go run ./cmd/ridetool step --email driver1@test.com --password SecurePass1 --to completed` (see `cmd/ridetool/README.md`) |

Server config is env-driven (`internal/config/config.go`): `SERVER_PORT` (8080),
`DB_HOST/DB_PORT/DB_USER/DB_PASSWORD/DB_NAME` (`ridehail`/`ridehail_pass`/`ridehailing` @
localhost:5432), `DEBUG_LOGGING`. `REDIS_HOST/REDIS_PORT` exist as config fields but are
**dead**: nothing constructs a Redis client, so no Redis server is needed (see fact 9).
There is no `.env` loader — set the variables in the shell.
Routing/region: `FEATURE_PGROUTING_ENABLED` (default **false**, global-only; native A* is the
permanent default/fallback, see facts 3 and `[features]`),
`FEATURE_ROUTING_RIGHT_OF_WAY_ENABLED` (default **true**, owner decision; unset/empty = on,
explicit booleans/`on`/`off` accepted, malformed fails closed off; global-only; read at
boot/graph construction — toggling requires an API restart because region graphs are cached, and
the default-on path requires every region to be re-imported after migration 053; explicit flag
off keeps the legacy 4-column loader and undirected graph),
`ROUTING_SNAP_RADIUS_M` (**50000** m default: a pin farther than that from any road is not covered
and gets a 200 `is_estimate`; must be positive/finite — there is no always-snap opt-in, and
non-positive/invalid values fail `cfg.Validate` startup validation),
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
flat-invariance is uncertified on this import. Served edge-snapped routes run on the native A*
engine (including when pgRouting is selected, via the native edge-snap fallback), so elevation
applies wherever the native elevation gate is active; the legacy pgRouting engine switch is never
an edge-snap authority. Feature flags (api_plans `[features]`): `FEATURE_TIPS_ENABLED`,
`FEATURE_PGROUTING_ENABLED`, and `FEATURE_PROMOTIONS_ENABLED` default false;
`FEATURE_ARRIVAL_GEOFENCE_ENABLED`, `FEATURE_ROUTING_RIGHT_OF_WAY_ENABLED` and
`FEATURE_ROUTING_TURN_RESTRICTIONS_ENABLED` default **true** (owner decision; unset/empty = on,
explicit booleans/`on`/`off` accepted, malformed fails closed to off). The arrival flag gates the
server proximity arrival geofence and its
additive `driver.location` fields (disabled = no auto `accepted -> driver_arrived`, legacy location
shape, manual `PUT /driver/rides/:id/status` remains). All are **global-only** (on or off for all
regions together; per-region overrides are not supported for now and will be revisited later), and
`GET /api/v1/version` exposes the global `features` payload. Arrival radius/debounce env tuning
(`GEOFENCE_NEARBY_RADIUS_M` 300, `GEOFENCE_ARRIVE_RADIUS_M` 80, `GEOFENCE_HYSTERESIS_M` 30,
`GEOFENCE_MIN_MOVE_M` 10, `GEOFENCE_ACCEPT_FIX_MAX_AGE_S` 60) is unchanged; the legacy
`GEOFENCE_ENABLED` env toggle is retired/ignored.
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

1. **Expo toolchain: npm workspaces on every host; Android gates need the Windows host.**
   - Node ≥20 + npm at the repo root; `npm ci` installs both apps, all `packages/*` and `e2e/`.
     Keep the single `package-lock.json` at the repo root (no per-app lockfiles).
   - Web/static gates run anywhere: `npm run verify`, `npm run test:unit`, `npm run lint`,
     `npm run design:parity`, `npm run visual:baselines`. Playwright uses rider `:8092`,
     driver `:8091`, API `:8099` (the two app origins are intentional).
   - **Android gates only on native Windows** with the `Pixel_6_API_33` emulator (`emulator-5554`)
     and Maestro 2.13.0 on PATH. Build local release APKs in each app with
     `npx expo run:android --variant release` after `npx expo prebuild --platform android` applied
     `plugins/withCleartextTraffic.js`; delete the stale Metro bundle
     (`android/app/build/generated/assets/createBundleReleaseJsAndAssets/index.android.bundle`)
     before each rebuild. APKs inline `EXPO_PUBLIC_API_BASE_URL=http://10.0.2.2:8099`; Maestro's
     `api.js` uses `http://127.0.0.1:8099`. No EAS, no store signing. Paired-emulator location
     injection/track tooling: `scripts/android-geo.ps1`, `scripts/android-two-emulator.ps1`,
     `npm run test:android:pair`, and `e2e/maestro/README.md` (host-side checklist; native Windows only).
   - A WSL harness can run the web gates but **cannot** close the emulator gates. From WSL, native
     Windows commands need `cmd.exe /c "pushd \\wsl.localhost\Ubuntu-22.04\home\ricardo\repos\ride-hailing-api && <cmd>"`.
2. **`golangci-lint` IS available** — v2.14.0 at `~/go/bin/golangci-lint` (WSL) and at
   `%USERPROFILE%\go\bin\golangci-lint.exe` on native Windows, so `make lint` works; if an older
   v1 binary is present, upgrade with
   `go install github.com/golangci/golangci-lint/v2/cmd/golangci-lint@v2.14.0`. `.golangci.yml` is **schema version 2**
   (`linters.default: none` + `linters.enable`,
   `govet.enable: [shadow]`, `gofmt` under `formatters`); validate edits with
   `golangci-lint config verify`. Keep the tree lint-clean. `make lint` caps output at
   `max-same-issues: 3` / `max-issues-per-linter: 50` — add `--max-same-issues 0
   --max-issues-per-linter 0` when auditing. `go test -race ./tests/` has **pre-existing** races in
   `testutil.MockRideRepo`, so `TestNoOfferWhenDriverSocketIsDown` and
   `TestNoOfferWhenDriverNeverPushedLocation` fail under `-race`; `make test` does not use `-race`.
3. **pgRouting is OPT-IN, not required** (api_plans `[routing]`): routing runs on the in-process
   Go engine by default (`internal/routing`, A* over an in-memory graph) and **`native` is the
   intentional PERMANENT default — this is decided, not pending a gate** (bug #1 closed;
   `api_plans/STATUS.md` → `[routing]` decisions holds the numbers). Re-measured 2026-09-29 on
   the shared 400×400 lattice workset: `hop` native **1,375 ns/op** vs pgRouting
   **224,359,399 ns/op** (~163,000× faster); `corner` native 244 ms vs pgRouting 264 ms — i.e.
   pgRouting is not even faster on the long path. The `pgr_dijkstra` path **is** wired
   (`internal/repository/pgrouting_repo.go`; region-aware composition at
   `internal/repository/composite_routing_repo.go`) and is opt-in globally via
   `FEATURE_PGROUTING_ENABLED` for parity/validation work and as the fallback target when the
   extension is absent; its 8-col output shape matters when tuning. Served routes use the native
   edge-snap authority: even when pgRouting is selected (flag on + extension available on that
   datasource), edge-snapped partial-edge routing falls back to native A* with a one-time warning
   and the existing cached extension probe; `pgr_with_points` parity is deferred. The
   migrations never create or drop the `pgrouting` extension (so a plain, non-superuser app role
   can boot the default path); install it explicitly only when opting a region into pgRouting. The
   Docker image `pgrouting/pgrouting:16-3.5-4.0` (PostGIS 3.5.2 + pgRouting 4.0.1) packages the
   extension for that opt-in, but `scripts/init-pgrouting.sh` only creates it when
   `ENABLE_PGROUTING=true`. The old global `ROUTING_ENGINE` env var is gone.
4. **Migrations** (`internal/database/migrate.go`): only `migrations/*.up.sql` are embedded and
   executed (alphabetical; version = numeric prefix before the first `_`); `.down.sql` is
   documentation only. Startup applies pending migrations. **There is no production database yet and
   the project uses a fresh-start schema policy:** the embedded chain is canonical from an empty
   schema, with no legacy upgrade backfills/drop-only compatibility migrations (e.g. 007 creates the
   canonical `promotions` shape, 025 uses `ride_tips.amount_cents`, 033 creates canonical
   `rider_favorites`). Add new schema changes as new numbered `.up.sql` files; keep the fresh-schema
   path working. Do not add legacy data backfill/audit migrations unless a deployed database exists
   and the owner explicitly approves an upgrade path. Current migration head: `055`
   rider-reported Cash payment `rides.cash_payment_reported_at` (additive nullable, no backfill;
   advisory only, never settlement evidence), after `054` turn restrictions
   (`road_turn_restrictions`: region-scoped composite FKs to
   `road_network_edges_pgr`/`road_network_vertices_pgr`, `kind IN ('no','only')`, via-node
   indexes), after `053` right-of-way edge attributes on `road_network_edges_pgr`
   (`oneway SMALLINT NOT NULL DEFAULT 0 CHECK (-1,0,1)`, `highway_type TEXT`,
   `road_class SMALLINT NOT NULL DEFAULT 0 CHECK 0..7`, `osm_way_id BIGINT`,
   `max_speed_kmh INTEGER`; `cost` stays pure metres), after `052` ride/stop
   road-snap coordinates (nullable `rides.pickup_snapped_*`/`dropoff_snapped_*`,
   `ride_stops.snapped_*`), after `051` Cash direct payment/earnings split (it adds
   `rides.payment_method_type NOT NULL DEFAULT 'cash'` and **fails fast with an explicit reset
   message** if existing `rides` rows would be silently relabeled — drop/recreate or reset
   local/dev DBs and rerun migrations).
5. **Road graph + immutable routing/fare reads are cached in-process.** After `make import-osm`
   (or any change to `road_network_*_pgr` / `road_turn_restrictions`) restart the API or the
   route endpoint serves the old graph (the cached native graph includes edge IDs/stored
   `road_edges.geom` geometry, turn restrictions and the edge spatial grid used for nearest-edge
   snapping). Persisted ride/stop snapped coordinates are booking-time values and do not follow
   later graph/elevation changes. Existing databases imported before the `road_edges.id = ways.gid`
   geometry-identity fix must be re-imported for the fail-closed geometry loader
   (`./scripts/import-road-network.sh --region <id> --force`, then
   `./scripts/import-elevation.sh --region <id>`) and the API restarted. Same after any elevation
   backfill: the graph holds `EleM` values loaded at boot, and
   `make import-osm` never writes `elevation_m`, so a re-import yields zero elevation coverage by
   construction. Since the elevation flip this is no longer a no-op: a re-import without a
   following `make import-elevation` silently yields **flat routing on the default path**
   (coverage 0 → the runtime gate degrades to flat), where pre-flip it changed nothing. The importer
   extracts OSM via-node turn restrictions into `road_turn_restrictions` from the source XML extract
   (which must remain available; `--skip-osm2pgrouting` needs it too) while the raw `ways` tables
   exist; existing regions need a re-import to gain restrictions. Routing
   region registry and fare-region/rate-card/demand-window/default-region reads use bounded
   in-process `atomic.Pointer` caches (5-minute max-age, active rate expiry at the effective
   boundary, failures never cached); seed changes become visible on expiry/restart. Live fleet
   state, ride rows and auth are never cached.
6. **`scripts/init-pgrouting.sh`** is idempotent and control-file-guarded (numeric PG version dir,
   skips unpackaged extensions, PostGIS before pgRouting). It creates PostGIS extensions by
   default; it installs the `pgrouting` extension only when `ENABLE_PGROUTING=true` (opt-in,
   for regions with the `pgrouting` feature flag / parity work). Re-run:
   `docker exec -i ride-hailing-db sh -s < scripts/init-pgrouting.sh` (it's a shell script, not
   `psql -f`). Runs only on first boot of an empty volume; migration 012 is a safe no-op
   convergence pass on reused volumes and never creates/drops the pgRouting extension.
7. **Tests use mocks, not the live DB.** `tests/` boots via `testutil.NewTestServerE()` with mock
   repos (`MockNavigationRepo` returns 5000 m / 454 s) and `db=nil`, so `go test ./...` passes without
   Docker. Filter gin noise with `grep -E "^(--- FAIL|ok|FAIL)"`. DB-backed tests need
   `go test -tags=integration ...` and a live Postgres; they **skip silently** when the DB is absent,
   so a DB-less integration run is not proof of green.
8. **HTTP error contract** (api_plans `[errors]`): handlers answer
   `{"error":{"code":...,"message":...}}` via `internal/handler/respond.go`
   (`fail`/`respondRepo`/`bindJSON`). Repo errors → 404 `NOT_FOUND` / 409 `CONFLICT` / 500 `INTERNAL`;
   validation → 422 `VALIDATION_ERROR` with human field names; malformed bodies → 400 `BAD_REQUEST`.
   `message` is public (the Expo apps render it verbatim) — never put `err.Error()` there; attach it as the
   cause. Foreign/unauthorized objects are **hidden as 404** through `internal/authz`; role-visible
   denials use 403 only where policy says so. Payment failure reasons use the fixed public code set;
   `503 PAYMENT_UNAVAILABLE` is intentionally **non-retryable** in the shared client. See
   `RIDER_API_GUIDE.md` `## Errors`.
9. **Redis is not a dependency.** No `go-redis` in `go.mod`, no client, no import, no connection
   anywhere — `RedisHost`/`RedisPort` (`internal/config/config.go:20-21,300-301`) are set from env and
   never read, `docker-compose.yml`'s `redis` service is orphaned, and `/health/ready` hardcodes
   `checks["redis"]="not_configured"` (`internal/handler/health.go:56`). Default single-instance
   rate limiting (`internal/middleware/ratelimit.go`) and websockets (`internal/websocket/hub.go`)
   are in-process; for 2+ replicas set `STATE_BACKEND=postgres` (`internal/state/`) for shared
   Postgres-backed rate limits, idempotency leases, WS presence and `LISTEN/NOTIFY` fan-out.
   `STATE_BACKEND` accepts only `memory`/`postgres` (empty defaults to `memory`); invalid values and
   the retired `shared`/`single`/`single-instance` aliases fail startup validation (`cfg.Validate`).
   Sessions are JWT + a Postgres table, and supply/demand is PostGIS + `fare_demand_windows`. **For a Docker-free local run use
   `pwsh -File scripts/setup-windows.ps1`** (fact: it provisions the native PG16 at
   `C:\Program Files\PostgreSQL\16` — PostGIS via StackBuilder is the one manual prerequisite, since
   `osm2pgrouting` has no Windows build the road import is skipped and routing answers 200
   `is_estimate`). The default `native` routing path does NOT need the `pgrouting` extension and its
   migrations never create/drop it, so a plain (non-superuser) app role is sufficient for the
   default boot. The Windows/Docker convenience setups still grant a superuser role so an optional
   pgRouting-enabled region can have the extension installed explicitly by a privileged role.
   `DB_HOST` must be `localhost`, not the config default `0.0.0.0`.

## Routing endpoint contract

`GET /api/v1/navigation/route` (`from_lat`, `from_lng`, `to_lat`, `to_lng`) and
`POST /api/v1/navigation/route` (ordered `pickup → stops… → dropoff`; same itinerary route authority
for pricing/create) — Bearer auth required; coordinates mandatory/validated (missing/invalid → 422).
Success (200) keeps the existing fields plus additive `snapped_waypoints`:

```json
{"polyline":[{"lat":9.9336,"lng":-84.0831},"...road-following..."],"total_distance_m":2094,"total_duration_s":190,"total_ascent_m":85,"total_descent_m":40,"elevation_aware":true,"is_estimate":false,"snapped_waypoints":[{"raw_lat":9.9333,"raw_lng":-84.0833,"snapped_lat":9.9336,"snapped_lng":-84.0831},{"raw_lat":9.94,"raw_lng":-84.1,"snapped_lat":9.9398,"snapped_lng":-84.1002}]}
```

**Road-edge snapped endpoints with stored road geometry (landed capability, `api_plans/STATUS.md`
`[routing]`):** every endpoint
(pickup, dropoff, ordered stops, and driver current-location origin) is projected onto the nearest
routable road **edge** along its stored OSM geometry polyline (`road_edges.geom`, canonical identity
`(region_id,id,source,target)` with the importer preserving `road_edges.id = ways.gid`; local
equirectangular metric per edge, deterministic `(distance, edge_id)` tie-break), not merely the
nearest vertex and never the retired straight source→target chord. The snap fraction is the
normalized **arc-length fraction** `S` along the stored polyline (`OffsetM = S * cost`); the chord
parameter is gone from routing math. Ready road-route polylines **start and end at the snapped road
projections** with no raw-pin connector and follow every selected road's stored geometry (the full
edge `0→1` slice is the stored polyline); raw request pins remain inputs only.
`snapped_waypoints` carries ordered raw+snapped records (`raw_lat`,`raw_lng`,`snapped_lat`,`snapped_lng`;
snapped fields omitted on estimates). Distance = prorated partial-edge A* costs (edge `cost` = road
length in meters; partial meters/cost/duration prorate by the used arc-length fraction `|toS-fromS|`,
and the full edge `0→1` is bit-for-bit the prior full-edge model). On the native elevation-aware
path, duration is grade-aware from the externally fitted shape-only model (`internal/routing/duration.go`:
fixed `v0=11 m/s`, `kUp=2.328526650445`, `kDown=0` boundary — the documented `1−kDown·|g|` downhill
branch cannot represent the source's >1 downhill ratios, so downhill is currently flat at `v0`
pending owner reconciliation — uncalibrated `vFloor=2.5 m/s`, valid `|g|<=0.04`; beyond is
parametric extrapolation up to `MaxGrade=0.15`; the full-edge directional profile grade/deadband/
`MaxGrade` is evaluated once, then cost/duration prorated by arc-length fraction; raw ascent/descent
telemetry stays the used-segment delta `(toS-fromS) * (zTarget-zSource)`). When elevation is
off/missing or on a straight-line estimate, it falls back to `distance / 11 m/s`. Distance stays true
meters. No route / disconnected covered graph → 500.

**Right-of-way stage 01 (flag-gated, default ON per owner decision; explicit flag off = legacy
behavior):** with `FEATURE_ROUTING_RIGHT_OF_WAY_ENABLED` enabled (the default), the native loader reads
`road_network_edges_pgr.oneway` (`0` both ways, `1` source→target, `-1` target→source) and
`road_class` (`0` default/unknown identity, `1` motorway/trunk, `2` primary, `3` secondary,
`4` tertiary, `5` residential/unclassified, `6` service/living_street, `7` minor/track/path)
into additive `routing.Edge` fields. `cost` stays pure road metres (never penalized); hard
one-way constraints are structural (the forbidden adjacency entry is omitted in `NewGraph`, and
partial-edge roots/goals/same-edge direct obey edge orientation), while soft road-class
preference is a search-only multiplicative factor `>= 1` from
`routing.DefaultRoadClassFactors` (`{1,1,1,1,1,1.4,2.0,2.5}`; class 0 always identity, zero
`CostWeights` profile = flat identity). Meters/duration/grade snap math still read the unmodified
length, and the haversine heuristic remains admissible. Snapping/coverage stay direction-agnostic
(one-way edges remain snap targets/coverage edges); `pruneUnroutableNodes`/`RoutableNodeIDs` stay
undirected. On flag-on, missing `oneway`/`road_class` columns fail closed as a graph-load error
(`500`, message names the region, `scripts/import-road-network.sh --region <id> --force`, restart)
— never an undirected fallback; flag off issues the old 4-column SELECT so pre-migration DBs keep
routing undirected. A covered but directed-unreachable trip is `routing.ErrNoRoute` → `500`, never
`is_estimate`. Re-import after migration 053 (`make import-osm-force` / script `--region <id>
--force`) then backfill elevation and restart; wire contract/route response shape is unchanged.

**Turn restrictions (right-of-way stage 02, default ON per owner decision):** behind global
default-on `FEATURE_ROUTING_TURN_RESTRICTIONS_ENABLED` (`features.turn_restrictions` on `/version`), the
native loader reads `road_turn_restrictions` (via-node `no_*`/`only_*` only; way-via,
`restriction:conditional`, car-exempt `except` incl. `psv`, and unknown manoeuvres are skipped and
reported by `cmd/osmtool`). Loader validation is fail-closed: a row referencing a missing/non-routable
edge/vertex or a via node not incident to both edges fails graph load with row id/region and a
re-import hint; flag on with a missing table also fails closed. Restrictions are a search-transition
constraint (state-expanded edge-based A*), never an edge cost — `cost` stays pure metres and
telemetry/wire shape are unchanged. A covered graph with no legal route is `ErrNoRoute` → 500, never
an estimate. Flag off never queries the table and is the pre-restriction engine exactly. pgRouting
ignores restrictions; served edge-snap routes always run native A*, the authoritative path.

**Required capability, fail closed:** production native/composite repos implement
`EdgeSnapRepository` + `EdgeSnapRouteRepository`; a repo missing either fails closed `500` (never
vertex/raw fallback inside a covered route). The production graph loader joins `road_edges` on
`(region_id,id,source,target)` in one query and **fails closed** on any missing row, NULL/empty,
non-LineString, non-4326, zero-length, or endpoint-mismatched geometry (offending edge id + re-import
hint in the error; an internal data fault, never a chord fallback or `is_estimate`). Programmatic/test
graphs that omit `Edge.Geometry` keep the legacy two-point source→target chord fallback. Existing
databases imported before the `ways.gid` identity fix must be re-imported
(`./scripts/import-road-network.sh --region <id> --force`), then elevation backfilled
(`./scripts/import-elevation.sh --region <id>`) and the API restarted (in-process graph cache).
When pgRouting is selected, edge-snapped routes are served by the native A* fallback with a one-time
warning/cached extension probe (`pgr_with_points` deferred); `/version` flag semantics are unchanged.

**Estimates and error split:** coverage is the perpendicular edge-projection distance to the stored
geometry polyline against the positive `ROUTING_SNAP_RADIUS_M` (default 50000 m; 0/negative/invalid
fail `cfg.Validate`; no always-snap opt-in). Any uncovered required endpoint, mixed/cross-region
itinerary, or unavailable routing datasource answers `200` with `is_estimate:true`, the **raw-pin
straight line** (through raw waypoints), `snapped_waypoints` with omitted snaps,
`elevation_aware:false`, and duration `total_distance_m / 11` — never 4xx and never a fabricated
snap. A routing-layer failure (no road network, invalid/missing geometry, disconnected covered graph,
unreadable registry/snap DB error, missing edge-snap capability) answers `500 INTERNAL`. Routing
stays **region-scoped / multi-city**: all endpoints must resolve through `routing_regions` to the
SAME region (snap-first over candidates ordered by bbox-center distance, defaulting to
`ROUTING_DEFAULT_REGION` or the `default_region=TRUE` row); each region may name a `datasource` (one
pool per datasource, one lazily built/evictable native graph per region; a down datasource degrades
to an estimate for its own regions only). Same-DB regions (`datasource` NULL) behave as before.
There is no unscoped/pre-region fallback.

**Persisted ride/stop snaps + geofence + WS:** rides persist booking-time optional
`pickup_snapped_lat/lng` and `dropoff_snapped_lat/lng`; stops (including the destination sentinel
and pass-stop response `stop`) persist optional `snapped_lat/lng` (migration `052`, all-or-nothing
when the whole itinerary is covered/non-estimate/single-region, otherwise all `NULL`). Existing
persisted snaps are booking-time values and are not backfilled after a geometry re-import.
Destination change atomically re-snaps the whole itinerary from stored raw coordinates (or clears
all snaps if the new destination is uncovered/mixed). Arrival/near-pickup geofence/dispatch ETA/route
origin use the **snapped pickup/origin when valid**, falling back to raw only when no snapped pickup
exists. `ride.updated` `PlaceInfo` pickup/dropoff gains additive optional `snapped_lat`/`snapped_lng`
(including destination-change dropoff); `ride.stop_progress` carries no coordinates (clients preserve
stop snaps from REST/merge). Admin rides stay **coordinate-free** (no raw or snapped coords; additive
`payment_method_type` only). Clients do **no client-side road-snap math**: they render
persisted/route snapped coordinates when valid, keep raw labels/addresses/request bodies, and fall
back raw on missing/null/malformed snaps or `is_estimate`.

⚠️ The Expo rider never draws its own fallback line: `apps/rider/src/features/map/route.ts`
(`routeStateFromApi`) maps a failed request to `{status:'error'}` and **no** line; `is_estimate` keeps the
API raw-pin geometry behind an explicit banner. A misclassified 4xx must still not be read as a user error —
answer 5xx, or 200 with `is_estimate: true`. The retired client `snapPickupToRoad` helper must not
return.

## Cross-cutting invariants

- **Contract sync is part of the change:** update annotations/DTOs, regenerate the canonical
  **OpenAPI 3.1** `docs/openapi.{json,yaml}` via `swag init` + `cmd/openapi` (which converts swag's
  Swagger 2.0 output to 3.1.0), regenerate the client with `npm run api:generate`, update
  `RIDER_API_GUIDE.md`/tests, and pass `npm run api:check`. Never hand-edit generated output.
  Production rollout checklist: `docs/production-readiness.md`.
- **Authorization/security:** use the centralized `internal/authz` actor/object policies; never
  leak foreign-object existence (hidden 404); keep driver projections free of payment method id,
  provider data, failure detail, and rider tip amount; never expose raw provider text/PAN/CVV.
- **Payments:** `payment_status` is accounting state, not fake charge evidence — nil processor
  leaves card/wallet `pending`; declines record `failed` + public code without undoing
  completion/driver credit; retries are explicit durable attempts
  (`POST /rides/:id/payment/attempts`) with CAS/idempotency; never report card/wallet `paid`
  without processor success. Create/update payment selection is explicit exactly-one-of a saved
  `payment_method_id` UUID or `payment_method_type:'cash'` (`422` on omitted/null/both/invalid;
  no server default lookup, no `null` unlink), and there is **no payment-method switch after
  completion**. **Cash** ("pay the driver directly") is a real settlement type: completed Cash
  stays `pending` with a pending `ride_fare` obligation and cash `pending` earning until the
  assigned driver confirms receipt via `POST /api/v1/driver/rides/:id/payment/received`
  (required `Idempotency-Key`, one atomic ride/payment/capture-ledger/earning/outbox/audit tx,
  replay idempotent, `200 {ride,stops}` + version bump) — no provider/attempt for Cash, Cash
  attempts rejected fixed `409`, admin Cash refunds/disputes `409`, Cash excluded from
  withdrawable balance but included in lifetime/month, Cash tips/cancellation-fee obligations
  card/platform-only, receipt `payment_method_type` additive; local/dev DBs need reset for
  migration `051`'s reset guard.
- **Ride/dispatch concurrency:** status transitions are conditional/CAS (`UpdateRideStatusFrom`,
  409 on lost races); only the currently offered driver may accept, through the single WS+HTTP
  `HandleAccept` funnel; offers are generation-guarded, re-read before offering, and withdrawn on
  cancel/decline/timeout with canonical WS frames.
- **Client state:** apps reconcile to server-authoritative state (pure lifecycle reducer, epoch/
  generation guards, terminal tombstones, ambiguous-create `GET /rides/current` recovery, WS
  recovery when local ride is missing). Never show Home/`rider-request` while an active ride exists;
  never auto-retry cancel; pure helpers/unit tests for every race.
- **Shared UI/design:** one role-agnostic primitive in `packages/` for shared flows (no role checks,
  no app-local duplicate/shim); preserve/review selector contracts in `design/specs/e2e-contract.md`
  before changes; update Storybook compositions and visual baselines intentionally.
- **Feature flags:** `FEATURE_TIPS_ENABLED`/`FEATURE_PGROUTING_ENABLED`/
  `FEATURE_PROMOTIONS_ENABLED` are default-off global env flags;
  `FEATURE_ARRIVAL_GEOFENCE_ENABLED`, `FEATURE_ROUTING_RIGHT_OF_WAY_ENABLED` and
  `FEATURE_ROUTING_TURN_RESTRICTIONS_ENABLED` are global-only and default-on (owner decision;
  unset/empty = on, explicit booleans/`on`/`off` accepted, malformed fails closed off). The
  arrival flag gates the server arrival geofence, proximity fields, `/version` and admin features
  (disabled keeps the legacy location shape and no auto arrival, while manual
  `PUT /driver/rides/:id/status` stays available). Per-region overrides are not supported for now,
  `GET /api/v1/version` is the app capability source, and pgRouting requires both the global flag
  and extension availability, with native A* permanent default/fallback.
- **Plans/docs/evidence:** land verified work in `STATUS.md`, delete landed plan files, trim partial
  plans, and update `depends_on`/references/AGENTS/README/env/scripts when routes/env names change.
  Adversarial verification precedes landing claims; stale docs/comments are findings, not cosmetic.
- **Verification discipline:** run `go test -count=1 ./...`, `go vet ./...`, `golangci-lint` (`0`
  issues on touched code), targeted integration tests with live DB where required, and the relevant
  Expo gates. Parallel agents can produce transient unrelated failures — verify the final tree.

## Conventions

- Go: `gofmt`; small focused packages; table-driven tests next to the code (e.g.
  `internal/routing/routing_test.go`). `make test` AND `make lint` must stay green. Do not `//nolint`
  or weaken `.golangci.yml`; handle the error (propagate, or log when best-effort/audit-only).
- TypeScript/Expo: shared primitives live in `packages/`; role-agnostic `packages/ui` has no
  `if (role === 'driver')` — variation is theme + props only. `apps/*/src/features` owns app-specific
  composition. No raw design values in screens (tokens only); no new shim layers. `npm run lint`,
  `npm run test:unit`, `npm run design:parity` and `npm run verify` must stay green; dual rider/driver
  Storybook stories and their baselines are part of the design gate, never optional.
- Commits: short conventional messages (`feat:`/`fix:`/`docs:`). When behavior changes, update the
  domain's `STATUS.md` (condense the landed plan, record any new known bug) via the
  `plan-management` skill and the domain planner agent.
