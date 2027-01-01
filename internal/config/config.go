package config

import (
	"context"
	"fmt"
	"log"
	"math"
	"net"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/state"
)

type Config struct {
	ServerPort string

	DBHost     string
	DBPort     string
	DBUser     string
	DBPassword string
	DBName     string
	DBSSLMode  string

	RedisHost string
	RedisPort string

	JWTSecret     string
	JWTAccessTTL  time.Duration
	JWTRefreshTTL time.Duration

	RateLimitLogin    int
	RateLimitRegister int
	RateLimitRide     int
	RateLimitGeneral  int
	RateLimitWindow   time.Duration

	DEMFilePath  string
	DebugLogging bool

	PlacesSeedOnStart  bool
	PlacesGeoJSONPath  string
	PlacesMaxRadiusM   float64
	PlacesDefaultLimit int

	// Features holds the global capability flags (api_plans/STATUS.md
	// [features]). Flags are global-only (on or off for every region together);
	// per-region overrides are not supported for now and will be revisited
	// later. Opt-in flags default off; FEATURE_ARRIVAL_GEOFENCE_ENABLED,
	// FEATURE_ROUTING_RIGHT_OF_WAY_ENABLED and
	// FEATURE_ROUTING_TURN_RESTRICTIONS_ENABLED default on (owner decision).
	// Malformed explicit values fail closed to off for every flag.
	Features FeatureFlags
	// RoutingSnapRadiusM is the max distance (meters) a pin may snap to a road
	// vertex to count as covered; beyond it the route endpoints answer 200 +
	// is_estimate instead of snapping to a road tens of km away. It must be a
	// positive finite number: there is no always-snap opt-in. An invalid or
	// non-positive environment value sets RoutingSnapRadiusError and fails
	// Config.Validate at startup. Default and rationale:
	// DefaultRoutingSnapRadiusM below.
	RoutingSnapRadiusM float64
	// RoutingSnapRadiusError records an invalid ROUTING_SNAP_RADIUS_M rejected
	// at load time (non-positive, non-finite, or unsupported text).
	RoutingSnapRadiusError error
	// RoutingDefaultRegion names the routing_regions row the resolver falls
	// back to when no candidate region covers a pin. "" (default) relies on the
	// registry's own default_region = TRUE row (api_plans/05).
	RoutingDefaultRegion string
	// RoutingMaxRegionsInMemory caps how many per-region native graphs a pod
	// keeps cached (api_plans/06). 0 (default) keeps every city's graph, which
	// is right for a handful of cities at ~150-200 MB each; a positive N evicts
	// the least-recently-used region graph once N are held, so a pod can run
	// with a deliberate subset.
	RoutingMaxRegionsInMemory int
	// RoutingDatasourceSSLMode is the sslmode used for per-datasource pools
	// (api_plans/06). Empty falls back to the local DB_SSLMODE.
	RoutingDatasourceSSLMode string
	// RoutingDatasourceMaxConns caps each per-datasource pool (api_plans/06).
	// Remote pools serve region snaps (and pgRouting routes when that engine is
	// selected), never the native in-memory hot path, so a small pool per city
	// is the right shape. <= 0 leaves sizing to database/sql.
	RoutingDatasourceMaxConns int

	// RoutingElevation configures the native engine's elevation cost model
	// (api_plans/[elevation]). ON by default for the native engine at the
	// measured operating point (see RoutingElevation). A region with no (or
	// below-MinCoverage) elevation data still degrades to flat, so an install
	// that never ran the elevation backfill reproduces the pre-elevation engine
	// exactly.
	RoutingElevation RoutingElevation

	// FareCurrency is the deployment-wide expected pricing currency
	// (api_plans/STATUS.md [fare]). It defaults to USD and must
	// equal both fare_regions.currency and the active card's currency for every
	// priced region. A mismatch is a typed configuration error — never a silent
	// conversion and never a fallback to another region's card. Supported
	// currencies carry an explicit minor-unit exponent (USD 2, JPY 0, KWD 3;
	// model.CanonicalCurrency); unsupported codes fail closed and are exposed as
	// FareCurrencyError so pricing refuses to start rather than assume 2 decimals.
	FareCurrency      string
	FareCurrencyError error
	// FareMaxMultiplier caps the unified conditions multiplier (demand ×
	// supply), which is also floored at 1.0 so pricing never discounts below
	// the authored tariff. Default and rationale: DefaultFareMaxMultiplier.
	FareMaxMultiplier float64

	// RideMaxStops is the shared cap on the number of INTERMEDIATE stops a
	// trip may have, enforced by BuildItinerary on both the create path and
	// the price-estimate path (api_plans/STATUS.md [fare] §5). It bounds
	// the worst-case fan-out to RideMaxStops+1 two-point route calls per
	// request. Loaded from RIDE_MAX_STOPS; a non-positive value falls back to
	// DefaultRideMaxStops at the consumer (BuildItinerary), the same pattern as
	// FareMaxMultiplier.
	RideMaxStops int

	// Arrival configures the radius/debounce tuning of the server-owned
	// proximity arrival geofence on the geo driver-location hot path. The on/off
	// switch is the global-only Features.ArrivalGeofenceEnabled flag: when
	// disabled there is no auto accepted→driver_arrived advance and
	// driver.location keeps its legacy payload shape. The engine is a
	// straight-line (haversine) distance to the ride's pickup — never a routing
	// call — so a routing outage cannot disable it.
	Arrival ArrivalGeofence

	// Payout configures the driver earnings ledger (api_plans/[payout]_
	// driver_earnings_and_withdraw.md). Money is integer cents everywhere in
	// this subsystem — the earnings endpoints never deal in major units.
	Payout Payout

	// PaymentChargeTimeout bounds one external payment-provider charge call
	// (PAYMENT_CHARGE_TIMEOUT, default DefaultPaymentChargeTimeout). The
	// attempt is committed before the call and finalized after it, so the
	// timeout never wraps a long DB transaction.
	PaymentChargeTimeout time.Duration

	// Auth configures email/phone verification codes and provider-backed social
	// login (api_plans/STATUS.md [auth]).
	Auth AuthConfig

	// State configures multi-instance shared coordination
	// (api_plans/STATUS.md [ops]). STATE_BACKEND=memory (default)
	// is the single-instance in-memory hub/rate limiter; STATE_BACKEND=postgres
	// shares rate limits, leases, WebSocket presence and LISTEN/NOTIFY fan-out
	// through the existing Postgres database (no Redis dependency). JWT access
	// tokens stay stateless and revocation stays Postgres fail-closed — there
	// is intentionally no server-side JWT session cache on any replica.
	State StateConfig

	// Observability configures structured logging and safe trace sampling
	// (api_plans/STATUS.md [ops]). LOG_FORMAT=text (default)
	// preserves the historical local log shape; LOG_FORMAT=json emits one JSON
	// object per record. TRACE_SAMPLE_RATIO bounds root-trace sampling; an
	// upstream traceparent sampled decision is always honored.
	LogFormat        string
	TraceSampleRatio float64

	// MetricsEnabled gates the in-process Prometheus text /metrics endpoint
	// (METRICS_ENABLED, default false). When enabled, METRICS_TOKEN optionally
	// requires Authorization: Bearer <token>. The endpoint never exposes
	// request bodies, query strings, card data or secrets.
	MetricsEnabled bool
	MetricsToken   string
}

// StateConfig selects the deployment's shared-state backend and instance
// identity. The normalized Backend records explicitly whether the deployment is
// single-instance (memory) or multi-instance (postgres).
type StateConfig struct {
	// Backend is STATE_BACKEND: "memory" (default, single-instance) or
	// "postgres" (shared multi-instance). Only those explicit values (or
	// unset/empty for memory) are accepted; any other value — including the
	// retired "shared", "single" and "single-instance" aliases — sets
	// BackendError and fails Config.Validate at startup instead of silently
	// falling back to memory.
	Backend string
	// BackendError records an invalid STATE_BACKEND rejected at load time.
	BackendError error
	// InstanceID is INSTANCE_ID (default hostname-pid-random). It identifies
	// this replica in presence rows, leases and fan-out; give each replica a
	// stable distinct value in orchestrated deployments.
	InstanceID string
	// RateLimitFailOpen is RATE_LIMIT_FAIL_OPEN (default false = fail closed).
	// On a shared rate-limit store outage, false answers 503
	// RATE_LIMIT_UNAVAILABLE (5xx outage, not a 4xx); true logs/metrics and
	// lets the request through. Both policies are documented and observable.
	RateLimitFailOpen bool
}

const (
	// DefaultLogFormat is LOG_FORMAT's default: text preserves the historical
	// local log shape; production deployments opt into JSON.
	DefaultLogFormat = "text"
	// DefaultTraceSampleRatio is TRACE_SAMPLE_RATIO's safe default (10%).
	DefaultTraceSampleRatio = 0.1
	// DefaultVerificationCodeTTL is AUTH_VERIFICATION_CODE_TTL's default: a
	// verification code expires after 10 minutes.
	DefaultVerificationCodeTTL = 10 * time.Minute
	// DefaultVerificationMaxAttempts caps wrong guesses against one issued
	// verification code (AUTH_VERIFICATION_MAX_ATTEMPTS). Reaching the cap
	// consumes the code so a six-digit value cannot be brute-forced inside its
	// TTL with only the general auth rate limit.
	DefaultVerificationMaxAttempts = 5
	// SocialDevProvider is the one explicitly non-production provider allowed
	// to use a symmetric HMAC shared secret (SOCIAL_DEV_HMAC_SECRET). Named
	// production providers (google/apple/...) must verify asymmetric JWKS
	// tokens only.
	SocialDevProvider = "dev"
)

// AuthConfig holds authentication settings that are safe to vary by
// deployment. Secrets are supplied through environment variables and are never
// logged or included in responses.
type AuthConfig struct {
	// VerificationCodeTTL is how long a verification code remains valid.
	// Defaults to 10 minutes when non-positive.
	VerificationCodeTTL time.Duration
	// VerificationMaxAttempts is the maximum number of wrong-code guesses for
	// one issued code before it is consumed. Defaults to 5 when non-positive.
	VerificationMaxAttempts int
	// DevIssueCodes enables the explicit Go-only dev/test issuance hook. It is
	// env-gated ONLY via AUTH_DEV_ISSUE_CODES (DEBUG_LOGGING never enables it);
	// no HTTP route exposes raw codes and production responses never return or
	// log them.
	DevIssueCodes bool
	// SocialProviders maps a normalized provider name (e.g. "google") to its
	// OIDC/JWKS verification settings, loaded from SOCIAL_<PROVIDER>_* env vars.
	SocialProviders map[string]SocialProviderConfig
	// SocialVerifier is an optional provider-verification seam. When non-nil
	// it overrides the built-in JWT verifier; tests and embedding code use it
	// to inject a deterministic verifier without touching provider secrets.
	SocialVerifier SocialTokenVerifier
}

// SocialProviderConfig is the token verification configuration for one named
// social provider. Production providers verify asymmetric JWKS-signed OIDC ID
// tokens against an exact Issuer, required Audience, JWKSURL and explicit
// allowed Algorithms (RS256/ES256). HMACSecret is accepted only for the named
// SocialDevProvider ("dev") for local/test-issued tokens.
type SocialProviderConfig struct {
	Issuer     string
	Audience   string
	JWKSURL    string
	Algorithms []string
	HMACSecret string
}

// SocialIdentity is the verified identity returned by a social provider token
// verifier. It contains only claims needed to find or create the local rider.
type SocialIdentity struct {
	Provider      string
	Subject       string
	Email         string
	EmailVerified bool
	Phone         string
	PhoneVerified bool
}

// SocialTokenVerifier verifies a provider-issued token for provider and
// returns the authenticated identity. Implementations must reject invalid,
// expired, or wrong-audience tokens; they are the security boundary for
// POST /api/v1/auth/social.
type SocialTokenVerifier interface {
	Verify(ctx context.Context, provider, token string) (*SocialIdentity, error)
}

// Payout configures the driver earnings ledger. Withdrawals are RECORDED
// LEDGER DEBITS with status "pending", not bank transfers; there is no
// external payout provider wired.
type Payout struct {
	// MinWithdrawCents is the smallest withdrawal the API accepts
	// (PAYOUT_MIN_WITHDRAW_CENTS); below it — and any non-positive amount —
	// is 422 VALIDATION_ERROR. 500 = $5.00, a practical ops floor.
	MinWithdrawCents int64
	// Currency is the ledger's single ISO-4217 code (PAYOUT_CURRENCY),
	// stamped on every row and echoed on the earnings summary. It should
	// agree with FARE_CURRENCY for the priced regions.
	Currency string
	// CommissionRate is the platform cut taken from each ride credit at
	// completion (PAYOUT_COMMISSION_RATE): the driver is credited
	// round(fare × (1 − rate)). Default 0 (dev: the driver gets the full
	// fare); parsed FAIL-CLOSED — garbage, a non-finite value (NaN/±Inf),
	// or a value outside [0, 1], is 0, never an open-ended cut. A
	// per-region/versioned payout split is deferred
	// (api_plans/STATUS.md [payout] decisions).
	CommissionRate float64
}

// FeatureFlags are the deployment-wide global defaults for capabilities.
// Opt-in capabilities are off unless explicitly enabled; the proximity arrival
// geofence ships ON (FEATURE_ARRIVAL_GEOFENCE_ENABLED unset/empty = true) and
// can be disabled explicitly. Per-region overrides are not supported for now.
type FeatureFlags struct {
	// TipsEnabled is FEATURE_TIPS_ENABLED's value (default false): enables
	// POST /api/v1/rides/:id/tip and advertises the rider tip capability.
	TipsEnabled bool
	// PGRoutingEnabled is FEATURE_PGROUTING_ENABLED's value (default false):
	// selects pgRouting globally where datasource extension is available.
	// Native A* remains the default and permanent fallback.
	PGRoutingEnabled bool
	// PromotionsEnabled is FEATURE_PROMOTIONS_ENABLED's value (default false):
	// enables the rider promotions list/apply API and admin promotion catalog.
	PromotionsEnabled bool
	// ArrivalGeofenceEnabled is FEATURE_ARRIVAL_GEOFENCE_ENABLED's value
	// (default TRUE, preserving the shipped behavior). It gates the server-owned
	// proximity arrival geofence and the additive driver.location proximity
	// fields; when false the geo hot path performs no automatic
	// accepted→driver_arrived advance and keeps the legacy location shape, while
	// the manual PUT /driver/rides/:id/status transition stays available.
	// Unset/empty means true; explicit booleans plus on/off are accepted;
	// malformed values fail closed to false.
	ArrivalGeofenceEnabled bool
	// RoutingRightOfWayEnabled is FEATURE_ROUTING_RIGHT_OF_WAY_ENABLED's value
	// (default true, unset/empty = on, malformed fails closed off): enables the
	// native engine's right-of-way stage 01 (one-way directionality + road-class
	// preference) and the loader path that reads oneway/road_class. Read at
	// boot/graph construction only: toggling it requires an API restart because
	// region graphs are cached.
	RoutingRightOfWayEnabled bool
	// TurnRestrictionsEnabled is FEATURE_ROUTING_TURN_RESTRICTIONS_ENABLED's
	// value (default true, unset/empty = on, malformed fails closed off):
	// right-of-way stage 02. When true the native graph loader reads
	// road_turn_restrictions (fail-closed on invalid rows or a missing table)
	// and the native A* enforces via-node no_*/only_* turn restrictions with a
	// state-expanded search. When false the loader never touches the table and
	// routing is the pre-turn-restriction behaviour.
	TurnRestrictionsEnabled bool
}

// Fare defaults (api_plans/STATUS.md [fare]). USD is the
// documented default currency; the cap is tunable without a redeploy so the
// rider never sees an uncapped multiplier.
const (
	DefaultFareCurrency      = "USD"
	DefaultFareMaxMultiplier = 3.0
	// DefaultRideMaxStops is RIDE_MAX_STOPS's shipped default: a practical
	// per-car waypoint count that bounds the worst-case fan-out to 9 two-point
	// route calls per request (× up to 3 vehicle classes = 27), where the
	// create path was previously unbounded (api_plans/STATUS.md [fare]
	// §5). Configurable for regions with larger vehicles.
	DefaultRideMaxStops = 8
)

// DefaultRoutingSnapRadiusM is ROUTING_SNAP_RADIUS_M's shipped default: 50 km
// (meters), the same scale as PLACES_MAX_RADIUS_M, and the single place the
// rationale lives (the RoutingSnapRadiusM field points here).
//
// It is far larger than any realistic urban pickup-to-road distance (meters to
// a few km) so ordinary pins are unaffected, while still being smaller than the
// default region's own width (~110 km, scripts/import-road-network.sh) so a pin
// in unserved country degrades to a labelled estimate instead of snapping to a
// vertex tens of kilometers away. api_plans
// [routing]_estimate_fallback_default closed bug #2 by making the is_estimate
// path reachable in the DEFAULT configuration: with the previous default of 0
// the coverage check never ran, so every pin however remote resolved to the
// nearest road. Non-positive/unsupported values fail Config.Validate; there is
// no always-snap opt-in.
const DefaultRoutingSnapRadiusM = 50000

// defaultRoutingSnapRadiusM is kept as the internal alias for the shipped
// default (the env parser and historical docs point here).
const defaultRoutingSnapRadiusM = DefaultRoutingSnapRadiusM

// Payout defaults (api_plans/STATUS.md [payout]). USD is
// the documented default ledger currency; 500 cents ($5.00) is a practical
// minimum withdrawal; commission defaults to 0 so dev credits the driver the
// full fare.
const (
	// DefaultPayoutMinWithdrawCents is PAYOUT_MIN_WITHDRAW_CENTS's shipped
	// default: low enough not to strand a small balance, high enough to keep
	// ops volume sane.
	DefaultPayoutMinWithdrawCents = 500
	// DefaultPayoutCurrency is PAYOUT_CURRENCY's shipped default, kept equal
	// to DefaultFareCurrency so a standard install's ledger and price cards
	// agree.
	DefaultPayoutCurrency = "USD"
	// DefaultPayoutCommissionRate is PAYOUT_COMMISSION_RATE's shipped default:
	// 0 = no cut, the driver is credited the full fare.
	DefaultPayoutCommissionRate = 0.0

	// DefaultPaymentChargeTimeout is PAYMENT_CHARGE_TIMEOUT's shipped default
	// (15s): a sane upper bound for one card charge HTTP call.
	DefaultPaymentChargeTimeout = 15 * time.Second
)

// RoutingElevation configures the native engine's elevation cost model
// (api_plans/[elevation]). ON by default for the native engine at the measured
// operating point below (flipped by the now-condensed deadband-calibrate-and-flip
// execution plan, Stage 3). This is a product decision with a recorded accepted risk — G1
// flat-invariance is uncertified on this import (no <=15 m control box exists,
// best is 33 m relief); it is not a clean eight-of-eight gate. Every numeric
// default carries its measured reason; none is tuned by eye. An install with no
// (or below-MinCoverage) elevation data still degrades to flat, which
// reproduces the pre-elevation engine exactly.
type RoutingElevation struct {
	Enabled       bool    // ROUTING_ELEVATION=on|off; unset/"" = on, garbage = off (fail-closed). Default on.
	AscentWeight  float64 // ROUTING_ASCENT_WEIGHT; default defaultElevationAscentWeight (measured).
	DescentWeight float64 // ROUTING_DESCENT_WEIGHT; default defaultElevationDescentWeight (sweep-held).
	MaxGrade      float64 // ROUTING_MAX_GRADE; default defaultElevationMaxGrade (sweep-held).
	DeadbandM     float64 // ROUTING_ELEV_DEADBAND_M; default 3.8 (calibrated, gate G6).
	MinCoverage   float64 // ROUTING_ELEV_MIN_COVERAGE; default DefaultElevationMinCoverage (measured 100.00% coverage).
}

// Elevation operating-point defaults — the measured ship point of
// api_plans/[elevation], flipped by the now-condensed deadband-calibrate-and-flip
// execution plan, Stage 3. A default changed without a recorded measured reason is not allowed
// (the calibration plan's own rule), so each carries its evidence.
//
// MEASURED 2026-10-05 by the Stage 2 N=2000 sweep (2,000 routable, 224 rejected
// no-route/no-snap) on the live SJ import, engine native. At AscentW=12 with the
// calibrated DeadbandM=3.8:
//   - median ascent ratio 0.9314 (the old 1.5 default was inert at 1.0000),
//   - 168/2000 pairs qualify for climb avoidance (G2 bar >= 20),
//   - median meters ratio 1.0090 (G3 <= 1.02), p99 1.0901 (G4 <= 1.25),
//   - G7 monotone 1.0000, 1.0000, 0.9976, 0.9769, 0.9314, 0.8940,
//   - real-graph hot path 112.3 ms/op vs 83.9 ms flat = 1.34x (G5 < ~2x).
//
// AscentW=25 is the first point that breaks G3 (median meters 1.0229), so 12 is
// the top of the usable range. DescentW 0.3 and MaxGrade 0.15 are held from the
// sweep (the G7 axis was measured with them; DescentW*MaxGrade = 0.045 < 1, the
// constraint from the head plan). MinCoverage 0.99 guards the measured 100.00%
// coverage (152,665/152,665 vertices, five skadi tiles).
const (
	defaultElevationAscentWeight  = 12
	defaultElevationDescentWeight = 0.3
	defaultElevationMaxGrade      = 0.15

	// DefaultElevationMinCoverage is the ONE elevation coverage gate, shared by
	// BOTH ends of the backfill pipeline (api_plans bug #24,
	// api_plans/STATUS.md [routing] §A5): the runtime gate (ROUTING_ELEV_MIN_COVERAGE's
	// default in Load below) and elevtool's -min-coverage ingest default
	// (cmd/elevtool imports this constant). They used to drift — ingest shipped
	// 0.98 while runtime demanded 0.99, so a region backfilled at 0.98–0.989
	// passed ingest and then silently degraded to FLAT routing at runtime, the
	// default path since the elevation flip. A single exported constant makes
	// that drift impossible; scripts/import-elevation.sh mirrors the value in
	// MIN_COVERAGE (a shell script cannot import Go) with a comment pointing
	// here. 0.99 guards the measured 100.00% coverage (152,665/152,665
	// vertices, five skadi tiles).
	DefaultElevationMinCoverage = 0.99
)

// defaultElevationDeadbandM is ROUTING_ELEV_DEADBAND_M's measured default — gate
// G6 of api_plans/[elevation]_calibration_and_rollout_gate.md.
//
// MEASURED 2026-10-04 on the live SJ import (152,665 vertices, 100.00 %
// elevation_m covered, five skadi tiles). The estimator is DB-free
// (flatEdgeDeadbandM/flatEdgeAbsDz, internal/repository/elevation_calibration.go);
// the
// measurement run is TestElevationDeadbandCalibration
// (internal/repository/elevation_acceptance_integration_test.go).
//
// Sample set (n = 43,673 edges), "certifiably flat" WITHOUT reading the edge's
// own dz: horizontal length <= 75 m AND both endpoints' 3x3-cell (~330 m) local
// relief <= 15 m. The per-edge |dz| distribution on that set was p50 0.76 m,
// p90 2.82 m, p95 3.80 m, p99 6.47 m, max 14.69 m. The default is the p95
// (3.8 m): it damps the bulk of the DEM's vertical sampling error while staying
// well below real relief, and sits above the data-derived noise floor (the
// same set's median, 0.76 m). Replaces the datasheet provisional 3.0.
const defaultElevationDeadbandM = 3.8

// ArrivalGeofence configures the radius/debounce tuning of the proximity
// arrival geofence (api_plans/STATUS.md [arrival]). Whether
// the geofence is active is controlled by the global-only feature flag
// FEATURE_ARRIVAL_GEOFENCE_ENABLED (FeatureFlags.ArrivalGeofenceEnabled, default
// on); a region with no active ride or no accepted ride is unaffected.
type ArrivalGeofence struct {
	NearbyRadiusM float64 // GEOFENCE_NEARBY_RADIUS_M; default defaultGeofenceNearbyRadiusM (300).
	ArriveRadiusM float64 // GEOFENCE_ARRIVE_RADIUS_M; default defaultGeofenceArriveRadiusM (80).
	HysteresisM   float64 // GEOFENCE_HYSTERESIS_M;   default defaultGeofenceHysteresisM (30).
	MinMoveM      float64 // GEOFENCE_MIN_MOVE_M;     default defaultGeofenceMinMoveM (10).
}

// Arrival geofence defaults — product UX thresholds, not a cost model, so no
// measured sweep gates them; all four are env-tunable. 300 m is a comfortable
// "almost here" radius at urban speeds; 80 m is about one vehicle length plus
// GPS noise, so arrival fires at the kerb without a false positive from a
// parallel street; 30 m of hysteresis stops the near_pickup flag flickering at
// the 300 m boundary; 10 m of movement suppresses jittery nearby bookkeeping.
// MIN_MOVE gates ONLY the nearby crossing, never the arrive gate.
const (
	defaultGeofenceNearbyRadiusM = 300
	defaultGeofenceArriveRadiusM = 80
	defaultGeofenceHysteresisM   = 30
	defaultGeofenceMinMoveM      = 10
)

func Load() *Config {
	snapRadiusM, snapRadiusErr := routingSnapRadiusFromEnv()
	cfg := &Config{
		ServerPort: getEnv("SERVER_PORT", "8080"),

		DBHost:     getEnv("DB_HOST", "0.0.0.0"),
		DBPort:     getEnv("DB_PORT", "5432"),
		DBUser:     getEnv("DB_USER", "ridehail"),
		DBPassword: getEnv("DB_PASSWORD", "ridehail_pass"),
		DBName:     getEnv("DB_NAME", "ridehailing"),
		DBSSLMode:  getEnv("DB_SSLMODE", "disable"),

		RedisHost: getEnv("REDIS_HOST", "localhost"),
		RedisPort: getEnv("REDIS_PORT", "6379"),

		JWTSecret:     getEnv("JWT_SECRET", "dev-secret-change-in-production"),
		JWTAccessTTL:  getDuration("JWT_ACCESS_TTL", 15*time.Minute),
		JWTRefreshTTL: getDuration("JWT_REFRESH_TTL", 720*time.Hour),

		RateLimitLogin:    getInt("RATE_LIMIT_LOGIN", 20),
		RateLimitRegister: getInt("RATE_LIMIT_REGISTER", 5),
		RateLimitRide:     getInt("RATE_LIMIT_RIDE_CREATE", 10),
		RateLimitGeneral:  getInt("RATE_LIMIT_GENERAL", 100),
		RateLimitWindow:   getDuration("RATE_LIMIT_WINDOW", 60*time.Second),

		DEMFilePath:  getEnv("DEM_FILE_PATH", ""),
		DebugLogging: getEnv("DEBUG_LOGGING", "false") == "true",

		PlacesSeedOnStart:  getEnv("PLACES_SEED_ON_START", "true") == "true",
		PlacesGeoJSONPath:  getEnv("PLACES_GEOJSON_PATH", "data/places.geojson"),
		PlacesMaxRadiusM:   float64(getInt("PLACES_MAX_RADIUS_M", 50000)),
		PlacesDefaultLimit: getInt("PLACES_DEFAULT_LIMIT", 10),

		Features: FeatureFlags{
			TipsEnabled:              featureFlagFromEnv("FEATURE_TIPS_ENABLED"),
			PGRoutingEnabled:         featureFlagFromEnv("FEATURE_PGROUTING_ENABLED"),
			PromotionsEnabled:        featureFlagFromEnv("FEATURE_PROMOTIONS_ENABLED"),
			ArrivalGeofenceEnabled:   featureFlagDefaultOnFromEnv("FEATURE_ARRIVAL_GEOFENCE_ENABLED"),
			RoutingRightOfWayEnabled: featureFlagDefaultOnFromEnv("FEATURE_ROUTING_RIGHT_OF_WAY_ENABLED"),
			TurnRestrictionsEnabled:  featureFlagDefaultOnFromEnv("FEATURE_ROUTING_TURN_RESTRICTIONS_ENABLED"),
		},
		RoutingSnapRadiusM:        snapRadiusM,
		RoutingSnapRadiusError:    snapRadiusErr,
		RoutingDefaultRegion:      getEnv("ROUTING_DEFAULT_REGION", ""),
		RoutingMaxRegionsInMemory: getInt("ROUTING_MAX_REGIONS_IN_MEMORY", 0),
		// A city database may live on another host with different TLS
		// requirements, so the mode is its own knob; unset means "same as the
		// local database".
		RoutingDatasourceSSLMode:  getEnv("ROUTING_DATASOURCE_SSLMODE", getEnv("DB_SSLMODE", "disable")),
		RoutingDatasourceMaxConns: getInt("ROUTING_DATASOURCE_MAX_CONNS", 10),
		RoutingElevation: RoutingElevation{
			Enabled:       routingElevationEnabledFromEnv(),
			AscentWeight:  getFloat("ROUTING_ASCENT_WEIGHT", defaultElevationAscentWeight),
			DescentWeight: getFloat("ROUTING_DESCENT_WEIGHT", defaultElevationDescentWeight),
			MaxGrade:      getFloat("ROUTING_MAX_GRADE", defaultElevationMaxGrade),
			DeadbandM:     getFloat("ROUTING_ELEV_DEADBAND_M", defaultElevationDeadbandM),
			MinCoverage:   getFloat("ROUTING_ELEV_MIN_COVERAGE", DefaultElevationMinCoverage),
		},

		FareCurrency:      strings.TrimSpace(getEnv("FARE_CURRENCY", DefaultFareCurrency)),
		FareMaxMultiplier: getFloat("FARE_MAX_MULTIPLIER", DefaultFareMaxMultiplier),
		RideMaxStops:      getInt("RIDE_MAX_STOPS", DefaultRideMaxStops),

		Arrival: ArrivalGeofence{
			NearbyRadiusM: getFloat("GEOFENCE_NEARBY_RADIUS_M", defaultGeofenceNearbyRadiusM),
			ArriveRadiusM: getFloat("GEOFENCE_ARRIVE_RADIUS_M", defaultGeofenceArriveRadiusM),
			HysteresisM:   getFloat("GEOFENCE_HYSTERESIS_M", defaultGeofenceHysteresisM),
			MinMoveM:      getFloat("GEOFENCE_MIN_MOVE_M", defaultGeofenceMinMoveM),
		},

		Payout: Payout{
			MinWithdrawCents: int64(getInt("PAYOUT_MIN_WITHDRAW_CENTS", DefaultPayoutMinWithdrawCents)),
			Currency:         getEnv("PAYOUT_CURRENCY", DefaultPayoutCurrency),
			CommissionRate:   payoutCommissionFromEnv(),
		},

		PaymentChargeTimeout: getDuration("PAYMENT_CHARGE_TIMEOUT", DefaultPaymentChargeTimeout),

		Auth: loadAuthConfig(),

		State: loadStateConfig(),

		LogFormat:        logFormatFromEnv(),
		TraceSampleRatio: traceSampleRatioFromEnv(),
		MetricsEnabled:   featureFlagFromEnv("METRICS_ENABLED"),
		MetricsToken:     strings.TrimSpace(os.Getenv("METRICS_TOKEN")),
	}
	cfg.FareCurrency, cfg.FareCurrencyError = normalizeFareCurrency(cfg.FareCurrency)
	return cfg
}

// logFormatFromEnv accepts only text/json (case-insensitive); anything else
// falls back to the safe local default text rather than emitting malformed
// JSON or unexpected log shapes.
func logFormatFromEnv() string {
	v := strings.ToLower(strings.TrimSpace(os.Getenv("LOG_FORMAT")))
	switch v {
	case "json":
		return "json"
	case "", "text":
		return DefaultLogFormat
	default:
		return DefaultLogFormat
	}
}

// traceSampleRatioFromEnv parses TRACE_SAMPLE_RATIO fail-safe: unset/empty
// uses DefaultTraceSampleRatio; malformed, non-finite or out-of-range values
// fall back to the default rather than enabling 100% sampling unintentionally.
func traceSampleRatioFromEnv() float64 {
	v := strings.TrimSpace(os.Getenv("TRACE_SAMPLE_RATIO"))
	if v == "" {
		return DefaultTraceSampleRatio
	}
	ratio, err := strconv.ParseFloat(v, 64)
	if err != nil || math.IsNaN(ratio) || math.IsInf(ratio, 0) || ratio < 0 || ratio > 1 {
		return DefaultTraceSampleRatio
	}
	return ratio
}

// normalizeFareCurrency canonicalizes and validates FARE_CURRENCY fail-closed:
// a supported ISO-4217 code is upper-cased and accepted, while an unsupported
// code keeps the raw value for diagnostics and returns a documented configuration
// error. FareService refuses to price when FareCurrencyError is set.
func normalizeFareCurrency(raw string) (string, error) {
	if strings.TrimSpace(raw) == "" {
		return DefaultFareCurrency, nil
	}
	code, err := model.CanonicalCurrency(raw)
	if err != nil {
		return raw, fmt.Errorf("invalid FARE_CURRENCY %q: %w", raw, err)
	}
	return code, nil
}

func loadStateConfig() StateConfig {
	rawBackend := os.Getenv("STATE_BACKEND")
	backend, backendErr := state.ParseBackend(rawBackend)
	if backendErr != nil {
		log.Printf("state: %v", backendErr)
	}
	instanceID := strings.TrimSpace(os.Getenv("INSTANCE_ID"))
	if instanceID == "" {
		instanceID = state.DefaultInstanceID()
	}
	return StateConfig{
		Backend:           backend,
		BackendError:      backendErr,
		InstanceID:        instanceID,
		RateLimitFailOpen: featureFlagFromEnv("RATE_LIMIT_FAIL_OPEN"),
	}
}

// Validate rejects startup-critical configuration that must not silently fall
// back. STATE_BACKEND is strict: only memory or postgres (or unset/empty,
// which means memory) is valid. ROUTING_SNAP_RADIUS_M must be a positive
// finite number of meters (invalid or non-positive values fail closed; there
// is no always-snap opt-in).
func (c *Config) Validate() error {
	if c == nil {
		return nil
	}
	if c.State.BackendError != nil {
		return fmt.Errorf("invalid state configuration: %w", c.State.BackendError)
	}
	if _, err := state.ParseBackend(c.State.Backend); err != nil {
		return fmt.Errorf("invalid state configuration: %w", err)
	}
	if c.RoutingSnapRadiusError != nil {
		return fmt.Errorf("invalid routing configuration: %w", c.RoutingSnapRadiusError)
	}
	if !(c.RoutingSnapRadiusM > 0) || math.IsInf(c.RoutingSnapRadiusM, 0) {
		return fmt.Errorf("invalid routing configuration: ROUTING_SNAP_RADIUS_M must be a positive finite number of meters, got %v", c.RoutingSnapRadiusM)
	}
	return nil
}

// routingSnapRadiusFromEnv parses ROUTING_SNAP_RADIUS_M fail-closed. Unset or
// empty uses the documented 50000 m default; any non-positive, non-finite, or
// unparseable value returns a clear configuration error instead of silently
// disabling the coverage gate.
func routingSnapRadiusFromEnv() (float64, error) {
	raw := strings.TrimSpace(os.Getenv("ROUTING_SNAP_RADIUS_M"))
	if raw == "" {
		return defaultRoutingSnapRadiusM, nil
	}
	f, err := strconv.ParseFloat(raw, 64)
	if err != nil || math.IsNaN(f) || math.IsInf(f, 0) || f <= 0 {
		return 0, fmt.Errorf("invalid ROUTING_SNAP_RADIUS_M %q: must be a positive finite number of meters", raw)
	}
	return f, nil
}

// loadAuthConfig parses the auth block fail-closed: an invalid SOCIAL_PROVIDERS
// block is logged at startup and disables social login (empty provider map)
// instead of surfacing a surprise configuration error at request time. The
// DEBUG_LOGGING env var is intentionally unrelated to AUTH_DEV_ISSUE_CODES.
func loadAuthConfig() AuthConfig {
	providers, err := socialProvidersFromEnv()
	if err != nil {
		log.Printf("auth: invalid social provider configuration (social login disabled): %v", err)
		providers = map[string]SocialProviderConfig{}
	}
	return AuthConfig{
		VerificationCodeTTL:     getDuration("AUTH_VERIFICATION_CODE_TTL", DefaultVerificationCodeTTL),
		VerificationMaxAttempts: authMaxAttemptsFromEnv(),
		DevIssueCodes:           featureFlagFromEnv("AUTH_DEV_ISSUE_CODES"),
		SocialProviders:         providers,
	}
}

func authMaxAttemptsFromEnv() int {
	raw := strings.TrimSpace(os.Getenv("AUTH_VERIFICATION_MAX_ATTEMPTS"))
	if raw == "" {
		return DefaultVerificationMaxAttempts
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n <= 0 {
		return DefaultVerificationMaxAttempts
	}
	return n
}

// AuthConfig.Validate validates every configured social provider. Provider
// entries are validated both at load time (socialProvidersFromEnv) and before
// token verification so a programmatically constructed/incomplete config fails
// closed instead of silently skipping a security check.
func (a *AuthConfig) Validate() error {
	if a == nil {
		return nil
	}
	var errs []string
	for name, providerCfg := range a.SocialProviders {
		if err := ValidateSocialProvider(name, providerCfg); err != nil {
			errs = append(errs, fmt.Sprintf("provider %q: %v", name, err))
		}
	}
	if len(errs) > 0 {
		return fmt.Errorf("invalid social provider configuration: %s", strings.Join(errs, "; "))
	}
	return nil
}

// ValidateSocialProvider validates one provider's normalized field values.
func ValidateSocialProvider(provider string, cfg SocialProviderConfig) error {
	if provider == "" {
		return fmt.Errorf("provider name is empty")
	}
	if provider != strings.ToLower(strings.TrimSpace(provider)) {
		return fmt.Errorf("provider name %q is not normalized", provider)
	}
	if err := validateSingleLineField("issuer", cfg.Issuer); err != nil {
		return err
	}
	if err := validateSingleLineField("audience", cfg.Audience); err != nil {
		return err
	}
	if cfg.Issuer == "" {
		return fmt.Errorf("issuer is required")
	}
	if cfg.Audience == "" {
		return fmt.Errorf("audience is required")
	}
	if len(cfg.Algorithms) == 0 {
		return fmt.Errorf("algorithms are required")
	}

	if provider == SocialDevProvider {
		if strings.TrimSpace(cfg.HMACSecret) == "" {
			return fmt.Errorf("HMAC secret is required for the dev provider")
		}
		if strings.TrimSpace(cfg.HMACSecret) != cfg.HMACSecret {
			return fmt.Errorf("HMAC secret has leading/trailing whitespace")
		}
		if cfg.JWKSURL != "" {
			return fmt.Errorf("JWKS URL is not used by the dev HMAC provider")
		}
		seen := make(map[string]bool, len(cfg.Algorithms))
		for _, alg := range cfg.Algorithms {
			switch alg {
			case "HS256", "HS384", "HS512":
			default:
				return fmt.Errorf("unsupported dev provider algorithm %q", alg)
			}
			if seen[alg] {
				return fmt.Errorf("duplicate algorithm %q", alg)
			}
			seen[alg] = true
		}
		return nil
	}

	if cfg.HMACSecret != "" {
		return fmt.Errorf("HMAC shared secret is only allowed for the dev provider")
	}
	if cfg.JWKSURL == "" {
		return fmt.Errorf("JWKS URL is required")
	}
	if err := validateJWKSURL(cfg.JWKSURL); err != nil {
		return err
	}
	seen := make(map[string]bool, len(cfg.Algorithms))
	for _, alg := range cfg.Algorithms {
		switch alg {
		case "RS256", "ES256":
		default:
			return fmt.Errorf("unsupported asymmetric algorithm %q", alg)
		}
		if seen[alg] {
			return fmt.Errorf("duplicate algorithm %q", alg)
		}
		seen[alg] = true
	}
	return nil
}

func validateSingleLineField(name, value string) error {
	if strings.TrimSpace(value) != value {
		return fmt.Errorf("%s has leading/trailing whitespace", name)
	}
	if strings.ContainsAny(value, "\r\n") {
		return fmt.Errorf("%s contains a newline", name)
	}
	return nil
}

func validateJWKSURL(raw string) error {
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" {
		return fmt.Errorf("invalid JWKS URL %q", raw)
	}
	switch u.Scheme {
	case "https":
		return nil
	case "http":
		// Plain HTTP is only tolerated for loopback test/dev endpoints.
		host := u.Hostname()
		if host == "localhost" {
			return nil
		}
		if ip := net.ParseIP(host); ip != nil && ip.IsLoopback() {
			return nil
		}
	}
	return fmt.Errorf("invalid JWKS URL %q: scheme must be https", raw)
}

// socialProvidersFromEnv parses SOCIAL_PROVIDERS (comma-separated names) and
// each provider's SOCIAL_<PROVIDER>_{ISSUER,AUDIENCE,JWKS_URL,ALGORITHMS}
// settings (or SOCIAL_<PROVIDER>_HMAC_SECRET for the dev provider). Provider
// names are normalized to lower-case; non-alphanumeric characters become '_'
// in the env key (e.g. "apple-id" -> SOCIAL_APPLE_ID_*). Values are trimmed,
// algorithms are upper-cased and deduplicated, and duplicate names, env-key
// collisions, unsupported algorithms and legacy production secrets are errors.
func socialProvidersFromEnv() (map[string]SocialProviderConfig, error) {
	providers := make(map[string]SocialProviderConfig)
	raw := os.Getenv("SOCIAL_PROVIDERS")
	if strings.TrimSpace(raw) == "" {
		return providers, nil
	}

	var errs []string
	seenNames := make(map[string]bool)
	seenEnvKeys := make(map[string]string)
	for _, entry := range strings.Split(raw, ",") {
		name := strings.ToLower(strings.TrimSpace(entry))
		if name == "" {
			continue
		}
		if seenNames[name] {
			errs = append(errs, fmt.Sprintf("duplicate provider %q", name))
			continue
		}
		seenNames[name] = true

		envKey := socialProviderEnvKey(name)
		if prior, ok := seenEnvKeys[envKey]; ok {
			errs = append(errs, fmt.Sprintf("providers %q and %q both map to SOCIAL_%s_*", prior, name, envKey))
			continue
		}
		seenEnvKeys[envKey] = name

		prefix := "SOCIAL_" + envKey
		cfg := SocialProviderConfig{
			Issuer:     strings.TrimSpace(os.Getenv(prefix + "_ISSUER")),
			Audience:   strings.TrimSpace(os.Getenv(prefix + "_AUDIENCE")),
			JWKSURL:    strings.TrimSpace(os.Getenv(prefix + "_JWKS_URL")),
			Algorithms: parseAlgorithmList(os.Getenv(prefix + "_ALGORITHMS")),
		}
		if name == SocialDevProvider {
			cfg.HMACSecret = strings.TrimSpace(os.Getenv(prefix + "_HMAC_SECRET"))
		} else {
			if legacy := strings.TrimSpace(os.Getenv(prefix + "_SECRET")); legacy != "" {
				errs = append(errs, fmt.Sprintf("SOCIAL_%s_SECRET is not allowed for production provider %q (use JWKS_URL for asymmetric providers or name the dev provider %q)", envKey, name, SocialDevProvider))
			}
			if hmac := strings.TrimSpace(os.Getenv(prefix + "_HMAC_SECRET")); hmac != "" {
				errs = append(errs, fmt.Sprintf("SOCIAL_%s_HMAC_SECRET is only allowed for the dev provider", envKey))
				cfg.HMACSecret = ""
			}
		}
		if err := ValidateSocialProvider(name, cfg); err != nil {
			errs = append(errs, fmt.Sprintf("provider %q: %v", name, err))
		}
		providers[name] = cfg
	}
	if len(errs) > 0 {
		return providers, fmt.Errorf("%s", strings.Join(errs, "; "))
	}
	return providers, nil
}

func socialProviderEnvKey(name string) string {
	var key strings.Builder
	for _, r := range strings.ToUpper(name) {
		if (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') {
			key.WriteRune(r)
		} else {
			key.WriteRune('_')
		}
	}
	return key.String()
}

func parseAlgorithmList(raw string) []string {
	seen := make(map[string]bool)
	var algs []string
	for _, entry := range strings.Split(raw, ",") {
		alg := strings.ToUpper(strings.TrimSpace(entry))
		if alg == "" || seen[alg] {
			continue
		}
		seen[alg] = true
		algs = append(algs, alg)
	}
	return algs
}

func (c *Config) DatabaseURL() string {
	return "postgres://" + c.DBUser + ":" + c.DBPassword +
		"@" + c.DBHost + ":" + c.DBPort +
		"/" + c.DBName + "?sslmode=" + c.DBSSLMode
}

func getEnv(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func getInt(key string, fallback int) int {
	if v := os.Getenv(key); v != "" {
		if i, err := strconv.Atoi(v); err == nil {
			return i
		}
	}
	return fallback
}

func getDuration(key string, fallback time.Duration) time.Duration {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		if d, err := time.ParseDuration(v); err == nil {
			return d
		}
	}
	return fallback
}

// featureFlagFromEnv parses a default-off FEATURE_*_ENABLED boolean fail-closed:
// unset, empty, and garbage all mean false. Only values strconv.ParseBool
// recognises as true enable the capability.
func featureFlagFromEnv(key string) bool {
	v := strings.TrimSpace(os.Getenv(key))
	if v == "" {
		return false
	}
	enabled, err := strconv.ParseBool(v)
	if err != nil {
		return false
	}
	return enabled
}

// routingElevationEnabledFromEnv whitelists ROUTING_ELEVATION. Unset or empty
// means ON (the shipped default for the native engine); "on" means on; anything
// else — including a typo — fails CLOSED to off (flat routing), never open.
// os.Getenv is used deliberately in place of getEnv: getEnv collapses unset and
// set-empty into its fallback, so it cannot express "unset -> on" while keeping
// "garbage -> off".
func routingElevationEnabledFromEnv() bool {
	v := os.Getenv("ROUTING_ELEVATION")
	return v == "" || v == "on"
}

// featureFlagDefaultOnFromEnv parses a default-on FEATURE_*_ENABLED boolean
// (FEATURE_ARRIVAL_GEOFENCE_ENABLED, FEATURE_ROUTING_RIGHT_OF_WAY_ENABLED,
// FEATURE_ROUTING_TURN_RESTRICTIONS_ENABLED): unset or empty means true (the
// shipped/owner-decided default); explicit values accept the strconv.ParseBool
// spellings plus on/off (case-insensitive, trimmed); any malformed value fails
// CLOSED to false. The retired GEOFENCE_ENABLED env var is intentionally ignored.
func featureFlagDefaultOnFromEnv(key string) bool {
	v := strings.ToLower(strings.TrimSpace(os.Getenv(key)))
	if v == "" {
		return true
	}
	switch v {
	case "on":
		return true
	case "off":
		return false
	}
	enabled, err := strconv.ParseBool(v)
	if err != nil {
		return false
	}
	return enabled
}

// payoutCommissionFromEnv parses PAYOUT_COMMISSION_RATE fail-closed: unset,
// empty, garbage, non-finite (NaN/±Inf), or a value outside [0, 1] is
// DefaultPayoutCommissionRate (0 — no cut), never an open-ended one. A
// commission above 1 would let a credit go non-positive, so it is rejected
// rather than clamped up silently.
//
// The non-finite check is load-bearing, not belt-and-braces:
// strconv.ParseFloat("NaN") returns (NaN, nil) — no error — and BOTH range
// comparisons are false for NaN, so without math.IsNaN/IsInf a NaN rate would
// pass the old check, int64(math.Round(fare*(1-NaN)*100)) would yield the
// min-int64, creditCents > 0 would be false, and EVERY ride completion would
// silently credit nothing. Rejected values fall back to 0 = full-fare credit,
// the safe direction (never a corrupted cut).
func payoutCommissionFromEnv() float64 {
	v := os.Getenv("PAYOUT_COMMISSION_RATE")
	if v == "" {
		return DefaultPayoutCommissionRate
	}
	f, err := strconv.ParseFloat(v, 64)
	if err != nil || math.IsNaN(f) || math.IsInf(f, 0) || f < 0 || f > 1 {
		return DefaultPayoutCommissionRate
	}
	return f
}

func getFloat(key string, fallback float64) float64 {
	if v := os.Getenv(key); v != "" {
		if f, err := strconv.ParseFloat(v, 64); err == nil {
			return f
		}
	}
	return fallback
}
