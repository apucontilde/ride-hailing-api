package repository

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jmoiron/sqlx"
	"github.com/lib/pq"

	"ride-hailing-api/internal/cursor"
	"ride-hailing-api/internal/model"
)

// rideColumns is the explicit projection used whenever a rides row is scanned
// into model.Ride. Do not use SELECT *: a migration that adds a rides column
// without a matching model.Ride db tag would otherwise make every ride read
// fail at scan time (sqlx strict mapping).
const rideColumns = `id, rider_id, driver_id, status, pickup_lat, pickup_lng,
	dropoff_lat, dropoff_lng, pickup_snapped_lat, pickup_snapped_lng,
	dropoff_snapped_lat, dropoff_snapped_lng, pickup_address, dropoff_address, vehicle_type,
	idempotency_key, base_fare, distance_fare, time_fare, surge_multiplier,
	total_fare, requested_at, accepted_at, driver_arrived_at, started_at,
	completed_at, cancelled_at, created_at, updated_at, fare_region_id,
	fare_rate_id, fare_currency, grade_uplift_pct, grade_ascent_m,
	actual_duration_s, actual_distance_m, quoted_base_fare, quoted_distance_fare,
	quoted_time_fare, quoted_surge_multiplier, quoted_total_fare,
	quoted_grade_uplift_pct, payment_method_id, payment_method_type, payment_status, payment_paid_at,
	payment_failed_at, payment_failure_reason, cash_payment_reported_at, fare_minor_unit_exponent,
	fare_base_minor, fare_distance_minor, fare_time_minor, fare_subtotal_minor,
	fare_tax_minor, fare_tax_added_minor, fare_tax_included_minor, fare_fee_minor,
	fare_discount_minor, fare_total_minor, fare_rules_snapshot,
	fare_breakdown_lines, fare_breakdown_updated_at, version, cancelled_by,
	cancellation_reason_code, cancellation_reason_label, cancellation_note,
	cancellation_fee_cents, cancellation_currency, cancellation_fee_policy_id,
	cancellation_fee_policy_snapshot, cancellation_fee_waiver_reason,
	cancellation_assessed_at`

type RideRepository interface {
	CreateRide(ride *model.Ride) error
	FindByID(id string) (*model.Ride, error)
	FindStopsByRideID(rideID string) ([]model.RideStop, error)
	FindStopsByRideIDs(rideIDs []string) (map[string][]model.RideStop, error)
	ReplaceDestination(rideID string, dest model.RideStop) error
	FindCurrentRideByRider(riderID string) (*model.Ride, error)
	FindCurrentRideByDriver(driverID string) (*model.Ride, error)
	// FindRidesByRider and FindRidesByDriver return one cursor-paginated page
	// of history ordered (created_at DESC, id DESC). key is the decoded
	// position of the last row of the previous page (nil for the first page).
	// The boolean result reports whether another page exists; no COUNT/OFFSET
	// query is performed.
	FindRidesByRider(riderID string, limit int, key *cursor.Key) ([]model.Ride, bool, error)
	FindRidesByDriver(driverID string, limit int, key *cursor.Key) ([]model.Ride, bool, error)
	// UpdateRideStatusFrom is the conditional status transition
	// (api_plans/api_plans/STATUS.md [rides]): it updates only when the ride
	// is still in one of expectedFrom and reports whether this caller won. A
	// false result is a lost race/idempotent outcome, never a silent overwrite.
	UpdateRideStatusFrom(rideID string, expectedFrom []string, status string, timestamp *time.Time) (bool, error)
	// Actuals (migration 021, api_plans/STATUS.md [tracking]).
	InsertRideTrackPoint(rideID string, lat, lng float64, at time.Time) error
	FindRideTrackPoints(rideID string) ([]model.RideTrackPoint, error)
	SetRideActuals(rideID string, durationS *int, distanceM *float64) error
	// FinalizeRideFare captures the current money columns AND the booked climb
	// uplift as the quote and overwrites them with the recomputed final charge
	// (migrations 022/023,
	// api_plans/STATUS.md [fare]). gradeUpliftPct is
	// the uplift APPLIED to the final distance leg (nil for a legacy ride with
	// no uplift); the booked value is preserved in quoted_grade_uplift_pct. It
	// is once-only: the UPDATE is guarded on quoted_total_fare IS NULL, so a
	// second call is a no-op that reports finalized=false. That guard is what
	// makes finalization idempotent even if two completions race the service's
	// status machine.
	FinalizeRideFare(rideID string, baseFare, distanceFare, timeFare, totalFare float64, gradeUpliftPct *float64) (finalized bool, err error)
	// Payment lifecycle (migration 027,
	// api_plans/STATUS.md [payments]).
	//
	// UpdateRidePaymentMethodForRider locks the ride row, enforces ownership +
	// allowed status + no active payment attempt + method ownership, then
	// updates and resets the payment lifecycle atomically (clearing any prior
	// paid/failed timestamps/reason). UpdateRidePaymentStatus persists a
	// terminal outcome: paid writes paid_at and clears failures; failed writes
	// failed_at + the public reason; pending clears both and the reason.
	UpdateRidePaymentMethodForRider(ctx context.Context, req UpdateRidePaymentMethodRequest) (*model.Ride, error)
	UpdateRidePaymentStatus(rideID, status, reason string, at time.Time) error
	AssignDriver(rideID, driverID string) error
	CreateEvent(event *model.RideEvent) error
	CreateRating(rating *model.Rating) error
	// FindRatingsByRater returns one cursor-paginated page of a rater's
	// submitted ratings ordered (created_at DESC, id DESC). key is nil on the
	// first page; the boolean result reports whether another page exists.
	FindRatingsByRater(raterID, raterRole, rideID string, limit int, key *cursor.Key) ([]model.Rating, bool, error)
	FindVehicleByDriverID(driverID string) (*model.DriverVehicle, error)
}

var _ RideRepository = (*RideRepo)(nil)

// UpdateRidePaymentMethodRequest is the locked payment-method update contract.
// ExpectedVersion, when non-nil, guards the write against a stale ride version
// and increments rides.version; a mismatch returns a typed stale-version
// conflict (409). Nil preserves the pre-044 locked transaction behaviour.
type UpdateRidePaymentMethodRequest struct {
	RideID          string
	RiderID         string
	PaymentMethodID *string
	// PaymentMethodType is the explicit selection: "cash" selects Cash (with
	// PaymentMethodID nil); "" with a PaymentMethodID selects that saved method
	// and snapshots its actual card/wallet type. Any other combination is
	// rejected by validation before reaching the repository.
	PaymentMethodType string
	ExpectedVersion   *int64
}

// RideStopSnap is the snapped coordinate pair for one intermediate ride stop,
// keyed by its 1-based sequence (migration 052).
type RideStopSnap struct {
	Sequence   int
	SnappedLat *float64
	SnappedLng *float64
}

// DestinationChange is the whole-itinerary destination-change write: the new
// destination scalars/stop row plus the all-or-nothing snapped coordinates
// re-derived from the stored raw itinerary. Pickup/Dropoff snapped pairs and
// every intermediate StopSnaps entry are persisted atomically with the ride
// row and its destination sentinel in one transaction/version bump. Missing or
// partial snaps are normalized to "clear all snaps".
type DestinationChange struct {
	Destination       model.RideStop
	PickupSnappedLat  *float64
	PickupSnappedLng  *float64
	DropoffSnappedLat *float64
	DropoffSnappedLng *float64
	StopSnaps         []RideStopSnap
}

// RideTransitionRequest is the shared expected-state transition contract for
// rides (api_plans/STATUS.md [consistency]): the
// UPDATE only matches a ride still in ExpectedFrom (and optional
// ExpectedVersion), bumps rides.version, and enqueues OutboxEvents in the same
// transaction so an event exists iff the transition committed.
type RideTransitionRequest struct {
	RideID          string
	ExpectedFrom    []string
	ToStatus        string
	Timestamp       *time.Time
	ExpectedVersion *int64
	OutboxEvents    []model.OutboxEvent
}

type RideRepo struct {
	db *sqlx.DB
}

// StopProgressRepository is the atomic stop-progression capability
// (migration 048, api_plans/STATUS.md [rides]). It is an
// optional capability so existing db-less RideRepository fakes keep compiling;
// the production *RideRepo and the test MockRideRepo implement it.
//
// PassRideStop locks the ride row, requires status in_progress, and transitions
// only the next pending intermediate stop in sequence order from pending to
// passed (passed_at=NOW()) without touching rides.version. Repeat on an
// already-passed stop returns (stop, false, nil); out-of-order, destination,
// missing sequences and non-in_progress rides return ErrConflict.
type StopProgressRepository interface {
	PassRideStop(rideID string, sequence int) (*model.RideStop, bool, error)
}

var _ StopProgressRepository = (*RideRepo)(nil)

func NewRideRepo(db *sqlx.DB) *RideRepo {
	return &RideRepo{db: db}
}

// CreateRide inserts the ride and its itinerary (ride.Stops, migration 016) in
// ONE transaction.
//
// The stops are not an audit row: a ride whose itinerary failed to persist
// would route and bill a trip the rider never asked for, so a stop failure has
// to undo the ride rather than be logged and forgotten. An empty Stops is the
// pre-016 shape and writes only the rides row.
// CreateRide inserts the ride and its itinerary as ONE unit.
//
// There is deliberately no "no stops, no transaction" shortcut: a ride row and
// its ride_stops rows must never disagree, and a second code path would also
// mean a second error taxonomy (the bare insert returns the raw driver error
// while this one classifies it through wrapDB), so the same logical failure
// could answer 500 without stops and 409 with them.
func (r *RideRepo) CreateRide(ride *model.Ride) error {
	tx, err := r.db.BeginTxx(context.Background(), nil)
	if err != nil {
		return wrapDB("begin ride transaction", err)
	}
	defer func() { _ = tx.Rollback() }() // no-op once Commit has succeeded

	// Mirror migration 051's NOT NULL method snapshot for direct repository
	// callers/tests (the service always supplies the explicit selection): an
	// empty snapshot defaults like the DB/MockRideRepo instead of violating the
	// CHECK constraint.
	if ride.PaymentMethodType == "" {
		if ride.PaymentMethodID != nil {
			ride.PaymentMethodType = model.PaymentMethodTypeCard
		} else {
			ride.PaymentMethodType = model.PaymentMethodTypeCash
		}
	}

	query := `
		INSERT INTO rides (rider_id, pickup_lat, pickup_lng, dropoff_lat, dropoff_lng,
			pickup_address, dropoff_address, vehicle_type, idempotency_key, status, requested_at,
			base_fare, distance_fare, time_fare, surge_multiplier, total_fare,
			fare_region_id, fare_rate_id, fare_currency, grade_uplift_pct, grade_ascent_m,
			payment_method_id, payment_method_type,
			pickup_snapped_lat, pickup_snapped_lng, dropoff_snapped_lat, dropoff_snapped_lng)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'pending', NOW(),
			$10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21,
			$22, $23, $24, $25)
		RETURNING id, status, payment_method_type, payment_status, created_at, updated_at`
	if err := tx.QueryRow(query, ride.RiderID, ride.PickupLat, ride.PickupLng,
		ride.DropoffLat, ride.DropoffLng, ride.PickupAddress, ride.DropoffAddress,
		ride.VehicleType, ride.IdempotencyKey,
		ride.BaseFare, ride.DistanceFare, ride.TimeFare, ride.SurgeMultiplier, ride.TotalFare,
		ride.FareRegionID, ride.FareRateID, ride.FareCurrency, ride.GradeUpliftPct, ride.GradeAscentM,
		ride.PaymentMethodID, ride.PaymentMethodType,
		ride.PickupSnappedLat, ride.PickupSnappedLng, ride.DropoffSnappedLat, ride.DropoffSnappedLng).
		Scan(&ride.ID, &ride.Status, &ride.PaymentMethodType, &ride.PaymentStatus, &ride.CreatedAt, &ride.UpdatedAt); err != nil {
		return wrapDB("create ride", err)
	}

	for i := range ride.Stops {
		stop := &ride.Stops[i]
		stop.RideID = ride.ID
		if err := tx.QueryRow(`
			INSERT INTO ride_stops (ride_id, sequence, kind, lat, lng, snapped_lat, snapped_lng, address)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
			RETURNING id, status, passed_at, created_at, updated_at`,
			stop.RideID, stop.Sequence, stop.Kind, stop.Lat, stop.Lng,
			stop.SnappedLat, stop.SnappedLng, stop.Address).
			Scan(&stop.ID, &stop.Status, &stop.PassedAt, &stop.CreatedAt, &stop.UpdatedAt); err != nil {
			return wrapDB("create ride stop", err)
		}
	}

	if err := tx.Commit(); err != nil {
		return wrapDB("commit ride transaction", err)
	}
	if ride.Version == 0 {
		ride.Version = 1
	}
	return nil
}

// FindStopsByRideID returns the ride's itinerary in visit order. A ride with no
// stops yields an empty slice, never nil, so callers can range over it.
func (r *RideRepo) FindStopsByRideID(rideID string) ([]model.RideStop, error) {
	// Initialized, never nil: a ride with no itinerary must still encode as
	// "stops": [] and not "stops": null, or every client needs a nil check to
	// tell "no stops" from "not loaded".
	stops := []model.RideStop{}
	if err := r.db.Select(&stops, `
		SELECT id, ride_id, sequence, kind, lat, lng, snapped_lat, snapped_lng,
		       address, status, passed_at, created_at, updated_at
		FROM ride_stops WHERE ride_id = $1 ORDER BY sequence`, rideID); err != nil {
		return nil, wrapDB("load ride stops", err)
	}
	return stops, nil
}

// FindStopsByRideIDs is the batched form used by GET /rides/history, so a page
// of rides costs ONE query instead of one per ride (an N+1 on a 50-row page is
// 50 round-trips on the rider's most-polled screen).
//
// Every requested ride gets an entry, empty slice included, so a caller can
// index the map without a presence check. An empty input answers an empty map
// without touching the database — sqlx would otherwise build an invalid
// `IN ()` statement.
func (r *RideRepo) FindStopsByRideIDs(rideIDs []string) (map[string][]model.RideStop, error) {
	byRide := make(map[string][]model.RideStop, len(rideIDs))
	if len(rideIDs) == 0 {
		return byRide, nil
	}
	for _, id := range rideIDs {
		byRide[id] = []model.RideStop{}
	}

	query := `SELECT id, ride_id, sequence, kind, lat, lng, snapped_lat, snapped_lng,
		       address, status, passed_at, created_at, updated_at
		FROM ride_stops WHERE ride_id = ANY($1) ORDER BY ride_id, sequence`

	var rows []struct {
		ID         string     `db:"id"`
		RideID     string     `db:"ride_id"`
		Sequence   int        `db:"sequence"`
		Kind       string     `db:"kind"`
		Lat        float64    `db:"lat"`
		Lng        float64    `db:"lng"`
		SnappedLat *float64   `db:"snapped_lat"`
		SnappedLng *float64   `db:"snapped_lng"`
		Address    string     `db:"address"`
		Status     string     `db:"status"`
		PassedAt   *time.Time `db:"passed_at"`
		CreatedAt  time.Time  `db:"created_at"`
		UpdatedAt  time.Time  `db:"updated_at"`
	}
	if err := r.db.Select(&rows, query, pq.Array(rideIDs)); err != nil {
		return nil, wrapDB("load ride stops", err)
	}
	for _, row := range rows {
		byRide[row.RideID] = append(byRide[row.RideID], model.RideStop{
			ID: row.ID, RideID: row.RideID, Sequence: row.Sequence, Kind: row.Kind,
			Lat: row.Lat, Lng: row.Lng,
			SnappedLat: row.SnappedLat, SnappedLng: row.SnappedLng,
			Address: row.Address,
			Status:  row.Status, PassedAt: row.PassedAt,
			CreatedAt: row.CreatedAt, UpdatedAt: row.UpdatedAt,
		})
	}
	return byRide, nil
}

// PassRideStop atomically marks the next pending intermediate stop for rideID
// at sequence as passed. The ride row is locked FOR UPDATE so a concurrent
// completion/cancel and a concurrent pass (manual or geofence) serialize
// through CAS semantics: only one winner transitions, and a repeat on an
// already-passed stop is an idempotent no-op. It never updates rides, so
// rides.version is untouched.
func (r *RideRepo) PassRideStop(rideID string, sequence int) (*model.RideStop, bool, error) {
	ctx := context.Background()
	tx, err := r.db.BeginTxx(ctx, nil)
	if err != nil {
		return nil, false, wrapDB("begin stop pass transaction", err)
	}
	defer func() { _ = tx.Rollback() }()

	var rideStatus string
	if lockErr := tx.GetContext(ctx, &rideStatus, `SELECT status FROM rides WHERE id=$1 FOR UPDATE`, rideID); lockErr != nil {
		if errors.Is(lockErr, sql.ErrNoRows) {
			return nil, false, fmt.Errorf("pass ride stop: %w: %w", ErrNotFound, sql.ErrNoRows)
		}
		return nil, false, wrapDB("lock ride for stop pass", lockErr)
	}
	if rideStatus != "in_progress" {
		return nil, false, fmt.Errorf("pass ride stop: %w: status=%s", ErrConflict, rideStatus)
	}

	stop := &model.RideStop{}
	err = tx.GetContext(ctx, stop, `
		SELECT id, ride_id, sequence, kind, lat, lng, snapped_lat, snapped_lng,
		       address, status, passed_at, created_at, updated_at
		FROM ride_stops WHERE ride_id=$1 AND sequence=$2 FOR UPDATE`, rideID, sequence)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, false, fmt.Errorf("pass ride stop: %w: sequence=%d", ErrConflict, sequence)
		}
		return nil, false, wrapDB("load target ride stop", err)
	}
	if stop.Kind != model.StopKind {
		return nil, false, fmt.Errorf("pass ride stop: %w: destination sentinel", ErrConflict)
	}
	if stop.Status == model.RideStopStatusPassed {
		return stop, false, nil
	}

	var earlierPending bool
	if checkErr := tx.GetContext(ctx, &earlierPending, `
		SELECT EXISTS(
			SELECT 1 FROM ride_stops
			WHERE ride_id=$1 AND kind='stop' AND status='pending' AND sequence < $2
		)`, rideID, sequence); checkErr != nil {
		return nil, false, wrapDB("check earlier pending ride stops", checkErr)
	}
	if earlierPending {
		return nil, false, fmt.Errorf("pass ride stop: %w: sequence=%d is out of order", ErrConflict, sequence)
	}

	updated := &model.RideStop{}
	err = tx.GetContext(ctx, updated, `
		UPDATE ride_stops
		SET status='passed', passed_at=NOW(), updated_at=NOW()
		WHERE id=$1 AND status='pending'
		RETURNING id, ride_id, sequence, kind, lat, lng, snapped_lat, snapped_lng,
		          address, status, passed_at, created_at, updated_at`,
		stop.ID)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, false, fmt.Errorf("pass ride stop: %w: concurrent stop update", ErrConflict)
		}
		return nil, false, wrapDB("pass ride stop", err)
	}

	if err := tx.Commit(); err != nil {
		return nil, false, wrapDB("commit stop pass transaction", err)
	}
	return updated, true, nil
}

// ReplaceDestination changes a ride's final destination: the rides.dropoff_*
// scalars (authoritative for routing, fare and receipt) and the itinerary's
// kind='destination' row move together or not at all. It carries no snapped
// route outcome, so all persisted snapped columns are cleared (all-or-nothing).
//
// dest.Sequence and dest.Kind are ignored — the destination is always the last
// waypoint and always kind='destination'. A ride whose itinerary has no
// destination row yet (one created before 016, or with only intermediate
// stops) gets one appended after the current last stop.
//
// The rides row is written FIRST so a missing ride answers ErrNotFound instead
// of tripping the ride_id foreign key, which wrapDB would report as a conflict.
//
// It is a conditional write: only an open ride (pending/accepted/
// driver_arrived/in_progress) can be modified, and rides.version is checked
// when expectedVersion is supplied and bumped on every successful write. A
// zero-row write for an existing ride is a typed conflict (409), never a
// silent overwrite of a cancelled/completed ride or a lost update.
func (r *RideRepo) ReplaceDestination(rideID string, dest model.RideStop) error {
	_, err := r.ReplaceDestinationWithSnaps(context.Background(), rideID, nil,
		DestinationChange{Destination: dest})
	return err
}

// ReplaceDestinationIfVersion is ReplaceDestination with an optional expected
// rides.version. It returns the committed ride row (including the bumped
// version and database updated_at). Because it carries no snap outcome it
// clears all persisted snapped coordinates.
func (r *RideRepo) ReplaceDestinationIfVersion(ctx context.Context, rideID string, expectedVersion *int64, dest model.RideStop) (*model.Ride, error) {
	return r.ReplaceDestinationWithSnaps(ctx, rideID, expectedVersion, DestinationChange{Destination: dest})
}

// ReplaceDestinationWithSnaps is the atomic destination-change write used by
// the service (migration 052): the new destination scalars, the itinerary's
// destination sentinel, the whole itinerary's all-or-nothing snapped
// coordinates (pickup, intermediate stops, dropoff/sentinel) and the
// rides.version bump all commit together in ONE transaction. Partial/invalid
// snap outcomes are normalized to NULL across every column.
func (r *RideRepo) ReplaceDestinationWithSnaps(ctx context.Context, rideID string, expectedVersion *int64, change DestinationChange) (*model.Ride, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	change = normalizeDestinationChange(change)
	dest := change.Destination
	tx, err := r.db.BeginTxx(ctx, nil)
	if err != nil {
		return nil, wrapDB("begin destination transaction", err)
	}
	defer func() { _ = tx.Rollback() }()

	// Validate the stop-snap mapping against the actual intermediate stop rows
	// inside the transaction: it must map one-to-one to every kind='stop' row
	// (no missing stop, unknown sequence, or duplicate sequence). Any mismatch
	// clears ALL persisted snaps, preserving the all-or-nothing contract.
	var stopSeqs []int
	if qerr := tx.SelectContext(ctx, &stopSeqs, `
		SELECT sequence FROM ride_stops WHERE ride_id=$1 AND kind='stop' ORDER BY sequence`, rideID); qerr != nil {
		return nil, wrapDB("load intermediate stop sequences", qerr)
	}
	if !stopSnapMappingMatches(stopSeqs, change.StopSnaps) {
		change.PickupSnappedLat, change.PickupSnappedLng = nil, nil
		change.DropoffSnappedLat, change.DropoffSnappedLng = nil, nil
		change.StopSnaps = nil
	}

	query := `
		UPDATE rides
		SET dropoff_lat=$1, dropoff_lng=$2, dropoff_address=$3,
		    dropoff_snapped_lat=$4, dropoff_snapped_lng=$5,
		    pickup_snapped_lat=$6, pickup_snapped_lng=$7,
		    updated_at=NOW(), version=version+1
		WHERE id=$8
		  AND status IN ('pending', 'accepted', 'driver_arrived', 'in_progress')`
	args := []any{
		dest.Lat, dest.Lng, dest.Address,
		change.DropoffSnappedLat, change.DropoffSnappedLng,
		change.PickupSnappedLat, change.PickupSnappedLng,
		rideID,
	}
	if expectedVersion != nil {
		query += ` AND version=$9`
		args = append(args, *expectedVersion)
	}
	query += ` RETURNING *`

	updated := &model.Ride{}
	if qerr := tx.GetContext(ctx, updated, query, args...); qerr != nil {
		if errors.Is(qerr, sql.ErrNoRows) {
			var cur struct {
				Status  string `db:"status"`
				Version int64  `db:"version"`
			}
			selErr := tx.GetContext(ctx, &cur, `SELECT status, version FROM rides WHERE id=$1`, rideID)
			if errors.Is(selErr, sql.ErrNoRows) {
				return nil, fmt.Errorf("update ride destination: %w: %w", ErrNotFound, sql.ErrNoRows)
			}
			if selErr != nil {
				return nil, wrapDB("inspect ride destination state", selErr)
			}
			if expectedVersion != nil && cur.Version != *expectedVersion {
				return nil, staleVersionError("update ride destination")
			}
			return nil, fmt.Errorf("update ride destination: %w: status=%s", ErrConflict, cur.Status)
		}
		return nil, wrapDB("update ride destination", qerr)
	}

	res, err := tx.ExecContext(ctx, `
		UPDATE ride_stops
		SET lat=$1, lng=$2, address=$3, snapped_lat=$4, snapped_lng=$5, updated_at=NOW()
		WHERE ride_id=$6 AND kind='destination'`,
		dest.Lat, dest.Lng, dest.Address,
		change.DropoffSnappedLat, change.DropoffSnappedLng, rideID)
	if err != nil {
		return nil, wrapDB("update destination stop", err)
	}
	rows, err := res.RowsAffected()
	if err != nil {
		return nil, wrapDB("update destination stop", err)
	}
	if rows == 0 {
		// COALESCE keeps the append correct for a ride with no stops at all:
		// the aggregate still yields exactly one row.
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO ride_stops (ride_id, sequence, kind, lat, lng, snapped_lat, snapped_lng, address)
			SELECT $1, COALESCE(MAX(sequence), 0) + 1, 'destination', $2, $3, $4, $5, $6
			FROM ride_stops WHERE ride_id = $1`,
			rideID, dest.Lat, dest.Lng,
			change.DropoffSnappedLat, change.DropoffSnappedLng, dest.Address); err != nil {
			return nil, wrapDB("append destination stop", err)
		}
	}

	// Whole-itinerary all-or-nothing stop snapped columns: first clear every
	// intermediate stop's snapped pair, then apply the validated mapping. This
	// guarantees a stop omitted from the outcome cannot keep a stale snap.
	if _, err := tx.ExecContext(ctx, `
		UPDATE ride_stops SET snapped_lat=NULL, snapped_lng=NULL, updated_at=NOW()
		WHERE ride_id=$1 AND kind='stop'`, rideID); err != nil {
		return nil, wrapDB("clear intermediate stop snaps", err)
	}
	for _, stopSnap := range change.StopSnaps {
		res, uerr := tx.ExecContext(ctx, `
			UPDATE ride_stops SET snapped_lat=$1, snapped_lng=$2, updated_at=NOW()
			WHERE ride_id=$3 AND kind='stop' AND sequence=$4`,
			stopSnap.SnappedLat, stopSnap.SnappedLng, rideID, stopSnap.Sequence)
		if uerr != nil {
			return nil, wrapDB("update intermediate stop snaps", uerr)
		}
		affected, aerr := res.RowsAffected()
		if aerr != nil {
			return nil, wrapDB("update intermediate stop snaps", aerr)
		}
		if affected != 1 {
			return nil, wrapDB("update intermediate stop snaps",
				fmt.Errorf("sequence %d affected %d rows, want 1", stopSnap.Sequence, affected))
		}
	}

	if err := tx.Commit(); err != nil {
		return nil, wrapDB("commit destination transaction", err)
	}
	return updated, nil
}

// stopSnapMappingMatches reports whether snaps map one-to-one onto every
// intermediate stop sequence: the counts must match, every supplied sequence
// must be a known stop, and no sequence may repeat.
func stopSnapMappingMatches(stopSeqs []int, snaps []RideStopSnap) bool {
	if len(stopSeqs) != len(snaps) {
		return false
	}
	expected := make(map[int]bool, len(stopSeqs))
	for _, seq := range stopSeqs {
		expected[seq] = true
	}
	seen := make(map[int]bool, len(snaps))
	for _, snap := range snaps {
		if !expected[snap.Sequence] || seen[snap.Sequence] {
			return false
		}
		seen[snap.Sequence] = true
	}
	return len(seen) == len(expected)
}

// normalizeDestinationChange enforces the all-or-nothing snap contract before
// any SQL runs: the pickup/dropoff pairs and every intermediate stop pair must
// all be valid, otherwise every snap field is cleared. The stop mapping is also
// checked against the actual kind='stop' rows inside the transaction.
func normalizeDestinationChange(change DestinationChange) DestinationChange {
	allValid := model.ValidSnappedPair(change.PickupSnappedLat, change.PickupSnappedLng) &&
		model.ValidSnappedPair(change.DropoffSnappedLat, change.DropoffSnappedLng)
	if allValid {
		for _, snap := range change.StopSnaps {
			if !model.ValidSnappedPair(snap.SnappedLat, snap.SnappedLng) {
				allValid = false
				break
			}
		}
	}
	if !allValid {
		change.PickupSnappedLat, change.PickupSnappedLng = nil, nil
		change.DropoffSnappedLat, change.DropoffSnappedLng = nil, nil
		change.StopSnaps = nil
	}
	return change
}

func (r *RideRepo) FindByID(id string) (*model.Ride, error) {
	ride := &model.Ride{}
	err := r.db.Get(ride, "SELECT "+rideColumns+" FROM rides WHERE id = $1", id)
	if err != nil {
		return nil, wrapDB("load ride", err)
	}
	return ride, nil
}

func (r *RideRepo) FindCurrentRideByRider(riderID string) (*model.Ride, error) {
	ride := &model.Ride{}
	err := r.db.Get(ride, `
		SELECT `+rideColumns+` FROM rides
		WHERE rider_id = $1 AND status IN ('pending', 'accepted', 'driver_arrived', 'in_progress')
		ORDER BY created_at DESC LIMIT 1`, riderID)
	if err != nil {
		return nil, wrapDB("load active ride", err)
	}
	return ride, nil
}

func (r *RideRepo) FindCurrentRideByDriver(driverID string) (*model.Ride, error) {
	ride := &model.Ride{}
	err := r.db.Get(ride, `
		SELECT `+rideColumns+` FROM rides
		WHERE driver_id = $1 AND status IN ('accepted', 'driver_arrived', 'in_progress')
		ORDER BY created_at DESC LIMIT 1`, driverID)
	if err != nil {
		return nil, wrapDB("load active ride", err)
	}
	return ride, nil
}

func normalizeHistoryLimit(limit int) int {
	if limit <= 0 {
		return cursor.DefaultLimit
	}
	if limit > cursor.MaxLimit {
		return cursor.MaxLimit
	}
	return limit
}

// findRidesByOwner runs the shared keyset query for rider or driver history.
// ownerColumn is one of the two fixed literals below, never request input.
func (r *RideRepo) findRidesByOwner(ownerColumn, ownerID, op string, limit int, key *cursor.Key) ([]model.Ride, bool, error) {
	limit = normalizeHistoryLimit(limit)
	args := []any{ownerID}
	filter := ""
	if key != nil {
		if err := cursor.ValidateUUIDID(key.ID); err != nil {
			return nil, false, err
		}
		args = append(args, key.CreatedAt.UTC(), strings.TrimSpace(key.ID))
		filter = fmt.Sprintf(" AND (created_at, id) < ($%d, $%d::uuid)", len(args)-1, len(args))
	}
	args = append(args, limit+1)
	query := fmt.Sprintf(`SELECT `+rideColumns+` FROM rides WHERE %s = $1%s ORDER BY created_at DESC, id DESC LIMIT $%d`,
		ownerColumn, filter, len(args))

	rides := []model.Ride{}
	if err := r.db.Select(&rides, query, args...); err != nil {
		return nil, false, wrapDB(op, err)
	}
	hasMore := len(rides) > limit
	if hasMore {
		rides = rides[:limit]
	}
	return rides, hasMore, nil
}

func (r *RideRepo) FindRidesByRider(riderID string, limit int, key *cursor.Key) ([]model.Ride, bool, error) {
	return r.findRidesByOwner("rider_id", riderID, "load rides by rider", limit, key)
}

func (r *RideRepo) FindRidesByDriver(driverID string, limit int, key *cursor.Key) ([]model.Ride, bool, error) {
	return r.findRidesByOwner("driver_id", driverID, "load rides by driver", limit, key)
}

// rideStatusTimestampColumn maps a ride status to the rides column that records
// when it was entered. It returns "" for a status with no timestamp column.
//
// The set is a fixed switch, never a column name built from input: status is
// caller-supplied (and, for no_driver_available, arrives from dispatch), so
// deriving an identifier from it would be an injection seam.
func rideStatusTimestampColumn(status string) string {
	switch status {
	case "accepted":
		return "accepted_at"
	case "driver_arrived":
		return "driver_arrived_at"
	case "in_progress":
		return "started_at"
	case "completed":
		return "completed_at"
	case "cancelled":
		return "cancelled_at"
	default:
		return ""
	}
}

// updateRideStatusQuery builds the parameterised UPDATE for one status with no
// string interpolation. withTimestamp reports whether $2 is the timestamp (and
// $3 the id); without a timestamp column the id is $2.
//
// A status with no timestamp column (no_driver_available, pending, or any future
// value) must omit the column entirely: the old unconditional Sprintf emitted
// `SET status=$1, =$2, ...`, which Postgres rejects. Unknown values fall through
// here safely because the rides CHECK constraint rejects them anyway.
func updateRideStatusQuery(status string) (query string, withTimestamp bool) {
	col := rideStatusTimestampColumn(status)
	if col == "" {
		return "UPDATE rides SET status=$1, updated_at=NOW() WHERE id=$2", false
	}
	return fmt.Sprintf(
		"UPDATE rides SET status=$1, %s=$2, updated_at=NOW() WHERE id=$3",
		col,
	), true
}

func (r *RideRepo) UpdateRideStatus(rideID, status string, timestamp *time.Time) error {
	now := timestamp
	if now == nil {
		t := time.Now()
		now = &t
	}

	query, withTimestamp := updateRideStatusQuery(status)
	var err error
	if withTimestamp {
		_, err = r.db.Exec(query, status, *now, rideID)
	} else {
		_, err = r.db.Exec(query, status, rideID)
	}
	return wrapDB("update ride status", err)
}

// updateRideStatusFromQuery is the expected-state conditional counterpart of
// updateRideStatusQuery: it keeps the same fixed column switch and appends
// `AND status = ANY($expected)` so only one caller can win a transition. The
// no-timestamp-column form for statuses such as no_driver_available is
// preserved exactly (bug #26).
func updateRideStatusFromQuery(status string) (query string, withTimestamp bool) {
	col := rideStatusTimestampColumn(status)
	if col == "" {
		return "UPDATE rides SET status=$1, updated_at=NOW() WHERE id=$2 AND status = ANY($3)", false
	}
	return fmt.Sprintf(
		"UPDATE rides SET status=$1, %s=$2, updated_at=NOW() WHERE id=$3 AND status = ANY($4)",
		col,
	), true
}

func (r *RideRepo) UpdateRideStatusFrom(rideID string, expectedFrom []string, status string, timestamp *time.Time) (bool, error) {
	if len(expectedFrom) == 0 {
		return false, fmt.Errorf("update ride status from: expectedFrom must not be empty")
	}
	now := timestamp
	if now == nil {
		t := time.Now()
		now = &t
	}
	query, withTimestamp := updateRideStatusFromQuery(status)
	var (
		res sql.Result
		err error
	)
	if withTimestamp {
		res, err = r.db.Exec(query, status, *now, rideID, pq.Array(expectedFrom))
	} else {
		res, err = r.db.Exec(query, status, rideID, pq.Array(expectedFrom))
	}
	if err != nil {
		return false, wrapDB("update ride status from", err)
	}
	rows, err := res.RowsAffected()
	if err != nil {
		return false, wrapDB("update ride status from rows affected", err)
	}
	return rows == 1, nil
}

// transitionRideStatusQuery builds the expected-state UPDATE with RETURNING for
// TransitionRideStatus. It preserves the bug-#26 no-timestamp-column form for
// statuses such as no_driver_available (the timestamp column is omitted
// entirely) and bumps rides.version on success. $1 is always status; the
// timestamp (when present) is $2; the id follows; then expectedFrom and the
// optional expected version.
func transitionRideStatusQuery(status string, hasExpectedVersion bool) (query string, withTimestamp bool) {
	col := rideStatusTimestampColumn(status)
	var base string
	if col == "" {
		base = "UPDATE rides SET status=$1, updated_at=NOW(), version=version+1 WHERE id=$2 AND status = ANY($3)"
	} else {
		base = fmt.Sprintf(
			"UPDATE rides SET status=$1, %s=$2, updated_at=NOW(), version=version+1 WHERE id=$3 AND status = ANY($4)",
			col)
		withTimestamp = true
	}
	if hasExpectedVersion {
		if withTimestamp {
			base += " AND version=$5"
		} else {
			base += " AND version=$4"
		}
	}
	return base + " RETURNING *", withTimestamp
}

// TransitionRideStatus is the single transactional conditional-transition
// primitive for rides. It updates only a ride in ExpectedFrom (and optional
// ExpectedVersion), returns the committed row, and enqueues any OutboxEvents in
// the SAME transaction so events exist iff the transition committed. A zero-row
// write for an existing ride returns a typed conflict (ErrConflict, with
// ErrStaleVersion when the version predicate was the mismatch).
func (r *RideRepo) TransitionRideStatus(ctx context.Context, req RideTransitionRequest) (*model.Ride, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if len(req.ExpectedFrom) == 0 {
		return nil, fmt.Errorf("transition ride status: expectedFrom must not be empty")
	}
	now := req.Timestamp
	if now == nil {
		t := time.Now()
		now = &t
	}
	tx, err := r.db.BeginTxx(ctx, nil)
	if err != nil {
		return nil, wrapDB("begin ride status transition", err)
	}
	defer func() { _ = tx.Rollback() }()

	query, withTimestamp := transitionRideStatusQuery(req.ToStatus, req.ExpectedVersion != nil)
	args := make([]any, 0, 5)
	args = append(args, req.ToStatus)
	if withTimestamp {
		args = append(args, *now)
	}
	args = append(args, req.RideID, pq.Array(req.ExpectedFrom))
	if req.ExpectedVersion != nil {
		args = append(args, *req.ExpectedVersion)
	}

	updated := &model.Ride{}
	if qerr := tx.GetContext(ctx, updated, query, args...); qerr != nil {
		if errors.Is(qerr, sql.ErrNoRows) {
			var cur struct {
				Status  string `db:"status"`
				Version int64  `db:"version"`
			}
			selErr := tx.GetContext(ctx, &cur, `SELECT status, version FROM rides WHERE id=$1`, req.RideID)
			if errors.Is(selErr, sql.ErrNoRows) {
				return nil, fmt.Errorf("transition ride status: %w: %w", ErrNotFound, sql.ErrNoRows)
			}
			if selErr != nil {
				return nil, wrapDB("inspect ride transition state", selErr)
			}
			if req.ExpectedVersion != nil && cur.Version != *req.ExpectedVersion {
				return nil, staleVersionError("transition ride status")
			}
			return nil, fmt.Errorf("transition ride status: %w: current status=%s", ErrConflict, cur.Status)
		}
		return nil, wrapDB("transition ride status", qerr)
	}

	outboxRepo := NewOutboxRepo(r.db)
	for i := range req.OutboxEvents {
		if err := outboxRepo.EnqueueTx(ctx, tx, &req.OutboxEvents[i]); err != nil {
			return nil, err
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, wrapDB("commit ride status transition", err)
	}
	return updated, nil
}

// InsertRideTrackPoint appends one accepted driver fix to the ride's trace
// (migration 021). It is APPEND-ONLY on purpose: the hot location endpoint
// never reads-then-writes rides.actual_distance_m, so concurrent pings cannot
// lose a segment to a lost update. The distance is summed from these points on
// the completed transition (service.DrivenDistanceMeters).
//
// at is the server receive time; the noise gate uses it to derive implied speed
// and drop teleports.
func (r *RideRepo) InsertRideTrackPoint(rideID string, lat, lng float64, at time.Time) error {
	_, err := r.db.Exec(`
		INSERT INTO ride_track_points (ride_id, lat, lng, recorded_at)
		VALUES ($1, $2, $3, $4)`, rideID, lat, lng, at)
	return wrapDB("insert ride track point", err)
}

// FindRideTrackPoints returns one ride's fixes in time order (recorded_at, then
// id to break exact ties). A ride with no fixes yields an empty slice, never
// nil, so a caller can range over it.
func (r *RideRepo) FindRideTrackPoints(rideID string) ([]model.RideTrackPoint, error) {
	points := []model.RideTrackPoint{}
	if err := r.db.Select(&points, `
		SELECT id, ride_id, lat, lng, recorded_at
		FROM ride_track_points WHERE ride_id = $1
		ORDER BY recorded_at, id`, rideID); err != nil {
		return nil, wrapDB("load ride track points", err)
	}
	return points, nil
}

// SetRideActuals writes the computed actuals on the completed transition. Nil
// arguments write SQL NULL, which is the honest "no usable actual" the later
// fare recompute falls back from.
func (r *RideRepo) SetRideActuals(rideID string, durationS *int, distanceM *float64) error {
	_, err := r.db.Exec(`
		UPDATE rides SET actual_duration_s=$1, actual_distance_m=$2, updated_at=NOW()
		WHERE id=$3`, durationS, distanceM, rideID)
	return wrapDB("set ride actuals", err)
}

// FinalizeRideFare snapshots the booked quote (money columns AND climb uplift)
// and writes the final charge in ONE statement (migrations 022/023). The quote
// is copied from the row's CURRENT columns, not from a caller-supplied value:
// the service's loaded ride may be stale, but the guarded UPDATE reads the
// pre-finalization row it is about to overwrite, so the quote can never be the
// final charge.
//
// `grade_uplift_pct` follows the money split: it is snapshotted into
// `quoted_grade_uplift_pct` and then overwritten with the uplift APPLIED to the
// final distance leg, so every read path returns the value that reconciles with
// the charged distance_fare.
//
// The `quoted_total_fare IS NULL` guard makes this once-only: a second call (a
// racing completion, a retry that slipped past the status machine) affects zero
// rows and reports finalized=false without touching the row. That is the
// database-level half of the recompute's idempotency; the service half is the
// completed->completed transition being rejected.
func (r *RideRepo) FinalizeRideFare(rideID string, baseFare, distanceFare, timeFare, totalFare float64, gradeUpliftPct *float64) (bool, error) {
	res, err := r.db.Exec(`
		UPDATE rides
		SET quoted_base_fare         = base_fare,
		    quoted_distance_fare     = distance_fare,
		    quoted_time_fare         = time_fare,
		    quoted_surge_multiplier  = surge_multiplier,
		    quoted_total_fare        = total_fare,
		    quoted_grade_uplift_pct  = grade_uplift_pct,
		    base_fare                = $2,
		    distance_fare            = $3,
		    time_fare                = $4,
		    total_fare               = $5,
		    grade_uplift_pct         = $6,
		    updated_at               = NOW()
		WHERE id = $1 AND quoted_total_fare IS NULL`,
		rideID, baseFare, distanceFare, timeFare, totalFare, gradeUpliftPct)
	if err != nil {
		return false, wrapDB("finalize ride fare", err)
	}
	rows, err := res.RowsAffected()
	if err != nil {
		return false, wrapDB("finalize ride fare", err)
	}
	return rows == 1, nil
}

func hasActivePaymentAttempt(ctx context.Context, tx *sqlx.Tx, rideID string) (bool, error) {
	var active bool
	if err := tx.GetContext(ctx, &active, `
		SELECT EXISTS(
			SELECT 1 FROM payment_attempts
			WHERE ride_id = $1 AND status IN ('pending','processing')
		)`, rideID); err != nil {
		return false, err
	}
	return active, nil
}

// UpdateRidePaymentMethodForRider performs the payment-method change inside one
// transaction: lock the ride row FOR UPDATE, verify rider ownership and the
// allowed status/payment lifecycle, reject while a payment attempt is active,
// verify the new method belongs to the rider, then update the ride and clear
// its payment outcome together. All mutations lock in ride-before-method order.
func (r *RideRepo) UpdateRidePaymentMethodForRider(ctx context.Context, req UpdateRidePaymentMethodRequest) (*model.Ride, error) {
	tx, err := r.db.BeginTxx(ctx, nil)
	if err != nil {
		return nil, wrapDB("begin ride payment method update", err)
	}
	defer func() { _ = tx.Rollback() }()

	ride := &model.Ride{}
	if qerr := tx.GetContext(ctx, ride, `
		SELECT `+rideColumns+` FROM rides WHERE id = $1 FOR UPDATE`, req.RideID); qerr != nil {
		return nil, wrapDB("lock ride for payment method update", qerr)
	}
	if ride.RiderID != req.RiderID {
		return nil, fmt.Errorf("lock ride for payment method update: %w: %w", ErrNotFound, sql.ErrNoRows)
	}
	if !model.RidePaymentMethodChangeAllowed(ride.Status) {
		return nil, fmt.Errorf("update ride payment method: %w", ErrPaymentMethodLocked)
	}
	active, aerr := hasActivePaymentAttempt(ctx, tx, req.RideID)
	if aerr != nil {
		return nil, wrapDB("check active payment attempt", aerr)
	}
	if active {
		return nil, ErrPaymentAttemptInProgress
	}
	methodType, methodBrand, methodLast4 := "", "", ""
	paymentMethodID := req.PaymentMethodID
	var selectedType string
	switch {
	case req.PaymentMethodType == model.PaymentMethodTypeCash:
		paymentMethodID = nil
		methodType = model.PaymentMethodTypeCash
		selectedType = model.PaymentMethodTypeCash
	case paymentMethodID != nil:
		var method struct {
			ID         string `db:"id"`
			MethodType string `db:"method_type"`
			Brand      string `db:"brand"`
			Last4      string `db:"last4"`
		}
		merr := tx.GetContext(ctx, &method, `
			SELECT id, method_type, brand, last4 FROM rider_payment_methods
			WHERE id = $1 AND rider_id = $2
			FOR KEY SHARE`, *paymentMethodID, ride.RiderID)
		if errors.Is(merr, sql.ErrNoRows) {
			return nil, fmt.Errorf("check payment method ownership: %w: %w", ErrPaymentMethodNotFound, sql.ErrNoRows)
		}
		if merr != nil {
			return nil, wrapDB("check payment method ownership", merr)
		}
		methodType, methodBrand, methodLast4 = method.MethodType, method.Brand, method.Last4
		selectedType = method.MethodType
	default:
		return nil, fmt.Errorf("update ride payment method: payment_method_id or payment_method_type is required: %w", ErrConflict)
	}

	updated := &model.Ride{}
	updateQuery := `
		UPDATE rides
		SET payment_method_id = $1,
		    payment_method_type = $2,
		    payment_status = 'pending',
		    payment_paid_at = NULL,
		    payment_failed_at = NULL,
		    payment_failure_reason = '',
		    updated_at = NOW()
		WHERE id = $3
		RETURNING *`
	updateArgs := []any{paymentMethodID, selectedType, req.RideID}
	if req.ExpectedVersion != nil {
		updateQuery = `
			UPDATE rides
			SET payment_method_id = $1,
			    payment_method_type = $2,
			    payment_status = 'pending',
			    payment_paid_at = NULL,
			    payment_failed_at = NULL,
			    payment_failure_reason = '',
			    updated_at = NOW(),
			    version = version + 1
			WHERE id = $3 AND version = $4
			RETURNING *`
		updateArgs = append(updateArgs, *req.ExpectedVersion)
	}
	if qerr := tx.GetContext(ctx, updated, updateQuery, updateArgs...); qerr != nil {
		if req.ExpectedVersion != nil && errors.Is(qerr, sql.ErrNoRows) {
			return nil, staleVersionError("update ride payment method")
		}
		return nil, wrapDB("update ride payment method", qerr)
	}
	// Keep the logical obligation's method snapshot and pending lifecycle in
	// sync with the ride. Historical attempts keep the snapshot of the method
	// they actually charged. Cash clears the saved method snapshot and brand/
	// last4 (pre-completion only; completed rides are locked above).
	if _, perr := tx.ExecContext(ctx, `
		UPDATE payments
		SET payment_method_id = $1,
		    method_type = $2,
		    method_brand = $3,
		    method_last4 = $4,
		    status = 'pending',
		    paid_at = NULL,
		    failed_at = NULL,
		    failure_reason = '',
		    updated_at = NOW()
		WHERE ride_id = $5 AND kind = 'ride_fare' AND status <> 'paid'`,
		paymentMethodID, methodType, methodBrand, methodLast4, req.RideID); perr != nil {
		return nil, wrapDB("reset payment obligation for method change", perr)
	}
	if err := tx.Commit(); err != nil {
		return nil, wrapDB("commit ride payment method update", err)
	}
	return updated, nil
}

// UpdateRidePaymentStatus persists a payment lifecycle outcome. The query is a
// fixed switch (never interpolated) so status remains a bounded CHECK value.
func (r *RideRepo) UpdateRidePaymentStatus(rideID, status, reason string, at time.Time) error {
	var (
		query string
		args  []any
	)
	switch status {
	case model.PaymentStatusPaid:
		query = `
			UPDATE rides
			SET payment_status = 'paid',
			    payment_paid_at = $2,
			    payment_failed_at = NULL,
			    payment_failure_reason = '',
			    updated_at = NOW()
			WHERE id = $1`
		args = []any{rideID, at}
	case model.PaymentStatusFailed:
		// Public contract: only the fixed failure-code set may be persisted in
		// payment_failure_reason. Any caller-supplied provider text is mapped
		// to the generic code instead of leaking onto the ride JSON.
		query = `
			UPDATE rides
			SET payment_status = 'failed',
			    payment_paid_at = NULL,
			    payment_failed_at = $2,
			    payment_failure_reason = $3,
			    updated_at = NOW()
			WHERE id = $1`
		args = []any{rideID, at, model.NormalizePaymentFailureCode(reason)}
	case model.PaymentStatusPending:
		query = `
			UPDATE rides
			SET payment_status = 'pending',
			    payment_paid_at = NULL,
			    payment_failed_at = NULL,
			    payment_failure_reason = '',
			    updated_at = NOW()
			WHERE id = $1`
		args = []any{rideID}
	default:
		return fmt.Errorf("update ride payment status: unsupported status %q", status)
	}
	res, err := r.db.Exec(query, args...)
	if err != nil {
		return wrapDB("update ride payment status", err)
	}
	rows, err := res.RowsAffected()
	if err != nil {
		return wrapDB("update ride payment status rows affected", err)
	}
	if rows == 0 {
		return fmt.Errorf("update ride payment status: %w: %w", ErrNotFound, sql.ErrNoRows)
	}
	return nil
}

func (r *RideRepo) AssignDriver(rideID, driverID string) error {
	_, err := r.AssignDriverWithOutbox(context.Background(), rideID, driverID, nil)
	return err
}

// AssignDriverWithOutbox is the accept transition: a single conditional
// pending->accepted UPDATE (driver assignment is exactly-once) with any outbox
// events written in the same transaction. A zero-row write (ride already
// accepted/cancelled) is the typed ErrConflict sentinel.
func (r *RideRepo) AssignDriverWithOutbox(ctx context.Context, rideID, driverID string, events []model.OutboxEvent) (*model.Ride, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	tx, err := r.db.BeginTxx(ctx, nil)
	if err != nil {
		return nil, wrapDB("begin assign driver", err)
	}
	defer func() { _ = tx.Rollback() }()

	updated := &model.Ride{}
	if qerr := tx.GetContext(ctx, updated, `
		UPDATE rides
		SET driver_id=$1, status='accepted', accepted_at=NOW(), updated_at=NOW(),
		    version=version+1
		WHERE id=$2 AND status='pending'
		RETURNING *`, driverID, rideID); qerr != nil {
		if errors.Is(qerr, sql.ErrNoRows) {
			return nil, fmt.Errorf("accept ride: %w: %w", ErrConflict, sql.ErrNoRows)
		}
		return nil, wrapDB("assign driver", qerr)
	}
	outboxRepo := NewOutboxRepo(r.db)
	for i := range events {
		if err := outboxRepo.EnqueueTx(ctx, tx, &events[i]); err != nil {
			return nil, err
		}
	}
	if cerr := tx.Commit(); cerr != nil {
		return nil, wrapDB("commit assign driver", cerr)
	}
	return updated, nil
}

func (r *RideRepo) CreateEvent(event *model.RideEvent) error {
	_, err := r.db.Exec(`
		INSERT INTO ride_events (ride_id, from_status, to_status, actor, reason)
		VALUES ($1, $2, $3, $4, $5)`,
		event.RideID, event.FromStatus, event.ToStatus, event.Actor, event.Reason)
	return wrapDB("create ride event", err)
}

func (r *RideRepo) FindVehicleByDriverID(driverID string) (*model.DriverVehicle, error) {
	v := &model.DriverVehicle{}
	err := r.db.Get(v, "SELECT * FROM driver_vehicles WHERE driver_id = $1 AND is_active = true ORDER BY created_at DESC LIMIT 1", driverID)
	if err != nil {
		return nil, wrapDB("load vehicle", err)
	}
	return v, nil
}

func (r *RideRepo) CreateRating(rating *model.Rating) error {
	_, err := r.db.Exec(`
		INSERT INTO ratings (ride_id, rater_role, rater_id, ratee_id, score, comment)
		VALUES ($1, $2, $3, $4, $5, $6)`,
		rating.RideID, rating.RaterRole, rating.RaterID, rating.RateeID, rating.Score, rating.Comment)
	return wrapDB("create rating", err)
}

// FindRatingsByRater returns one cursor-paginated page of the ratings a
// single actor submitted (rater_role disambiguates the UNIQUE(ride_id,
// rater_role) row pair) ordered (created_at DESC, id DESC). Backed by
// idx_ratings_rater (015). No COUNT/OFFSET query is performed; the page
// fetches limit+1 rows to report hasMore.
//
// rideID is an optional per-ride existence filter: when non-empty the query is
// further scoped to that ride, so a caller asking "did this rater rate this
// ride?" gets 0 or 1 rows without walking a paginated list. The filter is
// appended, not substituted, so the existing rater-scoped index path is
// unchanged. The handler validates ride_id to the canonical UUID form, so the
// bare column comparison can never receive a value Postgres would reject.
func (r *RideRepo) FindRatingsByRater(raterID, raterRole, rideID string, limit int, key *cursor.Key) ([]model.Rating, bool, error) {
	limit = normalizeHistoryLimit(limit)
	args := []any{raterID, raterRole}
	query := `SELECT * FROM ratings WHERE rater_id = $1 AND rater_role = $2`
	if rideID != "" {
		args = append(args, rideID)
		query += fmt.Sprintf(" AND ride_id = $%d", len(args))
	}
	if key != nil {
		if err := cursor.ValidateUUIDID(key.ID); err != nil {
			return nil, false, err
		}
		args = append(args, key.CreatedAt.UTC(), strings.TrimSpace(key.ID))
		query += fmt.Sprintf(" AND (created_at, id) < ($%d, $%d::uuid)", len(args)-1, len(args))
	}
	args = append(args, limit+1)
	query += fmt.Sprintf(" ORDER BY created_at DESC, id DESC LIMIT $%d", len(args))

	ratings := []model.Rating{}
	if err := r.db.Select(&ratings, query, args...); err != nil {
		return nil, false, wrapDB("load ratings by rater", err)
	}
	hasMore := len(ratings) > limit
	if hasMore {
		ratings = ratings[:limit]
	}
	return ratings, hasMore, nil
}
