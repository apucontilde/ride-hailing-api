package router

import (
	"net/http"
	"os"

	"github.com/gin-contrib/cors"
	"github.com/gin-gonic/gin"
	"github.com/jmoiron/sqlx"
	swaggerFiles "github.com/swaggo/files"
	ginSwagger "github.com/swaggo/gin-swagger"
	"github.com/swaggo/swag"

	"ride-hailing-api/internal/config"
	"ride-hailing-api/internal/handler"
	"ride-hailing-api/internal/middleware"
	"ride-hailing-api/internal/repository"
	"ride-hailing-api/internal/service"
	"ride-hailing-api/internal/service/push"
	"ride-hailing-api/internal/websocket"
)

// swaggerDoc serves the spec registered with the swaggo/swag registry.
type swaggerDoc string

func (d swaggerDoc) ReadDoc() string { return string(d) }

// wiring carries the store/provider overrides a db-less harness injects.
type wiring struct {
	deviceTokens   repository.DeviceTokenRepository
	feedback       repository.FeedbackRepository
	fare           repository.FareRepository
	earnings       repository.EarningsRepository
	paymentMethods repository.PaymentMethodRepository
	preferences    repository.PreferencesRepository
	tips           repository.TipRepository
	pushProvider   push.Provider
	// paymentProcessor is the optional external-charge seam for ride payment
	// completion/retry (api_plans/[payments]_ride_payment_lifecycle.md). nil is
	// the honest no-provider default; tests inject a deterministic processor.
	paymentProcessor service.PaymentProcessor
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
// (api_plans/[payments]_rider_payment_methods.md).
func WithPaymentMethodRepository(r repository.PaymentMethodRepository) Option {
	return func(w *wiring) { w.paymentMethods = r }
}

// WithPreferencesRepository injects the rider preferences store
// (api_plans/[preferences]_rider_preferences.md).
func WithPreferencesRepository(r repository.PreferencesRepository) Option {
	return func(w *wiring) { w.preferences = r }
}

// WithTipRepository injects the ride-tip store
// (api_plans/[tips]_rider_tips.md).
func WithTipRepository(r repository.TipRepository) Option {
	return func(w *wiring) { w.tips = r }
}

// WithPushProvider injects the delivery provider (a recording mock under test).
func WithPushProvider(p push.Provider) Option {
	return func(w *wiring) { w.pushProvider = p }
}

// WithPaymentProcessor injects the ride-charge seam. Production leaves it nil
// (no external provider is configured); db-less harnesses inject a fake.
func WithPaymentProcessor(p service.PaymentProcessor) Option {
	return func(w *wiring) { w.paymentProcessor = p }
}

func Setup(cfg *config.Config, db *sqlx.DB) *gin.Engine {
	// Per-city datasource pools (api_plans/06), built alongside the local db.
	// They resolve lazily from the LOCAL routing_datasources registry, so boot
	// never opens a remote connection and a new city appears the moment its row
	// does. The nav repo is the only consumer.
	navRepo := repository.NewRoutingRepositoryWithPools(
		db,
		repository.NewDatasourcePoolsFromConfig(db, cfg),
		cfg,
	)
	return SetupWithRepos(cfg,
		repository.NewUserRepo(db),
		repository.NewRideRepo(db),
		repository.NewGeoRepo(db),
		navRepo,
		repository.NewPlacesRepo(db),
		db,
	)
}

func SetupWithRepos(cfg *config.Config, userRepo repository.UserRepository, rideRepo repository.RideRepository, geoRepo repository.GeoRepository, navRepo repository.NavigationRepository, placesRepo repository.PlacesRepository, db *sqlx.DB, opts ...Option) *gin.Engine {
	var configured wiring
	for _, opt := range opts {
		opt(&configured)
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
	preferencesRepo := configured.preferences
	if preferencesRepo == nil && db != nil {
		preferencesRepo = repository.NewPreferencesRepo(db)
	}
	tipRepo := configured.tips
	if tipRepo == nil && db != nil {
		tipRepo = repository.NewTipRepo(db)
	}

	// Push is ancillary: with no credentials configured this is the
	// log-and-continue no-op, so delivery can never fail a ride transition.
	pushProvider := configured.pushProvider
	if pushProvider == nil {
		pushProvider = push.NewLogProvider()
	}
	pushService := push.NewService(deviceRepo, pushProvider)

	r := gin.Default()

	// Allow all origins for dev and explicitly permit the Authorization header,
	// otherwise browser CORS preflights (Flutter Web) block authed GETs.
	r.Use(cors.New(cors.Config{
		AllowAllOrigins: true,
		AllowMethods:    []string{"GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"},
		AllowHeaders:    []string{"Origin", "Content-Type", "Accept", "Authorization", "Idempotency-Key"},
		ExposeHeaders:   []string{"Content-Length"},
	}))

	// Always log handler errors (c.Error) so server-side failures stay visible
	// in production; must run before DebugLogger so they share the request_id.
	r.Use(middleware.ErrorLogger())

	if cfg.DebugLogging {
		r.Use(middleware.DebugLogger())
	}

	// WebSocket hub (created here, injected into services that push)
	wsHub := websocket.NewHub()

	// Services
	navService := service.NewNavigationService(navRepo)
	fareService := service.NewFareService(geoRepo, navService, fareRepo, cfg)
	authService := service.NewAuthService(cfg, userRepo)
	riderService := service.NewRiderService(userRepo)
	rideService := service.NewRideService(rideRepo, userRepo, wsHub, fareService)
	// Backgrounded push for ride status transitions; the WS path stays
	// authoritative for a connected client (see RideService.notifyOffline).
	rideService.SetPushNotifier(pushService)
	// Server-owned proximity arrival geofence on the geo hot path
	// (api_plans/[arrival]_proximity_arrival_geofence.md). The nil/zero config
	// (off) is the documented legacy shape.
	rideService.SetArrivalGeofence(cfg.Arrival)
	// Driver earnings ledger: a completed ride credits the driver once, net
	// of the payout commission (api_plans/[payout]).
	rideService.SetEarnings(earningsRepo, cfg.Payout.CommissionRate)
	// Rider payment lifecycle (api_plans/[payments]_ride_payment_lifecycle.md):
	// ownership validation on create/update + optional completion charge seam.
	rideService.SetPaymentMethodRepository(paymentMethodRepo)
	rideService.SetPaymentProcessor(configured.paymentProcessor)
	dispatchService := service.NewDispatchService(rideRepo, geoRepo, userRepo, wsHub, navService)
	wsHub.SetDispatchHandler(dispatchService)

	// Handlers
	healthHandler := handler.NewHealthHandler(db)
	authHandler := handler.NewAuthHandler(authService)
	riderHandler := handler.NewRiderHandler(riderService, userRepo)
	driverHandler := handler.NewDriverHandlerWithGeo(userRepo, geoRepo)
	geoHandler := handler.NewGeoHandler(geoRepo, rideRepo, wsHub, rideService)
	rideHandler := handler.NewRideHandler(rideService, dispatchService, rideRepo, cfg.RideMaxStops)
	rideHandler.SetTipRepository(tipRepo)
	platformHandler := handler.NewPlatformHandler(navService, fareService, placesRepo,
		deviceRepo, feedbackRepo, cfg.PlacesMaxRadiusM, cfg.PlacesDefaultLimit,
		cfg.RideMaxStops)
	platformHandler.SetRiderServicesRepositories(paymentMethodRepo, preferencesRepo)
	earningsHandler := handler.NewEarningsHandler(earningsRepo, cfg.Payout.MinWithdrawCents)

	// Middleware
	authMw := middleware.AuthRequired(authService)
	generalRL := middleware.NewRateLimiter(cfg.RateLimitGeneral, cfg.RateLimitWindow)
	loginRL := middleware.NewRateLimiter(cfg.RateLimitLogin, cfg.RateLimitWindow)
	registerRL := middleware.NewRateLimiter(cfg.RateLimitRegister, cfg.RateLimitWindow)
	rideRL := middleware.NewRateLimiter(cfg.RateLimitRide, cfg.RateLimitWindow)
	idempotencyMw := middleware.Idempotency(db)

	// Health & debug
	r.GET("/health", healthHandler.Liveness)
	r.GET("/health/ready", healthHandler.Readiness)
	r.GET("/api/v1/version", platformHandler.Version)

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
	rider.GET("/favorites", platformHandler.StubPayment)
	rider.POST("/favorites", platformHandler.StubPayment)
	rider.DELETE("/favorites/:id", platformHandler.StubPayment)
	rider.GET("/payment-methods", platformHandler.ListPaymentMethods)
	rider.POST("/payment-methods", platformHandler.CreatePaymentMethod)
	rider.DELETE("/payment-methods/:id", platformHandler.DeletePaymentMethod)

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
	driver.GET("/me/vehicle", platformHandler.StubPayment)
	driver.PUT("/me/vehicle", platformHandler.StubPayment)
	driver.GET("/me/earnings", earningsHandler.GetEarnings)
	driver.GET("/ratings", rideHandler.GetRatings)

	// Driver rides
	driverRides := r.Group("/api/v1/driver/rides")
	driverRides.Use(authMw, middleware.RequireRole("driver"), rideRL.Middleware())
	driverRides.GET("/current", rideHandler.GetCurrentRide)
	driverRides.GET("/history", rideHandler.GetRideHistory)
	driverRides.GET("/queue", platformHandler.DriverRideQueue)
	driverRides.GET("/:id", rideHandler.GetRideByID)
	driverRides.GET("/:id/rider", platformHandler.DriverRiderInfo)
	driverRides.POST("/:id/accept", rideHandler.AcceptRide)
	driverRides.POST("/:id/decline", rideHandler.DeclineRide)
	driverRides.PUT("/:id/status", rideHandler.AdvanceStatus)
	driverRides.POST("/:id/cancel", rideHandler.CancelRide)
	driverRides.POST("/:id/rate", rideHandler.RateRide)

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
	rides.POST("/:id/cancel", rideHandler.CancelRide)
	rides.POST("/:id/rate", rideHandler.RateRide)
	rides.POST("/:id/tip", middleware.RequireRole("rider"), idempotencyMw, rideHandler.TipDriver)
	rides.PUT("/:id/destination", middleware.RequireRole("rider"), rideHandler.UpdateDestination)
	rides.PUT("/:id/payment-method", middleware.RequireRole("rider"), rideHandler.UpdatePaymentMethod)
	rides.POST("/:id/payment/retry", middleware.RequireRole("rider"), rideHandler.RetryPayment)

	// Navigation
	nav := r.Group("/api/v1/navigation")
	nav.Use(authMw)
	nav.GET("/route", platformHandler.NavigationRoute)

	// Places
	places := r.Group("/api/v1/places")
	places.Use(authMw)
	places.GET("/autocomplete", platformHandler.PlacesAutocomplete)
	places.GET("/geocode", platformHandler.PlacesGeocode)
	places.GET("/details", platformHandler.PlacesDetails)

	// Estimates
	estimates := r.Group("/api/v1/estimates")
	estimates.Use(authMw)
	// Hard cutover (api_plans/[fare]_waypoint_fare.md §4): POST is the only
	// estimate endpoint; the GET route is removed with no alias and no
	// Deprecation header, so a stale GET answers Gin's 404.
	estimates.POST("/price", platformHandler.EstimatesPrice)
	estimates.GET("/eta", platformHandler.EstimatesETA)

	// Promotions
	promos := r.Group("/api/v1/promotions")
	promos.Use(authMw)
	promos.GET("", platformHandler.PromotionsList)
	promos.POST("/apply", platformHandler.ApplyPromotion)

	// Platform
	platform := r.Group("/api/v1")
	platform.Use(authMw)
	platform.POST("/sos", platformHandler.SOS)
	platform.POST("/feedback", platformHandler.Feedback)
	platform.POST("/devices", platformHandler.DeviceRegister)
	platform.DELETE("/devices/:token", platformHandler.DeviceUnregister)
	// Alias for the same handlers, so the resource can be addressed by its
	// real name (/device-tokens) without breaking the historical /devices path.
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

	// OpenAPI / Swagger UI (serves the generated docs/swagger.json)
	if swag.GetSwagger(swag.Name) == nil {
		if spec, err := os.ReadFile("docs/swagger.json"); err == nil {
			swag.Register(swag.Name, swaggerDoc(spec))
		}
	}
	r.GET("/docs", func(c *gin.Context) {
		c.Redirect(http.StatusMovedPermanently, "/docs/index.html")
	})
	r.GET("/docs/*any", ginSwagger.WrapHandler(swaggerFiles.Handler))

	return r
}
