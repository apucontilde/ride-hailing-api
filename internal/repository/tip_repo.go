package repository

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"

	"github.com/jmoiron/sqlx"
	"github.com/lib/pq"

	"ride-hailing-api/internal/model"
)

// ErrPaymentMethodNotFound is returned when a tip references a payment method
// that does not belong to the calling rider (or does not exist). It is kept
// separate from the generic not-found message so the handler can answer a
// targeted 404 without leaking whether the id exists for someone else.
var ErrPaymentMethodNotFound = errors.New("payment method not found")

// TipRepository records an idempotent tip on a completed ride
// (api_plans/STATUS.md [payments]). A ride can have at most one tip: a retry
// (whether the same or a different Idempotency-Key) returns the stored tip
// rather than creating a second record.
type TipRepository interface {
	// CreateTip validates ride ownership/status and optional payment-method
	// ownership inside one transaction, then inserts or returns the existing
	// tip for the ride. The created result is true only when this call inserted
	// the tip; an idempotent replay returns the stored tip with created=false.
	// A failed write is returned, never swallowed.
	CreateTip(tip *model.RideTip) (*model.RideTip, bool, error)
	// FindTipByRideID returns the stored tip for a ride, or ErrNotFound.
	FindTipByRideID(rideID string) (*model.RideTip, error)
}

var _ TipRepository = (*TipRepo)(nil)

type TipRepo struct {
	db *sqlx.DB
}

func NewTipRepo(db *sqlx.DB) *TipRepo {
	return &TipRepo{db: db}
}

const rideTipColumns = `id, ride_id, rider_id, payment_method_id, amount, currency, created_at`

func (r *TipRepo) CreateTip(tip *model.RideTip) (*model.RideTip, bool, error) {
	tx, err := r.db.BeginTxx(context.Background(), nil)
	if err != nil {
		return nil, false, wrapDB("begin tip transaction", err)
	}
	defer func() { _ = tx.Rollback() }()

	var riderID, status string
	var fareCurrency sql.NullString
	if qerr := tx.QueryRowx(`
		SELECT rider_id, status, fare_currency
		FROM rides
		WHERE id = $1
		FOR UPDATE`, tip.RideID).Scan(&riderID, &status, &fareCurrency); qerr != nil {
		return nil, false, wrapDB("load ride for tip", qerr)
	}
	if riderID != tip.RiderID {
		return nil, false, fmt.Errorf("load ride for tip: %w: %w", ErrNotFound, sql.ErrNoRows)
	}
	if status != "completed" {
		return nil, false, fmt.Errorf("tip ride status %q: %w", status, ErrConflict)
	}

	// Replay/duplicate FIRST: return the stored tip for this ride before
	// validating a newly supplied payment method. A retry after the original
	// method was deleted must return the stored tip, not a spurious 404. The
	// UNIQUE(ride_id) constraint is the database-level backstop; ON CONFLICT
	// below makes a racing insert fall through to the same read.
	existing := &model.RideTip{}
	qerr := tx.QueryRowx(`
		SELECT `+rideTipColumns+`
		FROM ride_tips
		WHERE ride_id = $1`, tip.RideID).StructScan(existing)
	if qerr == nil {
		if err := tx.Commit(); err != nil {
			return nil, false, wrapDB("commit tip replay", err)
		}
		return existing, false, nil
	}
	if !errors.Is(qerr, sql.ErrNoRows) {
		return nil, false, wrapDB("load existing ride tip", qerr)
	}

	if tip.PaymentMethodID != nil && *tip.PaymentMethodID != "" {
		var exists bool
		if qerr = tx.Get(&exists, `
			SELECT EXISTS(
				SELECT 1 FROM rider_payment_methods
				WHERE id = $1 AND rider_id = $2
			)`, *tip.PaymentMethodID, tip.RiderID); qerr != nil {
			return nil, false, wrapDB("check tip payment method", qerr)
		}
		if !exists {
			return nil, false, fmt.Errorf("check tip payment method: %w", ErrPaymentMethodNotFound)
		}
	} else {
		tip.PaymentMethodID = nil
	}

	currency := fareCurrency.String
	if currency == "" {
		currency = "USD"
	}

	created := &model.RideTip{}
	inserted := true
	qerr = tx.QueryRowx(`
		INSERT INTO ride_tips (ride_id, rider_id, payment_method_id, amount, currency)
		VALUES ($1, $2, $3, $4, $5)
		ON CONFLICT (ride_id) DO NOTHING
		RETURNING `+rideTipColumns,
		tip.RideID, tip.RiderID, tip.PaymentMethodID, tip.Amount, currency).
		StructScan(created)
	if errors.Is(qerr, sql.ErrNoRows) {
		inserted = false
		qerr = tx.QueryRowx(`
			SELECT `+rideTipColumns+`
			FROM ride_tips
			WHERE ride_id = $1`, tip.RideID).StructScan(created)
	}
	if qerr != nil {
		if isTipPaymentMethodFKViolation(qerr) {
			return nil, false, fmt.Errorf("create ride tip: %w", ErrPaymentMethodNotFound)
		}
		return nil, false, wrapDB("create ride tip", qerr)
	}
	if err := tx.Commit(); err != nil {
		return nil, false, wrapDB("commit ride tip", err)
	}
	return created, inserted, nil
}

func (r *TipRepo) FindTipByRideID(rideID string) (*model.RideTip, error) {
	tip := &model.RideTip{}
	err := r.db.QueryRowx(`
		SELECT `+rideTipColumns+`
		FROM ride_tips
		WHERE ride_id = $1`, rideID).StructScan(tip)
	if err != nil {
		return nil, wrapDB("load ride tip", err)
	}
	return tip, nil
}

// isTipPaymentMethodFKViolation recognizes the race where a concurrent
// payment-method delete lands between the EXISTS ownership check and the
// ride_tips INSERT. The FK violation must surface as payment-method-not-found
// (404), not as a generic conflict/"ride is not completed" (409).
func isTipPaymentMethodFKViolation(err error) bool {
	var pqErr *pq.Error
	if !errors.As(err, &pqErr) || pqErr.Code != sqlStateForeignKeyViolation {
		return false
	}
	return strings.Contains(pqErr.Constraint, "payment_method_id")
}
