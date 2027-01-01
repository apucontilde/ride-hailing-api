package handler

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"regexp"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"

	"ride-hailing-api/internal/authz"
	"ride-hailing-api/internal/cursor"
	"ride-hailing-api/internal/features"
	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
	"ride-hailing-api/internal/service"
)

type RideHandler struct {
	rideService     *service.RideService
	dispatchService *service.DispatchService
	rideRepo        repository.RideRepository
	// tipRepo records accounting-only tips on completed rides
	// (api_plans/STATUS.md [payments]); nil fails closed with a 5xx.
	tipRepo repository.TipRepository
	// paymentRepo supplies ledger-derived receipt payment totals
	// (api_plans/STATUS.md [payments]); nil omits the additive payment summary.
	paymentRepo repository.PaymentDomainRepository
	// featureFlags resolves the shared opt-in feature flags (tips guard).
	featureFlags features.Resolver
	// maxStops is config RIDE_MAX_STOPS, the shared itinerary cap.
	maxStops int
	// auditor records sensitive payment-method link/unlink and payment-attempt
	// actions in the append-only audit log.
	auditor service.Auditor
}

// SetAuditor wires the sensitive-action audit sink on the ride handler.
func (h *RideHandler) SetAuditor(auditor service.Auditor) {
	if auditor != nil {
		h.auditor = auditor
	}
}

func NewRideHandler(rideService *service.RideService, dispatchService *service.DispatchService,
	rideRepo repository.RideRepository, maxStops int) *RideHandler {
	return &RideHandler{
		rideService:     rideService,
		dispatchService: dispatchService,
		rideRepo:        rideRepo,
		maxStops:        maxStops,
	}
}

// SetTipRepository wires the ride-tip store.
func (h *RideHandler) SetTipRepository(repo repository.TipRepository) {
	h.tipRepo = repo
}

// SetFeatureFlags wires the shared opt-in feature-flag resolver (tips guard).
func (h *RideHandler) SetFeatureFlags(flags features.Resolver) {
	h.featureFlags = flags
}

// SetPaymentDomainRepository wires the ledger-backed payment summary source.
func (h *RideHandler) SetPaymentDomainRepository(repo repository.PaymentDomainRepository) {
	h.paymentRepo = repo
}

// coordinateStopsRequest is the shared coordinate + ordered-stops shape of the
// create-ride and price-estimate bodies, so the two endpoints cannot drift on a
// JSON tag (api_plans/STATUS.md [fare] §3.5).
type coordinateStopsRequest struct {
	// The four coordinates are pointers so an ABSENT value is distinguishable
	// from a legitimate 0 (the equator / prime meridian, and the value a Go
	// zero carries). `required` on a *float64 means "non-nil", not "non-zero",
	// so 0 is accepted while an omitted coordinate stays a 422 naming the
	// field. The callers range-check the dereferenced values themselves.
	PickupLat  *float64 `json:"pickup_lat" binding:"required"`
	PickupLng  *float64 `json:"pickup_lng" binding:"required"`
	DropoffLat *float64 `json:"dropoff_lat" binding:"required"`
	DropoffLng *float64 `json:"dropoff_lng" binding:"required"`
	// Stops is the ordered list of INTERMEDIATE waypoints, pickup excluded.
	// Optional, so a body without it is byte-identical to the pre-016 request.
	// Order in the array IS the visit order; no sequence is accepted. The final
	// destination is never sent here — it is dropoff_lat/dropoff_lng/
	// dropoff_address. See service.BuildItinerary for the rules.
	Stops []stopRequest `json:"stops"`
}

type paymentSelectionFields struct {
	// PaymentMethodID is a saved rider-owned method UUID; PaymentMethodType is
	// the explicit "cash" selection (case/whitespace-strict). Exactly one must
	// be present (migration 051); same-rider default lookup is client-side.
	PaymentMethodID   *string `json:"payment_method_id"`
	PaymentMethodType *string `json:"payment_method_type" enums:"cash"`

	methodIDPresent   bool
	methodTypePresent bool
	methodIDInvalid   bool
	methodTypeInvalid bool
}

// decodePaymentSelectionFields decodes the two explicit-selection keys with
// presence tracking. A wrong JSON type is recorded as an invalid field (422)
// rather than a malformed-body 400; JSON syntax errors still fall through to
// the caller's decoder error.
func decodePaymentSelectionFields(methodIDRaw, methodTypeRaw json.RawMessage) paymentSelectionFields {
	var out paymentSelectionFields
	if methodIDRaw != nil {
		out.methodIDPresent = true
		if string(bytes.TrimSpace(methodIDRaw)) != "null" {
			var id string
			if err := json.Unmarshal(methodIDRaw, &id); err != nil {
				out.methodIDInvalid = true
			} else {
				out.PaymentMethodID = &id
			}
		}
	}
	if methodTypeRaw != nil {
		out.methodTypePresent = true
		if string(bytes.TrimSpace(methodTypeRaw)) != "null" {
			var typ string
			if err := json.Unmarshal(methodTypeRaw, &typ); err != nil {
				out.methodTypeInvalid = true
			} else {
				out.PaymentMethodType = &typ
			}
		}
	}
	return out
}

// validatePaymentSelection enforces the explicit-only matrix: exactly one of a
// saved method UUID or payment_method_type "cash". Omitted/null/both/empty/
// unknown/wrong-case/wrong-whitespace are 422 VALIDATION_ERROR naming the
// public fields; there is no unlink/default fallback.
func validatePaymentSelection(sel paymentSelectionFields, logCtx string) (paymentMethodID *string, paymentMethodType string, publicMsg string, cause error) {
	if sel.methodIDPresent && sel.methodTypePresent {
		return nil, "", "Provide either payment_method_id or payment_method_type, not both",
			fmt.Errorf("%s both payment_method_id and payment_method_type supplied", logCtx)
	}
	if !sel.methodIDPresent && !sel.methodTypePresent {
		return nil, "", "payment_method_id or payment_method_type is required",
			fmt.Errorf("%s missing payment_method_id and payment_method_type", logCtx)
	}
	if sel.methodIDPresent {
		if sel.methodIDInvalid || sel.PaymentMethodID == nil {
			return nil, "", "Invalid payment_method_id",
				fmt.Errorf("%s payment_method_id must be a string UUID", logCtx)
		}
		trimmed := strings.TrimSpace(*sel.PaymentMethodID)
		if trimmed == "" || !uuidRE.MatchString(trimmed) {
			return nil, "", "Invalid payment_method_id",
				fmt.Errorf("%s invalid payment_method_id value=%q", logCtx, *sel.PaymentMethodID)
		}
		if sel.methodTypePresent {
			return nil, "", "Provide either payment_method_id or payment_method_type, not both",
				fmt.Errorf("%s both payment_method_id and payment_method_type supplied", logCtx)
		}
		return &trimmed, "", "", nil
	}
	if sel.methodTypeInvalid || sel.PaymentMethodType == nil {
		return nil, "", "Invalid payment_method_type",
			fmt.Errorf("%s payment_method_type must be a string", logCtx)
	}
	if *sel.PaymentMethodType != model.PaymentMethodTypeCash {
		return nil, "", "Invalid payment_method_type",
			fmt.Errorf("%s invalid payment_method_type value=%q", logCtx, *sel.PaymentMethodType)
	}
	return nil, model.PaymentMethodTypeCash, "", nil
}

type rideRequest struct {
	coordinateStopsRequest
	PickupAddress  string `json:"pickup_address"`
	DropoffAddress string `json:"dropoff_address"`
	VehicleType    string `json:"vehicle_type"`
	// Explicit selection: exactly one of saved payment_method_id (UUID) or
	// payment_method_type "cash" (migration 051).
	PaymentMethodID   *string `json:"payment_method_id"`
	PaymentMethodType *string `json:"payment_method_type" enums:"cash"`

	paymentMethodIDPresent   bool
	paymentMethodTypePresent bool
	paymentMethodIDInvalid   bool
	paymentMethodTypeInvalid bool
}

// UnmarshalJSON preserves the embedded coordinate/stop fields while
// presence-tracking payment_method_id and payment_method_type so explicit Cash
// and explicit saved-method selection cannot be confused with omission/null.
// Unknown fields are rejected (strict validation matrix, matching PUT).
func (r *rideRequest) UnmarshalJSON(data []byte) error {
	var raw struct {
		coordinateStopsRequest
		PickupAddress     string          `json:"pickup_address"`
		DropoffAddress    string          `json:"dropoff_address"`
		VehicleType       string          `json:"vehicle_type"`
		PaymentMethodID   json.RawMessage `json:"payment_method_id"`
		PaymentMethodType json.RawMessage `json:"payment_method_type"`
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&raw); err != nil {
		return err
	}
	r.coordinateStopsRequest = raw.coordinateStopsRequest
	r.PickupAddress = raw.PickupAddress
	r.DropoffAddress = raw.DropoffAddress
	r.VehicleType = raw.VehicleType
	sel := decodePaymentSelectionFields(raw.PaymentMethodID, raw.PaymentMethodType)
	r.PaymentMethodID = sel.PaymentMethodID
	r.PaymentMethodType = sel.PaymentMethodType
	r.paymentMethodIDPresent = sel.methodIDPresent
	r.paymentMethodTypePresent = sel.methodTypePresent
	r.paymentMethodIDInvalid = sel.methodIDInvalid
	r.paymentMethodTypeInvalid = sel.methodTypeInvalid
	return nil
}

// bindCreateRideJSON decodes a create-ride body with strict unknown-field
// rejection while preserving the existing create validation matrix: unknown
// fields and missing required coordinates are 422 VALIDATION_ERROR, while
// malformed JSON/type errors stay 400 BAD_REQUEST.
func bindCreateRideJSON(c *gin.Context, req *rideRequest) bool {
	dec := json.NewDecoder(c.Request.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(req); err != nil {
		if field := unknownJSONField(err); field != "" {
			fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Invalid "+field,
				fmt.Errorf("[rides] create %w", err))
			return false
		}
		fail(c, http.StatusBadRequest, "BAD_REQUEST", "Malformed request body",
			fmt.Errorf("[rides] create %w", err))
		return false
	}
	if err := dec.Decode(&struct{}{}); err != io.EOF {
		fail(c, http.StatusBadRequest, "BAD_REQUEST", "Malformed request body",
			fmt.Errorf("[rides] create trailing data: %v", err))
		return false
	}
	missing := make([]string, 0, 4)
	if req.PickupLat == nil {
		missing = append(missing, fieldName["pickup_lat"])
	}
	if req.PickupLng == nil {
		missing = append(missing, fieldName["pickup_lng"])
	}
	if req.DropoffLat == nil {
		missing = append(missing, fieldName["dropoff_lat"])
	}
	if req.DropoffLng == nil {
		missing = append(missing, fieldName["dropoff_lng"])
	}
	if len(missing) > 0 {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR",
			"Invalid "+strings.Join(missing, ", "), nil)
		return false
	}
	return true
}

type updateRidePaymentMethodRequest struct {
	// Exactly one of saved payment_method_id (UUID) or payment_method_type
	// "cash" is required; explicit null is invalid (never unlink/Cash).
	PaymentMethodID   *string `json:"payment_method_id"`
	PaymentMethodType *string `json:"payment_method_type" enums:"cash"`
	// ExpectedVersion optionally guards the update against a stale ride
	// version (409 CONFLICT when it no longer matches).
	ExpectedVersion *int64 `json:"expected_version"`

	paymentMethodIDPresent   bool
	paymentMethodTypePresent bool
	paymentMethodIDInvalid   bool
	paymentMethodTypeInvalid bool
}

// UnmarshalJSON decodes the payment-method update body while keeping the
// strict unknown-field rejection of bindStrictJSON and presence-tracking both
// explicit selection keys. Explicit null is invalid (never unlink/Cash).
func (r *updateRidePaymentMethodRequest) UnmarshalJSON(data []byte) error {
	var raw struct {
		PaymentMethodID   json.RawMessage `json:"payment_method_id"`
		PaymentMethodType json.RawMessage `json:"payment_method_type"`
		ExpectedVersion   *int64          `json:"expected_version"`
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&raw); err != nil {
		return err
	}
	r.ExpectedVersion = raw.ExpectedVersion
	sel := decodePaymentSelectionFields(raw.PaymentMethodID, raw.PaymentMethodType)
	r.PaymentMethodID = sel.PaymentMethodID
	r.PaymentMethodType = sel.PaymentMethodType
	r.paymentMethodIDPresent = sel.methodIDPresent
	r.paymentMethodTypePresent = sel.methodTypePresent
	r.paymentMethodIDInvalid = sel.methodIDInvalid
	r.paymentMethodTypeInvalid = sel.methodTypeInvalid
	return nil
}

func (r *rideRequest) paymentSelection() paymentSelectionFields {
	return paymentSelectionFields{
		PaymentMethodID: r.PaymentMethodID, PaymentMethodType: r.PaymentMethodType,
		methodIDPresent: r.paymentMethodIDPresent, methodTypePresent: r.paymentMethodTypePresent,
		methodIDInvalid: r.paymentMethodIDInvalid, methodTypeInvalid: r.paymentMethodTypeInvalid,
	}
}

func (r *updateRidePaymentMethodRequest) paymentSelection() paymentSelectionFields {
	return paymentSelectionFields{
		PaymentMethodID: r.PaymentMethodID, PaymentMethodType: r.PaymentMethodType,
		methodIDPresent: r.paymentMethodIDPresent, methodTypePresent: r.paymentMethodTypePresent,
		methodIDInvalid: r.paymentMethodIDInvalid, methodTypeInvalid: r.paymentMethodTypeInvalid,
	}
}

// stopRequest is one waypoint of a ride request.
//
// Lat/Lng are pointers so an ABSENT coordinate is distinguishable from a
// legitimate 0 (the equator, and the value a Go zero would carry). A non-pointer
// float64 cannot tell those apart.
//
// The `binding` tags are deliberately absent here: go-playground validates the
// top-level struct only and never descends into a slice element, so a required
// tag on this type would be silently inert and a missing coordinate would reach
// the handler as a nil dereference (a 500 with an empty body). CreateRide
// checks these pointers itself and answers 422.
type stopRequest struct {
	// Kind is optional and, when present, must be "stop". A "destination" stop
	// is rejected: the final destination is defined solely by the top-level
	// dropoff_lat/dropoff_lng/dropoff_address, so no client stop may claim it.
	Kind string `json:"kind"`
	// Lat and Lng are REQUIRED on every stop: an absent coordinate is a 422, and
	// 0 is a legitimate value, so presence cannot be inferred from the number.
	Lat     *float64 `json:"lat"`
	Lng     *float64 `json:"lng"`
	Address string   `json:"address"`
}

// changeDestinationRequest is the body of PUT /api/v1/rides/:id/destination.
type changeDestinationRequest struct {
	Lat *float64 `json:"lat" binding:"required"`
	Lng *float64 `json:"lng" binding:"required"`
	// Address is optional; omitting it clears the stored address rather than
	// keeping a stale one, because the coordinates no longer match it.
	Address string `json:"address"`
	// ExpectedVersion optionally guards the destination change against a stale
	// rides.version (409 CONFLICT when it no longer matches).
	ExpectedVersion *int64 `json:"expected_version"`
}

type updateRideStatusRequest struct {
	Status string `json:"status" binding:"required"`
}

type rateRideRequest struct {
	Score   int    `json:"score" binding:"required"`
	Comment string `json:"comment"`
}

// validateCreateCoordinates range-checks the four top-level create coordinates.
// Presence is already guaranteed by `binding:"required"` on the pointers; this
// covers the range, which `required` cannot. It returns the public message and
// a non-nil cause (for fail to log) on the first bad coordinate, or ("", nil)
// when all four are real. The two coordinates of a pair are checked together so
// the message names exactly one field.
func validateCreateCoordinates(req *rideRequest) (string, error) {
	if dim := service.CoordinateOutOfRange(*req.PickupLat, *req.PickupLng); dim != "" {
		return fmt.Sprintf("Pickup %s out of range", dim),
			fmt.Errorf("[rides] create: pickup %s out of range (lat=%v lng=%v)",
				dim, *req.PickupLat, *req.PickupLng)
	}
	if dim := service.CoordinateOutOfRange(*req.DropoffLat, *req.DropoffLng); dim != "" {
		return fmt.Sprintf("Drop-off %s out of range", dim),
			fmt.Errorf("[rides] create: drop-off %s out of range (lat=%v lng=%v)",
				dim, *req.DropoffLat, *req.DropoffLng)
	}
	return "", nil
}

// stopInputs converts bound stopRequests into service.StopInputs, catching the
// absent coordinates that slice-element binding ignores (see stopRequest). It
// returns the public 422 message naming the offending stop, or "" when every
// stop is well-formed. Shared by CreateRide and EstimatesPrice so both
// endpoints reject a malformed stop identically.
func stopInputs(stops []stopRequest) ([]service.StopInput, string) {
	inputs := make([]service.StopInput, 0, len(stops))
	for i, s := range stops {
		if s.Lat == nil || s.Lng == nil {
			missing := "Latitude"
			if s.Lat != nil {
				missing = "Longitude"
			}
			return nil, fmt.Sprintf("Invalid %s in stop %d", missing, i+1)
		}
		inputs = append(inputs, service.StopInput{
			Kind:    s.Kind,
			Lat:     *s.Lat,
			Lng:     *s.Lng,
			Address: s.Address,
		})
	}
	return inputs, ""
}

// CreateRide godoc
//
//	@Summary		Request a new ride
//	@Description	Creates a ride request and dispatches it to nearby drivers. The body must explicitly select exactly one of a saved rider-owned payment_method_id (UUID) or payment_method_type "cash"; omitted/null/both/invalid selection is 422 VALIDATION_ERROR. There is no implicit default lookup or unlink.
//	@Tags			rides
//	@Accept			json
//	@Produce		json
//	@Security		BearerAuth
//	@Param			body	body		rideRequest	true	"Ride request"
//	@Success		201		{object}	RideWithStopsResponse
//	@Failure		422		{object}	ErrorResponse	"Validation error"
//	@Failure		500		{object}	ErrorResponse	"Failed to create ride"
//	@Router			/api/v1/rides [post]
func (h *RideHandler) CreateRide(c *gin.Context) {
	riderID, _ := c.Get("user_id")

	var req rideRequest
	if !bindCreateRideJSON(c, &req) {
		return
	}

	// Presence of the four coordinates is checked by bindCreateRideJSON; the
	// range is checked here. A literal 0 is a coordinate (the equator / prime
	// meridian), not a missing field.
	if msg, cause := validateCreateCoordinates(&req); cause != nil {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", msg, cause)
		return
	}

	vehicleType := req.VehicleType
	if vehicleType == "" {
		vehicleType = "sedan"
	}

	inputs, invalidMsg := stopInputs(req.Stops)
	if invalidMsg != "" {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", invalidMsg, nil)
		return
	}
	stops, err := service.BuildItinerary(inputs, *req.DropoffLat, *req.DropoffLng, req.DropoffAddress, h.maxStops)
	if err != nil {
		// Itinerary validation is the client's doing, so 422. Only a
		// ValidationError may speak for itself in `message`; anything else
		// coming out of a pure function like this is a bug on our side and must
		// not be dressed up as the client's fault.
		var verr *service.ValidationError
		if errors.As(err, &verr) {
			fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", verr.Message, err)
			return
		}
		log.Printf("ride create: unexpected itinerary error: %v", err)
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to build ride itinerary", err)
		return
	}

	paymentMethodID, paymentMethodType, selectMsg, selectCause := validatePaymentSelection(req.paymentSelection(), "[rides] create:")
	if selectCause != nil {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", selectMsg, selectCause)
		return
	}

	idempotencyKey, _ := c.Get("idempotency_key")
	idKey, _ := idempotencyKey.(string)

	ride, err := h.rideService.RequestRide(riderID.(string),
		*req.PickupLat, *req.PickupLng,
		*req.DropoffLat, *req.DropoffLng,
		req.PickupAddress, req.DropoffAddress,
		vehicleType, idKey, stops, paymentMethodID, paymentMethodType)

	if err != nil {
		if errors.Is(err, repository.ErrPaymentMethodNotFound) {
			fail(c, http.StatusNotFound, "NOT_FOUND", "payment method not found", err)
			return
		}
		respondRepo(c, err, "rider not found", "ride already requested", "failed to create ride")
		return
	}

	go func() {
		if err := h.dispatchService.Dispatch(ride); err != nil {
			log.Printf("ride %s: dispatch failed: %v", ride.ID, err)
		}
	}()

	c.JSON(http.StatusCreated, gin.H{"ride": ride, "stops": ride.Stops})
}

// GetCurrentRide godoc
//
//	@Summary		Get the current ride for the authenticated user
//	@Description	Returns the active ride for the current rider or driver, or `null`.
//	@Description	The ordered `stops` itinerary is a sibling of `ride` and is
//	@Description	always present (`[]` when there is no current ride).
//	@Tags			rides
//	@Produce		json
//	@Security		BearerAuth
//	@Success		200	{object}	RideWithStopsResponse
//	@Failure		500	{object}	ErrorResponse	"Failed to load ride stops"
//	@Router			/api/v1/rides/current [get]
func (h *RideHandler) GetCurrentRide(c *gin.Context) {
	userID, _ := c.Get("user_id")
	role, _ := c.Get("role")

	var ride interface{}
	var err error

	if role == "rider" {
		ride, err = h.rideRepo.FindCurrentRideByRider(userID.(string))
	} else {
		ride, err = h.rideRepo.FindCurrentRideByDriver(userID.(string))
	}

	if err != nil {
		// Distinguish "this user has no active ride" from "the load failed".
		// wrapDB maps sql.ErrNoRows to repository.ErrNotFound, and that is the
		// NORMAL case here: a 200 with ride=null is what the app polls for.
		// Anything else (dead database, timeout) is an outage and must NOT be
		// dressed up as "no ride" — the app would silently show the booking
		// screen while an active ride exists.
		if errors.Is(err, repository.ErrNotFound) {
			// `stops` still rides along as an empty array so the key is present
			// on both branches and a client never has to branch on it.
			c.JSON(http.StatusOK, gin.H{"ride": nil, "stops": []model.RideStop{}})
			return
		}
		respondRepo(c, err, "", "", "failed to load current ride")
		return
	}

	// A current ride exists, so load its itinerary. `stops` is always an
	// array, never null, so a client never has to branch on it.
	stops := []model.RideStop{}
	if r, ok := ride.(*model.Ride); ok && r != nil {
		if driverDisplayRole(role) {
			ride = driverSafeRide(r)
		}
		loaded, err := h.rideRepo.FindStopsByRideID(r.ID)
		if err != nil {
			respondRepo(c, err, "", "", "failed to load ride stops")
			return
		}
		stops = loaded
	}

	c.JSON(http.StatusOK, gin.H{"ride": ride, "stops": stops})
}

// driverDisplayRole reports whether a caller should receive the driver-safe
// ride projection. Drivers see valid payment status/method type values allowed
// by authz.DriverPaymentStatus / authz.DriverPaymentMethodType: pending/paid/
// failed status and cash/card/wallet method type read-only (including pending
// Cash for the confirmation UI and read-only pending card/wallet), plus the
// public payment_failure_reason code for a visible failure. Invalid/legacy
// enum values are omitted from the wire, and the saved payment_method_id,
// brand, last4, provider data and failure detail are never exposed.
func driverDisplayRole(role any) bool {
	s, _ := role.(string)
	return s == string(authz.RoleDriver)
}

// driverSafeRide applies the driver-safe payment projection through the authz
// DriverPaymentStatus/DriverPaymentMethodType oracles. It returns nil for a
// nil ride.
func driverSafeRide(ride *model.Ride) *model.Ride {
	if ride == nil {
		return nil
	}
	cp := *ride
	redactDriverPaymentProjection(&cp)
	return &cp
}

func driverSafeRides(rides []model.Ride) []model.Ride {
	out := make([]model.Ride, len(rides))
	for i := range rides {
		out[i] = rides[i]
		redactDriverPaymentProjection(&out[i])
	}
	return out
}

// redactDriverPaymentProjection enforces the single driver-safe payment rule
// over a copied ride row. Saved payment method ids are always stripped; valid
// payment status and payment method type are preserved read-only through
// authz.DriverPaymentStatus / authz.DriverPaymentMethodType, while invalid or
// legacy enum values are cleared so the omitempty JSON tags omit them instead
// of emitting a schema-invalid empty string. Companion timestamps and the
// public failure code only survive for their matching paid/failed status.
// Provider/detail data is never part of this ride projection.
func redactDriverPaymentProjection(ride *model.Ride) {
	ride.PaymentMethodID = nil

	status, hasStatus := authz.DriverPaymentStatus(*ride)
	if hasStatus {
		ride.PaymentStatus = status
	} else {
		ride.PaymentStatus = ""
	}
	methodType, hasMethodType := authz.DriverPaymentMethodType(*ride)
	if hasMethodType {
		ride.PaymentMethodType = methodType
	} else {
		ride.PaymentMethodType = ""
	}

	if !hasStatus || status != model.PaymentStatusPaid {
		ride.PaymentPaidAt = nil
	}
	if !hasStatus || status != model.PaymentStatusFailed {
		ride.PaymentFailedAt = nil
		ride.PaymentFailureReason = ""
	}
}

// GetRideByID godoc
//
//	@Summary	Get a ride by ID
//	@Tags		rides
//	@Produce	json
//	@Security	BearerAuth
//	@Param		id	path		string	true	"Ride ID"
//	@Success	200	{object}	RideWithStopsResponse
//	@Failure	404	{object}	ErrorResponse	"Ride not found"
//	@Router		/api/v1/rides/{id} [get]
func (h *RideHandler) GetRideByID(c *gin.Context) {
	id := c.Param("id")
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

	// The itinerary is part of the answer, not a nice-to-have: a ride rendered
	// with "stops": [] and no error is a confident, road-less itinerary, which
	// is worse than an honest 5xx. This is a read, so failing it cannot corrupt
	// anything, and GET is safe to retry.
	stops, err := h.rideRepo.FindStopsByRideID(id)
	if err != nil {
		respondRepo(c, err, "", "", "failed to load ride stops")
		return
	}

	responseRide := ride
	if actor.HasRole(authz.RoleDriver) && !actor.HasRole(authz.RoleRider) {
		responseRide = driverSafeRide(ride)
	}
	c.JSON(http.StatusOK, gin.H{"ride": responseRide, "stops": stops})
}

// UpdateDestination godoc
//
//	@Summary		Change a ride's destination
//	@Description	Changes the final destination of a ride that is still open
//	@Description	(pending, accepted, driver_arrived or in_progress).
//	@Description	Only the ride's own rider may do this, and only the ride's own
//	@Description	rider. The booking-time fare is unchanged and no status transition
//	@Description	occurs: this is a data mutation. Re-request the route for the new leg via
//	@Description	`POST /api/v1/navigation/route` (raw waypoint body) or the legacy
//	@Description	two-point `GET /api/v1/navigation/route`.
//	@Tags			rides
//	@Accept			json
//	@Produce		json
//	@Security		BearerAuth
//	@Param			id					path		string						true	"Ride ID"
//	@Param			body				body		changeDestinationRequest	true	"New destination (optional expected_version body field)"
//	@Param			X-Expected-Version	header		string						false	"Optimistic-concurrency version; alternative to expected_version in the body"
//	@Param			If-Match			header		string						false	"Optimistic-concurrency version (weak/version= forms accepted); alternative to expected_version"
//	@Param			expected_version	query		string						false	"Optimistic-concurrency version; alternative to expected_version in the body/header"
//	@Success		200					{object}	RideWithStopsResponse
//	@Header			200					{string}	X-Entity-Version	"Current optimistic-concurrency version of the ride after the update"
//	@Failure		400					{object}	ErrorResponse		"Malformed request body"
//	@Failure		404					{object}	ErrorResponse		"Ride not found"
//	@Failure		409					{object}	ErrorResponse		"Ride destination can no longer be changed or the expected version is stale"
//	@Failure		422					{object}	ErrorResponse		"Validation error"
//	@Failure		500					{object}	ErrorResponse		"Failed to update ride destination"
//	@Router			/api/v1/rides/{id}/destination [put]
func (h *RideHandler) UpdateDestination(c *gin.Context) {
	id := c.Param("id")
	if !uuidRE.MatchString(id) {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "invalid ride id",
			fmt.Errorf("[rides] update destination: invalid ride_id value=%q", id))
		return
	}
	var req changeDestinationRequest
	if !bindJSON(c, &req, "") {
		return
	}
	expectedVersion, ok := parseExpectedVersion(c, req.ExpectedVersion)
	if !ok {
		return
	}
	if service.CoordinateOutOfRange(*req.Lat, *req.Lng) != "" {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "lat/lng out of range", nil)
		return
	}

	current, err := h.rideRepo.FindByID(id)
	if err != nil {
		respondRepo(c, err, "ride not found", "", "failed to update ride destination")
		return
	}
	actor := actorFromContext(c)
	if failAuthz(c, authz.CanModifyRide(actor, *current, authz.RideActionUpdateDestination), authzErrorMessages{
		hidden:          "ride not found",
		forbidden:       "forbidden",
		invalidState:    "ride destination can no longer be changed",
		unauthenticated: "authentication required",
	}, nil) {
		return
	}

	dest := model.RideStop{
		Kind:    model.DestinationKind,
		Lat:     *req.Lat,
		Lng:     *req.Lng,
		Address: req.Address,
	}

	ride, err := h.rideService.ChangeDestinationWithVersion(id, actor.UserID, dest, expectedVersion)
	if err != nil {
		// Exactly two 4xx outcomes exist here, and both are the caller's own
		// doing: no such ride (or not theirs — see the sentinel's doc), and a
		// ride whose itinerary is closed. Everything else, including a dead
		// database, must reach the rider as a 5xx: the apps react to any error
		// status by falling back, and a 4xx would read as "your request was
		// wrong" when in fact nothing was persisted.
		switch {
		case errors.Is(err, service.ErrNotRideRider), errors.Is(err, repository.ErrNotFound):
			fail(c, http.StatusNotFound, "NOT_FOUND", "ride not found", err)
		case errors.Is(err, service.ErrDestinationLocked), errors.Is(err, repository.ErrConflict):
			fail(c, http.StatusConflict, "CONFLICT",
				"ride destination can no longer be changed", err)
		default:
			fail(c, http.StatusInternalServerError, "INTERNAL",
				"failed to update ride destination", err)
		}
		return
	}

	stops, err := h.rideRepo.FindStopsByRideID(ride.ID)
	if err != nil {
		// The write is committed, so this 5xx is honest but must stay SAFE to
		// retry: PUT of an absolute destination is idempotent, so a retry
		// re-applies the same destination and cannot double-apply or duplicate
		// a stop. Returning the ride with "stops": [] instead would tell the
		// rider their itinerary is empty when it is not.
		log.Printf("ride %s: destination changed but stops could not be reloaded: %v", ride.ID, err)
		fail(c, http.StatusInternalServerError, "INTERNAL",
			"ride destination was changed but its stops could not be loaded", err)
		return
	}

	setEntityVersionHeader(c, ride.Version)
	c.JSON(http.StatusOK, gin.H{"ride": ride, "stops": stops})
}

// UpdatePaymentMethod godoc
//
//	@Summary		Change a ride's payment method
//	@Description	Explicitly selects exactly one of a saved rider-owned payment_method_id (UUID) or payment_method_type "cash" on a ride that is still open (pending, accepted, driver_arrived or in_progress). Omitted/null/both/empty/invalid selection is 422 VALIDATION_ERROR; payment_method_id:null is invalid (never Cash/unlink) and there is no default fallback. The payment lifecycle resets to pending and any prior failure is cleared. There is no payment-method switch after completion: completed/paid/cancelled rides answer 409 CONFLICT.
//	@Tags			rides
//	@Accept			json
//	@Produce		json
//	@Security		BearerAuth
//	@Param			id					path		string							true	"Ride ID"
//	@Param			body				body		updateRidePaymentMethodRequest	true	"Exactly one of payment_method_id (saved UUID) or payment_method_type (cash), plus optional expected_version"
//	@Param			X-Expected-Version	header		string							false	"Optimistic-concurrency version; alternative to expected_version in the body"
//	@Param			If-Match			header		string							false	"Optimistic-concurrency version (weak/version= forms accepted); alternative to expected_version"
//	@Param			expected_version	query		string							false	"Optimistic-concurrency version; alternative to expected_version in the body/header"
//	@Success		200					{object}	RideResponse
//	@Header			200					{string}	X-Entity-Version	"Current optimistic-concurrency version of the ride after the update"
//	@Failure		400					{object}	ErrorResponse		"Malformed request body"
//	@Failure		401					{object}	ErrorResponse		"Authentication required"
//	@Failure		403					{object}	ErrorResponse		"Rider access required"
//	@Failure		404					{object}	ErrorResponse		"Ride or payment method not found"
//	@Failure		409					{object}	ErrorResponse		"Payment method can no longer be changed or the expected version is stale"
//	@Failure		422					{object}	ErrorResponse		"Validation error"
//	@Failure		500					{object}	ErrorResponse		"Failed to update payment method"
//	@Router			/api/v1/rides/{id}/payment [put]
func (h *RideHandler) UpdatePaymentMethod(c *gin.Context) {
	id := c.Param("id")
	if !uuidRE.MatchString(id) {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "invalid ride id",
			fmt.Errorf("[rides] update payment method: invalid ride_id value=%q", id))
		return
	}

	var req updateRidePaymentMethodRequest
	if !bindStrictJSON(c, &req, maxPaymentMethodBodyBytes, "[rides]") {
		return
	}
	expectedVersion, ok := parseExpectedVersion(c, req.ExpectedVersion)
	if !ok {
		return
	}
	paymentMethodID, paymentMethodType, selectMsg, selectCause := validatePaymentSelection(req.paymentSelection(), "[rides] update payment method:")
	if selectCause != nil {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", selectMsg, selectCause)
		return
	}

	current, err := h.rideRepo.FindByID(id)
	if err != nil {
		respondRepo(c, err, "ride not found", "", "failed to update payment method")
		return
	}
	actor := actorFromContext(c)
	if failAuthz(c, authz.CanModifyRide(actor, *current, authz.RideActionUpdatePaymentMethod), authzErrorMessages{
		hidden:          "ride not found",
		forbidden:       "forbidden",
		invalidState:    "payment method can no longer be changed",
		unauthenticated: "authentication required",
	}, nil) {
		return
	}
	// Audit distinguishes Cash selection from linking a saved method (there is
	// no unlink action anymore).
	auditAction := "payment_method.link"
	auditMetadata := map[string]any{"ride_id": id}
	if paymentMethodType == model.PaymentMethodTypeCash {
		auditAction = "payment_method.cash"
		auditMetadata["payment_method_type"] = model.PaymentMethodTypeCash
	} else if paymentMethodID != nil {
		auditMetadata["payment_method_id"] = *paymentMethodID
	}
	ride, err := h.rideService.UpdatePaymentMethodWithVersion(id, actor.UserID, paymentMethodID, paymentMethodType, expectedVersion)
	if err != nil {
		auditFailure(c, h.auditor, auditAction, "ride", id, err, auditMetadata)
		switch {
		case errors.Is(err, repository.ErrPaymentMethodNotFound):
			fail(c, http.StatusNotFound, "NOT_FOUND", "payment method not found", err)
		case errors.Is(err, service.ErrNotRideRider), errors.Is(err, repository.ErrNotFound):
			fail(c, http.StatusNotFound, "NOT_FOUND", "ride not found", err)
		case errors.Is(err, service.ErrPaymentMethodLocked),
			errors.Is(err, repository.ErrPaymentAttemptInProgress),
			errors.Is(err, repository.ErrConflict):
			fail(c, http.StatusConflict, "CONFLICT", "payment method can no longer be changed", err)
		default:
			fail(c, http.StatusInternalServerError, "INTERNAL", "failed to update payment method", err)
		}
		return
	}
	auditSuccess(c, h.auditor, auditAction, "ride", id, auditMetadata)
	setEntityVersionHeader(c, ride.Version)
	c.JSON(http.StatusOK, RideResponse{Ride: ride})
}

// CreatePaymentAttempt godoc
//
//	@Summary		Retry a failed ride payment
//	@Description	Creates and claims a new payment attempt to recover/retry payment for a
//	@Description	completed non-paid card or wallet ride using its existing saved method
//	@Description	(there is no payment-method switch after completion). No request body is
//	@Description	required; Idempotency-Key is honored when supplied. A provider-adapter
//	@Description	decline is recorded as payment_status=failed plus the public
//	@Description	failure code and returned on the ride; no fake success is ever written.
//	@Tags			rides
//	@Produce		json
//	@Security		BearerAuth
//	@Param			id	path		string	true	"Ride ID"
//	@Success		200	{object}	PaymentAttemptResponse
//	@Failure		401	{object}	ErrorResponse	"Authentication required"
//	@Failure		403	{object}	ErrorResponse	"Rider access required"
//	@Failure		404	{object}	ErrorResponse	"Ride not found"
//	@Failure		409	{object}	ErrorResponse	"Payment cannot be retried"
//	@Failure		422	{object}	ErrorResponse	"Invalid ride id"
//	@Failure		500	{object}	ErrorResponse	"Failed to retry payment"
//	@Failure		503	{object}	ErrorResponse	"Payment processing is unavailable"
//	@Router			/api/v1/rides/{id}/payment/attempts [post]
func (h *RideHandler) CreatePaymentAttempt(c *gin.Context) {
	id := c.Param("id")
	if !uuidRE.MatchString(id) {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "invalid ride id",
			fmt.Errorf("[rides] retry payment: invalid ride_id value=%q", id))
		return
	}
	current, err := h.rideRepo.FindByID(id)
	if err != nil {
		respondRepo(c, err, "ride not found", "", "failed to retry payment")
		return
	}
	actor := actorFromContext(c)
	decision := authz.CanModifyRide(actor, *current, authz.RideActionRetryPayment)
	if !decision.Allowed {
		// Cash rides are card-attempt-free regardless of status; still keep the
		// authorization outcome hidden/forbidden for non-owners first.
		if decision.Reason == authz.ReasonInvalidState && current.PaymentMethodType == model.PaymentMethodTypeCash {
			auditFailure(c, h.auditor, "payment_attempt.create", "ride", id, service.ErrCashPaymentAttemptNotAllowed, nil)
			fail(c, http.StatusConflict, "CONFLICT", service.MsgCashPaymentAttemptNotAllowed, service.ErrCashPaymentAttemptNotAllowed)
			return
		}
		if failAuthz(c, decision, authzErrorMessages{
			hidden:          "ride not found",
			forbidden:       "forbidden",
			invalidState:    "payment cannot be retried",
			unauthenticated: "authentication required",
		}, nil) {
			return
		}
	}
	ride, err := h.rideService.RetryPayment(id, actor.UserID)
	if err != nil {
		auditFailure(c, h.auditor, "payment_attempt.create", "ride", id, err, nil)
		switch {
		case errors.Is(err, service.ErrNotRideRider), errors.Is(err, repository.ErrNotFound):
			fail(c, http.StatusNotFound, "NOT_FOUND", "ride not found", err)
		case errors.Is(err, service.ErrCashPaymentAttemptNotAllowed):
			fail(c, http.StatusConflict, "CONFLICT", service.MsgCashPaymentAttemptNotAllowed, err)
		case errors.Is(err, service.ErrPaymentRetryNotAllowed),
			errors.Is(err, repository.ErrPaymentAttemptInProgress),
			errors.Is(err, repository.ErrPaymentAttemptConflict),
			errors.Is(err, repository.ErrConflict):
			fail(c, http.StatusConflict, "CONFLICT", "payment cannot be retried", err)
		case errors.Is(err, service.ErrPaymentProviderUnavailable):
			fail(c, http.StatusServiceUnavailable, "PAYMENT_UNAVAILABLE", "payment processing is unavailable", err)
		default:
			fail(c, http.StatusInternalServerError, "INTERNAL", "failed to retry payment", err)
		}
		return
	}
	auditSuccess(c, h.auditor, "payment_attempt.create", "ride", id, map[string]any{
		"payment_status": ride.PaymentStatus,
	})
	c.JSON(http.StatusOK, PaymentAttemptResponse{Ride: ride})
}

// GetRideHistory godoc
//
//	@Summary		List ride history
//	@Description	Returns a cursor-paginated list of past rides for the current rider or driver, newest first (created_at DESC, id DESC).
//	@Description	Accepts only limit (default 20, max 50, clamped) and an opaque cursor; page/per_page are rejected with 422.
//	@Description	`stops` is a sibling map of ride id to that ride's ordered
//	@Description	itinerary, loaded in one query; `rides` is unchanged.
//	@Tags			rides
//	@Produce		json
//	@Security		BearerAuth
//	@Param			limit	query		int		false	"Page size (default 20, max 50)"	default(20)
//	@Param			cursor	query		string	false	"Opaque cursor returned as next_cursor by the previous page"
//	@Success		200		{object}	RideListResponse
//	@Failure		422		{object}	ErrorResponse	"Invalid limit/cursor or legacy page/per_page parameter"
//	@Failure		500		{object}	ErrorResponse	"Query failed"
//	@Router			/api/v1/rides/history [get]
//	@Router			/api/v1/driver/rides/history [get]
func (h *RideHandler) GetRideHistory(c *gin.Context) {
	userID, _ := c.Get("user_id")
	role, _ := c.Get("role")

	if rejectLegacyPagination(c) {
		return
	}
	q, ok := parseUUIDCursorQuery(c, cursor.DefaultLimit, cursor.MaxLimit)
	if !ok {
		return
	}

	var (
		rides   []model.Ride
		hasMore bool
		err     error
	)
	if role == "rider" {
		rides, hasMore, err = h.rideRepo.FindRidesByRider(userID.(string), q.Limit, q.Cursor)
	} else {
		rides, hasMore, err = h.rideRepo.FindRidesByDriver(userID.(string), q.Limit, q.Cursor)
	}
	if err != nil {
		if errors.Is(err, cursor.ErrInvalidCursor) {
			fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Invalid cursor", err)
			return
		}
		respondRepo(c, err, "rides not found", "", "failed to load ride history")
		return
	}
	if rides == nil {
		rides = []model.Ride{}
	}
	if driverDisplayRole(role) {
		rides = driverSafeRides(rides)
	}

	// The itinerary of every ride on the page, in ONE query. `rides` stays a
	// flat array and each ride's stops arrive as a sibling `stops` map keyed by
	// ride id; an empty page maps to {}.
	stopsByRide := map[string][]model.RideStop{}
	if len(rides) > 0 {
		ids := make([]string, 0, len(rides))
		for i := range rides {
			ids = append(ids, rides[i].ID)
		}
		loaded, err := h.rideRepo.FindStopsByRideIDs(ids)
		if err != nil {
			respondRepo(c, err, "", "", "failed to load ride stops")
			return
		}
		stopsByRide = loaded
	}

	resp := RideListResponse{Rides: rides, HasMore: hasMore && len(rides) > 0, Stops: stopsByRide}
	if resp.HasMore {
		last := rides[len(rides)-1]
		resp.NextCursor = cursor.Encode(last.CreatedAt, last.ID)
	}
	c.JSON(http.StatusOK, resp)
}

// uuidRE matches the canonical hyphenated UUID form. The optional ratings
// ride_id reaches a UUID column, so a malformed value must be answered as a
// 422 at the edge rather than becoming a Postgres cast error on the read path
// (which would surface as a misclassified 5xx for a client mistake).
var uuidRE = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)

// GetRatings godoc
//
//	@Summary		List submitted ratings
//	@Description	Returns a cursor-paginated list of ratings the current rider or driver submitted, newest first (created_at DESC, id DESC).
//	@Description	Accepts only limit (default 20, max 50, clamped) and an opaque cursor; page/per_page are rejected with 422.
//	@Description	Pass ride_id to scope the answer to one ride's existence check (0 or 1 row).
//	@Tags			rides
//	@Produce		json
//	@Security		BearerAuth
//	@Param			limit	query		int		false	"Page size (default 20, max 50)"	default(20)
//	@Param			cursor	query		string	false	"Opaque cursor returned as next_cursor by the previous page"
//	@Param			ride_id	query		string	false	"Only the rating for this ride"	format(uuid)
//	@Success		200		{object}	RatingListResponse
//	@Failure		422		{object}	ErrorResponse	"Invalid limit/cursor/ride_id or legacy page/per_page parameter"
//	@Failure		500		{object}	ErrorResponse	"Query failed"
//	@Router			/api/v1/rider/ratings [get]
//	@Router			/api/v1/driver/ratings [get]
func (h *RideHandler) GetRatings(c *gin.Context) {
	userID, _ := c.Get("user_id")
	role, _ := c.Get("role")

	if rejectLegacyPagination(c) {
		return
	}
	q, ok := parseUUIDCursorQuery(c, cursor.DefaultLimit, cursor.MaxLimit)
	if !ok {
		return
	}

	rideID := c.Query("ride_id")
	if rideID != "" && !uuidRE.MatchString(rideID) {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "invalid ride_id",
			fmt.Errorf("[ratings] invalid ride_id value=%q", rideID))
		return
	}

	raterRole := "rider"
	if role == "driver" {
		raterRole = "driver"
	}

	ratings, hasMore, err := h.rideRepo.FindRatingsByRater(userID.(string), raterRole, rideID, q.Limit, q.Cursor)
	if err != nil {
		if errors.Is(err, cursor.ErrInvalidCursor) {
			fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Invalid cursor", err)
			return
		}
		respondRepo(c, err, "ratings not found", "", "failed to load ratings")
		return
	}

	items := make([]RatingItem, 0, len(ratings))
	for _, r := range ratings {
		items = append(items, RatingItem{
			ID:        r.ID,
			RideID:    r.RideID,
			RaterRole: r.RaterRole,
			Score:     r.Score,
			Comment:   r.Comment,
			CreatedAt: r.CreatedAt,
		})
	}

	resp := RatingListResponse{Ratings: items, HasMore: hasMore && len(ratings) > 0}
	if resp.HasMore {
		last := ratings[len(ratings)-1]
		resp.NextCursor = cursor.Encode(last.CreatedAt, last.ID)
	}
	c.JSON(http.StatusOK, resp)
}

// CancelRide godoc
//
//	@Summary		Cancel a ride
//	@Description	Cancels the caller's ride (rider owner or assigned driver). The request body must include an explicit reason_code, validated against the persisted cancellation-reason catalog (missing/unknown/actor-mismatched/inactive reason -> 422 VALIDATION_ERROR) and an optional note is recorded (max 500 characters). The response ride carries the cancellation reason/fee snapshot fields (cancelled_by, cancellation_reason_code, cancellation_reason_label, cancellation_note, cancellation_fee_cents, cancellation_currency, cancellation_fee_policy_id, cancellation_fee_waiver_reason, cancellation_assessed_at). Repeat cancels of an already-cancelled ride also require reason_code and return 200 with the current ride.
//	@Tags			rides
//	@Accept			json
//	@Produce		json
//	@Security		BearerAuth
//	@Param			id		path		string				true	"Ride ID"
//	@Param			body	body		cancelRideRequest	true	"Cancellation reason_code and optional note"
//	@Success		200		{object}	RideResponse
//	@Failure		400		{object}	ErrorResponse	"Malformed request body"
//	@Failure		404		{object}	ErrorResponse	"Ride not found"
//	@Failure		409		{object}	ErrorResponse	"Ride can no longer be cancelled"
//	@Failure		422		{object}	ErrorResponse	"Validation error (invalid ride id, missing/invalid cancellation reason, note too long or malformed body)"
//	@Failure		500		{object}	ErrorResponse	"Failed to cancel ride"
//	@Router			/api/v1/rides/{id}/cancel [post]
//	@Router			/api/v1/driver/rides/{id}/cancel [post]
func (h *RideHandler) CancelRide(c *gin.Context) {
	id := c.Param("id")
	if !uuidRE.MatchString(id) {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "invalid ride id",
			fmt.Errorf("[rides] cancel ride: invalid ride_id value=%q", id))
		return
	}

	roleValue, _ := c.Get("role")
	role, _ := roleValue.(string)
	actor := actorFromContext(c)

	cancelReq, ok := bindCancelRequest(c)
	if !ok {
		return
	}

	current, err := h.rideRepo.FindByID(id)
	if err != nil {
		respondRepo(c, err, "ride not found", "", "failed to cancel ride")
		return
	}
	if failAuthz(c, authz.CanModifyRide(actor, *current, authz.RideActionCancel), authzErrorMessages{
		hidden:          "ride not found",
		forbidden:       "forbidden",
		invalidState:    "ride can no longer be cancelled",
		unauthenticated: "authentication required",
	}, nil) {
		return
	}

	ride, err := h.rideService.CancelRideWithReason(id, role, actor.UserID, service.CancellationInput{
		ReasonCode: cancelReq.ReasonCode,
		Note:       cancelReq.Note,
	})
	if err != nil {
		var verr *service.ValidationError
		switch {
		case errors.As(err, &verr):
			fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", verr.Message, err)
		case errors.Is(err, service.ErrNotRideRider),
			errors.Is(err, service.ErrNotRideDriver),
			errors.Is(err, repository.ErrNotFound):
			fail(c, http.StatusNotFound, "NOT_FOUND", "ride not found", err)
		case errors.Is(err, service.ErrCannotCancel),
			errors.Is(err, repository.ErrConflict):
			fail(c, http.StatusConflict, "CONFLICT", "ride can no longer be cancelled", err)
		default:
			fail(c, http.StatusInternalServerError, "INTERNAL", "failed to cancel ride", err)
		}
		return
	}

	if actor.HasRole(authz.RoleDriver) && !actor.HasRole(authz.RoleRider) {
		ride = driverSafeRide(ride)
	}
	c.JSON(http.StatusOK, gin.H{"ride": ride})
}

// PassStop godoc
//
//	@Summary		Pass the next pending intermediate stop
//	@Description	Marks the next pending intermediate stop in sequence order as passed (passed_at set) for an in_progress ride. Assigned driver only; repeat on an already-passed stop is idempotent 200. Does not bump ride.version. Requires Idempotency-Key.
//	@Tags			rides
//	@Produce		json
//	@Security		BearerAuth
//	@Param			id				path		string	true	"Ride ID"
//	@Param			sequence		path		int		true	"Stop sequence (1-based)"
//	@Param			Idempotency-Key	header		string	true	"Idempotency key"
//	@Success		200				{object}	RideStopProgressResponse
//	@Failure		400				{object}	ErrorResponse	"Malformed request"
//	@Failure		404				{object}	ErrorResponse	"Ride not found"
//	@Failure		409				{object}	ErrorResponse	"Ride is not in progress or stop is not the next pending stop"
//	@Failure		422				{object}	ErrorResponse	"Validation error"
//	@Failure		500				{object}	ErrorResponse	"Failed to pass ride stop"
//	@Router			/api/v1/driver/rides/{id}/stops/{sequence}/pass [post]
func (h *RideHandler) PassStop(c *gin.Context) {
	id := c.Param("id")
	if !uuidRE.MatchString(id) {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "invalid ride id",
			fmt.Errorf("[rides] pass stop: invalid ride_id value=%q", id))
		return
	}
	sequence, err := strconv.Atoi(c.Param("sequence"))
	if err != nil || sequence < 1 {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "invalid stop sequence",
			fmt.Errorf("[rides] pass stop: invalid sequence value=%q", c.Param("sequence")))
		return
	}

	roleValue, _ := c.Get("role")
	role, _ := roleValue.(string)
	actor := actorFromContext(c)
	current, err := h.rideRepo.FindByID(id)
	if err != nil {
		auditFailure(c, h.auditor, "ride.stop.pass", "ride", id, err, map[string]any{"sequence": sequence})
		respondRepo(c, err, "ride not found", "", "failed to pass ride stop")
		return
	}
	decision := authz.CanModifyRide(actor, *current, authz.RideActionPassStop)
	if !decision.Allowed {
		auditDenied(c, h.auditor, "ride.stop.pass", "ride", id, map[string]any{"sequence": sequence})
		if decision.Reason == authz.ReasonInvalidState {
			fail(c, http.StatusConflict, "CONFLICT", "ride is not in progress",
				fmt.Errorf("ride %s status %s does not allow passing stops", id, current.Status))
			return
		}
		failAuthz(c, decision, authzErrorMessages{
			hidden:          "ride not found",
			forbidden:       "forbidden",
			unauthenticated: "authentication required",
		}, nil)
		return
	}

	if h.rideService == nil {
		configErr := errors.New("ride service is not configured")
		auditFailure(c, h.auditor, "ride.stop.pass", "ride", id, configErr, map[string]any{"sequence": sequence})
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to pass ride stop", configErr)
		return
	}

	stop, changed, err := h.rideService.PassStop(id, sequence, role, actor.UserID)
	if err != nil {
		auditFailure(c, h.auditor, "ride.stop.pass", "ride", id, err, map[string]any{"sequence": sequence})
		switch {
		case errors.Is(err, service.ErrNotRideDriver), errors.Is(err, repository.ErrNotFound):
			fail(c, http.StatusNotFound, "NOT_FOUND", "ride not found", err)
		case errors.Is(err, service.ErrStopProgressConflict), errors.Is(err, repository.ErrConflict):
			fail(c, http.StatusConflict, "CONFLICT", "stop cannot be passed", err)
		default:
			fail(c, http.StatusInternalServerError, "INTERNAL", "failed to pass ride stop", err)
		}
		return
	}
	auditSuccess(c, h.auditor, "ride.stop.pass", "ride", id, map[string]any{
		"sequence": sequence, "stop_id": stop.ID, "changed": changed,
	})
	c.JSON(http.StatusOK, RideStopProgressResponse{RideID: id, Stop: *stop})
}

type confirmCashReceivedRequest struct {
	ExpectedVersion *int64 `json:"expected_version"`
}

// decodeOptionalConfirmCashBody accepts an absent/empty body or an optional
// strict JSON object carrying expected_version; any other field is 422.
func decodeOptionalConfirmCashBody(c *gin.Context) (confirmCashReceivedRequest, bool) {
	var req confirmCashReceivedRequest
	if c.Request == nil || c.Request.Body == nil {
		return req, true
	}
	body, err := io.ReadAll(io.LimitReader(c.Request.Body, maxPaymentMethodBodyBytes+1))
	if err != nil {
		fail(c, http.StatusBadRequest, "BAD_REQUEST", "Malformed request body",
			fmt.Errorf("[rides] confirm cash received read body: %w", err))
		return req, false
	}
	if int64(len(body)) > maxPaymentMethodBodyBytes {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Request body too large",
			fmt.Errorf("[rides] confirm cash received body exceeds %d bytes", maxPaymentMethodBodyBytes))
		return req, false
	}
	if len(bytes.TrimSpace(body)) == 0 {
		return req, true
	}
	dec := json.NewDecoder(bytes.NewReader(body))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil {
		var typeErr *json.UnmarshalTypeError
		if errors.As(err, &typeErr) {
			fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Invalid expected_version",
				fmt.Errorf("[rides] confirm cash received: %w", err))
			return req, false
		}
		if field := unknownJSONField(err); field != "" {
			fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Invalid "+field,
				fmt.Errorf("[rides] confirm cash received: %w", err))
			return req, false
		}
		fail(c, http.StatusBadRequest, "BAD_REQUEST", "Malformed request body",
			fmt.Errorf("[rides] confirm cash received: %w", err))
		return req, false
	}
	if err := dec.Decode(&struct{}{}); err != io.EOF {
		fail(c, http.StatusBadRequest, "BAD_REQUEST", "Malformed request body",
			fmt.Errorf("[rides] confirm cash received trailing data: %v", err))
		return req, false
	}
	return req, true
}

// ConfirmCashReceived godoc
//
//	@Summary		Confirm receipt of a Cash ride payment
//	@Description	Assigned driver records that the rider paid the Cash fare directly. Only a completed Cash ride with a pending payment can transition to paid; repeating on an already-paid Cash ride returns the current driver-safe ride/version idempotently without a version bump or duplicate ledger/earning/outbox/audit side effects. Non-cash or non-completed rides answer 409 CONFLICT (non-cash rejected first). The response carries the bumped ride.version and X-Entity-Version header; no WebSocket payment frame is broadcast. Requires Idempotency-Key.
//	@Tags			rides
//	@Accept			json
//	@Produce		json
//	@Security		BearerAuth
//	@Param			id					path		string						true	"Ride ID"
//	@Param			Idempotency-Key		header		string						true	"Idempotency key"
//	@Param			body				body		confirmCashReceivedRequest	false	"Optional expected_version (body field; header/query alternatives also accepted)"
//	@Param			X-Expected-Version	header		string						false	"Optimistic-concurrency version; alternative to expected_version"
//	@Param			If-Match			header		string						false	"Optimistic-concurrency version (weak/version= forms accepted); alternative to expected_version"
//	@Param			expected_version	query		string						false	"Optimistic-concurrency version; alternative to expected_version in the body/header"
//	@Success		200					{object}	RideWithStopsResponse
//	@Header			200					{string}	X-Entity-Version	"Current optimistic-concurrency version of the ride"
//	@Failure		400					{object}	ErrorResponse		"Malformed request body"
//	@Failure		401					{object}	ErrorResponse		"Authentication required"
//	@Failure		403					{object}	ErrorResponse		"Driver access required"
//	@Failure		404					{object}	ErrorResponse		"Ride not found"
//	@Failure		409					{object}	ErrorResponse		"Ride is not a completed Cash ride, payment is not pending, or the expected version is stale"
//	@Failure		422					{object}	ErrorResponse		"Validation error or missing/invalid Idempotency-Key"
//	@Failure		500					{object}	ErrorResponse		"Failed to confirm cash payment received"
//	@Router			/api/v1/driver/rides/{id}/payment/received [post]
func (h *RideHandler) ConfirmCashReceived(c *gin.Context) {
	id := c.Param("id")
	if !uuidRE.MatchString(id) {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "invalid ride id",
			fmt.Errorf("[rides] confirm cash received: invalid ride_id value=%q", id))
		return
	}
	req, ok := decodeOptionalConfirmCashBody(c)
	if !ok {
		return
	}
	expectedVersion, ok := parseExpectedVersion(c, req.ExpectedVersion)
	if !ok {
		return
	}
	current, err := h.rideRepo.FindByID(id)
	if err != nil {
		respondRepo(c, err, "ride not found", "", "failed to confirm cash payment received")
		return
	}
	actor := actorFromContext(c)
	if failAuthz(c, authz.CanModifyRide(actor, *current, authz.RideActionConfirmCashReceived), authzErrorMessages{
		hidden:          "ride not found",
		forbidden:       "forbidden",
		unauthenticated: "authentication required",
	}, nil) {
		return
	}
	if h.rideService == nil {
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to confirm cash payment received",
			errors.New("ride service is not configured"))
		return
	}
	// Load the itinerary before committing the confirmation. Confirmation only
	// transitions a completed ride, whose stops are immutable (stop passing is
	// in_progress-only and destination edits stop at completion), so preloading
	// cannot serve stale stops; a stop-read failure answers 500 before any
	// payment/earning/ledger/outbox/audit mutation instead of after commit.
	stops, serr := h.rideRepo.FindStopsByRideID(id)
	if serr != nil {
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to load ride stops", serr)
		return
	}
	ride, err := h.rideService.ConfirmCashReceived(c.Request.Context(), id, actor.UserID, expectedVersion)
	if err != nil {
		switch {
		case errors.Is(err, service.ErrNotRideDriver), errors.Is(err, repository.ErrNotFound):
			fail(c, http.StatusNotFound, "NOT_FOUND", "ride not found", err)
		case errors.Is(err, repository.ErrCashPaymentNotSupported):
			fail(c, http.StatusConflict, "CONFLICT", "cash payment confirmation is only available for cash rides", err)
		case errors.Is(err, repository.ErrCashPaymentNotCompleted):
			fail(c, http.StatusConflict, "CONFLICT", "cash payment can only be confirmed after the ride is completed", err)
		case errors.Is(err, repository.ErrCashPaymentNotConfirmable):
			fail(c, http.StatusConflict, "CONFLICT", "cash payment cannot be confirmed in its current state", err)
		case errors.Is(err, repository.ErrStaleVersion):
			fail(c, http.StatusConflict, "CONFLICT", "ride state changed, please retry", err)
		case errors.Is(err, repository.ErrConflict):
			fail(c, http.StatusConflict, "CONFLICT", "cash payment cannot be confirmed in its current state", err)
		default:
			fail(c, http.StatusInternalServerError, "INTERNAL", "failed to confirm cash payment received", err)
		}
		return
	}
	setEntityVersionHeader(c, ride.Version)
	c.JSON(http.StatusOK, RideWithStopsResponse{Ride: driverSafeRide(ride), Stops: stops})
}

// ReportCashPayment godoc
//
//	@Summary		Report a Cash ride payment (rider advisory)
//	@Description	The owning rider reports that a completed Cash ride's fare was paid directly to the driver. Advisory only: never changes payment_status, ledger or driver earnings (only the assigned driver's confirm-received endpoint settles Cash). Allowed only for a completed Cash ride whose payment_status is pending; repeating on an already-reported or already-paid ride is an idempotent no-op returning the current ride without a version bump. Foreign rides are hidden as 404; non-cash or non-completed rides answer 409 CONFLICT. The first successful report sets cash_payment_reported_at, bumps version (X-Entity-Version), notifies the assigned driver via WS ride.updated plus best-effort push, and records an audit event. Requires Idempotency-Key.
//	@Tags			rides
//	@Accept			json
//	@Produce		json
//	@Security		BearerAuth
//	@Param			id					path		string						true	"Ride ID"
//	@Param			Idempotency-Key		header		string						true	"Idempotency key"
//	@Param			body				body		confirmCashReceivedRequest	false	"Optional expected_version (body field; header/query alternatives also accepted)"
//	@Param			X-Expected-Version	header		string						false	"Optimistic-concurrency version; alternative to expected_version"
//	@Param			If-Match			header		string						false	"Optimistic-concurrency version (weak/version= forms accepted); alternative to expected_version"
//	@Param			expected_version	query		string						false	"Optimistic-concurrency version; alternative to expected_version in the body/header"
//	@Success		200					{object}	RideWithStopsResponse
//	@Header			200					{string}	X-Entity-Version	"Current optimistic-concurrency version of the ride"
//	@Failure		400					{object}	ErrorResponse		"Malformed request body"
//	@Failure		401					{object}	ErrorResponse		"Authentication required"
//	@Failure		403					{object}	ErrorResponse		"Rider access required"
//	@Failure		404					{object}	ErrorResponse		"Ride not found"
//	@Failure		409					{object}	ErrorResponse		"Ride is not a completed Cash ride or the expected version is stale"
//	@Failure		422					{object}	ErrorResponse		"Validation error or missing/invalid Idempotency-Key"
//	@Failure		500					{object}	ErrorResponse		"Failed to report cash payment"
//	@Router			/api/v1/rides/{id}/payment/cash-report [post]
func (h *RideHandler) ReportCashPayment(c *gin.Context) {
	id := c.Param("id")
	if !uuidRE.MatchString(id) {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "invalid ride id",
			fmt.Errorf("[rides] report cash payment: invalid ride_id value=%q", id))
		return
	}
	req, ok := decodeOptionalConfirmCashBody(c)
	if !ok {
		return
	}
	expectedVersion, ok := parseExpectedVersion(c, req.ExpectedVersion)
	if !ok {
		return
	}
	current, err := h.rideRepo.FindByID(id)
	if err != nil {
		respondRepo(c, err, "ride not found", "", "failed to report cash payment")
		return
	}
	actor := actorFromContext(c)
	if failAuthz(c, authz.CanModifyRide(actor, *current, authz.RideActionReportCashPayment), authzErrorMessages{
		hidden:          "ride not found",
		forbidden:       "forbidden",
		unauthenticated: "authentication required",
	}, nil) {
		return
	}
	if h.rideService == nil {
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to report cash payment",
			errors.New("ride service is not configured"))
		return
	}
	// Load the itinerary before committing the report (same rationale as
	// ConfirmCashReceived: a completed ride's stops are immutable, and a
	// stop-read failure answers 500 before any audit/mutation).
	stops, serr := h.rideRepo.FindStopsByRideID(id)
	if serr != nil {
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to load ride stops", serr)
		return
	}
	ride, err := h.rideService.ReportCashPayment(c.Request.Context(), id, actor.UserID, expectedVersion)
	if err != nil {
		switch {
		case errors.Is(err, service.ErrNotRideRider), errors.Is(err, repository.ErrNotFound):
			fail(c, http.StatusNotFound, "NOT_FOUND", "ride not found", err)
		case errors.Is(err, repository.ErrCashPaymentNotSupported):
			fail(c, http.StatusConflict, "CONFLICT", "cash payment reporting is only available for cash rides", err)
		case errors.Is(err, repository.ErrCashPaymentNotCompleted):
			fail(c, http.StatusConflict, "CONFLICT", "cash payment can only be reported after the ride is completed", err)
		case errors.Is(err, repository.ErrCashPaymentNotConfirmable):
			fail(c, http.StatusConflict, "CONFLICT", "cash payment cannot be reported in its current state", err)
		case errors.Is(err, repository.ErrStaleVersion):
			fail(c, http.StatusConflict, "CONFLICT", "ride state changed, please retry", err)
		case errors.Is(err, repository.ErrConflict):
			fail(c, http.StatusConflict, "CONFLICT", "cash payment cannot be reported in its current state", err)
		default:
			fail(c, http.StatusInternalServerError, "INTERNAL", "failed to report cash payment", err)
		}
		return
	}
	setEntityVersionHeader(c, ride.Version)
	c.JSON(http.StatusOK, RideWithStopsResponse{Ride: ride, Stops: stops})
}

// AdvanceStatus godoc
//
//	@Summary	Advance a ride to the next status
//	@Tags		rides
//	@Accept		json
//	@Produce	json
//	@Security	BearerAuth
//	@Param		id		path		string					true	"Ride ID"
//	@Param		body	body		updateRideStatusRequest	true	"New status"
//	@Success	200		{object}	RideResponse
//	@Failure	400		{object}	ErrorResponse	"Invalid status transition"
//	@Failure	404		{object}	ErrorResponse	"Ride not found"
//	@Failure	422		{object}	ErrorResponse	"Validation error (malformed ride id or body)"
//	@Failure	500		{object}	ErrorResponse	"Failed to update ride status (including a failed earnings credit)"
//	@Router		/api/v1/driver/rides/{id}/status [put]
func (h *RideHandler) AdvanceStatus(c *gin.Context) {
	id := c.Param("id")

	// A junk id must be a 422 like the sibling decline endpoint
	// (internal/handler/ride_decline.go), not a Postgres "invalid text
	// representation" (SQLSTATE 22P02) 500 from the uuid cast in FindByID.
	// Handler-level validation is the established pattern (see also
	// GetRatings) and is testable in the mock harness, where the repo never
	// produces a pq error.
	if !uuidRE.MatchString(id) {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR",
			"invalid ride id", fmt.Errorf("[rides] advance status: invalid ride_id value=%q", id))
		return
	}

	var req updateRideStatusRequest
	if !bindJSON(c, &req, "") {
		return
	}

	roleValue, _ := c.Get("role")
	role, _ := roleValue.(string)
	actor := actorFromContext(c)
	current, err := h.rideRepo.FindByID(id)
	if err != nil {
		respondRepo(c, err, "ride not found", "", "failed to update ride status")
		return
	}
	decision := authz.CanModifyRide(actor, *current, authz.RideActionAdvanceStatus)
	if !decision.Allowed {
		if decision.Reason == authz.ReasonInvalidState {
			fail(c, http.StatusBadRequest, "BAD_REQUEST", "invalid status transition",
				fmt.Errorf("ride %s status %s cannot advance to %s", id, current.Status, req.Status))
			return
		}
		if failAuthz(c, decision, authzErrorMessages{
			hidden:          "ride not found",
			forbidden:       "forbidden",
			unauthenticated: "authentication required",
		}, nil) {
			return
		}
	}

	ride, err := h.rideService.AdvanceStatus(id, req.Status, role, actor.UserID)
	if err != nil {
		// Only the state machine's own rejection is the client's fault (400).
		// A missing ride is 404; anything else — including a failed earnings
		// credit — is an outage and answers 500, never a misleading 400
		// (api_plans/[payout]: a failed money write never answers success).
		if errors.Is(err, service.ErrInvalidTransition) {
			fail(c, http.StatusBadRequest, "BAD_REQUEST", "invalid status transition", err)
			return
		}
		if errors.Is(err, service.ErrNotRideRider) || errors.Is(err, service.ErrNotRideDriver) {
			fail(c, http.StatusNotFound, "NOT_FOUND", "ride not found", err)
			return
		}
		if errors.Is(err, service.ErrTransitionConflict) {
			fail(c, http.StatusConflict, "CONFLICT", "ride state changed, please retry", err)
			return
		}
		respondRepo(c, err, "ride not found", "ride state changed, please retry", "failed to update ride status")
		return
	}

	if actor.HasRole(authz.RoleDriver) && !actor.HasRole(authz.RoleRider) {
		ride = driverSafeRide(ride)
	}
	c.JSON(http.StatusOK, gin.H{"ride": ride})
}

// RateRide godoc
//
//	@Summary		Rate a completed ride
//	@Description	Submits a 1-5 rating for the other party on a completed ride.
//	@Tags			rides
//	@Accept			json
//	@Produce		json
//	@Security		BearerAuth
//	@Param			id		path		string			true	"Ride ID"
//	@Param			body	body		rateRideRequest	true	"Rating payload"
//	@Success		200		{object}	MessageResponse
//	@Failure		400		{object}	ErrorResponse	"Invalid rating"
//	@Failure		404		{object}	ErrorResponse	"Ride not found"
//	@Failure		422		{object}	ErrorResponse	"Validation error"
//	@Router			/api/v1/rides/{id}/rate [post]
func (h *RideHandler) RateRide(c *gin.Context) {
	id := c.Param("id")
	if !uuidRE.MatchString(id) {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "invalid ride id",
			fmt.Errorf("[ratings] invalid ride_id value=%q", id))
		return
	}
	actor := actorFromContext(c)

	var req rateRideRequest
	if !bindJSON(c, &req, "") {
		return
	}

	ride, err := h.rideRepo.FindByID(id)
	if err != nil {
		respondRepo(c, err, "ride not found", "", "failed to load ride")
		return
	}
	if failAuthz(c, authz.CanModifyRide(actor, *ride, authz.RideActionRate), authzErrorMessages{
		hidden:          "ride not found",
		forbidden:       "forbidden",
		invalidState:    "ride is not completed",
		unauthenticated: "authentication required",
	}, nil) {
		return
	}

	rateeID := ride.DriverID
	raterRole := "rider"
	if actor.HasRole(authz.RoleDriver) && !actor.HasRole(authz.RoleRider) {
		rateeID = &ride.RiderID
		raterRole = "driver"
	}

	if rateeID == nil {
		fail(c, http.StatusBadRequest, "BAD_REQUEST", "no ratee found", nil)
		return
	}

	if err := h.rideService.Rate(id, raterRole, actor.UserID, *rateeID, req.Score, req.Comment); err != nil {
		fail(c, http.StatusBadRequest, "BAD_REQUEST", "invalid rating", err)
		return
	}

	c.JSON(http.StatusOK, gin.H{"message": "rating submitted"})
}

// AcceptRide godoc
//
//	@Summary	Accept a dispatched ride offer
//	@Tags		rides
//	@Produce	json
//	@Security	BearerAuth
//	@Param		id	path		string	true	"Ride ID"
//	@Success	200	{object}	MessageResponse
//	@Failure	404	{object}	ErrorResponse	"No active offer for this ride"
//	@Failure	409	{object}	ErrorResponse	"Ride is no longer available"
//	@Failure	422	{object}	ErrorResponse	"Invalid ride id"
//	@Failure	500	{object}	ErrorResponse	"Failed to accept ride"
//	@Router		/api/v1/driver/rides/{id}/accept [post]
func (h *RideHandler) AcceptRide(c *gin.Context) {
	id := c.Param("id")
	if !uuidRE.MatchString(id) {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "invalid ride id",
			fmt.Errorf("[rides] accept ride: invalid ride_id value=%q", id))
		return
	}
	actor := actorFromContext(c)
	ride, err := h.rideRepo.FindByID(id)
	if err != nil {
		if !errors.Is(err, repository.ErrNotFound) {
			fail(c, http.StatusInternalServerError, "INTERNAL", "failed to accept ride", err)
			return
		}
	} else {
		decision := authz.CanModifyRide(actor, *ride, authz.RideActionAccept)
		// InvalidState (ride no longer pending/assigned) is left to the
		// dispatch funnel, which returns the settled 404 no-offer / 409
		// no-longer-available responses without leaking assignment details.
		if !decision.Allowed && decision.Reason != authz.ReasonInvalidState {
			failAuthz(c, decision, authzErrorMessages{
				hidden:          "ride not found",
				forbidden:       "forbidden",
				unauthenticated: "authentication required",
			}, nil)
			return
		}
	}

	if err := h.dispatchService.HandleAccept(actor.UserID, id); err != nil {
		var conflict *service.DispatchConflictError
		switch {
		case errors.Is(err, service.ErrNoActiveOffer), errors.Is(err, service.ErrNotOffered):
			fail(c, http.StatusNotFound, "NOT_FOUND", "no active offer for this ride", err)
		case errors.Is(err, repository.ErrConflict), errors.As(err, &conflict):
			fail(c, http.StatusConflict, "CONFLICT", "ride is no longer available", err)
		default:
			fail(c, http.StatusInternalServerError, "INTERNAL", "failed to accept ride", err)
		}
		return
	}

	c.JSON(http.StatusOK, gin.H{"message": "ride accepted"})
}

// GetRideReceipt godoc
//
//	@Summary		Get the fare breakdown for a ride
//	@Description	Returns the integer minor-unit tax/fee/currency breakdown (receipt.breakdown) that reconciles exactly, plus non-money fare metadata and the optional ledger-derived payment/cancellation summaries. Money is integer minor units only (no legacy major-unit float fields). A missing stored breakdown/currency or a stored breakdown with a currency mismatch fails closed with 500.
//	@Tags			rides
//	@Produce		json
//	@Security		BearerAuth
//	@Param			id	path		string	true	"Ride ID"
//	@Success		200	{object}	RideReceiptResponse
//	@Failure		404	{object}	ErrorResponse	"Ride not found"
//	@Failure		500	{object}	ErrorResponse	"Failed to load or reconcile the fare breakdown (fail-closed)"
//	@Router			/api/v1/rides/{id}/receipt [get]
func (h *RideHandler) GetRideReceipt(c *gin.Context) {
	id := c.Param("id")
	ride, err := h.rideRepo.FindByID(id)
	if err != nil {
		respondRepo(c, err, "ride not found", "", "failed to load ride")
		return
	}
	actor := actorFromContext(c)
	if failAuthz(c, authz.CanReadReceipt(actor, *ride), authzErrorMessages{
		hidden:          "ride not found",
		forbidden:       "forbidden",
		unauthenticated: "authentication required",
	}, nil) {
		return
	}

	regionID := ""
	if ride.FareRegionID != nil {
		regionID = *ride.FareRegionID
	}
	currency := ""
	if ride.FareCurrency != nil {
		currency = *ride.FareCurrency
	}
	gradeUplift := 0.0
	if ride.GradeUpliftPct != nil {
		gradeUplift = *ride.GradeUpliftPct
	}

	var response RideReceiptResponse
	response.Receipt.SurgeMultiplier = ride.SurgeMultiplier
	response.Receipt.RegionID = regionID
	response.Receipt.Currency = currency
	response.Receipt.GradeUpliftPct = gradeUplift
	// Additive only: a recorded tip never alters the stored final charge.
	// Drivers receive the fare breakdown but not the rider's tip amount
	// (payment/tip metadata is projected role-specifically).
	var visibleTip *model.RideTip
	if h.tipRepo != nil && (!actor.HasRole(authz.RoleDriver) || actor.HasRole(authz.RoleRider)) {
		if tip, tipErr := h.tipRepo.FindTipByRideID(ride.ID); tipErr == nil && tip != nil {
			visibleTip = tip
		} else if tipErr != nil && !errors.Is(tipErr, repository.ErrNotFound) {
			log.Printf("ride %s: receipt tip lookup failed: %v", ride.ID, tipErr)
		}
	}
	// The stored booked/final integer-minor breakdown is required. There is no
	// runtime zero-tax/fee synthesis for pre-043 rides: the append-only
	// backfill migration snapshots defensible legacy rides, and anything still
	// missing fails closed instead of fabricating a breakdown or USD.
	if h.rideService == nil {
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to load ride fare breakdown",
			errors.New("fare service is not configured"))
		return
	}
	storedBreakdown, berr := h.rideService.GetRideFareBreakdown(ride.ID)
	if berr != nil {
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to load ride fare breakdown", berr)
		return
	}
	receiptBreakdown, berr := buildRideReceiptBreakdown(ride, storedBreakdown, currency, visibleTip)
	if berr != nil {
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to build ride fare breakdown", berr)
		return
	}
	response.Receipt.Breakdown = receiptBreakdown
	response.Receipt.Currency = receiptBreakdown.Currency
	// Additive ledger-derived payment summary, rider/owner only (drivers get
	// the settled status projection elsewhere, never payment/ledger detail).
	if h.paymentRepo != nil && (!actor.HasRole(authz.RoleDriver) || actor.HasRole(authz.RoleRider)) {
		paymentSummary, payErr := loadRideReceiptPayment(c.Request.Context(), h.paymentRepo, ride.ID)
		if payErr != nil {
			fail(c, http.StatusInternalServerError, "INTERNAL", "failed to load ride payment summary", payErr)
			return
		}
		response.Receipt.Payment = paymentSummary
	}
	cancellationSummary, cancelErr := h.buildRideReceiptCancellation(requestContextOrBackground(c), ride, actor, receiptBreakdown.Currency)
	if cancelErr != nil {
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to load ride cancellation summary", cancelErr)
		return
	}
	response.Receipt.Cancellation = cancellationSummary

	c.JSON(http.StatusOK, response)
}

// buildRideReceiptBreakdown returns the authoritative integer-minor-unit
// receipt breakdown from the ride's stored booked/final snapshot. A ride
// without a stored breakdown or fare currency fails closed; there is no
// zero-tax/fee synthesis and no USD default. The recorded tip is already
// integer minor units with its own currency and is folded into grand_total
// only (never into total, matching the accounting-only tip contract).
// Cross-currency mismatches fail closed.
func buildRideReceiptBreakdown(ride *model.Ride, stored *model.RideFareBreakdown, receiptCurrency string, visibleTip *model.RideTip) (RideReceiptBreakdown, error) {
	if ride == nil {
		return RideReceiptBreakdown{}, errors.New("ride is required")
	}
	if stored == nil {
		return RideReceiptBreakdown{}, fmt.Errorf("ride %s has no stored fare breakdown: %w", ride.ID, repository.ErrNotFound)
	}
	currencyRaw := strings.TrimSpace(receiptCurrency)
	if currencyRaw == "" {
		return RideReceiptBreakdown{}, fmt.Errorf("ride %s has no fare currency: %w", ride.ID, model.ErrFareCurrencyMismatch)
	}
	currency, err := model.CanonicalCurrency(currencyRaw)
	if err != nil {
		return RideReceiptBreakdown{}, err
	}
	storedCurrency, cerr := model.CanonicalCurrency(stored.Breakdown.Currency)
	if cerr != nil {
		return RideReceiptBreakdown{}, cerr
	}
	if storedCurrency != currency {
		return RideReceiptBreakdown{}, fmt.Errorf("ride %s breakdown currency %s != receipt currency %s: %w",
			ride.ID, storedCurrency, currency, model.ErrFareCurrencyMismatch)
	}
	b := stored.Breakdown
	if b.Lines == nil {
		b.Lines = []model.FareChargeLine{}
	}

	if visibleTip != nil {
		tipCurrency, terr := model.CanonicalCurrency(visibleTip.Currency)
		if terr != nil {
			return RideReceiptBreakdown{}, fmt.Errorf("ride %s tip currency: %w", ride.ID, terr)
		}
		if tipCurrency != currency {
			return RideReceiptBreakdown{}, fmt.Errorf("ride %s tip currency %s != receipt currency %s: %w",
				ride.ID, tipCurrency, currency, model.ErrFareCurrencyMismatch)
		}
		if visibleTip.AmountCents < 0 {
			return RideReceiptBreakdown{}, fmt.Errorf("negative tip amount: %w", model.ErrInvalidMoneyAmount)
		}
		b.TipMinor = visibleTip.AmountCents
	} else {
		b.TipMinor = 0
	}
	b.GrandTotalMinor = b.TotalMinor + b.TipMinor
	if err := model.ReconcileFareBreakdown(&b); err != nil {
		return RideReceiptBreakdown{}, err
	}

	lines := make([]RideReceiptChargeLine, 0, len(b.Lines))
	for _, line := range b.Lines {
		lines = append(lines, RideReceiptChargeLine{
			RuleID:       line.RuleID,
			Code:         line.Code,
			Name:         line.Name,
			Kind:         line.Kind,
			Jurisdiction: line.Jurisdiction,
			Currency:     line.Currency,
			RateType:     line.RateType,
			RateBps:      line.RateBps,
			FixedMinor:   line.FixedMinor,
			TaxableBase:  line.TaxableBase,
			Inclusive:    line.Inclusive,
			RoundingMode: line.RoundingMode,
			AmountMinor:  line.AmountMinor,
		})
	}
	return RideReceiptBreakdown{
		Currency:          b.Currency,
		MinorUnitExponent: b.MinorUnitExponent,
		BaseFareMinor:     b.BaseFareMinor,
		DistanceFareMinor: b.DistanceFareMinor,
		TimeFareMinor:     b.TimeFareMinor,
		SubtotalMinor:     b.SubtotalMinor,
		TaxMinor:          b.TaxMinor,
		TaxAddedMinor:     b.TaxAddedMinor,
		TaxIncludedMinor:  b.TaxIncludedMinor,
		FeesMinor:         b.FeesMinor,
		DiscountMinor:     b.DiscountMinor,
		TotalMinor:        b.TotalMinor,
		TipMinor:          b.TipMinor,
		GrandTotalMinor:   b.GrandTotalMinor,
		Lines:             lines,
	}, nil
}
