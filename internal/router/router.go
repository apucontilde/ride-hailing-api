package router

import (
	"log"
	"net/http"
	"os"

	"github.com/gin-contrib/cors"
	"github.com/gin-gonic/gin"
	"github.com/jmoiron/sqlx"
	swaggerFiles "github.com/swaggo/files"
	ginSwagger "github.com/swaggo/gin-swagger"
	"github.com/swaggo/swag"

	"ride-hailing-api/internal/config"
	"ride-hailing-api/internal/features"
	"ride-hailing-api/internal/handler"
	"ride-hailing-api/internal/middleware"
	"ride-hailing-api/internal/observability"
	"ride-hailing-api/internal/repository"
	"ride-hailing-api/internal/service"
	"ride-hailing-api/internal/service/push"
	"ride-hailing-api/internal/state"
	"ride-hailing-api/internal/websocket"
)

// swaggerDoc serves the spec registered with the swaggo/swag registry.
type swaggerDoc string

func (d swaggerDoc) ReadDoc() string { return string(d) }

// wiring carries the store/provider overrides a db-less harness injects.
type wiring struct {
	deviceTokens       repository.DeviceTokenRepository
	feedback           repository.FeedbackRepository
	fare               repository.FareRepository
	earnings           repository.EarningsRepository
	paymentMethods     repository.PaymentMethodRepository
	paymentAttempts    repository.PaymentAttemptRepository
	paymentDomain      repository.PaymentDomainRepository
	paymentWebhookAuth service.PaymentWebhookVerifier
	paymentProvider    service.PaymentProviderAdapter
	preferences        repository.PreferencesRepository
	tips               repository.TipRepository
	favorites          repository.FavoriteRepository
	promotions         repository.PromotionRepository
	cancellations      repository.CancellationRepository
	driverVehicles     repository.DriverVehicleRepository
	pushProvider       push.Provider
	// featureFlags overrides the shared global feature-flag resolver.
	// Production/default harnesses build it from cfg.Features; tests can inject
	// one through WithFeatureFlags.
	featureFlags features.Resolver
	// outbox is the optional transactional outbox producer/relay service. When
	// nil and a database is present SetupWithRepos builds one over the pool;
	// production main also starts its Run loop.
	outbox *service.OutboxService
	// audit is the append-only audit-log repository (db-less harnesses may
	// inject an in-memory implementation through WithAuditRepository).
	audit repository.AuditRepository
	// observabilityRuntime overrides the process observability runtime
	// (structured logger/tracer/metrics); production builds one from cfg.
	observabilityRuntime *observability.Runtime
}

// Option customises SetupWithRepos for the harnesses that boot the real router
// against in-memory storage (tests/testutil, cmd/e2eserver) without changing
// the production call shape. Production passes none and the stores are built
// from the database pool.
type Option func(*wiring)

// WithDeviceTokenRepository injects the device-token store.
func WithDeviceTokenRepository(r repository.DeviceTokenRepository) Option {
	return func(w *wiring) { w.deviceTokens = r }
}

// WithFeedbackRepository injects the feedback store.
func WithFeedbackRepository(r repository.FeedbackRepository) Option {
	return func(w *wiring) { w.feedback = r }
}

// WithFareRepository injects the pricing store. The db-less harnesses
// (tests/testutil, cmd/e2eserver) pass an in-memory fare card set; production
// builds the local DB-backed store in SetupWithRepos.
func WithFareRepository(r repository.FareRepository) Option {
	return func(w *wiring) { w.fare = r }
}

// WithEarningsRepository injects the driver earnings ledger (api_plans/
// [payout]). The db-less harnesses pass an in-memory ledger; production
// builds the DB-backed store in SetupWithRepos.
func WithEarningsRepository(r repository.EarningsRepository) Option {
	return func(w *wiring) { w.earnings = r }
}

// WithPaymentMethodRepository injects the rider payment-method store
// (api_plans/STATUS.md [payments]).
func WithPaymentMethodRepository(r repository.PaymentMethodRepository) Option {
	return func(w *wiring) { w.paymentMethods = r }
}

// WithPaymentAttemptRepository injects the durable payment-attempt store.
func WithPaymentAttemptRepository(r repository.PaymentAttemptRepository) Option {
	return func(w *wiring) { w.paymentAttempts = r }
}

// WithPaymentDomainRepository injects the first-class payment domain store
// (obligations, ledger, refunds/disputes, webhooks, reconciliation).
func WithPaymentDomainRepository(r repository.PaymentDomainRepository) Option {
	return func(w *wiring) { w.paymentDomain = r }
}

// WithPaymentWebhookVerifier overrides the provider webhook verifier (tests).
// Production builds the HMAC verifier from PAYMENT_WEBHOOK_SECRET.
func WithPaymentWebhookVerifier(v service.PaymentWebhookVerifier) Option {
	return func(w *wiring) { w.paymentWebhookAuth = v }
}

// WithPaymentProviderAdapter overrides the full provider adapter seam.
func WithPaymentProviderAdapter(a service.PaymentProviderAdapter) Option {
	return func(w *wiring) { w.paymentProvider = a }
}

// WithPreferencesRepository injects the rider preferences store
// (api_plans/STATUS.md [preferences]).
func WithPreferencesRepository(r repository.PreferencesRepository) Option {
	return func(w *wiring) { w.preferences = r }
}

// WithTipRepository injects the ride-tip store
// (api_plans/STATUS.md [payments]).
func WithTipRepository(r repository.TipRepository) Option {
	return func(w *wiring) { w.tips = r }
}

// WithFavoriteRepository injects the rider saved-places store
// (api_plans/STATUS.md [favorites]).
func WithFavoriteRepository(r repository.FavoriteRepository) Option {
	return func(w *wiring) { w.favorites = r }
}

// WithPromotionRepository injects the rider promotions store
// (api_plans/[promotions]_rider_promotions.md). db-less harnesses pass an
// in-memory store; production builds the DB-backed store in SetupWithRepos.
func WithPromotionRepository(r repository.PromotionRepository) Option {
	return func(w *wiring) { w.promotions = r }
}

// WithCancellationRepository injects the persisted cancellation reason catalog
// + versioned fee-policy store (api_plans/STATUS.md [cancel]).
// Production builds the DB-backed store; db-less harnesses may inject a fake or
// leave it nil to keep the legacy conditional-transition path.
func WithCancellationRepository(r repository.CancellationRepository) Option {
	return func(w *wiring) { w.cancellations = r }
}

// WithDriverVehicleRepository injects the driver self-service vehicle store
// (api_plans/STATUS.md [vehicles]). Production builds the
// DB-backed store in SetupWithRepos; db-less harnesses inject an in-memory
// implementation.
func WithDriverVehicleRepository(r repository.DriverVehicleRepository) Option {
	return func(w *wiring) { w.driverVehicles = r }
}

// WithPushProvider injects the delivery provider (a recording mock under test).
func WithPushProvider(p push.Provider) Option {
	return func(w *wiring) { w.pushProvider = p }
}

// WithFeatureFlags injects the shared global opt-in feature-flag resolver
// (api_plans/STATUS.md [features]).
func WithFeatureFlags(r features.Resolver) Option {
	return func(w *wiring) { w.featureFlags = r }
}

// WithOutboxService injects the transactional outbox service/relay
// (api_plans/STATUS.md [consistency]). Production
// builds one over the database pool by default; tests may inject a stub or
// share the runtime that main starts.
func WithOutboxService(outbox *service.OutboxService) Option {
	return func(w *wiring) { w.outbox = outbox }
}

// WithAuditRepository injects the append-only audit-log store (migration 029).
func WithAuditRepository(r repository.AuditRepository) Option {
	return func(w *wiring) { w.audit = r }
}

// WithObservabilityRuntime injects a preconfigured observability runtime
// (tests / embedding); production builds one from cfg when omitted.
func WithObservabilityRuntime(rt *observability.Runtime) Option {
	return func(w *wiring) { w.observabilityRuntime = rt }
}

func Setup(cfg *config.Config, db *sqlx.DB, opts ...Option) *gin.Engine {
	// Shared global feature-flag resolver (api_plans/STATUS.md [features]):
	// one instance is shared by the routing engine selector, the tips guard,
	// promotions/admin gates, and /api/v1/version. Flags are global-only.
	featureFlags := features.NewFlags(cfg.Features)
	// Per-city datasource pools (api_plans/06), built alongside the local db.
	// They resolve lazily from the LOCAL routing_datasources registry, so boot
	// never opens a remote connection and a new city appears the moment its row
	// does. The nav repo is the only consumer.
	navRepo := repository.NewRoutingRepositoryWithFlags(
		db,
		repository.NewDatasourcePoolsFromConfig(db, cfg),
		cfg,
		featureFlags,
	)
	allOpts := append([]Option{WithFeatureFlags(featureFlags)}, opts...)
	return SetupWithRepos(cfg,
		repository.NewUserRepo(db),
		repository.NewRideRepo(db),
		repository.NewGeoRepo(db),
		navRepo,
		repository.NewPlacesRepo(db),
		db,
		allOpts...,
	)
}

func SetupWithRepos(cfg *config.Config, userRepo repository.UserRepository, rideRepo repository.RideRepository, geoRepo repository.GeoRepository, navRepo repository.NavigationRepository, placesRepo repository.PlacesRepository, db *sqlx.DB, opts ...Option) *gin.Engine {
	var configured wiring
	for _, opt := range opts {
		opt(&configured)
	}
	featureFlags := configured.featureFlags
	if featureFlags == nil {
		var defaults config.FeatureFlags
		if cfg != nil {
			defaults = cfg.Features
		}
		featureFlags = features.NewFlags(defaults)
	}

	// DB-backed stores are built from the pool in production. The db-less
	// harnesses (tests/testutil, cmd/e2eserver) inject their own through
	// Options; cmd/openapi and router_test pass neither and never invoke these
	// handlers, so a nil store there is inert.
	deviceRepo := configured.deviceTokens
	if deviceRepo == nil && db != nil {
		deviceRepo = repository.NewDeviceTokenRepo(db)
	}
	feedbackRepo := configured.feedback
	if feedbackRepo == nil && db != nil {
		feedbackRepo = repository.NewFeedbackRepo(db)
	}

	// Fare cards are a LOCAL read (api_plans/STATUS.md [fare]):
	// the same main-database pool serves them regardless of a region's road
	// datasource. A db-less harness injects its own through Options.
	fareRepo := configured.fare
	if fareRepo == nil && db != nil {
		fareRepo = repository.NewFareRepo(db)
	}

	// The earnings ledger lives on the MAIN database (money is local by
	// definition). A db-less harness injects its own through Options.
	earningsRepo := configured.earnings
	if earningsRepo == nil && db != nil {
		earningsRepo = repository.NewEarningsRepo(db, cfg.Payout.Currency)
	}

	// Rider services (payments/preferences/tips) live on the MAIN database.
	// Db-less harnesses inject in-memory stores through Options.
	paymentMethodRepo := configured.paymentMethods
	if paymentMethodRepo == nil && db != nil {
		paymentMethodRepo = repository.NewPaymentMethodRepo(db)
	}
	paymentAttemptRepo := configured.paymentAttempts
	if paymentAttemptRepo == nil && db != nil {
		paymentAttemptRepo = repository.NewPaymentAttemptRepo(db)
	}
	paymentDomainRepo := configured.paymentDomain
	if paymentDomainRepo == nil && db != nil {
		paymentDomainRepo = repository.NewPaymentDomainRepo(db)
	}
	paymentWebhookVerifier := configured.paymentWebhookAuth
	if paymentWebhookVerifier == nil {
		paymentWebhookVerifier = service.NewHMACWebhookVerifierFromEnv()
	}
	preferencesRepo := configured.preferences
	if preferencesRepo == nil && db != nil {
		preferencesRepo = repository.NewPreferencesRepo(db)
	}
	tipRepo := configured.tips
	if tipRepo == nil && db != nil {
		tipRepo = repository.NewTipRepo(db)
	}
	favoriteRepo := configured.favorites
	if favoriteRepo == nil && db != nil {
		favoriteRepo = repository.NewFavoriteRepo(db)
	}
	promotionRepo := configured.promotions
	if promotionRepo == nil && db != nil {
		promotionRepo = repository.NewPromotionRepo(db)
	}
	cancellationRepo := configured.cancellations
	if cancellationRepo == nil && db != nil {
		cancellationRepo = repository.NewCancellationRepo(db)
	}
	driverVehicleRepo := configured.driverVehicles
	if driverVehicleRepo == nil && db != nil {
		driverVehicleRepo = repository.NewDriverVehicleRepo(db)
	}
	outboxService := configured.outbox
	if outboxService == nil && db != nil {
		outboxService = service.NewOutboxService(repository.NewOutboxRepo(db), service.NewDefaultOutboxDispatcher())
	}

	auditRepo := configured.audit
	if auditRepo == nil && db != nil {
		auditRepo = repository.NewAuditRepo(db)
	}
	auditService := service.NewAuditService(auditRepo)

	// Observability runtime: structured logging (text default, JSON when
	// LOG_FORMAT=json), W3C trace-context tracing and in-process metrics.
	obsRuntime := configured.observabilityRuntime
	if obsRuntime == nil {
		logFormat := config.DefaultLogFormat
		traceRatio := config.DefaultTraceSampleRatio
		if cfg != nil {
			if cfg.LogFormat != "" {
				logFormat = cfg.LogFormat
			}
			traceRatio = cfg.TraceSampleRatio
		}
		obsRuntime = observability.NewRuntime(observability.Options{
			LogFormat:        logFormat,
			TraceSampleRatio: traceRatio,
			ServiceName:      "ride-hailing-api",
		})
	}

	// Push is ancillary: with no credentials configured this is the
	// log-and-continue no-op, so delivery can never fail a ride transition.
	pushProvider := configured.pushProvider
	if pushProvider == nil {
		pushProvider = push.NewLogProvider()
	}
	pushProvider = wrapPushProvider(obsRuntime, pushProvider)
	pushService := push.NewService(deviceRepo, pushProvider)

	r := gin.Default()

	// Allow all origins for dev and explicitly permit the Authorization header,
	// otherwise browser CORS preflights (Flutter Web) block authed GETs.
	// api_plans/STATUS.md [cache] G4 also expects the exposed
	// cache headers to be visible on the preflight response; gin-contrib/cors
	// only emits ExposeHeaders on normal responses, so mirror them here before
	// CORS handles and aborts the OPTIONS request.
	r.Use(func(c *gin.Context) {
		if c.Request.Method == http.MethodOptions && c.GetHeader("Origin") != "" {
			c.Header("Access-Control-Expose-Headers", "Content-Length, ETag, Cache-Control")
		}
		c.Next()
	})
	r.Use(cors.New(cors.Config{
		AllowAllOrigins: true,
		AllowMethods:    []string{"GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"},
		AllowHeaders:    []string{"Origin", "Content-Type", "Accept", "Authorization", "Idempotency-Key", "If-None-Match"},
		ExposeHeaders:   []string{"Content-Length", "ETag", "Cache-Control"},
	}))

	// Structured request logging, request id/trace context, and request
	// metrics. Registered before ErrorLogger so errors and spans share one
	// request_id/trace_id.
	r.Use(middleware.RequestLoggerWith(obsRuntime))

	// Always log handler errors (c.Error) so server-side failures stay visible
	// in production; must run before DebugLogger so they share the request_id.
	r.Use(middleware.ErrorLoggerWith(obsRuntime))

	// HTTP cache semantics (api_plans/STATUS.md [cache]): default
	// Cache-Control: no-store, mandatory no-store on /auth/* and 429, opt-in
	// private, no-cache + strong ETag/304 on the listed per-user GETs. Registered
	// before Compression so buffered responses preserve gzip/Vary semantics.
	r.Use(middleware.CacheControl())

	// Gzip responses >= 2048 bytes (Vary: Accept-Encoding enforced) per
	// api_plans/STATUS.md [perf] D1/D2. Registered
	// before DebugLogger so debug logs still capture the uncompressed body.
	// Cleartext HTTP/2 (h2c) stays deliberately off (D3).
	r.Use(middleware.Compression())

	if cfg.DebugLogging {
		r.Use(middleware.DebugLogger())
	}

	// Multi-instance shared state (api_plans/STATUS.md [ops]).
	// State memory is the default single-instance path; STATE_BACKEND=postgres
	// opts into shared rate limits, leases, WS presence and LISTEN/NOTIFY
	// fan-out using the existing database (no Redis). An explicit
	// STATE_BACKEND=postgres request without a DB falls back to memory with a
	// warning instead of crashing db-less harnesses.
	instanceID := state.DefaultInstanceID()
	var sharedState state.Coordinator
	stateObserver := stateObserverFor(obsRuntime)
	if cfg != nil {
		instanceID = cfg.State.InstanceID
		if instanceID == "" {
			instanceID = state.DefaultInstanceID()
		}
		backend, backendErr := state.ParseBackend(cfg.State.Backend)
		if backendErr != nil {
			// Config.Validate rejects this at startup; keep the router safe for
			// programmatic callers by refusing to pretend the invalid value
			// enabled shared state.
			log.Printf("state: %v; using %s (startup config validation should have rejected this)", backendErr, state.BackendMemory)
			backend = state.BackendMemory
		}
		if backend == state.BackendPostgres {
			if db != nil {
				pgState := state.NewPostgres(db, cfg.DatabaseURL())
				pgState.SetObserver(stateObserver)
				sharedState = pgState
				log.Printf("state: shared backend=%s instance_id=%s", state.BackendPostgres, instanceID)
			} else {
				log.Printf("state: STATE_BACKEND=postgres requested without a database; falling back to %s", state.BackendMemory)
			}
		} else {
			log.Printf("state: backend=%s instance_id=%s (single-instance; set STATE_BACKEND=postgres for 2+ replicas)",
				state.BackendMemory, instanceID)
		}
	}

	// WebSocket hub (created here, injected into services that push)
	wsHub := websocket.NewHub()
	wsHub.SetStateObserver(stateObserver)
	wsHub.SetPresenceObserver(presenceGaugeFor(obsRuntime))
	if sharedState != nil {
		wsHub.EnableSharedState(sharedState, instanceID)
	}

	// Services
	navService := service.NewNavigationService(navRepo)
	navService.SetRouteObserver(routeOutcomeObserverFor(obsRuntime))
	navService.SetItineraryObserver(itineraryOutcomeObserverFor(obsRuntime))
	fareService := service.NewFareService(geoRepo, navService, fareRepo, cfg)
	promotionService := service.NewPromotionService(promotionRepo, fareRepo)
	authService := service.NewAuthService(cfg, userRepo)
	riderService := service.NewRiderService(userRepo)
	rideService := service.NewRideService(rideRepo, userRepo, wsHub, fareService)
	// Backgrounded push for ride status transitions; the WS path stays
	// authoritative for a connected client (see RideService.notifyOffline).
	rideService.SetPushNotifier(pushService)
	// Server-owned proximity arrival geofence on the geo hot path, gated by the
	// global-only arrival_geofence feature flag. When the flag is off the
	// geofence is inert and driver.location keeps the legacy shape; manual
	// status transitions stay available.
	arrivalGeofenceEnabled := featureFlags.IsEnabled(features.FeatureArrivalGeofence)
	rideService.SetArrivalGeofence(cfg.Arrival, arrivalGeofenceEnabled)
	rideService.SetGeoRepository(geoRepo)
	rideService.SetStopProgressFixMaxAgeS(config.GeofenceAcceptFixMaxAgeFromEnv())
	log.Printf("arrival geofence: feature=%s enabled=%v", features.FeatureArrivalGeofence, arrivalGeofenceEnabled)
	// Driver earnings ledger: a completed ride credits the driver once, net
	// of the payout commission (api_plans/[payout]).
	rideService.SetEarnings(earningsRepo, cfg.Payout.CommissionRate)
	// Rider payment lifecycle (api_plans/STATUS.md [payments]):
	// ownership validation on create/update + optional completion charge seam.
	rideService.SetPaymentMethodRepository(paymentMethodRepo)
	rideService.SetPaymentAttemptRepository(paymentAttemptRepo)
	rideService.SetPaymentDomainRepository(paymentDomainRepo)
	rideService.SetPaymentProviderAdapter(wrapPaymentProviderAdapter(obsRuntime, configured.paymentProvider))
	rideService.SetPaymentChargeTimeout(cfg.PaymentChargeTimeout)
	rideService.SetCancellationRepository(cancellationRepo)
	if outboxService != nil {
		outboxService.SetObserver(outboxObserverFor(obsRuntime))
		rideService.SetOutbox(outboxService)
	}
	rideService.SetAuditService(auditService)
	dispatchService := service.NewDispatchService(rideRepo, geoRepo, userRepo, wsHub, navService)
	dispatchService.SetOutcomeObserver(dispatchOutcomeObserverFor(obsRuntime))
	// Rich ride.offer snapshot (api_plans/STATUS.md [offer]):
	// server-computed payout uses the completion-credit commission, and the
	// coarse area labels come from the nearest named seeded place within 1.5 km.
	dispatchService.SetPayoutCommissionRate(cfg.Payout.CommissionRate)
	if placesRepo != nil {
		dispatchService.SetAreaLabeler(service.NewPlacesAreaLabeler(placesRepo))
	}
	wsHub.SetDispatchHandler(dispatchService)
	rideService.SetOfferWithdrawer(dispatchService)
	// Accept-time proximity arrival uses the same geofence evaluator and the
	// fail-closed SQL-side fix-age gate (api_plans/STATUS.md [arrival]).
	dispatchService.SetArrivalEvaluator(rideService)
	dispatchService.SetAcceptFixMaxAgeS(config.GeofenceAcceptFixMaxAgeFromEnv())

	// Handlers
	healthHandler := handler.NewHealthHandler(db)
	authHandler := handler.NewAuthHandler(authService)
	authHandler.SetAuditor(auditService)
	riderHandler := handler.NewRiderHandler(riderService, userRepo)
	riderHandler.SetAuditor(auditService)
	driverHandler := handler.NewDriverHandlerWithGeo(userRepo, geoRepo)
	driverVehicleHandler := handler.NewDriverVehicleHandler(userRepo, driverVehicleRepo)
	geoHandler := handler.NewGeoHandler(geoRepo, rideRepo, wsHub, rideService)
	rideHandler := handler.NewRideHandler(rideService, dispatchService, rideRepo, cfg.RideMaxStops)
	rideHandler.SetTipRepository(tipRepo)
	rideHandler.SetFeatureFlags(featureFlags)
	rideHandler.SetPaymentDomainRepository(paymentDomainRepo)
	rideHandler.SetAuditor(auditService)
	paymentHandler := handler.NewPaymentHandler(paymentDomainRepo, paymentAttemptRepo, paymentWebhookVerifier)
	paymentHandler.SetPaymentObserver(paymentObserverFor(obsRuntime))
	paymentHandler.SetAuditor(auditService)
	platformHandler := handler.NewPlatformHandler(navService, fareService, placesRepo,
		deviceRepo, feedbackRepo, cfg.PlacesMaxRadiusM, cfg.PlacesDefaultLimit,
		cfg.RideMaxStops)
	platformHandler.SetRiderServicesRepositories(paymentMethodRepo, preferencesRepo)
	platformHandler.SetFeatureFlags(featureFlags)
	platformHandler.SetRideRepository(rideRepo)
	platformHandler.SetPromotionService(promotionService)
	platformHandler.SetAuditor(auditService)
	auditHandler := handler.NewAuditHandler(auditRepo, auditService)
	favoritesHandler := handler.NewFavoritesHandler(favoriteRepo)
	earningsHandler := handler.NewEarningsHandler(earningsRepo, cfg.Payout.MinWithdrawCents)
	cancellationService := service.NewCancellationService(cancellationRepo, fareRepo)
	adminHandler := handler.NewAdminHandler()
	adminHandler.SetAuditor(auditService)
	adminHandler.SetRideRepository(rideRepo)
	adminHandler.SetRideService(rideService)
	adminHandler.SetUserRepository(userRepo)
	adminHandler.SetPaymentDomainRepository(paymentDomainRepo)
	adminHandler.SetPaymentAttemptRepository(paymentAttemptRepo)
	adminHandler.SetFeatureFlags(featureFlags)
	adminHandler.SetPromotionService(promotionService)
	adminHandler.SetPromotionRepository(promotionRepo)
	adminHandler.SetCancellationService(cancellationService)

	// Middleware
	authMw := middleware.AuthRequired(authService)
	newRateLimiter := func(scope string, limit int) *middleware.RateLimiter {
		if sharedState != nil {
			return middleware.NewRateLimiterWithState(sharedState, limit, cfg.RateLimitWindow, middleware.RateLimiterOptions{
				Scope:      scope,
				FailOpen:   cfg.State.RateLimitFailOpen,
				InstanceID: instanceID,
				Observer:   stateObserver,
			})
		}
		return middleware.NewRateLimiter(limit, cfg.RateLimitWindow)
	}
	generalRL := newRateLimiter("general", cfg.RateLimitGeneral)
	loginRL := newRateLimiter("login", cfg.RateLimitLogin)
	registerRL := newRateLimiter("register", cfg.RateLimitRegister)
	rideRL := newRateLimiter("ride", cfg.RateLimitRide)
	idempotencyMw := middleware.Idempotency(db)
	if sharedState != nil {
		idempotencyMw = middleware.IdempotencyWithStateObserver(db, sharedState, instanceID, stateObserver)
	}

	// Health & debug
	r.GET("/health", healthHandler.Liveness)
	r.GET("/health/ready", healthHandler.Readiness)
	r.GET("/api/v1/version", platformHandler.Version)
	if cfg != nil && cfg.MetricsEnabled {
		// Deployment-config-gated in-process Prometheus text endpoint;
		// METRICS_TOKEN optionally requires Authorization: Bearer <token>.
		r.GET("/metrics", middleware.MetricsHandler(obsRuntime, cfg.MetricsToken))
	}

	// Auth
	auth := r.Group("/api/v1/auth")
	auth.POST("/register", registerRL.Middleware(), authHandler.Register)
	auth.POST("/login", loginRL.Middleware(), authHandler.Login)
	auth.POST("/refresh", generalRL.Middleware(), authHandler.Refresh)
	auth.POST("/logout", generalRL.Middleware(), authMw, authHandler.Logout)
	auth.POST("/forgot-password", generalRL.Middleware(), authHandler.ForgotPassword)
	auth.POST("/reset-password", generalRL.Middleware(), authHandler.ResetPassword)
	auth.POST("/verify-email", generalRL.Middleware(), authMw, authHandler.VerifyEmail)
	auth.POST("/verify-phone", generalRL.Middleware(), authMw, authHandler.VerifyPhone)
	auth.POST("/social", loginRL.Middleware(), authHandler.SocialLogin)

	// Rider
	rider := r.Group("/api/v1/rider")
	rider.Use(authMw, middleware.RequireRole("rider"))
	rider.GET("/me", riderHandler.GetProfile)
	rider.PUT("/me", riderHandler.UpdateProfile)
	rider.PUT("/me/status", riderHandler.UpdateStatus)
	rider.DELETE("/me", riderHandler.DeleteAccount)
	rider.GET("/me/preferences", platformHandler.GetPreferences)
	rider.PUT("/me/preferences", platformHandler.PutPreferences)
	rider.GET("/ratings", rideHandler.GetRatings)
	rider.GET("/favorites", favoritesHandler.ListFavorites)
	rider.POST("/favorites", favoritesHandler.CreateFavorite)
	rider.DELETE("/favorites/:id", favoritesHandler.DeleteFavorite)
	rider.GET("/payment-methods", platformHandler.ListPaymentMethods)
	rider.POST("/payment-methods", idempotencyMw, platformHandler.CreatePaymentMethod)
	rider.DELETE("/payment-methods/:id", idempotencyMw, platformHandler.DeletePaymentMethod)
	rider.PUT("/payment-methods/:id/default", idempotencyMw, platformHandler.SetDefaultPaymentMethod)

	// Driver register (no role check — user must register first)
	r.POST("/api/v1/driver/register", authMw, driverHandler.Register)

	// Driver
	driver := r.Group("/api/v1/driver")
	driver.Use(authMw, middleware.RequireRole("driver"))
	driver.GET("/me", driverHandler.GetProfile)
	driver.PUT("/me", driverHandler.UpdateProfile)
	driver.PUT("/me/status", driverHandler.UpdateStatus)
	driver.GET("/me/documents", platformHandler.StubPayment)
	driver.POST("/me/documents", platformHandler.StubPayment)
	driver.GET("/me/vehicle", driverVehicleHandler.GetVehicle)
	driver.PUT("/me/vehicle", driverVehicleHandler.PutVehicle)
	driver.GET("/me/earnings", earningsHandler.GetEarnings)
	driver.GET("/ratings", rideHandler.GetRatings)

	// Driver rides
	driverRides := r.Group("/api/v1/driver/rides")
	driverRides.Use(authMw, middleware.RequireRole("driver"), rideRL.Middleware())
	driverRides.GET("/current", rideHandler.GetCurrentRide)
	driverRides.GET("/history", rideHandler.GetRideHistory)
	driverRides.GET("/queue", platformHandler.DriverRideQueue)
	driverRides.GET("/:id", rideHandler.GetRideByID)
	driverRides.GET("/:id/cancellation-options", rideHandler.GetCancellationOptions)
	driverRides.GET("/:id/rider", platformHandler.DriverRiderInfo)
	driverRides.POST("/:id/accept", idempotencyMw, rideHandler.AcceptRide)
	driverRides.POST("/:id/decline", idempotencyMw, rideHandler.DeclineRide)
	driverRides.POST("/:id/stops/:sequence/pass", idempotencyMw, rideHandler.PassStop)
	driverRides.PUT("/:id/status", idempotencyMw, rideHandler.AdvanceStatus)
	driverRides.POST("/:id/cancel", idempotencyMw, rideHandler.CancelRide)
	driverRides.POST("/:id/payment/received", idempotencyMw, rideHandler.ConfirmCashReceived)
	driverRides.POST("/:id/rate", idempotencyMw, rideHandler.RateRide)

	// Geo
	geo := r.Group("/api/v1/geo")
	geo.PUT("/driver/location", authMw, middleware.RequireRole("driver"), geoHandler.UpdateDriverLocation)
	geo.PUT("/driver/location/batch", authMw, middleware.RequireRole("driver"), geoHandler.UpdateDriverLocationBatch)
	geo.PUT("/rider/location", authMw, middleware.RequireRole("rider"), geoHandler.UpdateRiderLocation)
	geo.GET("/nearby-drivers", authMw, geoHandler.GetNearbyDrivers)
	geo.GET("/eta", authMw, platformHandler.EstimatesETA)
	geo.GET("/isochrone", authMw, platformHandler.StubPayment)

	// Rides
	rides := r.Group("/api/v1/rides")
	rides.Use(authMw, generalRL.Middleware())
	rides.POST("", middleware.RequireRole("rider"), idempotencyMw, rideHandler.CreateRide)
	rides.GET("/current", rideHandler.GetCurrentRide)
	rides.GET("/history", rideHandler.GetRideHistory)
	rides.GET("/:id", rideHandler.GetRideByID)
	rides.GET("/:id/receipt", rideHandler.GetRideReceipt)
	rides.GET("/:id/cancellation-options", rideHandler.GetCancellationOptions)
	rides.POST("/:id/cancel", middleware.RequireRole("rider"), idempotencyMw, rideHandler.CancelRide)
	rides.POST("/:id/cancellation-fee/attempts", middleware.RequireRole("rider"), idempotencyMw,
		rideHandler.CreateCancellationFeeAttempt)
	rides.POST("/:id/rate", idempotencyMw, rideHandler.RateRide)
	rides.POST("/:id/tip", middleware.RequireRole("rider"), idempotencyMw, rideHandler.TipDriver)
	rides.PUT("/:id/destination", middleware.RequireRole("rider"), idempotencyMw, rideHandler.UpdateDestination)
	rides.PUT("/:id/payment", middleware.RequireRole("rider"), idempotencyMw, rideHandler.UpdatePaymentMethod)
	rides.GET("/:id/payment", paymentHandler.GetRidePayment)
	rides.POST("/:id/payment/attempts", middleware.RequireRole("rider"), idempotencyMw, rideHandler.CreatePaymentAttempt)
	rides.POST("/:id/payment/cash-report", middleware.RequireRole("rider"), idempotencyMw, rideHandler.ReportCashPayment)

	// Payment domain read APIs + signed provider webhook endpoint
	// (api_plans/STATUS.md [payments]).
	payments := r.Group("/api/v1/payments")
	payments.Use(authMw, generalRL.Middleware())
	payments.GET("/:id", paymentHandler.GetPayment)
	r.POST("/api/v1/payments/webhooks/:provider", paymentHandler.PaymentWebhook)

	// Admin/ops payment hooks: write routes require admin + payments:write,
	// ops-report is admin/support read-only.
	adminPayments := r.Group("/api/v1/admin/payments")
	adminPayments.Use(authMw)
	adminPayments.GET("", adminHandler.AdminListPayments)
	adminPayments.GET("/ops-report", paymentHandler.AdminPaymentOpsReport)
	adminPayments.GET("/:id", adminHandler.AdminGetPayment)
	adminPayments.POST("/reconciliation", paymentHandler.AdminReconcile)
	adminPayments.POST("/:id/refunds", idempotencyMw, paymentHandler.AdminCreateRefund)
	adminPayments.POST("/:id/disputes", idempotencyMw, paymentHandler.AdminCreateDispute)
	adminPayments.PATCH("/:id/disputes/:disputeId", paymentHandler.AdminResolveDispute)

	// Admin/support audit query/export API (strict audit:read policy, cursor
	// pagination); the query/export itself is audited.
	adminAudit := r.Group("/api/v1/admin/audit-logs")
	adminAudit.Use(authMw)
	adminAudit.GET("", auditHandler.ListAuditLogs)
	adminAudit.GET("/export", auditHandler.ExportAuditLogs)

	// Scoped admin/support operations APIs (api_plans/STATUS.md [admin]).
	// Every handler enforces explicit authz scopes (support read-only, admin
	// writes) and records audit rows; high-risk mutations require a reason and
	// Idempotency-Key (header or body) and are wired through idempotencyMw.
	admin := r.Group("/api/v1/admin")
	admin.Use(authMw)
	admin.GET("/rides", adminHandler.AdminListRides)
	admin.GET("/rides/:id", adminHandler.AdminGetRide)
	admin.POST("/rides/:id/cancel", idempotencyMw, adminHandler.AdminCancelRide)
	admin.POST("/rides/:id/status", idempotencyMw, adminHandler.AdminAdvanceRideStatus)
	admin.GET("/payment-webhooks", adminHandler.AdminListPaymentWebhooks)
	admin.GET("/payment-reconciliations", adminHandler.AdminListPaymentReconciliations)
	admin.GET("/users", adminHandler.AdminListUsers)
	admin.GET("/users/:id", adminHandler.AdminGetUser)
	admin.PATCH("/users/:id/status", idempotencyMw, adminHandler.AdminUpdateUserStatus)
	admin.PATCH("/users/:id/verification", idempotencyMw, adminHandler.AdminUpdateUserVerification)
	admin.GET("/features", adminHandler.AdminListFeatures)
	admin.GET("/promotions", adminHandler.AdminListPromotions)
	admin.GET("/promotions/:id", adminHandler.AdminGetPromotion)
	admin.POST("/promotions", idempotencyMw, adminHandler.AdminCreatePromotion)
	admin.PUT("/promotions/:id", idempotencyMw, adminHandler.AdminUpdatePromotion)
	admin.POST("/promotions/:id/archive", idempotencyMw, adminHandler.AdminArchivePromotion)
	admin.GET("/cancellation-reasons", adminHandler.AdminListCancellationReasons)
	admin.POST("/cancellation-reasons", idempotencyMw, adminHandler.AdminCreateCancellationReason)
	admin.POST("/cancellation-reasons/versions", idempotencyMw, adminHandler.AdminVersionCancellationReason)
	admin.POST("/cancellation-reasons/:id/archive", idempotencyMw, adminHandler.AdminArchiveCancellationReason)
	admin.GET("/cancellation-fee-policies", adminHandler.AdminListCancellationFeePolicies)
	admin.POST("/cancellation-fee-policies", idempotencyMw, adminHandler.AdminCreateCancellationFeePolicy)
	admin.POST("/cancellation-fee-policies/:id/archive", idempotencyMw, adminHandler.AdminArchiveCancellationFeePolicy)

	// Navigation: bearer auth + the general API rate limiter. GET is the
	// legacy two-point route; POST accepts the shared ordered-waypoint body
	// (api_plans/STATUS.md [routing]) and is read-only.
	nav := r.Group("/api/v1/navigation")
	nav.Use(authMw, generalRL.Middleware())
	nav.GET("/route", platformHandler.NavigationRoute)
	nav.POST("/route", platformHandler.NavigationWaypointRoute)

	// Places
	places := r.Group("/api/v1/places")
	places.Use(authMw)
	places.GET("/autocomplete", platformHandler.PlacesAutocomplete)
	places.GET("/geocode", platformHandler.PlacesGeocode)
	places.GET("/details", platformHandler.PlacesDetails)

	// Estimates
	estimates := r.Group("/api/v1/estimates")
	estimates.Use(authMw)
	// Hard cutover (api_plans/STATUS.md [fare] §4): POST is the only
	// estimate endpoint; the GET route is removed with no alias and no
	// Deprecation header, so a stale GET answers Gin's 404.
	estimates.POST("/price", platformHandler.EstimatesPrice)
	estimates.GET("/eta", platformHandler.EstimatesETA)

	// Promotions
	promos := r.Group("/api/v1/promotions")
	promos.Use(authMw)
	promos.GET("", platformHandler.PromotionsList)
	promos.POST("/apply", idempotencyMw, platformHandler.ApplyPromotion)

	// Platform
	platform := r.Group("/api/v1")
	platform.Use(authMw)
	platform.POST("/sos", platformHandler.SOS)
	platform.POST("/feedback", platformHandler.Feedback)
	platform.POST("/device-tokens", platformHandler.DeviceRegister)
	platform.DELETE("/device-tokens/:token", platformHandler.DeviceUnregister)

	// Heatmap
	r.GET("/api/v1/heatmap", authMw, platformHandler.Heatmap)

	// Driver location tracking (for rider)
	r.GET("/api/v1/drivers/:id/location", authMw, geoHandler.GetDriverLocation)

	// Driver earnings withdraw (api_plans/[payout]): a pending ledger debit,
	// not a bank transfer. Idempotency-Key replays the first response instead
	// of double-debiting; the ledger itself also dedups by key.
	r.POST("/api/v1/driver/earnings/withdraw", authMw, middleware.RequireRole("driver"), idempotencyMw, earningsHandler.Withdraw)

	// WebSocket endpoint (hub created above)
	r.GET("/ws", middleware.AuthRequiredWS(authService), wsHub.HandleWS)

	// OpenAPI / Swagger UI (serves the generated docs/openapi.json)
	if swag.GetSwagger(swag.Name) == nil {
		if spec, err := os.ReadFile("docs/openapi.json"); err == nil {
			swag.Register(swag.Name, swaggerDoc(spec))
		}
	}
	r.GET("/docs", func(c *gin.Context) {
		c.Redirect(http.StatusMovedPermanently, "/docs/index.html")
	})
	r.GET("/docs/*any", ginSwagger.WrapHandler(swaggerFiles.Handler))

	return r
}
