package handler

import (
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"

	"ride-hailing-api/internal/authz"
	"ride-hailing-api/internal/features"
	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/observability"
	"ride-hailing-api/internal/repository"
	"ride-hailing-api/internal/service"

	"github.com/gin-gonic/gin"
)

type PlatformHandler struct {
	navSvc       *service.NavigationService
	fareSvc      *service.FareService
	placesRepo   repository.PlacesRepository
	deviceRepo   repository.DeviceTokenRepository
	feedbackRepo repository.FeedbackRepository
	rideRepo     repository.RideRepository
	// Rider services (api_plans/[payments], [preferences]).
	paymentMethods repository.PaymentMethodRepository
	preferences    repository.PreferencesRepository
	maxRadiusM     float64
	defaultLimit   int
	// maxStops is config RIDE_MAX_STOPS, shared with the create path via
	// service.BuildItinerary (api_plans/STATUS.md [fare] §5).
	maxStops int
	// featureFlags resolves the shared opt-in feature flags for /version.
	featureFlags features.Resolver
	// promotions is the region-aware rider promotions domain service.
	promotions *service.PromotionService
	// auditor records sensitive rider actions (payment-method add/delete,
	// admin/support reads) in the append-only audit log.
	auditor service.Auditor
}

// SetAuditor wires the sensitive-action audit sink on the platform handler.
func (h *PlatformHandler) SetAuditor(auditor service.Auditor) {
	if auditor != nil {
		h.auditor = auditor
	}
}

func NewPlatformHandler(
	navSvc *service.NavigationService,
	fareSvc *service.FareService,
	placesRepo repository.PlacesRepository,
	deviceRepo repository.DeviceTokenRepository,
	feedbackRepo repository.FeedbackRepository,
	maxRadiusM float64,
	defaultLimit int,
	maxStops int,
) *PlatformHandler {
	return &PlatformHandler{
		navSvc:       navSvc,
		fareSvc:      fareSvc,
		placesRepo:   placesRepo,
		deviceRepo:   deviceRepo,
		feedbackRepo: feedbackRepo,
		maxRadiusM:   maxRadiusM,
		defaultLimit: defaultLimit,
		maxStops:     maxStops,
	}
}

// SetRiderServicesRepositories wires the rider payment-method and preferences
// stores.
func (h *PlatformHandler) SetRiderServicesRepositories(
	paymentMethods repository.PaymentMethodRepository,
	preferences repository.PreferencesRepository,
) {
	h.paymentMethods = paymentMethods
	h.preferences = preferences
}

// SetFeatureFlags wires the shared opt-in feature-flag resolver used by
// GET /api/v1/version.
func (h *PlatformHandler) SetFeatureFlags(flags features.Resolver) {
	h.featureFlags = flags
}

// SetRideRepository wires the ride store used to authorize driver assigned-rider
// lookups.
func (h *PlatformHandler) SetRideRepository(repo repository.RideRepository) {
	h.rideRepo = repo
}

type sosRequest struct {
	Lat float64 `json:"lat" binding:"required"`
	Lng float64 `json:"lng" binding:"required"`
}

// feedbackRequest is the body of POST /api/v1/feedback. Type is the client's
// classification (e.g. "app_issue"); it is optional so a pre-existing client
// that sends only `message` keeps working, and it is persisted (bug #20).
type feedbackRequest struct {
	Type    string  `json:"type"`
	Message string  `json:"message" binding:"required"`
	RideID  *string `json:"ride_id"`
}

type deviceRegisterRequest struct {
	Token    string `json:"token" binding:"required"`
	Platform string `json:"platform" binding:"required,oneof=ios android web"`
}

// SOS godoc
//
//	@Summary	Send an SOS alert
//	@Tags		platform
//	@Accept		json
//	@Produce	json
//	@Security	BearerAuth
//	@Param		body	body		sosRequest	true	"SOS request"
//	@Success	201		{object}	SOSResponse
//	@Failure	422		{object}	ErrorResponse	"Validation error"
//	@Router		/api/v1/sos [post]
func (h *PlatformHandler) SOS(c *gin.Context) {
	userID, _ := c.Get("user_id")
	var req sosRequest
	if !bindJSON(c, &req, fmt.Sprintf("[sos] validation error (user=%v)", userID)) {
		return
	}

	c.JSON(http.StatusCreated, gin.H{
		"message": "SOS alert received",
		"alert": gin.H{
			"user_id": userID,
			"lat":     req.Lat,
			"lng":     req.Lng,
			"status":  "active",
		},
	})
}

// Feedback godoc
//
//	@Summary	Submit user feedback
//	@Tags		platform
//	@Accept		json
//	@Produce	json
//	@Security	BearerAuth
//	@Param		body	body		feedbackRequest	true	"Feedback request"
//	@Success	201		{object}	FeedbackResponse
//	@Failure	422		{object}	ErrorResponse	"Validation error"
//	@Failure	500		{object}	ErrorResponse	"Feedback could not be stored"
//	@Router		/api/v1/feedback [post]
func (h *PlatformHandler) Feedback(c *gin.Context) {
	userID, _ := c.Get("user_id")
	var req feedbackRequest
	if !bindJSON(c, &req, fmt.Sprintf("[feedback] validation error (user=%v)", userID)) {
		return
	}

	if h.feedbackRepo == nil {
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to submit feedback",
			errors.New("feedback repository is not configured"))
		return
	}

	feedback := &model.Feedback{
		UserID:  userID.(string),
		RideID:  req.RideID,
		Type:    req.Type,
		Message: req.Message,
	}
	// A failed write must never answer 201: the client sends feedback once and
	// has no way to notice it was dropped.
	if err := h.feedbackRepo.CreateFeedback(feedback); err != nil {
		respondRepo(c, err, "feedback not found", "", "failed to submit feedback")
		return
	}

	c.JSON(http.StatusCreated, gin.H{"message": "feedback submitted", "feedback": feedback})
}

// DeviceRegister godoc
//
//	@Summary		Register a push notification device
//	@Description	Upserts the authenticated user's device token. A token is
//	@Description	globally unique: registering a token that another user holds
//	@Description	REASSIGNS it, so the previous user stops receiving pushes to
//	@Description	it. Re-registering the same token does not duplicate.
//	@Tags			platform
//	@Accept			json
//	@Produce		json
//	@Security		BearerAuth
//	@Param			body	body		deviceRegisterRequest	true	"Device registration request"
//	@Success		201		{object}	DeviceResponse
//	@Failure		422		{object}	ErrorResponse	"Validation error"
//	@Failure		500		{object}	ErrorResponse	"Device could not be stored"
//	@Router			/api/v1/device-tokens [post]
func (h *PlatformHandler) DeviceRegister(c *gin.Context) {
	userID, _ := c.Get("user_id")
	var req deviceRegisterRequest
	if !bindJSON(c, &req, fmt.Sprintf("[device-tokens] register validation error (user=%v)", userID)) {
		return
	}

	if h.deviceRepo == nil {
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to register device",
			errors.New("device token repository is not configured"))
		return
	}

	device, err := h.deviceRepo.Register(userID.(string), req.Token, req.Platform)
	if err != nil {
		respondRepo(c, err, "device not found", "", "failed to register device")
		return
	}

	c.JSON(http.StatusCreated, gin.H{"message": "device registered", "device": device})
}

// DeviceUnregister godoc
//
//	@Summary		Unregister a push notification device
//	@Description	Deactivates the authenticated user's token. Idempotent: an
//	@Description	unknown, already-inactive, or another user's token is a no-op.
//	@Tags			platform
//	@Security		BearerAuth
//	@Param			token	path	string	true	"Device token"
//	@Success		204		"No content"
//	@Failure		500		{object}	ErrorResponse	"Device could not be updated"
//	@Router			/api/v1/device-tokens/{token} [delete]
func (h *PlatformHandler) DeviceUnregister(c *gin.Context) {
	userValue, _ := c.Get("user_id")
	userID, _ := userValue.(string)
	actor := actorFromContext(c)
	if failAuthz(c, authz.CanAccessSelf(actor, userID), authzErrorMessages{
		hidden:          "device not found",
		unauthenticated: "authentication required",
	}, nil) {
		return
	}
	token := c.Param("token")

	if h.deviceRepo == nil {
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to unregister device",
			errors.New("device token repository is not configured"))
		return
	}

	if err := h.deviceRepo.Unregister(actor.UserID, token); err != nil {
		respondRepo(c, err, "device not found", "", "failed to unregister device")
		return
	}

	c.JSON(http.StatusNoContent, nil)
}

// PlacesAutocomplete godoc
//
//	@Summary	Autocomplete places near coordinates
//	@Tags		places
//	@Produce	json
//	@Security	BearerAuth
//	@Param		lat		query		number	true	"Latitude"
//	@Param		lng		query		number	true	"Longitude"
//	@Param		q		query		string	false	"Free-text search query"
//	@Param		radius	query		number	false	"Search radius in meters"	default(1000)
//	@Param		limit	query		int		false	"Maximum results (max 50)"	default(10)
//	@Success	200		{object}	PlacesResponse
//	@Failure	422		{object}	ErrorResponse	"Invalid parameters"
//	@Failure	500		{object}	ErrorResponse	"Query failed"
//	@Router		/api/v1/places/autocomplete [get]
func (h *PlatformHandler) PlacesAutocomplete(c *gin.Context) {
	lat, err := strconv.ParseFloat(c.Query("lat"), 64)
	if err != nil {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "invalid lat",
			fmt.Errorf("[places] autocomplete invalid lat value=%q: %w", c.Query("lat"), err))
		return
	}
	lng, err := strconv.ParseFloat(c.Query("lng"), 64)
	if err != nil {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "invalid lng",
			fmt.Errorf("[places] autocomplete invalid lng value=%q: %w", c.Query("lng"), err))
		return
	}

	radius := 1000.0
	if r := c.Query("radius"); r != "" {
		radius, err = strconv.ParseFloat(r, 64)
		if err != nil {
			_ = c.Error(fmt.Errorf("[places] autocomplete invalid radius value=%q: %w", r, err))
		}
	}
	if radius > h.maxRadiusM {
		radius = h.maxRadiusM
	}

	query := c.Query("q")

	limit := h.defaultLimit
	if l := c.Query("limit"); l != "" {
		var atoiErr error
		limit, atoiErr = strconv.Atoi(l)
		if atoiErr != nil {
			_ = c.Error(fmt.Errorf("[places] autocomplete invalid limit value=%q: %w", l, atoiErr))
		}
	}
	if limit > 50 {
		limit = 50
	}
	if limit <= 0 {
		limit = h.defaultLimit
	}

	places, err := h.placesRepo.FindNearbyPlaces(lat, lng, radius, query, limit)
	if err != nil {
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to query places",
			fmt.Errorf("[places] autocomplete query failed: %w", err))
		return
	}

	c.JSON(http.StatusOK, gin.H{"places": places})
}

// PlacesGeocode godoc
//
//	@Summary		Reverse-geocode a coordinate into a place
//	@Description	Returns the nearest known place to the given coordinates, used to turn a map pin into an address.
//	@Tags			places
//	@Produce		json
//	@Security		BearerAuth
//	@Param			lat		query		number			true	"Latitude"
//	@Param			lng		query		number			true	"Longitude"
//	@Param			radius	query		number			false	"Search radius in meters (default 500, capped at the configured max)"	default(500)
//	@Success		200		{object}	GeocodeResponse	"place is null when nothing is found within the radius"
//	@Failure		422		{object}	ErrorResponse	"Invalid parameters"
//	@Failure		500		{object}	ErrorResponse	"Query failed"
//	@Router			/api/v1/places/geocode [get]
func (h *PlatformHandler) PlacesGeocode(c *gin.Context) {
	lat, err := strconv.ParseFloat(c.Query("lat"), 64)
	if err != nil {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "invalid lat",
			fmt.Errorf("[places] geocode invalid lat value=%q: %w", c.Query("lat"), err))
		return
	}
	lng, err := strconv.ParseFloat(c.Query("lng"), 64)
	if err != nil {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "invalid lng",
			fmt.Errorf("[places] geocode invalid lng value=%q: %w", c.Query("lng"), err))
		return
	}

	radius := 500.0
	if r := c.Query("radius"); r != "" {
		radius, err = strconv.ParseFloat(r, 64)
		if err != nil {
			_ = c.Error(fmt.Errorf("[places] geocode invalid radius value=%q: %w", r, err))
		}
	}
	if radius > h.maxRadiusM {
		radius = h.maxRadiusM
	}

	place, err := h.placesRepo.ReverseGeocode(lat, lng, radius)
	if err != nil {
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to query places",
			fmt.Errorf("[places] geocode query failed: %w", err))
		return
	}

	c.JSON(http.StatusOK, gin.H{"place": place})
}

// PlacesDetails godoc
//
//	@Summary	Get place details
//	@Tags		places
//	@Produce	json
//	@Security	BearerAuth
//	@Param		id	query		string	true	"Place ID (UUID)"
//	@Success	200	{object}	GeocodeResponse
//	@Failure	404	{object}	ErrorResponse	"Place not found"
//	@Failure	422	{object}	ErrorResponse	"Invalid place id"
//	@Failure	500	{object}	ErrorResponse	"Query failed"
//	@Router		/api/v1/places/details [get]
func (h *PlatformHandler) PlacesDetails(c *gin.Context) {
	if h.placesRepo == nil {
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to load place",
			errors.New("places repository is not configured"))
		return
	}
	id := c.Query("id")
	if id == "" || !uuidRE.MatchString(id) {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "invalid place id",
			fmt.Errorf("[places] details invalid id value=%q", id))
		return
	}
	place, err := h.placesRepo.FindPlaceByID(id)
	if err != nil {
		respondRepo(c, err, "place not found", "", "failed to load place")
		return
	}
	c.JSON(http.StatusOK, gin.H{"place": place})
}

// estimatePriceRequest is the POST body of /api/v1/estimates/price. It embeds
// the shared coordinate/stops shape so its JSON tags cannot drift from
// POST /rides (api_plans/STATUS.md [fare] §3.5).
type estimatePriceRequest struct {
	coordinateStopsRequest
	// VehicleType is optional; omitted means all of sedan|suv|luxury. Anything
	// else is a 422.
	VehicleType string `json:"vehicle_type"`
}

// EstimatesPrice godoc
//
//	@Summary		Get price estimates by vehicle type
//	@Description	Computes base + distance + time fare with surge for each vehicle type over the ordered itinerary pickup → stops → dropoff. Returns an additive per-leg breakdown and an is_estimate flag.
//	@Tags			estimates
//	@Accept			json
//	@Produce		json
//	@Security		BearerAuth
//	@Param			body	body		estimatePriceRequest	true	"Price estimate request"
//	@Success		200		{object}	EstimatesPriceResponse
//	@Failure		400		{object}	ErrorResponse	"Malformed request body"
//	@Failure		422		{object}	ErrorResponse	"Invalid parameters"
//	@Failure		500		{object}	ErrorResponse	"Failed to compute estimate"
//	@Router			/api/v1/estimates/price [post]
func (h *PlatformHandler) EstimatesPrice(c *gin.Context) {
	var req estimatePriceRequest
	if !bindJSON(c, &req, "") {
		return
	}

	// `binding:"required"` guarantees presence only; the range is checked here,
	// exactly as the create path does.
	if msg, cause := validateCoordinatePair(req.PickupLat, req.PickupLng, "Pickup"); cause != nil {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", msg, cause)
		return
	}
	if msg, cause := validateCoordinatePair(req.DropoffLat, req.DropoffLng, "Drop-off"); cause != nil {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", msg, cause)
		return
	}

	vehicleTypes := []string{"sedan", "suv", "luxury"}
	if vt := req.VehicleType; vt != "" {
		switch vt {
		case "sedan", "suv", "luxury":
			vehicleTypes = []string{vt}
		default:
			fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "invalid vehicle_type",
				fmt.Errorf("[estimates] invalid vehicle_type=%q", vt))
			return
		}
	}

	// Build the ordered itinerary once: same shared cap, kind rule and range
	// rule as CreateRide, producing [pickup, ...stops, dropoff]. The route is
	// composed ONCE per request and every requested vehicle class is priced
	// from that same RouteInfo (no per-class itinerary recomputation).
	waypoints, ok := h.itineraryWaypoints(c, req.PickupLat, req.PickupLng, req.DropoffLat, req.DropoffLng,
		req.Stops, "failed to compute estimate")
	if !ok {
		return
	}
	intermediateStops := waypoints[1 : len(waypoints)-1]

	route, err := h.navSvc.GetItineraryRouteContext(c.Request.Context(), waypoints)
	if err != nil {
		for _, vt := range vehicleTypes {
			observability.Counter(c.Request.Context(), "fare_estimate_outcomes_total", "Fare estimate outcomes by vehicle type", "vehicle_type", "outcome").
				Inc(map[string]string{"vehicle_type": vt, "outcome": "error"})
		}
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to compute estimate",
			fmt.Errorf("[estimates] price failed pickup=(%.5f,%.5f) dropoff=(%.5f,%.5f) stops=%d [%s]: %w",
				*req.PickupLat, *req.PickupLng, *req.DropoffLat, *req.DropoffLng,
				len(intermediateStops), formatStopsForLog(intermediateStops), err))
		return
	}

	estimates := make([]Estimate, 0, len(vehicleTypes))
	for _, vt := range vehicleTypes {
		est, err := h.fareSvc.PriceRoute(route, *req.PickupLat, *req.PickupLng, vt)
		if err != nil {
			observability.Counter(c.Request.Context(), "fare_estimate_outcomes_total", "Fare estimate outcomes by vehicle type", "vehicle_type", "outcome").
				Inc(map[string]string{"vehicle_type": vt, "outcome": "error"})
			fail(c, http.StatusInternalServerError, "INTERNAL", "failed to compute estimate",
				fmt.Errorf("[estimates] price failed vt=%s pickup=(%.5f,%.5f) dropoff=(%.5f,%.5f) stops=%d [%s]: %w",
					vt, *req.PickupLat, *req.PickupLng, *req.DropoffLat, *req.DropoffLng,
					len(intermediateStops), formatStopsForLog(intermediateStops), err))
			return
		}
		outcome := "priced"
		if est.IsEstimate {
			outcome = "estimate"
		}
		observability.Counter(c.Request.Context(), "fare_estimate_outcomes_total", "Fare estimate outcomes by vehicle type", "vehicle_type", "outcome").
			Inc(map[string]string{"vehicle_type": vt, "outcome": outcome})
		estimates = append(estimates, Estimate{
			VehicleType:      vt,
			BaseFare:         est.BaseFare,
			DistanceRate:     est.DistanceRate,
			TimeRate:         est.TimeRate,
			DistanceFare:     est.DistanceFare,
			TimeFare:         est.TimeFare,
			SurgeMultiplier:  est.SurgeMultiplier,
			Total:            est.Total,
			RegionID:         est.RegionID,
			Currency:         est.Currency,
			DemandMultiplier: est.DemandMultiplier,
			SupplyMultiplier: est.SupplyMultiplier,
			GradeUpliftPct:   est.GradeUpliftPct,
			IsEstimate:       est.IsEstimate,
			Legs:             estimateLegs(est.Legs),
		})
	}

	c.JSON(http.StatusOK, gin.H{"estimates": estimates})
}

// itineraryWaypoints validates the shared pickup/dropoff + ordered-stops body
// and returns the full ordered waypoint list [pickup, ...stops, dropoff]. The
// BuildItinerary destination sentinel row is dropped: the top-level dropoff is
// appended explicitly, so every consumer sees exactly one destination waypoint.
// On failure it has already written the standard 422/500 error envelope.
func (h *PlatformHandler) itineraryWaypoints(
	c *gin.Context,
	pickupLat, pickupLng, dropoffLat, dropoffLng *float64,
	reqStops []stopRequest,
	internalMessage string,
) ([]model.LatLng, bool) {
	if msg, cause := validateCoordinatePair(pickupLat, pickupLng, "Pickup"); cause != nil {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", msg, cause)
		return nil, false
	}
	if msg, cause := validateCoordinatePair(dropoffLat, dropoffLng, "Drop-off"); cause != nil {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", msg, cause)
		return nil, false
	}
	inputs, invalidMsg := stopInputs(reqStops)
	if invalidMsg != "" {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", invalidMsg, nil)
		return nil, false
	}
	stops, err := service.BuildItinerary(inputs, *dropoffLat, *dropoffLng, "", h.maxStops)
	if err != nil {
		var verr *service.ValidationError
		if errors.As(err, &verr) {
			fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", verr.Message, err)
			return nil, false
		}
		fail(c, http.StatusInternalServerError, "INTERNAL", internalMessage, err)
		return nil, false
	}
	waypoints := make([]model.LatLng, 0, len(stops)+1)
	waypoints = append(waypoints, model.LatLng{Lat: *pickupLat, Lng: *pickupLng})
	// The final BuildItinerary row is the kind='destination' sentinel carrying
	// the top-level dropoff; drop it and append the top-level dropoff once.
	for i := 0; i < len(stops)-1; i++ {
		waypoints = append(waypoints, model.LatLng{Lat: stops[i].Lat, Lng: stops[i].Lng})
	}
	waypoints = append(waypoints, model.LatLng{Lat: *dropoffLat, Lng: *dropoffLng})
	return waypoints, true
}

// validateCoordinatePair range-checks one (lat, lng) pointer pair. Presence is
// guaranteed by `binding:"required"`; this covers the range, which `required`
// cannot, and names the label ("Pickup"/"Drop-off") in the message.
func validateCoordinatePair(lat, lng *float64, label string) (string, error) {
	if lat == nil || lng == nil {
		return fmt.Sprintf("Invalid %s", label), fmt.Errorf("%s coordinate missing", label)
	}
	if dim := service.CoordinateOutOfRange(*lat, *lng); dim != "" {
		return fmt.Sprintf("%s %s out of range", label, dim),
			fmt.Errorf("%s %s out of range (lat=%v lng=%v)", label, dim, *lat, *lng)
	}
	return "", nil
}

// formatStopsForLog renders the validated intermediate stops (max bounded by
// RIDE_MAX_STOPS) into one line for the server error/audit log. Never used for
// the public response.
func formatStopsForLog(stops []model.LatLng) string {
	if len(stops) == 0 {
		return "none"
	}
	parts := make([]string, 0, len(stops))
	for _, stop := range stops {
		parts = append(parts, fmt.Sprintf("(%.5f,%.5f)", stop.Lat, stop.Lng))
	}
	return strings.Join(parts, ",")
}

// estimateLegs maps the service's per-leg breakdown onto the wire shape. The
// service guarantees at least one leg, so `legs` is never nil/empty.
func estimateLegs(legs []service.FareLeg) []EstimateLeg {
	out := make([]EstimateLeg, 0, len(legs))
	for _, leg := range legs {
		out = append(out, EstimateLeg{
			DistanceMeters: leg.DistanceMeters,
			DurationSecs:   leg.DurationSecs,
			DistanceFare:   leg.DistanceFare,
			TimeFare:       leg.TimeFare,
		})
	}
	return out
}

// EstimatesETA godoc
//
//	@Summary		Get a route-based ETA estimate
//	@Description	Returns travel seconds and distance for a route between two coordinates, computed from the live routing engine.
//	@Tags			estimates
//	@Produce		json
//	@Security		BearerAuth
//	@Param			from_lat	query		number	true	"Origin latitude"
//	@Param			from_lng	query		number	true	"Origin longitude"
//	@Param			to_lat		query		number	true	"Destination latitude"
//	@Param			to_lng		query		number	true	"Destination longitude"
//	@Success		200			{object}	EstimatesETAResponse
//	@Failure		422			{object}	ErrorResponse	"Invalid parameters"
//	@Failure		500			{object}	ErrorResponse	"Routing failed"
//	@Router			/api/v1/estimates/eta [get]
//	@Router			/api/v1/geo/eta [get]
func (h *PlatformHandler) EstimatesETA(c *gin.Context) {
	fromLat, fromLng, toLat, toLng, ok := h.parseCoordinates(c, fromToKeys)
	if !ok {
		return
	}

	route, err := h.navSvc.GetRoute(fromLat, fromLng, toLat, toLng)
	if err != nil {
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to calculate route",
			fmt.Errorf("[estimates] eta route failed from=(%.5f,%.5f) to=(%.5f,%.5f): %w",
				fromLat, fromLng, toLat, toLng, err))
		return
	}

	c.JSON(http.StatusOK, gin.H{
		"eta_seconds":     route.DurationSecs,
		"distance_meters": route.DistanceMeters,
		"is_estimate":     route.IsEstimate,
	})
}

// NavigationRoute godoc
//
//	@Summary	Get a route between two coordinates
//	@Tags		navigation
//	@Produce	json
//	@Security	BearerAuth
//	@Param		from_lat	query		number	true	"Origin latitude"
//	@Param		from_lng	query		number	true	"Origin longitude"
//	@Param		to_lat		query		number	true	"Destination latitude"
//	@Param		to_lng		query		number	true	"Destination longitude"
//	@Success	200			{object}	NavigationRouteResponse
//	@Failure	500			{object}	ErrorResponse	"Routing failed"
//	@Router		/api/v1/navigation/route [get]
func (h *PlatformHandler) NavigationRoute(c *gin.Context) {
	fromLat, fromLng, toLat, toLng, ok := h.parseCoordinates(c, fromToKeys)
	if !ok {
		return
	}

	route, err := h.navSvc.GetRoute(fromLat, fromLng, toLat, toLng)
	if err != nil {
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to calculate route",
			fmt.Errorf("[navigation] route failed from=(%.5f,%.5f) to=(%.5f,%.5f): %w", fromLat, fromLng, toLat, toLng, err))
		return
	}

	writeNavigationRoute(c, route)
}

// waypointRouteRequest is the POST body of /api/v1/navigation/route. It
// embeds the shared coordinate/ordered-stops shape so its JSON tags cannot
// drift from POST /rides and POST /estimates/price (api_plans/STATUS.md [routing]).
type waypointRouteRequest struct {
	coordinateStopsRequest
}

// NavigationWaypointRoute godoc
//
//	@Summary		Get a route through ordered waypoints
//	@Description	Composes one road-following route through pickup → ordered stops → dropoff and returns the same route shape as the GET two-point endpoint. Read-only live computation (Cache-Control: no-store). Whole-itinerary estimate semantics: any estimated leg or mixed-region itinerary collapses to one straight-line is_estimate response, never partial geometry.
//	@Tags			navigation
//	@Accept			json
//	@Produce		json
//	@Security		BearerAuth
//	@Param			body	body		waypointRouteRequest	true	"Ordered waypoint route request"
//	@Success		200		{object}	NavigationRouteResponse
//	@Failure		400		{object}	ErrorResponse	"Malformed request body"
//	@Failure		422		{object}	ErrorResponse	"Invalid parameters"
//	@Failure		500		{object}	ErrorResponse	"Routing failed"
//	@Router			/api/v1/navigation/route [post]
func (h *PlatformHandler) NavigationWaypointRoute(c *gin.Context) {
	// Read-only computation over the live graph: never cache the response.
	c.Header("Cache-Control", "no-store")

	var req waypointRouteRequest
	if !bindJSON(c, &req, "") {
		return
	}

	waypoints, ok := h.itineraryWaypoints(c, req.PickupLat, req.PickupLng, req.DropoffLat, req.DropoffLng,
		req.Stops, "failed to calculate route")
	if !ok {
		return
	}
	intermediateStops := waypoints[1 : len(waypoints)-1]

	route, err := h.navSvc.GetItineraryRouteContext(c.Request.Context(), waypoints)
	if err != nil {
		// The public message stays generic; leg index, region/datasource and
		// snapped edge/vertex IDs and perpendicular distances are already
		// wrapped into the cause by GetItineraryRoute/GetRoute and stay in the
		// server log only.
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to calculate route",
			fmt.Errorf("[navigation] waypoint route failed pickup=(%.5f,%.5f) dropoff=(%.5f,%.5f) stops=%d [%s]: %w",
				*req.PickupLat, *req.PickupLng, *req.DropoffLat, *req.DropoffLng,
				len(intermediateStops), formatStopsForLog(intermediateStops), err))
		return
	}

	writeNavigationRoute(c, route)
}

// writeNavigationRoute writes the stable route response shape shared by the GET
// two-point endpoint and POST waypoint endpoint. Existing fields only — no
// legs[] on the route wire contract. Additive `snapped_waypoints` carries the
// ordered raw+snapped waypoint records (pickup, stops..., dropoff); null snap
// fields are omitted on estimates so clients can render server-snapped markers
// and treat missing/null the same.
func writeNavigationRoute(c *gin.Context, route *service.RouteInfo) {
	var coords []gin.H
	for _, p := range route.Polyline {
		coords = append(coords, gin.H{"lat": p.Lat, "lng": p.Lng})
	}

	snappedWaypoints := make([]gin.H, 0, len(route.SnappedWaypoints))
	for _, wp := range route.SnappedWaypoints {
		item := gin.H{
			"raw_lat": wp.RawLat,
			"raw_lng": wp.RawLng,
		}
		if wp.SnappedLat != nil {
			item["snapped_lat"] = *wp.SnappedLat
		}
		if wp.SnappedLng != nil {
			item["snapped_lng"] = *wp.SnappedLng
		}
		snappedWaypoints = append(snappedWaypoints, item)
	}

	c.JSON(http.StatusOK, gin.H{
		"polyline":          coords,
		"total_distance_m":  route.DistanceMeters,
		"total_duration_s":  route.DurationSecs,
		"total_ascent_m":    route.AscentM,
		"total_descent_m":   route.DescentM,
		"elevation_aware":   route.ElevationAware,
		"is_estimate":       route.IsEstimate,
		"snapped_waypoints": snappedWaypoints,
	})
}

// Heatmap godoc
//
//	@Summary	Get a heatmap tile (stub)
//	@Tags		platform
//	@Produce	json
//	@Security	BearerAuth
//	@Success	200	{object}	HeatmapResponse
//	@Router		/api/v1/heatmap [get]
func (h *PlatformHandler) Heatmap(c *gin.Context) {
	c.JSON(http.StatusOK, gin.H{"tiles": "data:image/png;base64,..."})
}

// DriverRideQueue godoc
//
//	@Summary	Get the driver's ride queue
//	@Tags		driver
//	@Produce	json
//	@Security	BearerAuth
//	@Success	200	{object}	QueueResponse
//	@Router		/api/v1/driver/rides/queue [get]
func (h *PlatformHandler) DriverRideQueue(c *gin.Context) {
	c.JSON(http.StatusOK, gin.H{"queue": []interface{}{}})
}

// DriverRiderInfo godoc
//
//	@Summary	Get rider info for a driver's ride
//	@Tags		driver
//	@Produce	json
//	@Security	BearerAuth
//	@Param		id	path		string	true	"Ride ID"
//	@Success	200	{object}	DriverRiderInfoResponse
//	@Router		/api/v1/driver/rides/{id}/rider [get]
func (h *PlatformHandler) DriverRiderInfo(c *gin.Context) {
	id := c.Param("id")
	if !uuidRE.MatchString(id) {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "invalid ride id",
			fmt.Errorf("[rides] driver rider info: invalid ride_id value=%q", id))
		return
	}
	if h.rideRepo == nil {
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to load ride",
			errors.New("ride repository is not configured"))
		return
	}
	ride, err := h.rideRepo.FindByID(id)
	if err != nil {
		respondRepo(c, err, "ride not found", "", "failed to load ride")
		return
	}
	actor := actorFromContext(c)
	if failAuthz(c, authz.CanReadRide(actor, *ride), authzErrorMessages{
		hidden:          "ride not found",
		forbidden:       "forbidden",
		unauthenticated: "authentication required",
	}, nil) {
		return
	}
	c.JSON(http.StatusOK, gin.H{"rider": gin.H{"name": "Rider", "rating": 5.0}})
}

// Version godoc
//
//	@Summary		Get the API version and feature capabilities
//	@Description	Public endpoint. Returns the global env default for each feature flag (global-only; no region overrides). arrival_geofence defaults on; tips/pgrouting/promotions default off.
//	@Tags			platform
//	@Produce		json
//	@Success		200	{object}	VersionResponse
//	@Router			/api/v1/version [get]
func (h *PlatformHandler) Version(c *gin.Context) {
	c.JSON(http.StatusOK, VersionResponse{
		Version:  "0.1.0",
		Commit:   "development",
		Features: features.VersionPayload(h.featureFlags),
	})
}

// StubPayment is the placeholder response for unimplemented routes; those
// routes are synthesized by cmd/openapi without a response schema.
func (h *PlatformHandler) StubPayment(c *gin.Context) {
	c.JSON(http.StatusOK, gin.H{
		"status":  "stub",
		"message": "Payment integration pending",
	})
}

// paramSet defines the four query-string keys that name lat/lng for two points.
type paramSet struct {
	lat1 string // e.g. "from_lat"
	lng1 string
	lat2 string
	lng2 string
}

var fromToKeys = paramSet{"from_lat", "from_lng", "to_lat", "to_lng"}

// parseCoordinates parses two lat/lng pairs from query params using the given
// key set. On the first missing/invalid value it writes the 422 response and
// returns ok=false.
func (h *PlatformHandler) parseCoordinates(c *gin.Context, keys paramSet) (lat1, lng1, lat2, lng2 float64, ok bool) {
	for _, key := range [4]string{keys.lat1, keys.lng1, keys.lat2, keys.lng2} {
		v, err := strconv.ParseFloat(c.Query(key), 64)
		if err != nil {
			fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "invalid "+key,
				fmt.Errorf("invalid coordinate param %s value=%q: %w", key, c.Query(key), err))
			return 0, 0, 0, 0, false
		}
		switch key {
		case keys.lat1:
			lat1 = v
		case keys.lng1:
			lng1 = v
		case keys.lat2:
			lat2 = v
		case keys.lng2:
			lng2 = v
		}
	}
	return lat1, lng1, lat2, lng2, true
}
