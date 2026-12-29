# api_plans — Status

> Region-indexed, multi-city routing/fare/push API on PostGIS. `GET /api/v1/navigation/route` is a
> stable contract; `/estimates/price` is a `POST` with an ordered `stops` body (hard cutover from
> `GET`). Owner: `api-planner`.
> Verify: `make test` / `make lint` / `make test-integration` / `gofmt -w <files> && go vet ./...`.
> Production rollout checklist: [`docs/production-readiness.md`](../docs/production-readiness.md).

> Evidence cites files + symbols; line numbers are kept only where re-verified 2026-11-28 (they rot
> fastest in this tree). Landed claims are those already adversarially confirmed; a condensation pass
> does not re-verify semantics.

## Landed

### [routing]
- Region-scoped resolution + `is_estimate` fallback: snap-first over `routing_regions` candidates
  ordered by bbox-center distance (defaulting to `ROUTING_DEFAULT_REGION` or the
  `default_region=TRUE` row); a pin farther than the positive `ROUTING_SNAP_RADIUS_M` (**default
  50000** m; non-positive/invalid values fail `Config.Validate` at startup) from any road, a
  cross-region trip, or an uncovered pin answers **200** `is_estimate` with the straight-line
  haversine polyline — `internal/service/navigation.go` (`GetRoute`/`ResolveRegion`/`estimateRoute`),
  `internal/config/config.go` (`DefaultRoutingSnapRadiusM`/`routingSnapRadiusFromEnv`),
  `internal/handler/platform.go` (`NavigationRoute`, registered at `internal/router/router.go`).
- Region-scoped routing is the ONLY routing seam: the
  pre-region `legacyRoute`/unscoped `GetShortestPath` graph, `legacyWeights`, and the optional
  `RegionSource`/`RegionRouter` fallbacks are removed. `NavigationRepository` is
  `RegisteredRegions` + `Snap` + `RouteInRegion`; an unreadable registry fails closed as internal
  error (500), never silently routing unscoped or flattening every route to an estimate — pinned by
  `TestGetRouteRegistryUnreadableFailsClosed` (`internal/service/regions_test.go`).
- Coverage gate: an uncovered pin is a routing **data gap** with its own sentinel, never an outage —
  `ErrPinUncovered` (`internal/repository/errors.go`); the region resolver's `Snap` owns coverage
  and the native `RouteInRegion` does not re-decide it (the ~0.5% PostGIS/Go boundary band can
  never 500), and the service maps the gap to `200 is_estimate` (`internal/service/navigation.go`);
  pinned by `TestRadiusBoundaryBandBetweenTheTwoCoveragePredicates`
  (`internal/repository/pin_uncovered_test.go`) + `tests/route_uncovered_estimate_test.go`.
- Elevation coverage gate: ingest and runtime share ONE constant
  `DefaultElevationMinCoverage = 0.99` (`internal/config/config.go:240`; `cmd/elevtool/main.go:75`
  defaults `-min-coverage` to it; `scripts/import-elevation.sh:28` mirrors it and scopes the
  post-import assertion to `--region`). Closes bug #24; pinned by
  `TestElevationMinCoverageIsOneSharedIngestRuntimeGate` (`internal/config/config_test.go:317`).
- Multi-city single stack: one pool per `routing_datasources` row (per-datasource password from
  `DATASOURCE_<ID>_PASSWORD` or `~/.pgpass`, never the row) and one lazily built, evictable native
  graph per region, so a down datasource degrades only its own regions —
  `internal/repository/datasource.go:28,137`, `internal/repository/navigation_repo.go:300,350`,
  `internal/config/config.go` (`ROUTING_MAX_REGIONS_IN_MEMORY`, `RoutingDatasource*`).
- Native A\* engine + uniform spatial-grid snap (grid ~77,000× faster than the linear scan: 163 ns
  vs 12.4 ms) — `internal/routing/routing.go:53` (`cells [][]int64`), `:93-210`
  (`buildGrid`/`gridNearest`); `make benchmark` (`Makefile:31`).
- pgRouting is opt-in via the shared global feature resolver (`FEATURE_PGROUTING_ENABLED`
  default false; global-only, no per-region overrides): `CompositeNavigationRepo` selects native
  or pgRouting when enabled and the region datasource has the extension, caches availability, and
  falls back to native with a warning; registry/snap stay on native —
  `internal/repository/composite_routing_repo.go`,
  `internal/repository/pgrouting_repo.go`, `internal/features/features.go`,
  `internal/router/router.go:132-137`; tests `internal/repository/composite_routing_repo_test.go`.
  The old global `ROUTING_ENGINE` env
  special-case is removed; migration 012 still removes only the legacy demo stub when pgRouting is
  absent, and elevation remains inert for pgRouting-routed regions (warned at boot).
- Elevation **on by default** for the native engine at the measured operating point
  `AscentW=12, DescentW=0.3, MaxGrade=0.15, DeadbandM=3.8` (each default carries its measured
  reason; `defaultElevationDeadbandM` is calibrated to the p95 `|Δz|` of relief-certified flat edges
  by `internal/repository/elevation_calibration.go`). Unset/empty env → on, garbage → off
  (fail-closed parse, `internal/config/config.go:331`). `ROUTING_ELEVATION=off` reproduces the
  pre-elevation engine exactly — `internal/routing/elevation.go:11` (`CostWeights`), `:55,66,74`
  (`weightedEdgeCost`/`deadband`/`clamp`), `internal/config/config.go:75` (`RoutingElevation`),
  `internal/repository/navigation_repo.go:423,456` (`resolveElevation`/`fillUnknownElevation`);
  default pinned by `TestRoutingEngineDefaultIsNative` (`internal/config/config_test.go:159`).
- DEM ingest: stdlib-only gzipped-SRTM reader, tile set derived from the **vertex set** (not the
  bbox), transaction-wrapped `COPY` into `road_network_vertices_pgr.elevation_m` (migration 014),
  unmatched vertices stay NULL, post-import assert exits non-zero below the gate;
  `make import-elevation` = `import → elevation → restart` — `cmd/elevtool/hgt.go`,
  `cmd/elevtool/main.go:75`, `scripts/import-elevation.sh`.
- Additive elevation response fields: raw `total_ascent_m`/`total_descent_m` +
  `elevation_aware`, always present (0/false when off), raw metres never the weighted cost —
  `internal/handler/platform.go` (`Route`), `internal/handler/responses.go:229-246`.
- **Duration calibration derivation (partial — data-blocked):** read-only deterministic
  `cmd/calibtool` derives per-segment signed grade vs observed speed from completed rides'
  `ride_track_points` with the shipped teleport/jitter gates, edge snapping, fixed grade bins,
  distance-weighted held-out split, outlier policy, grade-coverage and acceptance bar, writing
  `data/elevation_duration_calibration/{segments.csv,bins.csv,manifest.json}` plus documented
  schema/fit procedure/provenance in that directory's `README.md` (tracked via a `.gitignore`
  exception). Local read-only run: 0 qualifying rides / 0 accepted segments (only 2 track points;
  no completed ride with both actual duration and distance), so `acceptance.met=false` and the
  duration-model stage remains blocked on real calibration data or a reconciled external
  reference; synthetic tests cover gates/join/bins/split/validation — `cmd/calibtool/**`,
  `data/elevation_duration_calibration/**`. Shared helper/parity mirrors remain because routing
  internals are unexported.

- **Single-source snapping + routable graph filtering:** `GetRoute` keeps each
  pin's `SnapResult` and routes from the resolved vertex IDs via
  `VertexNavigationRepository.RouteInRegionVertices` (native
  `RouteWithWeightsIDs`, pgRouting `pgr_dijkstra` on those IDs, composite
  forwarding); Native `SnapWithError` snaps directly on the same in-memory graph
  routing uses, eliminating the second/third snap and the PostGIS-vs-Go radius
  band. `routing.RoutableNodeIDs` / `NewGraph` exclude isolated/self-loop-only
  vertices and tiny disconnected fragments (<0.1% of the largest component) from
  the spatial index; region graph loading reuses the same predicate (elevation
  `known` filtered with nodes) and logs the pruned count. `snapRegionSQL`
  (pgRouting repo compatibility path) only selects vertices with a usable
  incident edge whose other endpoint exists in the same region. Contract comment
  clarifies uncovered/data-gap answers are estimates while genuine large
  disconnected components still surface `ErrNoRoute`; pinned by
  `internal/routing/routing_test.go`, `internal/repository/navigation_prune_test.go`,
  `internal/repository/pin_uncovered_test.go`, `internal/service/regions_test.go`,
  `internal/repository/regions_integration_test.go` (self-loop/dangling
  regression + lone-vertex updated), `pin_uncovered_integration_test.go` and
  `pgrouting_repo_integration_test.go` — `internal/routing/routing.go:59,68,92,318`,
  `internal/repository/navigation_repo.go:51,133,203,500,687`,
  `internal/repository/pgrouting_repo.go:148`,
  `internal/repository/composite_routing_repo.go`, `internal/service/navigation.go:146,185`.
- **Road import integrity gate:** the importer skips `source = target` ways for
  both edge tables and reports skipped self-loops plus orphan-vertex counts
  after copying the pgr tables; runtime filtering remains defense for existing
  databases — `scripts/import-road-network.sh:624,634-665`.

### [logging]
- **Routing/fare failure diagnostics:** itinerary errors include `leg i/N` and
  endpoints; region route errors include region, datasource, both snapped
  vertex IDs/distances (preserving `%w`); estimate failures include bounded
  stop count/coordinates; `snapInRegion` distinguishes `sql.ErrNoRows` from
  real DB errors and logs the latter, while optional `SnapWithErrorRepository`
  propagates snap DB failures so `resolveRegion` fails closed instead of
  returning an unlogged 200 estimate — `internal/service/navigation.go:268,416`,
  `internal/handler/platform.go:494,544`,
  `internal/repository/navigation_repo.go:58,203`,
  `internal/repository/pgrouting_repo.go:110`; pinned by
  `TestGetRoutePropagatesSnapQueryError`,
  `TestGetItineraryRouteHardLegErrorPropagates`.

### [errors]
- Taxonomy: two sentinels (`ErrNotFound`, `ErrConflict`) + a `wrapDB` classifier
  (`internal/repository/errors.go:19,23,56`); all repository sites route through it.
- HTTP envelope `{"error":{"code":...,"message":...}}` via `fail`/`respondRepo`/`bindJSON`
  (`internal/handler/respond.go:25,71,143`): repo errors → 404 `NOT_FOUND` / 409 `CONFLICT` / 500
  `INTERNAL` (operation-specific sentence; the cause is attached via `c.Error`, `err.Error()` is
  never public); validation → 422 `VALIDATION_ERROR` with human field names; malformed body → 400.
  Documented in `RIDER_API_GUIDE.md` `## Errors`.
- A DB outage during login/refresh/reset answers **500**, never 401/400 (401 only for a genuinely
  bad token): service sentinels `ErrInvalidCredentials`/`ErrInvalidRefreshToken`/
  `ErrInvalidResetToken` (`internal/service/auth.go`); pinned by `TestLoginDBOutageIs500Not401`
  (`tests/error_contract_test.go`).
- A failed write never answers success (10 `INTERNAL` sites across `handler/{driver,rider,geo}.go`);
  revocation fails closed (no new token pair / no password write —
  `internal/service/auth.go` `RefreshAccessToken`/`ForgotPassword`/`ResetPassword`).
- Ancillary rows are best-effort and logged, never fatal: `ride_events`/idempotency rows are written
  after the authoritative commit (`internal/service/ride.go` `CreateEvent` call sites), and the
  dispatch goroutine's error is no longer discarded (`internal/handler/ride.go`).
- Idempotency replay is **byte-faithful for every content type**: the body is stored as a JSON
  *string* of the exact captured bytes (key order/whitespace/numeric formatting survive `JSONB`),
  `response_content_type` is replayed via `c.Data`, and an empty capture replays zero bytes.
  Corrupt/legacy-shaped stored bodies never replay and migration 047 invalidates pre-fingerprint
  rows — `internal/middleware/idempotency.go`, migration 017/047. Closes bugs #16–#18, #22.

### [dispatch]
- `no_driver_available` persists on a real database: `rideStatusTimestampColumn` +
  `updateRideStatusQuery` emit the no-timestamp-column form for statuses without one (the old code
  emitted `SET status=$1, =$2` → Postgres syntax error, so "nobody found" rides stayed `pending`) —
  `internal/repository/ride_repo.go:305,330,341`; pinned by
  `TestRideRepoUpdateRideStatusNoDriverAvailable` (DB-backed,
  `internal/repository/ride_status_integration_test.go`) +
  `TestDispatchNoDriverAvailablePushesTerminalUpdateOnSuccess` (`internal/service/dispatch_test.go`).
  Closes bug #26. `api_plans/STATUS.md [rides]`'s `UpdateRideStatusFrom` must preserve this form.
- A failed terminal write **skips the rider push** on both dispatch paths (one `finishWithoutDriver`
  helper: zero-candidate and candidates-exhausted); the trace is still published from a `defer` so
  support sees the attempt — `internal/service/dispatch.go:113,167,181`; pinned by
  `TestDispatchNoDriverAvailableWhenPersistenceFails` + `TestDispatchFailedTerminalWriteDoesNotPushTheRider`.
- Liveness-aware hub presence: `Hub.IsConnected` is true only for a client seen within
  `clientLivenessTTL = 28 s` (refreshed on every inbound frame incl. the protocol ping/pong), and a
  candidate that fails the ~450 ms fast backoff is **parked** for the bounded
  `socketRearmWindow = 3 s` and re-offered if it reconnects; only a driver who never reconnects
  records one `skipSocketNotConnected` — `internal/websocket/hub.go:23,220`,
  `internal/service/dispatch.go:194,200`. Closes bug #11 (the driver-side keep-alive half landed in
  the driver app).
- `POST /api/v1/driver/rides/:id/decline` is real: bound to `rideHandler.DeclineRide`
  (`internal/router/router.go:254`, `internal/handler/ride_decline.go:25`),
  funnelling through `DispatchService.DeclineOffer` (records `skipDriverDeclined`) — active offer →
  `200 {"status":"declined"}`, no active offer → 404 `NOT_FOUND`, malformed id → 422.

### [consistency]
- **Conditional transitions + optimistic concurrency + outbox:** migration `044` adds `version`
  columns across rides/users/preferences/payment methods and self-heals `outbox_events` +
  `outbox_consumer_receipts`; typed stale conflicts (`ErrStaleVersion`) and conditional
  `TransitionRideStatus` with expected-state/version guards, transactional ride outbox events,
  no-timestamp SQL form preserved for `no_driver_available`; destination / ride payment-method /
  profile / preferences versioned writes accept body `expected_version` or
  `X-Expected-Version`/`If-Match` (409 stale, additive `version` + `X-Entity-Version`), payment
  attempt claims map zero-row conflicts; payment/ride events enqueue through the outbox service
  with a durable relay claim/lease/retry loop, consumer receipt dedup, event router seam,
  graceful server shutdown, and direct WS/ETA live paths preserved — migration
  `044_optimistic_concurrency_and_outbox.up.sql`, `internal/repository/{errors.go,ride_repo.go,user_repo.go,preferences_repo.go,payment_attempt_repo.go,outbox_events_repo.go}`,
  `internal/service/{ride_transition.go,outbox_dispatcher.go,ride.go,dispatch.go,payment.go}`,
  `internal/handler/{expected_version.go,ride.go,rider.go,driver.go,rider_services.go}`,
  `internal/router/router.go`, `cmd/server/main.go`; tests
  `internal/repository/consistency_integration_test.go`, `ride_repo_test.go`,
  `tests/testutil/*`; OpenAPI/client/guide synced in `8700569`. App adoption landed: rider
  profile/preferences/destination/ride-payment and driver profile/online-status send
  `expected_version` from loaded server versions, handle stale 409 with authoritative refresh +
  explicit retry (no auto-loop), and merge versioned ride/payment responses monotonically —
  `apps/rider/src/features/consistency/version.ts`,
  `apps/rider/src/features/{profile,payments,ride}/*`, `apps/driver/src/core/{profile,stage}.ts`,
  `apps/driver/src/features/{profile,online,trip}/*`, app tests.

### [fare]
- Region-scoped, versioned pricing engine (migration 019): `fare_regions` (currency + IANA
  timezone), `fare_rates` (integer **cents**, effective-dated, partial unique active index),
  `fare_demand_windows`, and the audit cols on `rides` — `internal/repository/fare_repo.go`
  (main-DB reads only, never the region's `datasource` pool), `internal/service/fare.go:103-214`.
- One unified `conditions_multiplier = demand(region-local time) × supply(nearby drivers)` clamped
  `[1.0, FARE_MAX_MULTIPLIER]` (**default 3.0**); demand windows are evaluated in the region's IANA
  timezone (missing timezone ⇒ ×1.0, never a guessed offset); empty windows reproduce the
  pre-`[fare]` fare exactly; **no cross-region card fallback** — a region with no active card is a
  typed `FareConfigurationError` → 500, and `make seed-fares` is a required per-region deploy step —
  `internal/service/fare.go:209,214`, `internal/config/config.go:88,92`, `cmd/faretool/main.go`.
- Capped climb uplift on the **distance leg only** (migration 020): `min(ascent_per_km × factor, cap)`
  clamped `[0, cap]`, factors derived at card-author time from a documented energy model (sedan
  0.001377 / suv 0.001446 / luxury 0.000872, cap 0.15 = `fareSeedGradeUpliftCap`); exactly `0`
  unless the route is elevation-aware, the leg non-zero, the card enables it, and the route climbed —
  a fail-flat total stays bit-identical to pre-020 —
  `internal/database/fare_seed.go:53,57-59,179`, `internal/service/fare.go`.
- Booking snapshot + completion recompute: `fare_region_id`/`fare_rate_id`/`fare_currency`/
  `grade_uplift_pct`/`grade_ascent_m` snapshotted at create (`internal/service/ride.go:315-342`);
  on `completed`, `RecomputeActualFare` prices the **stored actuals** against the **booked** card
  and reuses the **booked** conditions multiplier verbatim (demand windows and live supply are
  deliberately not re-sampled ⇒ deterministic retries), and `FinalizeRideFare` copies the pre-final
  money into hidden `quoted_*` and writes the final in one statement guarded by
  `quoted_total_fare IS NULL` (exactly-once; the state machine rejects `completed→completed`).
  Migration **023** puts `grade_uplift_pct` on the same split: a completed ride's `grade_uplift_pct`
  is the uplift APPLIED to its final distance leg, the booked value lives in
  `quoted_grade_uplift_pct` (`json:"-"`) — `internal/service/fare.go:310`,
  `internal/service/ride.go:433,516-532`, `internal/repository/ride_repo.go:414`.
- `POST /estimates/price` is the only estimate route (GET removed, no alias, no `Deprecation`
  header — a stale GET answers 404); the body mirrors `POST /rides` (`pickup_*`/`dropoff_*` +
  ordered `stops`) — `internal/router/router.go:299`, `tests/estimates_price_post_test.go`.
- One shared stop cap `RIDE_MAX_STOPS` (`DefaultRideMaxStops = 8`,
  `internal/config/config.go:150`) enforced once in `BuildItinerary` (`internal/service/ride.go:232`)
  for create and estimate; over-cap → 422 with the cause attached.
- Waypoint-aware booking quote summed once: `RequestRide` passes the intermediate waypoints to
  `CalculateItineraryEstimate`, zero stops delegates structurally to `CalculateEstimate` (no-stop
  price bit-identical), one base + one multiplier + one capped uplift + one half-up round over the
  summed route — `internal/service/ride.go:288`, `internal/service/fare.go:140,158,209,214`.
- Additive `is_estimate` + per-leg `legs` on the **estimate response only** (create/receipt payloads
  stay aggregate) — `internal/handler/responses.go:199,205,210`; cross-region/uncovered itinerary →
  whole-itinerary straight-line estimate on the default card, one leg per consecutive pair —
  `internal/service/navigation.go:245-289,314`.

- **Tax/fee/currency precision + receipt breakdown:** closed ISO-4217 minor-unit exponent policy
  (`USD 2`, `JPY 0`, `KWD 3`, etc.), fail-closed `FARE_CURRENCY` canonicalization/validation,
  integer half-up rounding/allocation and inclusive-tax extraction with exact reconciliation;
  self-healing migration `043` adds region/versioned effective-dated `fare_tax_fee_rules`
  (bps/fixed minor units, taxable base, inclusive/exclusive, caps, rounding mode, currency-match
  trigger) and nullable booked ride breakdown/rule snapshot columns with a reconciliation CHECK;
  rides snapshot booked rules so completion/receipts never adopt later rules; missing
  breakdown/currency fails closed with no zero-tax/fee or USD synthesis, and cross-currency
  mismatches fail closed; receipt money and tips are integer minor units only
  (`receipt.breakdown`, `ride_tips.amount_cents`) with legacy float mirrors removed from the
  fresh-start schema (no pre-043/pre-019 compatibility backfill) —
  `internal/model/{fare_money.go,fare_tax_fee.go}`, `internal/repository/{fare_repo.go,fare_tax_fee_repo.go,tip_repo.go}`,
  `internal/service/fare.go`, `internal/service/ride.go`, `internal/handler/{responses.go,ride.go,tip.go}`,
  migrations `005`, `025`, `043`; tests `fare_money_test.go`, `fare_tax_fee_test.go`,
  `fare_tax_fee_integration_test.go`, `receipt_breakdown_test.go`, `tip_integration_test.go`.
  App receipt adoption landed: rider receipt renders complete integer-minor tax/fee lines,
  discount/tip/subtotal/totals and owner-rider `receipt.payment` ledger summary; driver receipt
  renders driver-safe breakdown lines while defensively ignoring any rider tip/payment fields
  (`apps/rider/src/features/ride/receiptBreakdown.ts`, `ReceiptScreen.tsx`,
  `apps/driver/src/core/{receipt,honesty}.ts`, `ReceiptScreen.tsx`, stories/tests).
- Legacy payment seams removed: `PaymentProviderAdapter` + payment-domain repository are the sole
  production path; `PaymentProcessor`/`ProviderAdapterProcessor` and nil-domain attempt-only
  fallback are gone; new obligations/tips create canonical ledger entries only (no `legacy:capture`
  runtime branch) — `internal/service/{payment.go,payment_provider.go}`,
  `internal/repository/payment_domain_repo.go`, `internal/router/router.go`.

### [features]
- Shared default-off **global-only** opt-in flags for **tips**, **pgRouting** and
  **promotions** (`FEATURE_TIPS_ENABLED=false`, `FEATURE_PGROUTING_ENABLED=false`,
  `FEATURE_PROMOTIONS_ENABLED=false`, fail-closed parse). Per-region overrides are not supported
  for now (admin region-override routes removed; no `region_features` table exists in the
  fresh-start schema; to be revisited later). `GET /api/v1/version` exposes
  `features.<name>.enabled` only;
  `FEATURE_ARRIVAL_GEOFENCE_ENABLED` is global-only and defaults **on** (unset/empty = on;
  malformed fails closed to off), gating the server proximity arrival geofence and proximity
  `driver.location` fields while manual `PUT /driver/rides/:id/status` stays available (legacy
  `GEOFENCE_ENABLED` retired) — `internal/config/config.go`,
  `internal/features/features.go`, `internal/service/arrival.go`, `internal/handler/geo.go`.
  promotions gates `/api/v1/promotions*` + `/api/v1/admin/promotions*` with `404`, tips gates
  tips (`404` before writes), pgRouting selects globally where extension available with native A*
  permanent/default fallback; admin `GET /admin/features` lists global defaults —
  `internal/config/config.go`, `internal/features/features.go`,
  `internal/handler/{platform.go,responses.go,tip.go,promotion.go,admin_catalog.go,admin_features.go}`,
  `internal/repository/composite_routing_repo.go`, `internal/router/router.go`; tests
  `internal/config/config_test.go`, `internal/features/features_test.go`,
  `tests/feature_flags_test.go`, `internal/repository/composite_routing_repo_test.go`.

### [payments]
- Durable payment attempts + CAS/idempotency/timeout: `payment_attempts` (migration `028`), claim
  with ride row lock / active-attempt uniqueness / reuse of stable provider key, finalize
  `processing → paid|failed` conditionally, provider call outside the transaction with context
  timeout, and no fake `paid` on nil processor — `internal/repository/payment_attempt_repo.go`,
  `internal/service/payment.go`, `internal/model/payment_attempt.go`; integration tests
  `internal/repository/payment_integration_test.go`, `internal/service/payment_integration_test.go`.
- Money-safety locks + recovery: method update locks the ride/method and rejects active attempts;
  delete locks the method and blocks active rides or `pending`/`failed` references (including
  completed); completed non-paid rides can attach/unlink a method and retry; open status allowlist
  rejects `no_driver_available`/`cancelled` — `internal/repository/ride_repo.go:585-641`,
  `internal/repository/payment_method_repo.go:65-126`, `internal/model/payment_attempt.go:58-63`,
  `internal/service/payment.go:126-150`, `tests/payment_security_stage02_test.go`,
  `internal/repository/payment_security_integration_test.go`.
- Public failure codes + masking + expiry + tip replay: fixed public code set mapped from provider
  errors with CHECK constraint (migration `031`), raw text server-only, debug logger masks
  PAN/CVV/card fields, UTC month expiry validation, tip replay checks existing tip before method
  validation and maps FK races — `internal/model/payment_failure.go`,
  `internal/middleware/debug_logger.go`, `internal/handler/card_expiry.go`,
  `internal/handler/rider_services.go:124-139`, `internal/repository/tip_repo.go:49-139`,
  `internal/database/migrations/031_public_payment_failure_codes.up.sql`; tests
  `internal/handler/card_expiry_test.go`, `internal/middleware/debug_logger_test.go`,
  `internal/repository/tip_integration_test.go`.
- Finalized contract/routes: `PUT /api/v1/rides/:id/payment` (UUID or `null` unlink),
  `POST /api/v1/rides/:id/payment/attempts` (no body, `Idempotency-Key` honored), old
  `/payment-method` and `/payment/retry` routes removed, tip `201` first create / `200` replay —
  `internal/router/router.go:382-385`, `internal/handler/ride.go`, `internal/handler/tip.go:146-150`;
  real swag annotations/DTOs, regenerated `docs/openapi.{json,yaml}`, overlays/generated client,
  integer-minor receipt breakdown/tip (`breakdown.tip_minor`; legacy `tip_amount`/float tips removed)
  + WS `payment_status`, `PAYMENT_UNAVAILABLE` non-retryable in
  `packages/api-client/src/client.ts:57-62`, and `RIDER_API_GUIDE.md` updated — tests
  `packages/api-client/test/contract.test.ts`, `tests/ride_payment_test.go`,
  `tests/payment_security_stage02_test.go`; `npm run api:check` green.
- **Payment domain / ledger / webhooks / reconciliation:** migration `035` adds `payments`
  (one integer-cent obligation per `(ride_id, kind)` with immutable amount/identity trigger and
  method snapshot), append-only signed-cent `payment_ledger_entries` (immutability trigger;
  compensating entries only), attempt linkage/provider metadata, tip cents/payment linkage,
  refunds/disputes, unique provider webhook events, and reconciliation records; completion records
  an obligation without fake `paid` (nil processor/method stays pending; declines stay failed and
  never become paid from late success webhooks; partial refunds/chargebacks post ledger entries);
  APIs `GET /payments/:id` and `GET /rides/:id/payment` return ledger-derived integer-cent totals
  with owner/scoped-admin authz (drivers denied/hidden, public projection strips provider refs/
  failure detail/keys), receipts expose additive payment totals only to owner rider, HMAC webhook
  endpoint validates raw-body signature/timestamp/replay/idempotency, admin scoped
  refunds/disputes/reconciliation/ops-report endpoints and provider adapter/observer seams landed
  (external vendor adapter selection and vendor settlement formats remain open);
  `cmd/payrecon` provides settlement matching — `internal/database/migrations/035_payment_domain_model.up.sql`,
  `internal/model/payment.go`, `internal/repository/payment_domain_repo.go`,
  `internal/service/{payment.go,payment_provider.go,payment_observability.go}`,
  `internal/handler/payment_domain.go`, `cmd/payrecon/main.go`; tests
  `tests/payment_domain_test.go`, `internal/repository/payment_domain_integration_test.go`,
  `internal/service/payment_provider_test.go`; Swagger/generated client synced (`api:check` green).
  Owner-rider receipt ledger summary adoption landed in
  `apps/rider/src/features/ride/receiptBreakdown.ts`/`ReceiptScreen.tsx` (status + ledger totals,
  omitted when absent, never exposed to driver receipts).
- Rider-service persistence: rider-scoped payment-method metadata, opaque JSONB preferences
  (`GET/PUT /rider/me/preferences`, empty object on missing row), and accounting-only one-tip-per-
  ride records (opt-in gated) — migration `025_rider_services.up.sql`,
  `internal/handler/rider_services.go`, `internal/handler/tip.go`,
  `internal/repository/payment_method_repo.go`, `internal/repository/preferences_repo.go`,
  `internal/repository/tip_repo.go`; integration test
  `internal/repository/tip_integration_test.go`.

### [favorites]
- Persisted rider-scoped saved places: migration `033` creates the canonical `rider_favorites` table
  (`provider`/`place_id`/`updated_at`, canonical CHECKs + partial unique
  `(rider_id, provider, place_id)`); no legacy 007 evolution/backfill path exists; list/create/
  delete are rider-scoped, foreign/unknown delete is `404`, duplicate place is `409`, strict JSON
  binding rejects unknown fields — `internal/repository/favorite_repo.go`,
  `internal/handler/favorites.go`, `internal/router/router.go:326-328`, `tests/favorites_test.go`.
- Typed contract + DB-backed coverage: real swag annotations/DTOs, regenerated OpenAPI 3.1 and
  generated client (`getRiderFavorites` typed, `postRiderFavorites` body typed, delete typed),
  and integration tests for SQL ordering/scoping/conflicts —
  `internal/handler/favorites.go`, `internal/handler/responses.go`,
  `internal/repository/favorite_integration_test.go`,
  `packages/api-client/src/generation/overlays.mjs`, `packages/api-client/test/contract.test.ts`,
  `docs/openapi.{json,yaml}`, `RIDER_API_GUIDE.md`.

### [promotions]
- **Rider promotions domain (partial — quote/ride/receipt discount integration remaining):**
  fresh-start canonical `promotions` schema in migration `007` (integer-cent fixed/percentage
  discounts, region/currency scope, caps/min-fare/vehicle/new-rider/effective-window and
  max/per-rider limits) plus migration `042` indexes and a race-safe `promotion_redemptions` ledger
  with unique ride and idempotency constraints; no legacy 007/042 float columns or promotion
  backfill/audit migration exists; rider-only `GET /api/v1/promotions` (cursor pagination) and
  idempotent `POST /api/v1/promotions/apply` (quote evaluation without redemption, or ride
  redemption with row/advisory locks, outbox event and explicit cents breakdown), standard error
  envelopes (`404`/`409`/`422`), policy-neutral admin Create/Update/Archive service/repository hooks
  (no admin routes yet by design), adapted `WELCOME10` seed row, and regenerated
  OpenAPI/client/overlay docs — `internal/database/migrations/{007_create_misc,042_rider_promotions}.up.sql`,
  `internal/model/promotion.go`, `internal/repository/promotion_repo.go`,
  `internal/service/promotion.go`, `internal/handler/promotion.go`, `internal/router/router.go`,
  `scripts/seed.sql`, `packages/api-client/**`, `RIDER_API_GUIDE.md`; tests
  `internal/model/promotion_test.go`, `internal/service/promotion_test.go`,
  `internal/repository/promotion_integration_test.go`, `tests/promotions_test.go`. Feature-flagged
  default-off/global-only (`FEATURE_PROMOTIONS_ENABLED=false`): rider list/apply and admin catalog
  routes return `404 NOT_FOUND` when off; `/version` exposes `features.promotions`. Ride/receipt
  coupling landed: ride redemption atomically updates the locked ride's explicit integer
  breakdown/`total_fare` alongside redemption/usage/outbox, preserves booked tax/fee rules,
  completion preserves the booked discount snapshot, receipt totals reconcile with
  `breakdown.total_minor`, replay never double-applies — `internal/repository/promotion_repo.go`,
  `internal/service/{promotion.go,fare.go,ride.go}`, `internal/handler/ride.go`; tests
  `promotion_discount_test.go` (service/handler), `promotion_integration_test.go`,
  `tests/promotions_test.go`; guide updated. Pre-booking `promo_code` on estimates/ride creation and
  its product/DTO/reservation contract are **deferred (owner decision, 2026-12-29)**; admin HTTP
  exposure is landed in `[admin]` (`/api/v1/admin/promotions` CRUD/archive).

### [perf]
- **Response compression + pool budget:** gzip responses ≥2048 bytes via `gin-contrib/gzip`
  with explicit `/ws` bypass, `Vary: Accept-Encoding` guaranteed (existing CORS `Origin`
  preserved, error responses untouched, non-negotiating clients identity), no h2c/HTTP2
  (deferred to TLS); main pool defaults unchanged and aggregate pool-budget helpers pin
  `25 + N×10 <= 90` (6 datasources; 7th/unbounded rejected) — `internal/middleware/compression.go`,
  `internal/database/{postgres.go,pool_budget.go}`, `internal/router/router.go`,
  `cmd/server/main.go`; tests `internal/middleware/compression_test.go`,
  `internal/database/pool_budget_test.go`, `tests/compression_test.go`; `go.mod` adds direct
  `github.com/gin-contrib/gzip v1.2.6` (already in module graph).

### [ops]
- **Multi-instance shared state:** optional `STATE_BACKEND=postgres` (default `memory`
  preserves single-instance behavior; no Redis dependency) shares sliding-window rate limits
  (`rate_limit_hits` via advisory xact locks, fail-closed `503 RATE_LIMIT_UNAVAILABLE` with
  optional `RATE_LIMIT_FAIL_OPEN=true`), idempotency in-flight leases (`state_leases`),
  WebSocket presence/ownership (`ws_presence`) and cross-replica fan-out via Postgres
  `LISTEN/NOTIFY` with local ownership dedup, plus transactional advisory lock for the
  driver-liveness sweeper; `INSTANCE_ID`, observer/log events, existing 429/headers and
  single-instance fallback preserved — migration `041_shared_state.up.sql`,
  `internal/state/{state.go,postgres.go}`, `internal/middleware/{ratelimit.go,idempotency.go}`,
  `internal/websocket/hub.go`, `internal/repository/geo_repo.go`,
  `internal/config/config.go`, `internal/router/router.go`; tests
  `internal/state/postgres_integration_test.go`, `internal/middleware/{ratelimit_test.go,idempotency_state_test.go,shared_state_integration_test.go}`,
  `internal/websocket/{hub_shared_test.go,hub_integration_test.go}`,
  `internal/repository/shared_state_lock_integration_test.go`,
  `internal/config/state_config_test.go`. `.env.example` documents backend/instance/fail-open.

- **Observability, tracing, metrics + audit logs:** centralized redaction policy reused across
  structured logs (`LOG_FORMAT=text|json`), error/debug middleware, span attributes/events and
  metric labels; W3C `traceparent` HTTP middleware + service/worker/outbox spans with parent-based
  sampling (`TRACE_SAMPLE_RATIO`) and exporter observer seam; in-process Prometheus-text metrics
  (`/metrics` gated by `METRICS_ENABLED`/`METRICS_TOKEN`) covering HTTP, auth failures, routing/
  fare/payment/dispatch/push outcomes, webhooks, outbox trace/lag/failures, shared state/rate
  limits and WS presence; append-only `audit_logs` enforcement trigger + indexes and
  `outbox_events.traceparent` (migration 045), best-effort non-silent audit hooks (`c.Error` +
  `audit_write_failures_total`) for auth revocation, account deletion, payment method/attempt/
  webhook/admin payment actions and audit access, plus authorized cursor-paginated
  `GET /api/v1/admin/audit-logs` (`audit:read`, admin/support only) — `internal/observability/**`,
  `internal/middleware/observability.go`, `internal/handler/{audit.go,audit_hooks.go}`,
  `internal/authz/{actor.go,policy.go}`, `internal/repository/{audit_log_repo.go,outbox_events_repo.go}`,
  `internal/service/outbox.go`, `internal/router/{router.go,observability_wiring.go}`,
  `docs/observability-and-audit.md`; tests `internal/observability/*_test.go`,
  `internal/middleware/observability_test.go`, `internal/handler/audit_test.go`,
  `internal/router/observability_endpoint_test.go`, `internal/authz/audit_policy_test.go`,
  `internal/repository/{audit_log_append_only_integration_test.go,outbox_trace_test.go,outbox_trace_integration_test.go}`,
  `internal/service/outbox_trace_test.go`. Residual: external OTel SDK/OTLP exporter seam only;
  async push spans root; contract/client sync for `/admin/audit-logs` pending follow-up.

### [contract]
- **OpenAPI 3.1 contract + error registry + idempotency fingerprint + cursor policy (landed):**
  - Canonical `docs/openapi.{json,yaml}` are **OpenAPI 3.1.0**. `swag init` remains the annotation
    parser; `cmd/openapi` converts its Swagger 2.0 document in place (`toOpenAPI31`) and reconciles
    live routes with `components.schemas`, `servers`, `http` bearer `securitySchemes`,
    `requestBody.content`, response `content`, JSON Schema type-union nullability, CSV
    `contentMediaType`, and the `x-error-registry`/`x-idempotency-registry`/`x-cursor-pagination`
    extensions. The zero-dependency generator consumes 3.1 directly and `npm run api:check` rejects
    Swagger 2.0 fields/content; generated client is in sync (113 operations, 146 schemas) —
    `cmd/openapi/{main.go,oas31.go}`, `packages/api-client/scripts/{generate.mjs,check-generated.mjs}`,
    `packages/api-client/src/generation/overlays.mjs`, `internal/apicontract/registry_test.go`.
  - Versioned Go error registry (11 canonical codes/statuses/retryability/message-shape/metadata
    schemas) shared by handlers, generated client `ERROR_REGISTRY`/`ApiError.isRetryable`,
    OpenAPI `x-error-registry`, and guide; centralized required-idempotency route classification
    (`IdempotencyPolicyVersion=1.1`: 15 required money/state routes reject missing/malformed keys
    with `422 VALIDATION_ERROR`, optional admin header/body routes documented) —
    `internal/apicontract/{registry.go,idempotency.go}`, `internal/handler/respond.go`.
  - **Idempotency request fingerprints:** migration `047_idempotency_request_fingerprint` adds
    `request_fingerprint` and invalidates legacy rows. The middleware hashes method + matched route
    + concrete path + canonical query + normalized JSON body (raw bytes for non-JSON), stores it
    with the response, replays only on a matching fingerprint, and returns
    `409 IDEMPOTENCY_KEY_REUSED` for a different request or legacy row (never re-runs the handler) —
    `internal/middleware/{idempotency.go,idempotency_fingerprint.go}`; unit tests
    `idempotency_fingerprint_test.go`/`idempotency_test.go`/`idempotency_required_test.go`, DB-backed
    `idempotency_integration_test.go` (replay, payload/route conflict, legacy rejection).
  - **Cursor policy (hard cutover landed):** shared opaque keyset codec (`internal/cursor`) +
    handler parser and limit validation power every list endpoint: promotions, admin lists, and
    rider/driver ride history + ratings. History/ratings accept only `limit`/`cursor`, reject
    legacy `page`/`per_page` with `422 VALIDATION_ERROR` (`"Use limit and cursor for pagination"`),
    and return `next_cursor?`/`has_more` with no page fields; `x-cursor-pagination` has no
    `legacy_pages` (version `1.1`), keyset ordering is stable `(created_at DESC, id DESC)` with
    limit+1 `has_more` — `internal/cursor/**`, `internal/handler/{cursor.go,ride.go,respond.go}`,
    `internal/repository/ride_repo.go`, `internal/apicontract/cursor.go`, `tests/{ratings,ride_lifecycle}_test.go`,
    `internal/repository/{ratings,ride_history}_integration_test.go`, shared contract
    `tests/contract_idempotency_test.go`, `RIDER_API_GUIDE.md`.
  - **OpenAPI naming cleanup:** only `docs/openapi.{json,yaml}` exist; `/docs` serves
    `docs/openapi.json`; `cmd/openapi` emits canonical PascalCase component names
    (`Handler*`/`Model*`/`Features*`/`Client*`) with no legacy namespace restoration; generated
    client emits no lower-camel or convenience domain aliases, and `check-generated.mjs` rejects
    them — `cmd/openapi/main.go`, `internal/router/router.go`,
    `packages/api-client/{scripts,src/generated}/**`, `overlays.mjs`; `npm run api:check` green
    (113 operations, 146 schemas).

### [admin]
- **Scoped admin/support operations APIs:** explicit scopes/policies (`rides/users/payments/
  features/promotions/cancellations/audit:read|write` with `features:read` only; support read-only,
  admin write, rider/driver denied even with stray scopes) under `/api/v1/admin`: ride
  list/detail/filter + audited admin cancel/status overrides using existing atomic
  CAS/cancel/outbox paths; payment list/detail/webhook/reconciliation safe projections + existing
  refunds/disputes/reconciliation/ops-report; user list/detail masked PII + status/verification
  mutation with reason/idempotency/optional expected-version CAS and self-suspend block;
  audit-logs query + bounded CSV export; read-only global feature-flag inspection (per-region
  override routes removed; flags are global-only); promotions and cancellation reason/fee-policy
  catalog CRUD/archive hooks; all reads/mutations/denials/failures audited and high-risk mutations
  idempotent/cursor-paginated; route authz manifest updated, OpenAPI 3.1/client/guide synced
  (113 ops) — `internal/handler/admin*.go`, `internal/service/admin.go`,
  `internal/repository/admin_*_repo.go`/`admin_cursor.go`,
  `internal/features/features.go`, `internal/authz/{actor.go,policy.go}`,
  `internal/router/{router.go,route_authz_test.go}`; tests
  `internal/authz/admin_policy_test.go`, `tests/admin_ops_test.go`,
  `internal/repository/admin_ops_integration_test.go`. Residual: admin/support accounts remain
  JWT-role/database provisioned (no provisioning API); no separate `ops_finance` role.

### [cache]
- **HTTP cache semantics:** one `CacheControl` middleware defaults all responses to
  `Cache-Control: no-store`, forces `no-store` on `/api/v1/auth/*` and throttle `429`/fail-closed
  `503`; listed per-user GETs (ride/driver history, ride/receipt/driver ride detail, rider/driver
  me, driver earnings, rider/driver ratings) opt into `private, no-cache` + strong SHA-256 ETag
  with `If-None-Match` (exact/weak/list/`*`) bodyless `304`, preserving `ETag`/`Cache-Control`/
  `Vary` and dropping framing headers; errors/non-200/realtime routes stay `no-store`; CORS
  exposes `ETag`/`Cache-Control`, allows `If-None-Match`, and mirrors expose headers on preflight
  — `internal/middleware/cache.go`, `internal/middleware/ratelimit.go`,
  `internal/router/router.go`; tests `internal/middleware/cache_test.go`,
  `tests/http_cache_test.go`. Client-side conditional request opt-in landed: shared
  `ApiClientBase.callConditional` + in-memory per-account ETag store (`packages/api-client`,
  `packages/core`) and rider/driver adoption for profile, history pages, ratings, ride
  detail/receipt, and driver earnings; valid 304 preserves current data without loading flicker,
  per-user caches clear on sign-out/account switch, 401 refresh retries keep validators/key, and
  `no-store` realtime routes remain uncached — `packages/core/src/conditionalCache.ts`,
  `apps/rider/src/services/api.ts`, `apps/driver/src/api/client.ts`, screens/tests.
- In-process immutable read caches: generic `atomic.Pointer` copy-on-write snapshots with per-key
  single-flight, injectable clock, declared 5-minute max-ages, effective-boundary expiry for active
  fare cards (future cards activate at `effective_from`, expired never served), log-once stale
  warning at 80% max-age, failures never cached; routing region registry snapshot + per-pin
  proximity-order memoization; `fare_regions`, active `fare_rates`, by-ID rates,
  `fare_demand_windows`, `default_region` cached behind existing repos; live fleet/ride/auth/snap
  stay uncached — `internal/repository/read_cache.go`,
  `internal/repository/{navigation,pgrouting,fare}_repo.go`, `internal/service/navigation.go`;
  tests `internal/repository/read_cache_test.go`, `read_cache_integration_test.go`,
  `internal/service/{cache_gates_test.go,navigation_cache_test.go}`.

### [auth]
- Centralized actor/object policy adoption: immutable actors/roles/scopes, `CanReadRide`,
  `CanReadReceipt`, payment/payment-method/admin-payment policies, `CanModifyRide` actions,
  `CanAccessSelf`/rider self-service, `CanReadDriverLocation`, driver-safe payment status
  projection, and shared `failAuthz` envelope mapping — `internal/authz/**`,
  `internal/handler/authz.go`. Wired across ride reads/mutations (cancel, destination, advance,
  accept/decline, rating), payment reads/retries/admin routes, payment-method/tip/favorites,
  driver-assigned rider info, driver-location read, and profile/preferences/device self-service;
  foreign callers get hidden `404`, role-visible denials `403` where policy says so, assigned
  drivers get read-only receipts/driver-safe ride projections with no payment method/tip/failure
  detail leak; route guard test enumerates resource-id routes with signed payment webhook as sole
  public exception — `internal/authz/policy.go`, `internal/service/{ride,payment,arrival}.go`,
  `internal/handler/{ride,ride_decline,geo,platform,rider_services,favorites,tip,rider,driver,payment_domain}.go`,
  `internal/router/route_authz_test.go`; tests `internal/authz/*test.go`,
  `tests/ride_receipt_authz_test.go`, `tests/authz_payment_test.go`, `tests/authz_remaining_test.go`,
  `internal/service/advance_authz_test.go`. OpenAPI/client sync for new UUID-validation/409
  behavior is covered by `[contract]`.
- **Web/Expo session token contract (condensed docs record, no API change):** server refresh
  contract — opaque 32-byte SHA-256 refresh tokens (`JWT_REFRESH_TTL` default 720 h), access
  `JWT_ACCESS_TTL` default 15 m; `/auth/refresh` rotates and revokes the old token (replay 401;
  failed revocation is 500, never 401; linear rotation with no token-family reuse cascade);
  logout revokes the refresh token only (stateless access remains valid until `exp`); 401 is
  definitive while 5xx is transient; refresh has no idempotency, so clients must single-flight
  and atomically persist rotated tokens; Bearer auth is required because `AllowAllOrigins: true`
  rules out credentialed cookie sessions without a CORS allowlist/CSRF change. Guardrails: keep
  Bearer on login/refresh, keep the 401-vs-5xx split, keep rotation/revocation and refresh
  response keys stable, and do not enable credentialed CORS casually — `internal/service/auth.go`,
  `internal/handler/auth.go`, `internal/config/config.go`, `internal/router/router.go`,
  `tests/auth_test.go`; client obligations landed in `rider_app_plans/STATUS.md` `[auth]`.
- **Verification + social hardening:** single-use hash-only verification codes with TTL, constant-
  time checks, max-attempt consumption (migration 040), and `AUTH_DEV_ISSUE_CODES` decoupled from
  `DEBUG_LOGGING`; OIDC/JWKS social providers with issuer/audience/alg/key-rotation checks, HS256
  only for the explicit `dev` provider, fail-closed startup/config validation, verified-email-only
  account linking, rider-only/no-promotion rules, delivery sender seam and attempt throttling —
  `internal/config/config.go`, `internal/service/{auth.go,auth_social.go}`,
  `internal/handler/auth.go`, `internal/model/auth_verification.go`,
  `internal/repository/user_repo.go`, migration
  `040_auth_verification_attempts.up.sql`; tests `internal/service/auth_*test.go`,
  `tests/auth_verification_test.go`, `tests/auth_social_test.go`,
  `internal/repository/user_auth_integration_test.go`; `.env.example`/`RIDER_API_GUIDE.md` updated.

### [tooling]
- `cmd/ridetool` dev companion CLI (public API only): `status`, `step`, `drive`, `driver online`,
  `ride request`, and `cancel`; `step`/`drive` advance the real state machine
  (`pending → accepted → driver_arrived → in_progress → completed`) by calling the real endpoints,
  pushing pickup location fixes for the server geofence (no fake arrival route), re-reading after
  every transition, and exiting non-zero on failure; `driver online` holds the driver WebSocket
  and refreshes its location fix so dispatch liveness stays fresh — `cmd/ridetool/main.go`,
  `client.go`, `step.go`, `ws.go`, `README.md`; tests `cmd/ridetool/*_test.go`
  (`go test -count=1 ./cmd/ridetool`). The optional `ENABLE_DEV_TOOLS` force endpoint and in-app
  dev button were deliberately deferred.

### [tracking]
- Actual trip distance + duration (migration 021): additive `rides.actual_duration_s` /
  `actual_distance_m` (SQL NULL, never a fabricated 0) + append-only `ride_track_points`. The geo
  endpoint appends a fix only while the ride is `in_progress`; completion derives duration from the
  status timestamps and distance as a pure haversine sum with a 3 m jitter floor + 60 m/s teleport
  gate (re-anchoring on a dropped segment); fewer than two usable fixes → nil distance —
  `internal/handler/geo.go:74`, `internal/service/ride_tracking.go:15-26,58,94`,
  `internal/repository/ride_repo.go:376,390`. Fare-agnostic source consumed by the `[fare]` stage.

### [startup]
- `main()` delegates to `run() error` so `defer db.Close()` actually runs; the liveness sweeper
  starts at boot; `TestMain` closes the test server before `os.Exit` —
  `cmd/server/main.go`.
- `DriverLivenessSweeper` sweeps once at boot then every `DefaultSweeperInterval` (10 s), reconciling
  stale `driver_positions.status` rows (writes that table only; `drivers.status` untouched) —
  `internal/service/driver_liveness.go:36,55,87`, `internal/repository/geo_repo.go:19`. Closes
  bug #10.

### [ratings] / [history]
- `GET /rider/ratings` + `GET /driver/ratings` are real: rater-scoped (JWT role → `rater_role`),
  newest-first, cursor-paginated (`limit`/`cursor` → `{ratings,next_cursor?,has_more}`; legacy
  `page`/`per_page` rejected 422), no page/count metadata —
  `internal/handler/ride.go`, `internal/repository/ride_repo.go`, routes
  `internal/router/router.go`, index migration 015; keyset integration coverage in
  `internal/repository/ratings_integration_test.go`.
- `GET /rides/history` + `GET /driver/rides/history` share the same cursor envelope
  (`{rides,stops,next_cursor?,has_more}`, `stops` keyed by ride id, driver-safe projection
  preserved); no page/per_page compatibility remains.
- Optional `ride_id` on the same endpoint answers the caller's 0-or-1 row for one ride (a known
  rated ride returns the row; an unrated ride is a definitive `200` empty; malformed id → 422),
  so an app resolves `rated`/`unrated` without walking the 1000-row seed bound —
  `internal/handler/ride.go:488`, `internal/repository/ride_repo.go:494`.

### [places]
- Real `GET /api/v1/places/details?id=<uuid>`: missing/blank/malformed id → `422
  VALIDATION_ERROR`, found place → `200 {"place":{"id","name","category","address","lat","lng"}}`
  from `places` via `ST_X`/`ST_Y`, unknown id → `404 NOT_FOUND` through `wrapDB`, repository outage
  → `500 INTERNAL` with the cause attached and no fabricated `place` — `internal/handler/platform.go`
  (`PlacesDetails`), `internal/repository/places_repo.go` (`FindPlaceByID`),
  `tests/rider_services_test.go` (`TestPlaceDetailsEndpoint`),
  `internal/repository/places_integration_test.go`.

### [multi]
- Multi-stop + real `PUT /rides/:id/destination` (migration 016 `ride_stops`,
  `UNIQUE(ride_id, sequence)`): the top-level `dropoff_*` is always appended as the sole
  `kind='destination'` row (a client stop claiming `kind:"destination"` is rejected 422), so
  `rides.dropoff_* == last destination row` by construction; no legacy-ride destination backfill or
  read-path synthesis fallback exists in the fresh-start schema; `ReplaceDestination` mutates the
  scalar dropoff + the row in one tx with owner/locked checks (`404`/`409`); `GetCurrentRide` answers
  `200 {ride:null}` only for `ErrNotFound` — `internal/service/ride.go:641`,
  `internal/repository/ride_repo.go:117,138,185`, `internal/handler/ride.go:240,338`.

### [rides]
- Create `pickup_*`/`dropoff_*` are `*float64` + `binding:"required"` (an explicit `0` is a real
  coordinate; an omitted field still 422s naming it) and all four are range-checked through the one
  shared `service.CoordinateOutOfRange`, reused by `PUT /rides/:id/destination` and
  `BuildItinerary` — `internal/handler/ride.go`, `internal/service/ride.go:232`. Closes bug #23.
- Cancel/accept race hardening completed: `UpdateRideStatusFrom` conditional CAS preserves the
  bug-#26 no-timestamp-column form; identity-scoped cancel (`200` idempotent / `404` / `409` /
  `422`), fresh ride re-read, `ErrTransitionConflict` → 409, and `no_driver_available` stay
  intact; parked offers are withdrawn on cancel/decline/timeout with offer generation tokens and
  `ride.offer_closed` frames; offers are re-read before every offer attempt and stop on non-pending
  rides; one WS+HTTP accept funnel (`HandleAccept`) validates the offered driver, performs the
  sole exactly-once assignment, closes the force-assign hole, and emits canonical
  `ride.accept_failed` frames by error class — `internal/service/dispatch.go`,
  `internal/service/ride.go`, `internal/handler/ride.go`, `internal/websocket/{hub,messages}.go`,
  `internal/service/dispatch_accept_race_test.go`, `tests/accept_race_test.go`,
  `internal/repository/ride_status_transition_integration_test.go`. Closes the plan's remaining
  race scope; `api_plans/STATUS.md [rides]` landed and was condensed here.

- **Cancellation reasons + fee policies + preview/retry (landed stage 01):**
  self-healing migration `046` adds versioned/effective-dated cancellation reason catalog
  (canonical global seeds) and region/currency-consistent fee policies (fixed minor/bps, caps,
  min-fare, free window, driver-arrived wait, charge statuses, active partial indexes/currency
  trigger; no default fee policies seeded = free default), additive ride cancellation snapshot
  columns, and atomic cancel transaction: validates reason/actor/status, selects effective region
  policy, snapshots reason/fee/policy, CAS-transitions to `cancelled`, writes idempotent
  `payments(kind='cancellation_fee', status='pending')` + immutable fee ledger entry only when
  fee > 0, enqueues `ride.updated` outbox; repeat cancel is `200` with no second fee/ledger;
  cancel body requires explicit `reason_code` (no default `other`, no `detail` alias; malformed →
  `400`, missing/blank → `422`), db-less legacy cancellation path removed; ride/history expose
  additive cancellation fields, receipt exposes
  `receipt.cancellation` + owner-rider ledger payment, drivers omit payment detail; policy-neutral
  admin hooks for reason/policy create/version/archive. Stage 01 adds read-only
  `GET /api/v1/rides/:id/cancellation-options` (owner rider) and
  `GET /api/v1/driver/rides/:id/cancellation-options` (assigned driver) — `Cache-Control: no-store`,
  role/status-filtered active/effective options using the same model policy selection/evaluation
  as cancel commit (integer minor units, waiver reason, resolved fault party, free/wait deadline
  hints, `cancellable=false` + empty options for non-cancellable states, hidden wrong-role/foreign
  rides); post-commit configured-processor capture on nonzero cancellation fees with decline
  recorded `failed` + public code without undoing cancellation and honest pending when no
  processor/method; migration `047` scopes active payment attempts per payment obligation
  (`ride_fare` vs `cancellation_fee`, legacy fallback) and finalize/webhook paths avoid touching
  `ride.payment_status` for fee attempts; explicit rider-only
  `POST /api/v1/rides/:id/cancellation-fee/attempts` with required `Idempotency-Key` returns
  updated `receipt.cancellation`, reuses durable attempt/CAS/provider-idempotency key, maps
  `409`/`422`/`503 PAYMENT_UNAVAILABLE` (no processor); metrics cover preview/retry outcomes.
  Evidence: migrations `046_cancellation_fees_and_reasons.up.sql`,
  `047_cancellation_fee_payment_attempts.up.sql`, `internal/model/cancellation.go`,
  `internal/repository/{cancellation_repo.go,payment_attempt_repo.go,payment_domain_repo.go}`,
  `internal/service/{cancellation.go,payment.go,ride.go}`,
  `internal/handler/{cancellation.go,ride.go,responses.go}`, `internal/router/router.go`,
  `RIDER_API_GUIDE.md`; tests `internal/model/cancellation_test.go`,
  `internal/service/{cancellation_test.go,cancellation_options_test.go,cancellation_fee_test.go,payment_provider_test.go}`,
  `internal/handler/cancellation_test.go`, `internal/repository/cancellation_integration_test.go`,
  `tests/{cancel_contract_test.go,cancel_fees_reasons_test.go,cancellation_options_test.go}`.
  OpenAPI/client regenerated (`api:check` green). Admin catalog HTTP exposure belongs to the
  admin plan; rider/driver cancellation sheets, result/receipt/history UX and required mutation
  idempotency facades landed in `rider_app_plans/STATUS.md` `[cancel]` /
  `driver_app_plans/STATUS.md` `[cancel]` (no app cancellation plan remains open). Production fee
  policy seeding/rollout remains a product decision (`docs/production-readiness.md`).

### [push]
- Push pipeline + device tokens (migration 018): device register/unregister persist
  (upsert/reassign by globally-unique token; user-scoped unregister; list-active),
  `feedback.type` is stored, `push.Provider`/`MultiProvider` + a void `NotifyUser`, real handlers,
  canonical `/device-tokens` routes only (legacy `/devices*` aliases removed), and best-effort
  non-blocking `PushNotifier` call sites on ride transitions — `internal/repository/device_token_repo.go:47,69,77`,
  `internal/repository/feedback_repo.go:30`, `internal/service/push/provider.go:40,60`,
  `internal/service/push/service.go:43`, `internal/handler/platform.go:158,192`,
  `internal/router/router.go:313`.
- Both app device registrations are landed: rider (`apps/rider/src/services/push*.ts`) and
  driver (`apps/driver/src/services/push*.ts`, `pushLifecycle.ts`) acquire real tokens, register/
  unregister via canonical generated `/device-tokens`, handle denied/unsupported/failure/sign-out
  best-effort without blocking flows, and never fabricate tokens. Production delivery remains
  **inert by design**: the wired default is the no-op `LogProvider`,
  `WithPushProvider`/`MultiProvider` have no production caller, and there are no FCM/APNs
  credentials in this harness. Canonical deferred server plan: `[push]_production_provider.md`.

### [arrival]
- Server-owned proximity arrival geofence gated by global-only
  `FEATURE_ARRIVAL_GEOFENCE_ENABLED` (default **on**; malformed fails closed off; legacy
  `GEOFENCE_ENABLED` retired): when enabled, additive `driver.location` `near_pickup` /
  `distance_to_pickup_m` (straight-line haversine) + auto `accepted→driver_arrived` via the existing
  state machine (actor `system`) inside the arrive radius, with hysteresis + min-move debounce and a
  backgrounded `ride.nearby` push; disabled = legacy location shape, no auto arrival, manual
  `PUT /driver/rides/:id/status` fallback remains; `/api/v1/version` and admin features expose
  `features.arrival_geofence.enabled`; the evaluator never fails the location update and nearby
  never changes `status` — `internal/service/arrival.go`, `internal/handler/geo.go`,
  `internal/websocket/messages.go`, config
  `GEOFENCE_{NEARBY_RADIUS_M,ARRIVE_RADIUS_M,HYSTERESIS_M,MIN_MOVE_M}` (300/80/30/10)
  `internal/config/config.go`, `internal/features/features.go`; tests
  `internal/service/arrival_test.go`, `internal/handler/geo_arrival_test.go`,
  `tests/arrival_geofence_test.go`, `tests/feature_flags_test.go`.
- The redundant `notify-arrival` route + `ArrivalNotification` handler are **removed**; docs
  regenerated. Closes bug #25.

- **Accept-time proximity arrival:** accept (WS + HTTP single funnel) evaluates proximity once
  after broadcasting accepted, from the last `driver_positions` fix via existing
  `GetDriverLocation` with SQL-side age (`EXTRACT(EPOCH ...)`), fresh at ≤ `GEOFENCE_ACCEPT_FIX_MAX_AGE_S`
  (default 60s; fail-closed parse), arrive-only through the same CAS/outbox advance so stale,
  missing, far, disabled or lost-race evaluations leave the ride `accepted` and never fail the
  accept; nearby-state/hysteresis untouched, no duplicate `driver_arrived` event/push under
  concurrent accept + live location PUT — `internal/service/{arrival.go,dispatch.go}`,
  `internal/repository/geo_repo.go`, `internal/model/geo.go`, `internal/config/arrival_accept.go`,
  `internal/router/router.go`; tests `internal/service/arrival_accept_test.go`,
  `dispatch_accept_arrival_test.go`, `internal/config/arrival_accept_test.go`,
  `internal/repository/arrival_accept_integration_test.go`, `tests/arrival_accept_time_test.go`;
  guide documents the env knob.

### [payout]
- Driver earnings ledger + `GET /driver/me/earnings` + idempotent `POST /driver/earnings/withdraw`
  (migration 024): append-only `driver_earnings` (integer cents; status
  `available/pending/paid/failed/reversed`; partial unique index on `ride_id` for the exactly-once
  credit, one on `(driver_id, idempotency_key)` for the double-debit guard). The ledger IS the
  wallet — no balance column; available = credits − withdrawals in `pending` OR `paid` (single
  `availableBalanceExpr`/`withdrawalCountedExpr`); a withdrawal is a **negative pending debit**
  under a per-driver advisory lock with an in-lock balance re-check. Completion credits once and a
  failed credit is **not** best-effort (it 5xxes completion) —
  `internal/repository/earnings_repo.go:78,84,87,105,161`, `internal/service/ride.go:62-68`,
  `internal/handler/earnings.go:47,85`, `internal/router/router.go:242` (GET) and the withdraw route
  behind `idempotencyMw`.
- Wire contract (consumed by the driver app): GET `{"earnings":{...}}`, POST
  `{"withdrawal":{...},"earnings":{...}}`; every money field is **integer cents** and a withdrawal
  debit is **negative**.
- ⚠️ **Integration-tag caveat:** the production `pending → paid` double-payout guard is pinned
  **only** by the `//go:build integration` DB test
  `TestEarningsRepoPaidWithdrawalKeepsBalanceReduced`
  (`internal/repository/earnings_integration_test.go:187`) — `make test-integration` must stay part
  of the gate or that guard ships effectively unpinned.

## Known bugs & issues

### Open issues

| # | Issue | Evidence | Severity | Owner |
| --- | --- | --- | --- | --- |
| 43 | Evaluate geo location API hardening after client-side stabilization/debounce: optional `accuracy`/`captured_at` stale-write guard (migration), preserving `driver_positions.status` on location writes, per-fix track points on `PUT /geo/driver/location/batch`, and rider lat/lng range validation | `internal/handler/geo.go` (`UpdateDriverLocation`, `UpdateDriverLocationBatch`, `UpdateRiderLocation`) | low | [geo] |

**Decisions settled for implementation (2026-12-28):**
- **Processing:** durable `payment_attempts` + CAS state machine, provider idempotency key, context timeout, persisted attempt result; production default stays nil processor until a provider is configured.
- **Recovery/routes:** allow method attach + retry on completed non-paid rides; `PUT /api/v1/rides/:id/payment` with `payment_method_id: uuid | null` (unlink; no default method); explicit retry is `POST /api/v1/rides/:id/payment/attempts` returning `200` with the ride outcome; `POST /rides/:id/tip` returns `201` on first create and `200` on replay.
- **Deletion:** block while referenced by an active ride or any `pending`/`failed` payment (including completed rides).
- **Driver:** show read-only rider payment status on the driver receipt (`driver_app_plans/STATUS.md [payments]`).
- **WebSocket:** HTTP response only; no payment-method/retry broadcasts.
- **Contract/OpenAPI:** canonical `docs/openapi.{json,yaml}` are OpenAPI 3.1.0 (converted from swag
  output by `cmd/openapi`) with canonical PascalCase component names and no generated client
  aliases; idempotency keys are bound to method+route+path+query+normalized JSON fingerprint and
  mismatches/legacy rows answer `409 IDEMPOTENCY_KEY_REUSED`; all list endpoints use the shared
  cursor contract with no page-based exception.
  Production rollout checklist: [`docs/production-readiness.md`](../docs/production-readiness.md).
- **Tips:** accounting-only, immutable one-tip-per-ride policy, `10000` cap, USD fallback;
  **opt-in default off** via global-only `FEATURE_TIPS_ENABLED=false` and `GET /api/v1/version`.
- **pgRouting:** follows the same global-only opt-in feature-flag pattern
  (`FEATURE_PGROUTING_ENABLED=false`), native remains the default/fallback. Landed in
  `api_plans/STATUS.md` `[features]` / `[routing]`.

### Resolved issues

The index below keeps every used bug number resolvable for cross-file references ("api bug #N").

| # | Resolved issue | Where recorded |
| --- | --- | --- |
| 1 | pgRouting never ceded the default to `native` (benchmark gate) | Decisions → [routing] |
| 2 | estimate fallback dead by default (snap-radius default was 0) | Landed [routing] |
| 3 | route-preview honesty residual (client half, rider) | rider `[map]` honesty |
| 5 | driver-app bug #5: no withdraw UI (server half) | Landed [payout] |
| 9 | idempotency middleware had no unit tests | `internal/middleware/idempotency_test.go` |
| 10 | `MarkStaleDriversOffline` never called | Landed [startup] sweeper |
| 11 | DB-fresh online driver without a socket dropped after ~450 ms | Landed [dispatch] rearm |
| 12 | `PUT /rides/:id/destination` was a stub | Landed [multi] |
| 15 | arrival notify was a no-op; `device_tokens` never written | Landed [push] (handler later removed) |
| 16 | replay stored `{}` regardless of the body | `idempotency.go` captureWriter |
| 17 | non-JSON replay came back JSON-quoted | migration 017 + `c.Data` replay |
| 18 | idempotency key not user-scoped | migration 017 `UNIQUE(key,user_id)` |
| 19 | terminal dispatch trace couldn't tell write-failure from an empty search | `dispatch_observability.go` |
| 20 | `POST /feedback` ignored `type` | migration 018 |
| 21 | two stale integration expectations (`ErrNoRoute` vs `ErrPinUncovered`) | coverage-gate commit `00b2a5e` |
| 22 | replay trimmed whitespace / empty-body edge | Landed [errors] byte-faithful replay |
| 23 | create coords: `0` rejected, no range check | Landed [rides] |
| 24 | elevation ingest `0.98` vs runtime `0.99` | Landed [routing] shared gate |
| 25 | `notify-arrival` stale companion docs | Landed [arrival] |
| 26 | `no_driver_available` never persisted (SQL syntax error) | Landed [dispatch] |
| 27 | payment retry/completion idempotency + atomicity + provider timeout/key | Landed [payments] (stage 01; migration 028) |
| 28 | payment-method update/delete races + active-attempt/in-use locks | Landed [payments] (stage 01) |
| 29 | completed non-paid rides can attach/unlink/retry; methods protected | Landed [payments] (stage 02) |
| 30 | `no_driver_available`/closed status allowlist for payment-method changes | Landed [payments] (stage 02) |
| 31 | ride/receipt ownership authorization + driver payment/tip projection | Landed [auth] / [payments] (stage 02) |
| 32 | public-safe payment failure codes (fixed allowlist + CHECK migration 031) | Landed [payments] (stage 02) |
| 33 | debug logging masks PAN/CVV/card fields | Landed [payments] (stage 02) |
| 34 | card expiry compares UTC year/month | Landed [payments] (stage 02) |
| 35 | tip replay checks stored tip before new payment method; FK race mapped | Landed [payments] (stage 02) |
| 36 | Swagger/DTOs/generated client for rider services + 201 payment method/tip | Landed [payments] (stage 03) |
| 37 | generated schema/overlay mismatches (nullable payment_method_id, enum, tip/WS fields) | Landed [payments] (stage 03) |
| 38 | `503 PAYMENT_UNAVAILABLE` documented + non-retryable in client | Landed [payments] (stage 03) |
| 39 | `RIDER_API_GUIDE.md` updated for payment/preferences/tip/receipt/WS contract | Landed [payments] (stage 03) |
| 40 | DB-backed payment/attempt/tip integration coverage | Landed [payments] (stage 01–03 integration tests) |
| 41 | Payment API cleanup: shared sentinel location, typed validation error, dead aliases/comments, route naming | Landed [payments] (stage 04 cleanup) |
| 42 | API plan/status reconciliation after payment stages 01–03 + features/routing/favorites/tooling | Plan-hygiene pass 2026-12-28; remaining partial plans tracked below |

**Open test-infra debt (not production bugs):**
- The integration gate can be **green-by-skip** when Postgres is absent (`connectPG` calls
  `t.Skipf`), so a DB-less run reports required gates as SKIP — run `make test-integration` against
  the `ride-hailing-db` container for it to mean anything
  (`internal/repository/pgrouting_repo_integration_test.go`).
- Pre-existing decline flake, unrelated to any fix: `TestDispatchDeclineHTTPRecordsDriverDeclined`
  failed 2/13 runs with 200 vs 404 (`tests/dispatch_decline_test.go`).
- Integration fixtures deliberately drop some production CHECKs/FKs (insert-order flexibility) and
  the consolidated DDL helpers are **package-local**, so three suites outside `package repository`
  hand-roll their DDL — the **migrations remain the schema oracle**.

## Preserved records (resolved — not open)

| File | Tag | Why kept |
| --- | --- | --- |
| `[elevation]_calibration_and_rollout_gate.md` | elevation | Holds the 2026-09-29 NO-GO, its supersession and the G1 dataset limitation verbatim; delete-on-land waived by that recorded decision |
| `[elevation]_review.md` | elevation | Historical pre-implementation adversarial review, every finding dispositioned (pre-renumbering stage numbers; mapping note at top) |

## Open plans

| File | Tag | What remains |
| --- | --- | --- |
| `[elevation]_duration_calibration_data.md` | elevation | **Chain head — partial, data-blocked; external reference path allowed (owner decision 2026-12-29)** — `cmd/calibtool` + tracked artifact/schema/fit procedure/coverage report landed; local run has 0 qualifying rides/segments so `acceptance.met=false`. Remaining: collect real completed ride traces meeting the acceptance bar **or** reconcile/record a published external speed-by-grade reference with provenance/limitations before `01_` may choose constants |
| `01_[elevation]_duration_model.md` | elevation | Grade-aware `total_duration_s`; **blocked** on the calibration head (local dataset or reconciled external reference). Distance stays true meters; the elevation flip changes no duration |
| `[elevation]_pgrouting_parity.md` | elevation | **Deferred** — `reverse_cost`/`cost_ascent` migration + elevation-aware edges SQL, backfilled by a script referenced from `import-osm` |
| `[routing]_intercity.md` | routing | **Deferred** — holds the archived overlay-ports/planner design |
| `[routing]_valle_central.md` | routing | **Deferred (owner decision, 2026-12-29)** — one `valle_central` region (`level=state`, `parent_region='cr'`) covering the Central Valley **basin**; within-basin road-follows, outside/cross-basin → `200 is_estimate`. **TOP OPEN INPUT:** the exact basin polygon vs the bbox fallback `-84.45,9.65,-83.65,10.25`. Remaining: clip + import, `--region valle_central` elevation backfill, one fare card, retire the `cr-sj` network rows + single `default_region` owner, final `cr-sj` delete (FK order, guarded, audit refs go stale by design). No app contract change beyond `region_id` for new rides |
| `[push]_production_provider.md` | push | **Deferred** — real FCM/APNs/web providers behind `push.Provider`/`MultiProvider` + real token sources + delivery receipts/retry observability; canonical push file (app halves referenced by path, not duplicated) |
| `[promotions]_rider_promotions.md` | promotions | **Deferred (owner decision, 2026-12-29)** — landed foundation remains (schema, list/apply endpoints, race-safe redemptions, outbox event, ride/receipt discount reconciliation, admin service hooks); pre-booking `promo_code` quote/booking contract and reservation/expiry work are paused |
| `[payments]_rider_default_payment_method.md` | payments | **Open chain head** — persisted rider-owned single default (`is_default` + partial unique index), idempotent set-default endpoint, additive list response field, contract/client sync, and tests; no implicit default/promotion or ride-create fallback |
| `[vehicles]_driver_vehicle_details.md` | vehicles | **Open chain head** — replace `/driver/me/vehicle` `StubPayment` routes with real driver-scoped read/upsert (`null` when unset), active-vehicle partial unique index + versioned CAS on existing rows (first create ignores supplied `expected_version`), strict validation, contract/client sync, and tests |
| `[offer]_driver_offer_snapshot.md` | offer | **Open chain head** — enrich `ride.offer` WS payload with privacy-safe snapshot: server expiry (`expires_at` + total), pickup/dropoff area labels + distances, both pickup and trip ETAs/distances, stop count, and server-computed driver payout (minor units); no pending-offer REST read/address/coordinates; WS snapshot only |
| `[routing]_waypoint_route_contract.md` | routing | **Open** — additive `POST /api/v1/navigation/route` ordered-waypoint contract reusing `GetItineraryRoute` (validated stops, no `legs[]`, generic public error + cause context, whole-itinerary estimate/elevation semantics, one request, route/price parity incl. compose-once pricing), OpenAPI/client/guide sync + tests; retires rider client leg stitching |
| `[rides]_pending_stop_progress.md` | rides | **Open** — server-authoritative `ride_stops.status`/`passed_at` progression: explicit driver `POST /driver/rides/:id/stops/:sequence/pass` authority + optional geofence assist gated by arrival flag, migration 048 constraints, additive REST fields + `ride.stop_progress` WS frame (no `rides.version` bump), state-machine edges, contract/client sync and tests |

**Deferred follow-ups (no plan file yet):**
- **Receipt-level per-leg breakdown** — the completed-ride receipt would need the per-leg split
  stored on the ride (a migration); only the estimate carries `legs` today. Design as its own
  additive plan when the product asks, preserving the single-summed-price semantics.
- **Polling that duplicates the WebSocket** — the rider app still polls `GET /rides/current` and
  driver location every 5 s as a silence fallback although the socket pushes both; deciding
  socket-first vs poll belongs to `rider_app_plans/` (owner: `rider-planner`). Do **not** add
  server-side caching for these paths (`[cache]_http_cache_semantics.md` D4).
- **Optional ridetool force endpoint / in-app dev button** — the first `cmd/ridetool` landing is
  public-API-only; an `ENABLE_DEV_TOOLS`-gated `/api/v1/dev/rides/:id/status` force hook for
  unreachable edge states and an in-app dev control remain deliberately deferred.

## Decisions already taken — [routing] (do not re-litigate)

- **`native` (in-process A\*) is the permanent production default**; `pgrouting` stays opt-in for
  parity/validation and as the fallback when the extension is absent. The benchmark gate is closed.
  Re-measured 2026-09-29 on the shared 400×400 lattice workset (AMD Ryzen 7 3700X): `hop` native
  **1,375 ns/op** vs pgRouting **224,359,399 ns/op** (~**163,000×**); `corner` native 244 ms vs
  pgRouting 264 ms — pgRouting is not even faster on the long path, and it is the only engine that
  cannot express the elevation cost model (`road_network_edges_pgr.cost` stays pure metres). The
  earlier "~28,000×" figure did not reproduce; direction unchanged.
- **`ROUTING_SNAP_RADIUS_M` default is `50000` m** so the no-coverage `is_estimate` path can
  fire; it must be positive and finite — there is no always-snap opt-in, and non-positive/invalid
  values fail `Config.Validate` at startup.
- Route cost stays **meters** (`AggCost == distance`); never "fix"
  `road_network_edges_pgr.cost` into a weighted value.

## Decisions already taken — [errors] (do not re-litigate)

- Two sentinels + a `wrapDB` classifier — not a typed `RepoError` struct, not service-layer
  classification.
- 5xx body text is **operation-specific**, not a flat "internal error"; duplicate-register copy is
  `"Account already exists"` (not the mock's string).
- A genuine outage answers **5xx or 200 + `is_estimate`, never 4xx** — the rider client's
  any-error-status fallback makes a misclassified 4xx render a confident road-less route.
- Landed write-failure 500s go through `fail(...)` with their causes attached.

## Decisions already taken — [elevation] (do not re-litigate)

- **Elevation SHOULD avoid steep roads**, and rider exposure is bounded: `total_ascent_m` is
  surfaced additively and the price impact is a **capped** climb uplift — no uncapped "hill tax"
  ever ships.
- **The pre-elevation engine stays reproducible exactly** via zero-weight `CostWeights{}`/`Route`,
  `ROUTING_ELEVATION=off`, or any region with no/below-gate elevation data. Hard invariant after the
  flip.
- **G1 flat-invariance is abandoned as impossible on this import** (no ≤15 m / ≥500-vertex control
  box; best 33 m relief) — a permanent dataset limitation with a recorded accepted risk; importing a
  flat CR extract is not being done. The NO-GO is superseded, never deleted.
- **Duration is deliberately untouched**: grade-aware `total_duration_s` stays blocked on the
  calibration-data chain head; the flip does not change the time fare.
- Operating point `asc12_db3.8` supersedes the earlier by-eye `asc12_db8` per the plan's "measured
  wins / no tuning by eye" rule (168 vs 150 qualifying pairs, median ascent 0.9314 vs 0.9461).

## Decisions already taken — [fare] (do not re-litigate)

- **The actual REPLACES the quote, uncapped in both directions**; a NULL actual falls back to the
  booked quote unchanged, and the recompute reuses the **booked** card + booked multiplier (never
  re-sampled) so retries are deterministic and exactly-once.
- **FINAL ONLY on the wire**: every read path resolves to the final charge; the quote lives in
  hidden `quoted_*` audit columns; `grade_uplift_pct` follows the same split (migration 023).
- **Rate cards are versioned per-region rows** (integer cents; a price change is a new
  effective-dated row, never an in-place UPDATE); commercial region attributes live in
  `fare_regions`, never `routing_regions`.
- **Fuel is absorbed into `per_km_cents`** — no fuel line item; the derivation happens at
  card-author time (`make seed-fares`), never per request.
- **One unified multiplier** (demand × supply, clamped `[1.0, FARE_MAX_MULTIPLIER]`); empty windows
  reproduce the pre-`[fare]` fare exactly.
- **No cross-region price fallback** — a missing active card is a configuration error (500); the
  `default_region=TRUE` row is a fallback only for a ride with **no** region at all
  (estimate/legacy).
- **Pricing is a local main-DB operation** — a region's `datasource` pool is never queried to price
  a ride; a down city DB degrades to an estimate, never a pricing outage.
- **Climb uplift is capped**, distance leg only, `[0, cap]`, zero unless elevation-aware + climbed;
  a descent never credits the rider.

## Decisions already taken — [payout] (do not re-litigate)

- **Integer cents** in the ledger (the float fare is converted once at credit time); available =
  lifetime earned − withdrawals in `pending` OR `paid`. (Older prose — "SUM over
  `status='available'` rows" — was wrong: it would let a pending debit drop out and the same
  earnings be withdrawn twice. Do not realign the code to it.)
- **Commission defaults to 0** in dev (`PAYOUT_COMMISSION_RATE`); per-region/versioned fares are
  deferred.
- **Withdrawal is a recorded `pending` ledger debit, not a bank transfer** — no external payout
  provider; the API is honest about the pending state; withdraw is idempotent
  (`Idempotency-Key`).

## Decisions already taken — [cache] (do not re-litigate)

- **Redis is not a dependency, and is not wanted**: no `go-redis`, no client, no import;
  `RedisHost`/`RedisPort` are dead fields (`internal/config/config.go:20`), the compose `redis`
  service is orphaned, and `/health/ready` hardcodes `checks["redis"] = "not_configured"`
  (`internal/handler/health.go:56`). The hub, rate limiter and routing graph cache are all
  in-process.
- **The trigger that reopens this is 2+ API replicas** (in-process hub/limiter/caches become
  per-pod islands). Even then the first preference is shared state in the store we already run
  (Postgres `LISTEN/NOTIFY`, advisory locks, `UPDATE … RETURNING`) or a shared SQLite file — **not**
  a new service.
- **The immutability criterion is the gate for any cache**: only data whose write path is an
  operator script / offline step (`import-road-network.sh`, `make seed-fares`/`cmd/faretool`) may be
  cached. **Never** live fleet state (a stale nearby count moves a price), ride rows/state machine,
  or auth (JWT is already DB-free; caching sessions would fight fail-closed-on-revocation).
- **Any cache declares its staleness budget and invalidation** — no staler than the road-graph
  restart contract, logs when stale, never caches failures. Preferred mechanism: plain
  `atomic.Pointer`/`sync.Map` snapshots following the existing graph-cache + single-flight pattern
  (rejected: `ristretto`/`bigcache`/`freecache`/`go-cache`/`otter`/`golang-lru`, and any embedded KV
  beside Postgres/SQLite).
- **`gin-contrib/etag` does not exist** (GitHub and pkg.go.dev both 404) — any ETag work is
  in-repo code.

## Decisions already taken — [payments] / [auth] / [features] / [rides] (do not re-litigate)

- **Payments are accounting state:** nil processor leaves `pending`; declines record `failed` + a
  fixed public code without undoing completion/driver credit; retries are explicit durable attempts
  (`POST /rides/:id/payment/attempts`) with CAS/idempotency; completed non-paid rides remain
  recoverable; no fake `paid` and no payment WS broadcasts.
- **Authorization:** central `internal/authz` policy; foreign objects are hidden as 404; assigned
  drivers get read-only receipts with no payment method id/failure detail/tip amount; raw provider
  text/PAN/CVV never public.
- **Features:** `FEATURE_TIPS_ENABLED`, `FEATURE_PGROUTING_ENABLED`, and
  `FEATURE_PROMOTIONS_ENABLED` default false and are **global-only** (on or off for all regions
  together; per-region overrides removed for now and to be revisited later);
  `GET /api/v1/version` exposes `features.<name>.enabled` as the app capability source;
  promotions gates rider/admin routes with `404`; pgRouting needs both the global flag and
  extension availability, with native A* permanent default/fallback.
- **Rides/dispatch:** conditional CAS transitions (`UpdateRideStatusFrom`, 409 on lost races);
  only the offered driver accepts through the single WS+HTTP `HandleAccept` funnel; offers are
  generation-guarded, re-read before offers, and withdrawn on cancel/decline/timeout with canonical
  `ride.accept_failed`/`ride.offer_closed` frames.

## Invariants

- `NavigationRepository` is **region-scoped only**: `RegisteredRegions` + `Snap` + `RouteInRegion`.
  The old frozen `GetShortestPath`/unscoped graph contract is retired; an unreadable registry fails
  closed as 500, never unscoped routing, and uncovered/cross-region trips stay `200 is_estimate`.
- `ROUTING_SNAP_RADIUS_M` is strictly positive (default 50000 m); non-positive/invalid config fails
  `Config.Validate`, and `WithinSnapRadius` fails closed on a non-positive radius.
- Route cost stays **meters** (`AggCost == distance`); pgRouting runs over meter-cost edges — never
  "fix" `road_network_edges_pgr.cost`.
- The native A\* engine stays alive as the fallback behind the global `pgrouting` feature flag; never delete it.
- **Fresh-start schema policy:** there is no production database yet; the embedded migration chain
  is canonical from an empty schema, with no legacy upgrade backfills/drop-only compatibility
  migrations. New schema changes append new `*.up.sql` files (version = numeric prefix before the
  first `_`); keep the fresh-schema path working.
- **No assumption that pgRouting is installed**: `pgr_*` is gated behind extension-present and
  every failure degrades gracefully.
- Success paths and status codes for *valid* requests never change.
- A genuine outage answers **5xx or 200+`is_estimate`, never 4xx**. `is_estimate` stays.
- A cause is logged (`c.Error`) whenever a message is generalised.
- **A failed write never answers success.** Any repository write error is a 5xx, never the
  endpoint's success code; the cause is logged.
- **Ancillary rows are best-effort.** `ride_events`/`idempotency_keys` are written after the
  authoritative commit; their failure is logged and must never change a response. Do not route them
  through `fail(...)`/`respondRepo`.
- `[errors]`: idempotency replay is **byte-faithful for every content type** (body stored as a JSON
  string of the exact bytes; empty body replays zero bytes, never `null`; corrupt/legacy-shaped
  rows never replay, and migration 047 invalidates pre-fingerprint rows). A replay echoes the
  original `Content-Type`.
- **Fail closed on revocation.** If a token or reset token cannot be revoked, no new pair is minted
  and the password is not changed.
- Mocks in `tests/testutil` move in lockstep with the repositories: a mock must be able to return
  the failures its production counterpart can.
- `[elevation]`: reported distance stays true meters; default on for the native engine; a
  missing/partial-coverage region degrades to flat (`elevation_aware=false`, ascent/descent 0),
  never garbage.
- `[fare]`: pricing is a **local** main-DB operation and **never prices region A with region B's
  card**; a region with no active card fails closed (500); the `default_region=TRUE` row is a
  fallback only for a ride with no region at all. Money is integer cents with one final half-up
  round; a rate change is a new versioned row; the multiplier is clamped
  `[1.0, FARE_MAX_MULTIPLIER]`; `FARE_CURRENCY` and the card/region currencies must agree.
- `[fare]`: the climb uplift multiplies the **distance leg only** and is clamped `[0, cap]`; it is
  exactly `0` unless the route is elevation-aware, the leg non-zero, the card enables it and the
  route climbed. A fail-flat total keeps the old single half-up round bit for bit.
- `[fare]`: on completion the recomputed **actual replaces the quote uncapped** and is the **only**
  charge shown; the booked quote is `quoted_*` audit-only and hidden from JSON; NULL actuals fall
  back to the booked quote; booked card + booked multiplier.
- `[arrival]`: the global-only `FEATURE_ARRIVAL_GEOFENCE_ENABLED` flag gates the server geofence
  and proximity fields (default on; malformed fails closed off; manual status fallback remains).
  When enabled the geofence **never fails the location update** and never changes its status code; a
  failed/lost-race `accepted→driver_arrived` transition is logged and swallowed; the arrive gate is
  the **only** auto path to `driver_arrived` and fires only for the ride's own `driver_id`;
  `MIN_MOVE` debounces the nearby crossing only; `near_pickup` is advisory and **never changes
  `ride.status`** — a push must never announce a status the database does not hold.
- `[payments]`: `PaymentProviderAdapter` + the payment-domain repository are the sole production
  path (legacy `PaymentProcessor`/nil-domain attempt-only fallback removed). A ride's
  `payment_status` is an **accounting state, not fake charge evidence** —
  `paid` is written only after a processor success, a nil processor leaves rides honestly `pending`,
  and a decline records `failed` + a public-safe reason without undoing completion or the driver
  credit. A failed payment reopens payment-method updates even after completion; active/failed rides
  block deleting the method they reference.
- `[payout]`: the two earnings endpoints speak **integer cents end-to-end** (the documented
  exception to the ride JSON's major-units rule); a withdrawal is a **recorded `pending` ledger
  debit, never a bank transfer**; the ledger IS the wallet (no balance column anywhere). The
  completion credit is exactly-once and a failed credit **fails completion with 5xx** — the one
  non-best-effort money write in the request path. `EarningsRepository`/`MockEarningsRepo` move in
  lockstep.

## Verification

```bash
make test                       # unit tests, no DB (must stay green)
make lint                       # golangci-lint v2, schema v2 config; 0 issues
make test-integration           # DB-backed; REQUIRED for the [dispatch] + [payout] guards
gofmt -w <files> && go vet ./...
```
