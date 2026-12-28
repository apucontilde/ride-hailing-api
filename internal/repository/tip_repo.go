package repository

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

	"github.com/jmoiron/sqlx"

	"ride-hailing-api/internal/model"
)

// ErrPaymentMethodNotFound is returned when a tip references a payment method
// that does not belong to the calling rider (or does not exist). It is kept
// separate from the generic not-found message so the handler can answer a
// targeted 404 without leaking whether the id exists for someone else.
var ErrPaymentMethodNotFound = errors.New("payment method not found")

// TipRepository records an idempotent tip on a completed ride
// (api_plans/[tips]_rider_tips.md). A ride can have at most one tip: a retry
// (whether the same or a different Idempotency-Key) returns the stored tip
// rather than creating a second record.
type TipRepository interface {
	// CreateTip validates ride ownership/status and optional payment-method
	// ownership inside one transaction, then inserts or returns the existing
	// tip for the ride. A failed write is returned, never swallowed.
	CreateTip(tip *model.RideTip) (*model.RideTip, error)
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

func (r *TipRepo) CreateTip(tip *model.RideTip) (*model.RideTip, error) {
	tx, err := r.db.BeginTxx(context.Background(), nil)
	if err != nil {
		return nil, wrapDB("begin tip transaction", err)
	}
	defer func() { _ = tx.Rollback() }()

	var riderID, status string
	var fareCurrency sql.NullString
	if qerr := tx.QueryRowx(`
		SELECT rider_id, status, fare_currency
		FROM rides
		WHERE id = $1
		FOR UPDATE`, tip.RideID).Scan(&riderID, &status, &fareCurrency); qerr != nil {
		return nil, wrapDB("load ride for tip", qerr)
	}
	if riderID != tip.RiderID {
		return nil, fmt.Errorf("load ride for tip: %w: %w", ErrNotFound, sql.ErrNoRows)
	}
	if status != "completed" {
		return nil, fmt.Errorf("tip ride status %q: %w", status, ErrConflict)
	}

	if tip.PaymentMethodID != nil && *tip.PaymentMethodID != "" {
		var exists bool
		if qerr := tx.Get(&exists, `
			SELECT EXISTS(
				SELECT 1 FROM rider_payment_methods
				WHERE id = $1 AND rider_id = $2
			)`, *tip.PaymentMethodID, tip.RiderID); qerr != nil {
			return nil, wrapDB("check tip payment method", qerr)
		}
		if !exists {
			return nil, fmt.Errorf("check tip payment method: %w", ErrPaymentMethodNotFound)
		}
	} else {
		tip.PaymentMethodID = nil
	}

	// Replay/duplicate: return the stored tip for this ride. The UNIQUE(ride_id)
	// constraint is the database-level backstop; ON CONFLICT makes a racing
	// insert fall through to the same read.
	existing := &model.RideTip{}
	qerr := tx.QueryRowx(`
		SELECT `+rideTipColumns+`
		FROM ride_tips
		WHERE ride_id = $1`, tip.RideID).StructScan(existing)
	if qerr == nil {
		if err := tx.Commit(); err != nil {
			return nil, wrapDB("commit tip replay", err)
		}
		return existing, nil
	}
	if !errors.Is(qerr, sql.ErrNoRows) {
		return nil, wrapDB("load existing ride tip", qerr)
	}

	currency := fareCurrency.String
	if currency == "" {
		currency = "USD"
	}

	created := &model.RideTip{}
	qerr = tx.QueryRowx(`
		INSERT INTO ride_tips (ride_id, rider_id, payment_method_id, amount, currency)
		VALUES ($1, $2, $3, $4, $5)
		ON CONFLICT (ride_id) DO NOTHING
		RETURNING `+rideTipColumns,
		tip.RideID, tip.RiderID, tip.PaymentMethodID, tip.Amount, currency).
		StructScan(created)
	if errors.Is(qerr, sql.ErrNoRows) {
		qerr = tx.QueryRowx(`
			SELECT `+rideTipColumns+`
			FROM ride_tips
			WHERE ride_id = $1`, tip.RideID).StructScan(created)
	}
	if qerr != nil {
		return nil, wrapDB("create ride tip", qerr)
	}
	if err := tx.Commit(); err != nil {
		return nil, wrapDB("commit ride tip", err)
	}
	return created, nil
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
