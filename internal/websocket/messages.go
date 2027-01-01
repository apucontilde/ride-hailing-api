package websocket

import (
	"errors"
	"time"
)

type OutgoingMessage struct {
	Type string      `json:"type"`
	Data interface{} `json:"data"`
}

// Canonical dispatch/accept frame types (api_plans/api_plans/STATUS.md [rides]
// §4.3). The names and data shapes are cross-domain contract and must not be
// renamed.
const (
	TypeRideAcceptFailed = "ride.accept_failed"
	TypeRideOfferClosed  = "ride.offer_closed"
	TypeRideStopProgress = "ride.stop_progress"
)

// RideStopProgressData is the data payload of a ride.stop_progress frame
// (migration 048, api_plans/STATUS.md [rides]). Broadcast to the
// rider and assigned driver when a stop transitions pending -> passed. It never
// bumps rides.version; GET /rides/current remains authoritative on reconnect.
type RideStopProgressData struct {
	RideID   string    `json:"ride_id"`
	StopID   string    `json:"stop_id"`
	Sequence int       `json:"sequence"`
	Status   string    `json:"status"`
	PassedAt time.Time `json:"passed_at"`
}

// RideStopProgressFrame encodes the locked flat ride.stop_progress frame
// fields AND the {type,data} envelope other hub frames use, so raw WebSocket
// consumers can read either shape and the shared client normalizer keeps
// working unchanged.
type RideStopProgressFrame struct {
	Type     string               `json:"type"`
	RideID   string               `json:"ride_id"`
	StopID   string               `json:"stop_id"`
	Sequence int                  `json:"sequence"`
	Status   string               `json:"status"`
	PassedAt time.Time            `json:"passed_at"`
	Data     RideStopProgressData `json:"data"`
}

// Canonical ride.accept_failed error codes and their fixed public sentences.
const (
	AcceptFailedOfferExpired   = "OFFER_EXPIRED"
	AcceptFailedNotOffered     = "NOT_OFFERED"
	AcceptFailedRideNotPending = "RIDE_NOT_PENDING"

	AcceptFailedOfferExpiredMessage   = "this offer has expired"
	AcceptFailedNotOfferedMessage     = "this offer was not sent to you"
	AcceptFailedRideNotPendingMessage = "this ride is no longer available"
)

// AcceptFailedData is the data payload of a ride.accept_failed frame.
type AcceptFailedData struct {
	RideID  string `json:"ride_id"`
	Code    string `json:"code"`
	Message string `json:"message"`
}

// OfferClosedData is the data payload of a ride.offer_closed frame.
type OfferClosedData struct {
	RideID string `json:"ride_id"`
	Reason string `json:"reason"`
}

// Offer-closed reasons (server-side stop points, plan §4.3).
const (
	OfferClosedReasonExpired           = "expired"
	OfferClosedReasonDeclined          = "declined"
	OfferClosedReasonCancelled         = "cancelled"
	OfferClosedReasonAcceptedElsewhere = "accepted_elsewhere"
	OfferClosedReasonWithdrawn         = "withdrawn"
)

// Shared dispatch-error sentinels. They live in this leaf package so both the
// dispatch service and the WebSocket hub classify the same errors without an
// import cycle (the service imports websocket for message types). The service
// exposes aliases (service.ErrNoActiveOffer / service.ErrNotOffered).
var (
	// ErrNoActiveOffer: no offer is parked for the ride (expired, withdrawn,
	// already answered, or never existed).
	ErrNoActiveOffer = errors.New("no active offer for this ride")
	// ErrNotOffered: a live offer exists for the ride but belongs to another
	// driver; the parked offer is left untouched.
	ErrNotOffered = errors.New("this offer was not sent to you")
)

type RideUpdateData struct {
	RideID string `json:"ride_id"`
	// Version is the additive authoritative rides.version at broadcast time
	// (migration 044). Clients compare it to their snapshot's version so a
	// delayed/out-of-order frame can never overwrite newer place or snap state.
	// Omitted when unknown (zero) for legacy/fake producers.
	Version     int64       `json:"version,omitempty"`
	Status      string      `json:"status"`
	Timestamp   time.Time   `json:"timestamp"`
	Driver      *DriverInfo `json:"driver,omitempty"`
	Pickup      *PlaceInfo  `json:"pickup,omitempty"`
	Dropoff     *PlaceInfo  `json:"dropoff,omitempty"`
	EtaSeconds  int         `json:"eta_seconds,omitempty"`
	CancelledBy string      `json:"cancelled_by,omitempty"`
	Fare        *FareInfo   `json:"fare,omitempty"`

	// Additive actuals on the completion event (migration 021,
	// api_plans/STATUS.md [tracking]). Omitted while absent so an
	// older client sees the payload it always did; a nil pointer means SQL NULL
	// ("no usable actual"), never a fabricated 0.
	ActualDurationS *int     `json:"actual_duration_s,omitempty"`
	ActualDistanceM *float64 `json:"actual_distance_m,omitempty"`

	// PaymentStatus is additive on the completion event (migration 027,
	// api_plans/STATUS.md [payments]). It mirrors the persisted
	// rides.payment_status (pending/paid/failed) so a connected client can show
	// a failed payment without an extra poll.
	PaymentStatus string `json:"payment_status,omitempty"`
	// CashPaymentReportedAt is additive on the rider-reported Cash payment
	// frame (migration 055): when the rider reported paying the driver directly.
	// Advisory only; it never changes payment_status.
	CashPaymentReportedAt *time.Time `json:"cash_payment_reported_at,omitempty"`
}

type DriverInfo struct {
	ID        string       `json:"id"`
	FirstName string       `json:"first_name"`
	PhotoURL  string       `json:"photo_url"`
	Rating    float64      `json:"rating"`
	Vehicle   *VehicleInfo `json:"vehicle"`
	Location  *LatLng      `json:"location"`
}

type VehicleInfo struct {
	Make        string `json:"make"`
	Model       string `json:"model"`
	Color       string `json:"color"`
	PlateNumber string `json:"plate_number"`
}

type PlaceInfo struct {
	Lat     float64 `json:"lat"`
	Lng     float64 `json:"lng"`
	Address string  `json:"address"`

	// Additive optional road-snapped coordinates
	// (api_plans/STATUS.md [routing]). Producers populate the pair from
	// the persisted ride pickup/dropoff snaps; nil (SQL NULL / estimate /
	// uncovered) omits both fields so legacy clients see the raw-only shape.
	// Finite/in-range validation is owned by producers/clients, not this leaf
	// wire type.
	SnappedLat *float64 `json:"snapped_lat,omitempty"`
	SnappedLng *float64 `json:"snapped_lng,omitempty"`
}

type LatLng struct {
	Lat     float64 `json:"lat"`
	Lng     float64 `json:"lng"`
	Heading float64 `json:"heading"`
}

type FareInfo struct {
	BaseFare        float64 `json:"base_fare"`
	DistanceFare    float64 `json:"distance_fare"`
	TimeFare        float64 `json:"time_fare"`
	SurgeMultiplier float64 `json:"surge_multiplier"`
	Total           float64 `json:"total"`

	// Additive [fare] identity/applied fields (defect 4 of the actuals review).
	// The driver app already reads `fare.currency` and `fare.grade_uplift_pct`
	// off the completion event (driver_app lib/core/ride/ride_update.dart:75-76);
	// before these fields the reads always resolved to null. currency/region_id
	// are empty for a legacy ride booked before migration 019;
	// GradeUpliftPct is the uplift APPLIED to the final distance leg (0 when the
	// route is flat or the card disables it, never a fabricated value).
	Currency       string  `json:"currency"`
	RegionID       string  `json:"region_id"`
	GradeUpliftPct float64 `json:"grade_uplift_pct"`
}

type DriverLocationData struct {
	RideID   string  `json:"ride_id"`
	DriverID string  `json:"driver_id"`
	Lat      float64 `json:"lat"`
	Lng      float64 `json:"lng"`
	Heading  float64 `json:"heading"`
	Speed    float64 `json:"speed"`

	// Additive proximity fields (api_plans/STATUS.md [arrival]
	// §2.4). Present only while the caller's active ride is status "accepted";
	// the legacy shape is unchanged otherwise (omitempty). DistanceToPickupM is
	// straight-line (haversine) metres to the pickup — deliberately not road
	// distance — and near_pickup is the hysteresis-gated "almost here" signal.
	// Nearby never changes ride.status.
	NearPickup        bool    `json:"near_pickup,omitempty"`
	DistanceToPickupM float64 `json:"distance_to_pickup_m,omitempty"`
}
