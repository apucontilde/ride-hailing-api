package handler

import (
	"time"

	"ride-hailing-api/internal/features"
	"ride-hailing-api/internal/model"
)

// ErrorDetail is the structured error body returned for non-2xx responses.
type ErrorDetail struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

// ErrorResponse is the standard error envelope used across the API.
type ErrorResponse struct {
	Error ErrorDetail `json:"error"`
}

// MessageResponse is a simple success envelope carrying a message.
type MessageResponse struct {
	Message string `json:"message"`
}

// FeedbackResponse is returned by POST /api/v1/feedback. Feedback echoes the
// persisted row, including its client-supplied `type`, so the classification
// round-trips instead of being dropped (api_plans/STATUS.md bug #20).
type FeedbackResponse struct {
	Message  string         `json:"message"`
	Feedback model.Feedback `json:"feedback"`
}

// DeviceResponse is returned by POST /api/v1/device-tokens. Device is the
// persisted row after the upsert/reassignment.
type DeviceResponse struct {
	Message string            `json:"message"`
	Device  model.DeviceToken `json:"device"`
}

// UserSummary is the public-facing user representation.
type UserSummary struct {
	ID     string `json:"id"`
	Email  string `json:"email"`
	Phone  string `json:"phone"`
	Role   string `json:"role"`
	Status string `json:"status"`
}

// RegisterResponse is returned by POST /api/v1/auth/register.
type RegisterResponse struct {
	User UserSummary `json:"user"`
}

// TokenPair carries JWT access and refresh tokens.
type TokenPair struct {
	AccessToken  string `json:"access_token"`
	RefreshToken string `json:"refresh_token"`
}

// LoginResponse is returned by POST /api/v1/auth/login.
type LoginResponse struct {
	TokenPair
	User UserSummary `json:"user"`
}

// RiderProfileResponse is returned by GET /api/v1/rider/me.
type RiderProfileResponse struct {
	User  UserSummary `json:"user"`
	Rider model.Rider `json:"rider"`
}

// RiderResponse wraps a rider object.
type RiderResponse struct {
	Rider model.Rider `json:"rider"`
}

// DriverResponse wraps a driver object.
type DriverResponse struct {
	Driver model.Driver `json:"driver"`
}

// DriverVehicleResponse is returned by GET and PUT /api/v1/driver/me/vehicle.
// Vehicle is the driver's active vehicle including its optimistic-concurrency
// version, or null on GET when the driver has not saved one yet.
type DriverVehicleResponse struct {
	Vehicle *model.DriverVehicle `json:"vehicle" extensions:"x-nullable"`
}

// RideResponse wraps a ride object.
type RideResponse struct {
	Ride *model.Ride `json:"ride"`
}

// RideStopProgressResponse is returned by
// POST /api/v1/driver/rides/{id}/stops/{sequence}/pass. Stop is the persisted
// stop after progression (status passed plus passed_at), including on an
// idempotent repeat.
type RideStopProgressResponse struct {
	RideID string         `json:"ride_id"`
	Stop   model.RideStop `json:"stop"`
}

// RideWithStopsResponse is a ride plus its ordered itinerary (migration 016).
//
// Stops is a SIBLING of `ride`, never a new field inside it: a client that
// predates multi-stop keeps parsing `ride` unchanged and simply ignores the
// extra key. `stops` is always present (an empty array when the ride has none)
// so a client never has to distinguish "no stops" from "field missing".
type RideWithStopsResponse struct {
	Ride  *model.Ride      `json:"ride"`
	Stops []model.RideStop `json:"stops"`
}

// RideListResponse is the cursor-paginated ride history envelope shared by
// GET /api/v1/rides/history and GET /api/v1/driver/rides/history.
//
// Rides is always an array ([] on an empty page). NextCursor is the opaque
// cursor for the next page and is omitted on the final page; HasMore is always
// present. Stops is the itinerary of every ride on the page, keyed by ride id
// and fetched in ONE query. It is a sibling of `rides`, so `rides` stays the
// flat array clients already parse; a ride with no itinerary maps to an empty
// array, and an empty page maps to {}.
type RideListResponse struct {
	Rides      []model.Ride                `json:"rides"`
	NextCursor string                      `json:"next_cursor,omitempty"`
	HasMore    bool                        `json:"has_more"`
	Stops      map[string][]model.RideStop `json:"stops"`
}

// RatingItem is the public shape of one submitted rating. Deliberately omits
// ratee_id: the caller is the rater, so it is the mirror of their own id.
type RatingItem struct {
	ID        string    `json:"id"`
	RideID    string    `json:"ride_id"`
	RaterRole string    `json:"rater_role"`
	Score     int       `json:"score"`
	Comment   string    `json:"comment"`
	CreatedAt time.Time `json:"created_at"`
}

// RatingListResponse is the cursor-paginated submitted-ratings envelope
// returned by GET /api/v1/rider/ratings and GET /api/v1/driver/ratings.
// Ratings is always an array ([] on an empty page). NextCursor is omitted on
// the final page; HasMore is always present. Never exposes ratee_id.
type RatingListResponse struct {
	Ratings    []RatingItem `json:"ratings"`
	NextCursor string       `json:"next_cursor,omitempty"`
	HasMore    bool         `json:"has_more"`
}

// RideReceiptResponse is returned by GET /api/v1/rides/:id/receipt.
// All money is carried by the integer-minor-unit Breakdown (and the
// ledger-derived Payment/Cancellation summaries); there are no legacy
// major-unit float duplicates on this payload.
type RideReceiptResponse struct {
	Receipt struct {
		SurgeMultiplier float64 `json:"surge_multiplier"`
		// RegionID names the pricing region; Currency is its priced ISO-4217
		// currency. Both must be present for a priceable ride; legacy rides
		// that cannot be reconciled fail closed with 500 instead of guessing.
		RegionID string `json:"region_id"`
		Currency string `json:"currency"`
		// GradeUpliftPct is the climb uplift APPLIED to the charged distance
		// leg: the booked value before completion, the recomputed final value
		// after, so it reconciles with Breakdown.DistanceFareMinor.
		GradeUpliftPct float64 `json:"grade_uplift_pct"`
		// Payment is the additive, ledger-derived integer-cent payment summary
		// (api_plans/STATUS.md [payments]). It is omitted when
		// no payment obligation exists and never exposed to drivers.
		Payment *RideReceiptPayment `json:"payment,omitempty"`
		// Breakdown is the authoritative integer-minor-unit tax/fee/currency
		// breakdown (api_plans/STATUS.md [fare]). Every value is an
		// integer in the receipt currency's minor units and reconciles exactly:
		// base+distance+time == subtotal; subtotal+tax_added+fees-discount ==
		// total; total+tip == grand_total. tax_minor == tax_added + tax_included
		// (inclusive tax is already inside subtotal, never double-counted).
		Breakdown RideReceiptBreakdown `json:"breakdown"`
		// Cancellation is additive: the booked cancellation reason/fee snapshot
		// (api_plans/STATUS.md [cancel]). Omitted for rides that
		// were never cancelled and carry no cancellation reason.
		Cancellation *RideReceiptCancellation `json:"cancellation,omitempty"`
	} `json:"receipt"`
}

// RideReceiptBreakdown is the authoritative integer-minor-unit receipt
// breakdown (currency, exponent, integer components, tax/fee lines, discount,
// tip and grand total). It is the only money shape on the receipt payload.
type RideReceiptBreakdown struct {
	Currency          string                  `json:"currency"`
	MinorUnitExponent int                     `json:"minor_unit_exponent"`
	BaseFareMinor     int64                   `json:"base_fare_minor"`
	DistanceFareMinor int64                   `json:"distance_fare_minor"`
	TimeFareMinor     int64                   `json:"time_fare_minor"`
	SubtotalMinor     int64                   `json:"subtotal_minor"`
	TaxMinor          int64                   `json:"tax_minor"`
	TaxAddedMinor     int64                   `json:"tax_added_minor"`
	TaxIncludedMinor  int64                   `json:"tax_included_minor"`
	FeesMinor         int64                   `json:"fees_minor"`
	DiscountMinor     int64                   `json:"discount_minor"`
	TotalMinor        int64                   `json:"total_minor"`
	TipMinor          int64                   `json:"tip_minor"`
	GrandTotalMinor   int64                   `json:"grand_total_minor"`
	Lines             []RideReceiptChargeLine `json:"lines"`
}

// RideReceiptChargeLine is one evaluated tax/fee line in the receipt breakdown.
type RideReceiptChargeLine struct {
	RuleID       string `json:"rule_id,omitempty"`
	Code         string `json:"code"`
	Name         string `json:"name,omitempty"`
	Kind         string `json:"kind"`
	Jurisdiction string `json:"jurisdiction,omitempty"`
	Currency     string `json:"currency"`
	RateType     string `json:"rate_type"`
	RateBps      int    `json:"rate_bps"`
	FixedMinor   int64  `json:"fixed_minor"`
	TaxableBase  string `json:"taxable_base"`
	Inclusive    bool   `json:"inclusive"`
	RoundingMode string `json:"rounding_mode"`
	AmountMinor  int64  `json:"amount_minor"`
}

// RideReceiptPayment is the receipt's additive ledger-derived summary. Every
// money value is integer cents and comes from immutable payment_ledger_entries,
// never from floats. PaymentMethodType is additive (migration 051: cash/card/
// wallet) so the rider receipt can derive Cash labels/status from the API
// payload without inspecting the ride or saved methods.
type RideReceiptPayment struct {
	PaymentID         string `json:"payment_id"`
	Status            string `json:"status"`
	PaymentMethodType string `json:"payment_method_type" enums:"cash,card,wallet"`
	AmountCents       int64  `json:"amount_cents"`
	CapturedCents     int64  `json:"captured_cents"`
	RefundedCents     int64  `json:"refunded_cents"`
	ChargebackCents   int64  `json:"chargeback_cents"`
	AdjustmentCents   int64  `json:"adjustment_cents"`
	NetCents          int64  `json:"net_cents"`
	Currency          string `json:"currency"`
}

// PaymentMethodListResponse is returned by GET /api/v1/rider/payment-methods.
// Each method carries its additive is_default flag; at most one item is true.
type PaymentMethodListResponse struct {
	PaymentMethods []model.PaymentMethod `json:"payment_methods"`
}

// FavoriteListResponse is returned by GET /api/v1/rider/favorites. Favorites
// are ordered newest first and always serialized as an array, empty when the
// rider has none.
type FavoriteListResponse struct {
	Favorites []model.Favorite `json:"favorites"`
}

// FavoriteResponse is returned by POST /api/v1/rider/favorites. Favorite is
// the persisted row (id/timestamps filled by the repository).
type FavoriteResponse struct {
	Message  string         `json:"message"`
	Favorite model.Favorite `json:"favorite"`
}

// PaymentMethodResponse is returned by POST /api/v1/rider/payment-methods
// (create always has is_default: false) and PUT
// /api/v1/rider/payment-methods/{id}/default (is_default: true).
type PaymentMethodResponse struct {
	Message       string              `json:"message"`
	PaymentMethod model.PaymentMethod `json:"payment_method"`
}

// PreferencesResponse is returned by GET and PUT /api/v1/rider/me/preferences.
// Preferences is an opaque JSON object (defaults to {} for a new rider).
type PreferencesResponse struct {
	Preferences map[string]any `json:"preferences"`
	// Version is the optimistic-concurrency version (migration 044); additive
	// and omitted when a db-less mock does not model versions.
	Version int64 `json:"version,omitempty"`
}

// TipResponse is returned by POST /api/v1/rides/:id/tip.
type TipResponse struct {
	Tip model.RideTip `json:"tip"`
}

// PaymentAttemptResponse is returned by POST /api/v1/rides/:id/payment/attempts.
// It carries the ride outcome (payment_status plus any public failure code and
// timestamps) after the attempt is finalized.
type PaymentAttemptResponse struct {
	Ride *model.Ride `json:"ride"`
}

// NearbyDriversResponse is returned by GET /api/v1/geo/nearby-drivers.
type NearbyDriversResponse struct {
	Drivers interface{} `json:"drivers"`
}

// DriverLocationResponse is returned by GET /api/v1/drivers/:id/location.
type DriverLocationResponse struct {
	DriverID  string  `json:"driver_id"`
	Lat       float64 `json:"lat"`
	Lng       float64 `json:"lng"`
	Heading   float64 `json:"heading"`
	Speed     float64 `json:"speed"`
	Status    string  `json:"status"`
	UpdatedAt string  `json:"updated_at"`
}

// PlacesResponse is returned by GET /api/v1/places/autocomplete.
type PlacesResponse struct {
	Places interface{} `json:"places"`
}

// GeocodeResponse is returned by GET /api/v1/places/geocode. Place is null
// when no known place is within the search radius of the pin.
type GeocodeResponse struct {
	Place interface{} `json:"place"`
}

// Estimate is a single price estimate by vehicle type.
type Estimate struct {
	VehicleType     string  `json:"vehicle_type"`
	BaseFare        float64 `json:"base_fare"`
	DistanceRate    float64 `json:"distance_rate"`
	TimeRate        float64 `json:"time_rate"`
	DistanceFare    float64 `json:"distance_fare"`
	TimeFare        float64 `json:"time_fare"`
	SurgeMultiplier float64 `json:"surge_multiplier"`
	Total           float64 `json:"total"`

	// Additive [fare] fields (api_plans/STATUS.md [fare]). They
	// describe WHICH card priced the estimate and how the multiplier was built;
	// no client ever supplies a price.
	RegionID         string  `json:"region_id"`
	Currency         string  `json:"currency"`
	DemandMultiplier float64 `json:"demand_multiplier"`
	SupplyMultiplier float64 `json:"supply_multiplier"`
	// GradeUpliftPct is the climb uplift applied to the estimate's distance leg.
	GradeUpliftPct float64 `json:"grade_uplift_pct"`

	// IsEstimate is true when the itinerary was priced from a straight-line
	// estimate rather than a road-following route (a pin outside every region,
	// or a mixed/cross-region itinerary). It is additive and false for a
	// covered trip (api_plans/STATUS.md [fare] §3.5).
	IsEstimate bool `json:"is_estimate"`
	// Legs is the additive per-leg breakdown, one entry per itinerary leg
	// (stops+1), always at least one. Per-leg distance_fare/time_fare EXCLUDE
	// the base and the conditions multiplier; the summed legs plus the
	// once-applied base × multiplier reproduce `total`. Informational only.
	Legs []EstimateLeg `json:"legs"`
}

// EstimateLeg is one informational slice of a summed itinerary estimate
// (api_plans/STATUS.md [fare] §3.3, §3.5). Money is major units and is
// pre-base, pre-conditions-multiplier.
type EstimateLeg struct {
	DistanceMeters int     `json:"distance_m"`
	DurationSecs   int     `json:"duration_s"`
	DistanceFare   float64 `json:"distance_fare"`
	TimeFare       float64 `json:"time_fare"`
}

// EstimatesPriceResponse is returned by POST /api/v1/estimates/price.
type EstimatesPriceResponse struct {
	Estimates []Estimate `json:"estimates"`
}

// EstimatesETAResponse is returned by GET /api/v1/estimates/eta.
// IsEstimate is true when the pins fell outside every imported region and the
// numbers are a straight-line estimate (api_plans/05) rather than a routed leg.
type EstimatesETAResponse struct {
	EtaSeconds     int  `json:"eta_seconds"`
	DistanceMeters int  `json:"distance_meters"`
	IsEstimate     bool `json:"is_estimate"`
}

// PolylinePoint is a single coordinate along a route polyline.
type PolylinePoint struct {
	Lat float64 `json:"lat"`
	Lng float64 `json:"lng"`
}

// SnappedWaypoint is one ordered request waypoint record on the route wire
// contract (api_plans/STATUS.md [routing]). RawLat/RawLng
// echo the request waypoint; SnappedLat/SnappedLng are the projected road-edge
// coordinates on a covered route and omitted (optional nullable) on estimates.
type SnappedWaypoint struct {
	RawLat     float64  `json:"raw_lat"`
	RawLng     float64  `json:"raw_lng"`
	SnappedLat *float64 `json:"snapped_lat,omitempty" extensions:"x-nullable"`
	SnappedLng *float64 `json:"snapped_lng,omitempty" extensions:"x-nullable"`
}

// NavigationRouteResponse is returned by GET /api/v1/navigation/route (two
// points) and POST /api/v1/navigation/route (ordered pickup/stops/dropoff
// waypoints; api_plans/STATUS.md [routing]). IsEstimate is
// true when the whole itinerary is a straight-line estimate rather than a road
// path (api_plans/05); a mixed/estimated leg collapses the whole response to
// one straight-line estimate. On a covered road route the polyline starts/ends
// at the snapped projections and visits every waypoint's snapped projection in
// visit order with no raw-pin connector; estimates keep the raw straight-line
// geometry through raw request pins. TotalAscentM/TotalDescentM/ElevationAware
// are additive elevation fields (api_plans [elevation] stage 01): the raw
// metres climbed and descended, and whether elevation routing was live for
// this response. They are always present (0/false when off) so the shape is
// stable. No per-leg array is exposed on this route contract.
// SnappedWaypoints is additive: ordered pickup, stops…, dropoff with each
// waypoint's raw+snapped coordinates (estimate entries omit the null snaps).
type NavigationRouteResponse struct {
	Polyline         []PolylinePoint   `json:"polyline"`
	TotalDistanceM   float64           `json:"total_distance_m"`
	TotalDurationS   float64           `json:"total_duration_s"`
	TotalAscentM     float64           `json:"total_ascent_m"`
	TotalDescentM    float64           `json:"total_descent_m"`
	ElevationAware   bool              `json:"elevation_aware"`
	IsEstimate       bool              `json:"is_estimate"`
	SnappedWaypoints []SnappedWaypoint `json:"snapped_waypoints"`
}

// PromotionsResponse is returned by GET /api/v1/promotions. Promotions is
// always an array (empty when there are no available promotions) and
// next_cursor is omitted on the final page.
type PromotionsResponse struct {
	Promotions []PromotionView `json:"promotions"`
	NextCursor string          `json:"next_cursor,omitempty"`
}

// SOSResponse is returned by POST /api/v1/sos.
type SOSResponse struct {
	Message string `json:"message"`
	Alert   struct {
		UserID string  `json:"user_id"`
		Lat    float64 `json:"lat"`
		Lng    float64 `json:"lng"`
		Status string  `json:"status"`
	} `json:"alert"`
}

// QueueResponse is returned by GET /api/v1/driver/rides/queue.
type QueueResponse struct {
	Queue interface{} `json:"queue"`
}

// DriverRiderInfoResponse is returned by GET /api/v1/driver/rides/:id/rider.
type DriverRiderInfoResponse struct {
	Rider struct {
		Name   string  `json:"name"`
		Rating float64 `json:"rating"`
	} `json:"rider"`
}

// VersionResponse is returned by GET /api/v1/version. Features is additive:
// each global feature reports its env default (enabled; arrival_geofence,
// routing_right_of_way and turn_restrictions ship default on, the other opt-in
// flags default off); per-region overrides are not supported for now.
type VersionResponse struct {
	Version  string                           `json:"version"`
	Commit   string                           `json:"commit"`
	Features map[string]features.FeatureState `json:"features"`
}

// StubResponse is returned by endpoints that are not yet implemented.
type StubResponse struct {
	Status  string `json:"status"`
	Message string `json:"message"`
}

// HeatmapResponse is returned by GET /api/v1/heatmap.
type HeatmapResponse struct {
	Tiles string `json:"tiles"`
}

// HealthResponse is returned by GET /health.
type HealthResponse struct {
	Status string `json:"status"`
}

// ReadinessResponse is returned by GET /health/ready.
type ReadinessResponse struct {
	Status string            `json:"status"`
	Checks map[string]string `json:"checks"`
}
