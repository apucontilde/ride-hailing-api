package model

import (
	"math"
	"time"
)

type Ride struct {
	ID         string  `db:"id" json:"id"`
	RiderID    string  `db:"rider_id" json:"rider_id"`
	DriverID   *string `db:"driver_id" json:"driver_id"`
	Status     string  `db:"status" json:"status"`
	PickupLat  float64 `db:"pickup_lat" json:"pickup_lat"`
	PickupLng  float64 `db:"pickup_lng" json:"pickup_lng"`
	DropoffLat float64 `db:"dropoff_lat" json:"dropoff_lat"`
	DropoffLng float64 `db:"dropoff_lng" json:"dropoff_lng"`
	// Additive road-edge snapped pickup/dropoff coordinates (migration 052,
	// api_plans/STATUS.md [routing]). Raw pickup/dropoff stay
	// authoritative for labels, receipts and request payloads; these are the
	// booking-time snapped road projections, persisted all-or-nothing across the
	// whole itinerary (covered non-estimate single-region route) and NULL
	// otherwise. Optional nullable wire fields: omitted when absent.
	PickupSnappedLat  *float64 `db:"pickup_snapped_lat" json:"pickup_snapped_lat,omitempty" extensions:"x-nullable"`
	PickupSnappedLng  *float64 `db:"pickup_snapped_lng" json:"pickup_snapped_lng,omitempty" extensions:"x-nullable"`
	DropoffSnappedLat *float64 `db:"dropoff_snapped_lat" json:"dropoff_snapped_lat,omitempty" extensions:"x-nullable"`
	DropoffSnappedLng *float64 `db:"dropoff_snapped_lng" json:"dropoff_snapped_lng,omitempty" extensions:"x-nullable"`
	PickupAddress     string   `db:"pickup_address" json:"pickup_address"`
	DropoffAddress    string   `db:"dropoff_address" json:"dropoff_address"`
	VehicleType       string   `db:"vehicle_type" json:"vehicle_type"`
	IdempotencyKey    string   `db:"idempotency_key" json:"-"`

	BaseFare        float64 `db:"base_fare" json:"base_fare"`
	DistanceFare    float64 `db:"distance_fare" json:"distance_fare"`
	TimeFare        float64 `db:"time_fare" json:"time_fare"`
	SurgeMultiplier float64 `db:"surge_multiplier" json:"surge_multiplier"`
	TotalFare       float64 `db:"total_fare" json:"total_fare"`

	// Fare audit (migration 019, api_plans/STATUS.md [fare]).
	// These snapshot WHICH region's card and WHICH card version priced the
	// ride, so stage 02 can recompute from the BOOKED card rather than the
	// current one. They are pointers because a ride booked before 019 (or one
	// whose region had no card) has SQL NULL: scanning NULL into a string would
	// fail. The fare_* DOUBLE columns above stay major currency units at this
	// JSON boundary; the audit columns are metadata, not money.
	FareRegionID *string `db:"fare_region_id" json:"fare_region_id"`
	FareRateID   *string `db:"fare_rate_id" json:"fare_rate_id"`
	FareCurrency *string `db:"fare_currency" json:"fare_currency"`
	// GradeUpliftPct is the climb uplift APPLIED to the charged distance leg,
	// as a fraction (0.12 == +12%). Like the money columns it holds the BOOKED
	// value until completion, then the value RECOMPUTED on the actual distance,
	// so a completed ride's `grade_uplift_pct` reconciles with its final
	// distance_fare. The booked snapshot is preserved in
	// QuotedGradeUpliftPct (migration 023).
	GradeUpliftPct *float64 `db:"grade_uplift_pct" json:"grade_uplift_pct"`
	// GradeAscentM is the RAW ascent the applied uplift was derived from
	// (migration 020). NULL means no uplift was applied (the fail-flat case),
	// never a fabricated 0; the same pointer discipline as the fare_* audit
	// columns.
	GradeAscentM *float64 `db:"grade_ascent_m" json:"grade_ascent_m"`

	// Actual trip actuals (migration 021, api_plans/STATUS.md [tracking]).
	// Both are pointers because SQL NULL means "no usable actual", never a
	// fabricated 0: a missing trace leaves ActualDistanceM nil and a missing
	// timestamp pair leaves ActualDurationS nil, and the later fare recompute
	// (stage 02) falls back to the booked values. They are additive JSON fields.
	ActualDurationS *int     `db:"actual_duration_s" json:"actual_duration_s"`
	ActualDistanceM *float64 `db:"actual_distance_m" json:"actual_distance_m"`

	// Payment lifecycle (migration 027,
	// api_plans/STATUS.md [payments]). PaymentMethodID points
	// at the rider's own rider_payment_methods row; nil is the Cash shape and
	// keeps legacy/no-method rides honest. PaymentMethodType is the explicit
	// method snapshot (cash/card/wallet; migration 051): Cash is "pay the
	// driver directly" and never carries a saved payment_method_id. It is
	// snapshotted from the selected saved method or explicit "cash" selection
	// so deleting a saved method later cannot rewrite history. PaymentStatus is
	// an accounting state of the ride and is never evidence that an external
	// provider captured a charge: paid is written only after a processor
	// success (or the assigned driver confirms Cash receipt), failed records a
	// declined/errored attempt plus a public-safe failure reason.
	PaymentMethodID *string `db:"payment_method_id" json:"payment_method_id"`
	// PaymentMethodType and PaymentStatus are enum-typed wire fields; omitempty
	// keeps a driver projection with an unknown/legacy value schema-valid by
	// omitting the key instead of emitting the invalid empty string.
	PaymentMethodType    string     `db:"payment_method_type" json:"payment_method_type,omitempty" enums:"cash,card,wallet"`
	PaymentStatus        string     `db:"payment_status" json:"payment_status,omitempty" enums:"pending,paid,failed"`
	PaymentPaidAt        *time.Time `db:"payment_paid_at" json:"payment_paid_at"`
	PaymentFailedAt      *time.Time `db:"payment_failed_at" json:"payment_failed_at"`
	PaymentFailureReason string     `db:"payment_failure_reason" json:"payment_failure_reason"`
	// CashPaymentReportedAt is the additive nullable advisory timestamp when
	// the owning rider reported paying the Cash fare directly (migration 055).
	// It is never settlement evidence: payment_status remains accounting truth
	// until the assigned driver confirms receipt.
	CashPaymentReportedAt *time.Time `db:"cash_payment_reported_at" json:"cash_payment_reported_at"`

	// Quote-vs-final split (migration 022,
	// api_plans/STATUS.md [fare]). On completion the
	// pre-completion money columns (BaseFare/…/TotalFare) are copied here and
	// then overwritten with the recomputed FINAL charge, so the plain money
	// columns always hold what the rider is charged and these hold what was
	// quoted. They are audit metadata and are deliberately hidden from the ride
	// JSON (`json:"-"`): the product decision shows the final charge only, never
	// a separate quoted line. NULL means "no quote was ever captured" (the ride
	// never completed, or predates migration 022), never a fabricated 0.
	QuotedBaseFare        *float64 `db:"quoted_base_fare" json:"-"`
	QuotedDistanceFare    *float64 `db:"quoted_distance_fare" json:"-"`
	QuotedTimeFare        *float64 `db:"quoted_time_fare" json:"-"`
	QuotedSurgeMultiplier *float64 `db:"quoted_surge_multiplier" json:"-"`
	QuotedTotalFare       *float64 `db:"quoted_total_fare" json:"-"`
	// QuotedGradeUpliftPct is the booked climb-uplift audit companion
	// (migration 023), captured at completion exactly like the quoted_* money
	// columns. Hidden from the wire; the applied value rides in GradeUpliftPct.
	QuotedGradeUpliftPct *float64 `db:"quoted_grade_uplift_pct" json:"-"`

	// Cancellation reason + fee snapshot (migration 046,
	// api_plans/STATUS.md [cancel]). CancellationFeeCents
	// is the authoritative integer-minor fee; legacy float mirrors are no
	// longer read or written (migration 048/049).
	CancelledBy                   string     `db:"cancelled_by" json:"cancelled_by"`
	CancellationReasonCode        string     `db:"cancellation_reason_code" json:"cancellation_reason_code"`
	CancellationReasonLabel       string     `db:"cancellation_reason_label" json:"cancellation_reason_label"`
	CancellationNote              string     `db:"cancellation_note" json:"cancellation_note"`
	CancellationFeeCents          int64      `db:"cancellation_fee_cents" json:"cancellation_fee_cents"`
	CancellationCurrency          string     `db:"cancellation_currency" json:"cancellation_currency"`
	CancellationFeePolicyID       *string    `db:"cancellation_fee_policy_id" json:"cancellation_fee_policy_id"`
	CancellationFeeWaiverReason   string     `db:"cancellation_fee_waiver_reason" json:"cancellation_fee_waiver_reason"`
	CancellationAssessedAt        *time.Time `db:"cancellation_assessed_at" json:"cancellation_assessed_at"`
	CancellationFeePolicySnapshot []byte     `db:"cancellation_fee_policy_snapshot" json:"-"`
	// FareTotalMinor is the booked integer-minor total used as the percentage
	// fee base when present (migration 043). Hidden from the ride JSON.
	FareTotalMinor *int64 `db:"fare_total_minor" json:"-"`

	// Fare breakdown snapshot columns (migration 043). Hidden from the ride
	// JSON; callers that need the breakdown read it through the explicit
	// FareTaxFeeRepo projection. Pointers/[]byte because the columns are
	// nullable and existing rows predate 043.
	FareMinorUnitExponent  *int16     `db:"fare_minor_unit_exponent" json:"-"`
	FareBaseMinor          *int64     `db:"fare_base_minor" json:"-"`
	FareDistanceMinor      *int64     `db:"fare_distance_minor" json:"-"`
	FareTimeMinor          *int64     `db:"fare_time_minor" json:"-"`
	FareSubtotalMinor      *int64     `db:"fare_subtotal_minor" json:"-"`
	FareTaxMinor           *int64     `db:"fare_tax_minor" json:"-"`
	FareTaxAddedMinor      *int64     `db:"fare_tax_added_minor" json:"-"`
	FareTaxIncludedMinor   *int64     `db:"fare_tax_included_minor" json:"-"`
	FareFeeMinor           *int64     `db:"fare_fee_minor" json:"-"`
	FareDiscountMinor      *int64     `db:"fare_discount_minor" json:"-"`
	FareRulesSnapshot      []byte     `db:"fare_rules_snapshot" json:"-"`
	FareBreakdownLines     []byte     `db:"fare_breakdown_lines" json:"-"`
	FareBreakdownUpdatedAt *time.Time `db:"fare_breakdown_updated_at" json:"-"`

	RequestedAt     *time.Time `db:"requested_at" json:"requested_at"`
	AcceptedAt      *time.Time `db:"accepted_at" json:"accepted_at"`
	DriverArrivedAt *time.Time `db:"driver_arrived_at" json:"driver_arrived_at"`
	StartedAt       *time.Time `db:"started_at" json:"started_at"`
	CompletedAt     *time.Time `db:"completed_at" json:"completed_at"`
	CancelledAt     *time.Time `db:"cancelled_at" json:"cancelled_at"`
	CreatedAt       time.Time  `db:"created_at" json:"created_at"`
	UpdatedAt       time.Time  `db:"updated_at" json:"updated_at"`
	// Version is the optimistic-concurrency version (migration 044). It is
	// incremented on every guarded ride mutation and echoed on reads so a
	// client can send expected_version/If-Match to avoid lost updates.
	Version int64 `db:"version" json:"version"`

	// Stops is the itinerary, written by CreateRide in the same transaction as
	// the ride row (migration 016). It is not a rides column, so it is hidden
	// from the ride JSON: the read endpoints expose it as a separate, additive
	// `stops` envelope instead, which cannot change the shape of `ride` for a
	// client that ignores it.
	Stops []RideStop `db:"-" json:"-"`
}

// RideTrackPoint is one driver location fix recorded while a ride was
// in_progress (migration 021). The sequence of points is the raw trace the
// actual driven distance is summed from; it also carries the driven polyline
// should a later stage expose it. RecordedAt is server receive time.
type RideTrackPoint struct {
	ID         string    `db:"id" json:"id"`
	RideID     string    `db:"ride_id" json:"ride_id"`
	Lat        float64   `db:"lat" json:"lat"`
	Lng        float64   `db:"lng" json:"lng"`
	RecordedAt time.Time `db:"recorded_at" json:"recorded_at"`
}

type RideEvent struct {
	ID         string    `db:"id" json:"id"`
	RideID     string    `db:"ride_id" json:"ride_id"`
	FromStatus string    `db:"from_status" json:"from_status"`
	ToStatus   string    `db:"to_status" json:"to_status"`
	Actor      string    `db:"actor" json:"actor"`
	Reason     string    `db:"reason" json:"reason"`
	CreatedAt  time.Time `db:"created_at" json:"created_at"`
}

type Rating struct {
	ID        string    `db:"id" json:"id"`
	RideID    string    `db:"ride_id" json:"ride_id"`
	RaterRole string    `db:"rater_role" json:"rater_role"`
	RaterID   string    `db:"rater_id" json:"rater_id"`
	RateeID   string    `db:"ratee_id" json:"ratee_id"`
	Score     int       `db:"score" json:"score"`
	Comment   string    `db:"comment" json:"comment"`
	CreatedAt time.Time `db:"created_at" json:"created_at"`
}

type RiderPreference struct {
	UserID string `db:"user_id" json:"user_id"`
	Key    string `db:"key" json:"key"`
	Value  string `db:"value" json:"value"`
}

// RideStop kinds. `Stop` is an intermediate waypoint; `Destination` is the
// final one and is always the highest Sequence. The final destination is
// mirrored into rides.dropoff_lat/lng/address, which stays authoritative for
// the routing, fare and receipt paths.
const (
	StopKind        = "stop"
	DestinationKind = "destination"
)

// RideStop progress statuses (migration 048,
// api_plans/STATUS.md [rides]). Intermediate stops start pending
// and transition once to passed with passed_at set; the destination sentinel
// stays pending/passed_at nil and is excluded by kind.
const (
	RideStopStatusPending = "pending"
	RideStopStatusPassed  = "passed"
)

// RideStop is one ordered waypoint of a ride (migrations 016/048). Sequence is
// 1-based and unique per ride; Stops is the itinerary in visit order with the
// final DestinationKind last. Status is pending|passed and PassedAt is nil
// until passed.
type RideStop struct {
	ID       string  `db:"id" json:"id"`
	RideID   string  `db:"ride_id" json:"ride_id"`
	Sequence int     `db:"sequence" json:"sequence"`
	Kind     string  `db:"kind" json:"kind"`
	Lat      float64 `db:"lat" json:"lat"`
	Lng      float64 `db:"lng" json:"lng"`
	// Additive road-edge snapped coordinates (migration 052,
	// api_plans/STATUS.md [routing]). Optional nullable pair; the
	// destination sentinel mirrors rides.dropoff_snapped_lat/lng. Omitted when
	// absent (estimates / uncovered itinerary / legacy rows).
	SnappedLat *float64   `db:"snapped_lat" json:"snapped_lat,omitempty" extensions:"x-nullable"`
	SnappedLng *float64   `db:"snapped_lng" json:"snapped_lng,omitempty" extensions:"x-nullable"`
	Address    string     `db:"address" json:"address"`
	Status     string     `db:"status" json:"status" enums:"pending,passed"`
	PassedAt   *time.Time `db:"passed_at" json:"passed_at"`
	CreatedAt  time.Time  `db:"created_at" json:"created_at"`
	UpdatedAt  time.Time  `db:"updated_at" json:"updated_at"`
}

// ValidSnappedPair reports whether lat/lng are both present, finite, inside
// the WGS84 range and not the (0, 0) placeholder. Persisted snap columns are
// pair/range checked by migration 052; this guard keeps malformed/placeholder
// in-memory/test values from being treated as a usable snap, matching the
// shared client contract (mapkit isValidSnapPair rejects the same placeholder).
func ValidSnappedPair(lat, lng *float64) bool {
	if lat == nil || lng == nil {
		return false
	}
	if *lat == 0 && *lng == 0 {
		return false
	}
	return validCoordinate(*lat, *lng)
}

func validCoordinate(lat, lng float64) bool {
	if math.IsNaN(lat) || math.IsInf(lat, 0) || math.IsNaN(lng) || math.IsInf(lng, 0) {
		return false
	}
	return lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180
}

// SnappedPickup returns the persisted snapped pickup pair when valid.
func (r *Ride) SnappedPickup() (lat, lng float64, ok bool) {
	if r == nil || !ValidSnappedPair(r.PickupSnappedLat, r.PickupSnappedLng) {
		return 0, 0, false
	}
	return *r.PickupSnappedLat, *r.PickupSnappedLng, true
}

// SnappedDropoff returns the persisted snapped dropoff pair when valid.
func (r *Ride) SnappedDropoff() (lat, lng float64, ok bool) {
	if r == nil || !ValidSnappedPair(r.DropoffSnappedLat, r.DropoffSnappedLng) {
		return 0, 0, false
	}
	return *r.DropoffSnappedLat, *r.DropoffSnappedLng, true
}

// EffectivePickup returns the snapped pickup when valid, else the raw pickup.
// Arrival geofence/nearby and dispatch/offer routes use this anchor.
func (r *Ride) EffectivePickup() (lat, lng float64) {
	if lat, lng, ok := r.SnappedPickup(); ok {
		return lat, lng
	}
	if r == nil {
		return 0, 0
	}
	return r.PickupLat, r.PickupLng
}

// EffectiveDropoff returns the snapped dropoff when valid, else the raw dropoff.
func (r *Ride) EffectiveDropoff() (lat, lng float64) {
	if lat, lng, ok := r.SnappedDropoff(); ok {
		return lat, lng
	}
	if r == nil {
		return 0, 0
	}
	return r.DropoffLat, r.DropoffLng
}

// SnappedPoint returns the persisted snapped stop pair when valid.
func (s *RideStop) SnappedPoint() (lat, lng float64, ok bool) {
	if s == nil || !ValidSnappedPair(s.SnappedLat, s.SnappedLng) {
		return 0, 0, false
	}
	return *s.SnappedLat, *s.SnappedLng, true
}

// EffectivePoint returns the snapped stop point when valid, else the raw stop.
func (s *RideStop) EffectivePoint() (lat, lng float64) {
	if lat, lng, ok := s.SnappedPoint(); ok {
		return lat, lng
	}
	if s == nil {
		return 0, 0
	}
	return s.Lat, s.Lng
}
