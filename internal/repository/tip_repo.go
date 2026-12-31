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

const rideTipColumns = `id, ride_id, rider_id, payment_method_id, amount_cents, currency, payment_id, created_at`

func (r *TipRepo) CreateTip(tip *model.RideTip) (*model.RideTip, bool, error) {
	tx, err := r.db.BeginTxx(context.Background(), nil)
	if err != nil {
		return nil, false, wrapDB("begin tip transaction", err)
	}
	defer func() { _ = tx.Rollback() }()

	var riderID, status, paymentMethodType string
	var fareCurrency sql.NullString
	if qerr := tx.QueryRowx(`
		SELECT rider_id, status, fare_currency, payment_method_type
		FROM rides
		WHERE id = $1
		FOR UPDATE`, tip.RideID).Scan(&riderID, &status, &fareCurrency, &paymentMethodType); qerr != nil {
		return nil, false, wrapDB("load ride for tip", qerr)
	}
	if riderID != tip.RiderID {
		return nil, false, fmt.Errorf("load ride for tip: %w: %w", ErrNotFound, sql.ErrNoRows)
	}
	if status != "completed" {
		return nil, false, fmt.Errorf("tip ride status %q: %w", status, ErrConflict)
	}
	// Tips remain accounting-only and card/platform-only (migration 051): a
	// Cash ride has no app tip obligation/ledger row and no Cash retry path.
	if paymentMethodType == model.PaymentMethodTypeCash {
		return nil, false, fmt.Errorf("create ride tip: cash rides cannot accept tips: %w: %w",
			ErrConflict, ErrCashPaymentOperationDenied)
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

	methodType, methodBrand, methodLast4 := "", "", ""
	if tip.PaymentMethodID != nil && *tip.PaymentMethodID != "" {
		var method struct {
			Exists     bool   `db:"exists"`
			MethodType string `db:"method_type"`
			Brand      string `db:"brand"`
			Last4      string `db:"last4"`
		}
		if qerr = tx.Get(&method, `
			SELECT EXISTS(SELECT 1 FROM rider_payment_methods WHERE id = $1 AND rider_id = $2) AS exists,
			       COALESCE((SELECT method_type FROM rider_payment_methods WHERE id = $1 AND rider_id = $2), '') AS method_type,
			       COALESCE((SELECT brand FROM rider_payment_methods WHERE id = $1 AND rider_id = $2), '') AS brand,
			       COALESCE((SELECT last4 FROM rider_payment_methods WHERE id = $1 AND rider_id = $2), '') AS last4`,
			*tip.PaymentMethodID, tip.RiderID); qerr != nil {
			return nil, false, wrapDB("check tip payment method", qerr)
		}
		if !method.Exists {
			return nil, false, fmt.Errorf("check tip payment method: %w", ErrPaymentMethodNotFound)
		}
		methodType, methodBrand, methodLast4 = method.MethodType, method.Brand, method.Last4
	} else {
		tip.PaymentMethodID = nil
	}

	// Tips are integer minor units in the ride's declared currency. A ride
	// with no supported fare_currency fails closed; never fabricate USD.
	if !fareCurrency.Valid || strings.TrimSpace(fareCurrency.String) == "" {
		return nil, false, fmt.Errorf("create ride tip: ride %s has no fare currency: %w",
			tip.RideID, model.ErrFareCurrencyMismatch)
	}
	currency, cerr := model.CanonicalCurrency(fareCurrency.String)
	if cerr != nil {
		return nil, false, fmt.Errorf("create ride tip: ride %s fare currency %q: %w",
			tip.RideID, fareCurrency.String, cerr)
	}
	if tip.Currency != "" {
		tipCurrency, tipErr := model.CanonicalCurrency(tip.Currency)
		if tipErr != nil || tipCurrency != currency {
			return nil, false, fmt.Errorf("create ride tip: tip currency %q != ride currency %s: %w",
				tip.Currency, currency, model.ErrFareCurrencyMismatch)
		}
	}
	tip.Currency = currency
	amountCents := tip.AmountCents
	if amountCents <= 0 {
		return nil, false, fmt.Errorf("create ride tip: invalid tip amount_cents: %w", ErrConflict)
	}
	// Tips reuse the same payment obligation/ledger idempotency rules as ride
	// fares but remain accounting-only until a provider explicitly charges them.
	var paymentID string
	perr := tx.Get(&paymentID, `
		INSERT INTO payments
			(ride_id, rider_id, kind, amount_cents, currency, status,
			 payment_method_id, method_type, method_brand, method_last4)
		VALUES ($1, $2, 'tip', $3, $4, 'pending', $5, $6, $7, $8)
		ON CONFLICT (ride_id, kind) DO NOTHING
		RETURNING id`,
		tip.RideID, tip.RiderID, amountCents, currency, tip.PaymentMethodID,
		methodType, methodBrand, methodLast4)
	if errors.Is(perr, sql.ErrNoRows) {
		if qerr = tx.Get(&paymentID, `
			SELECT id FROM payments WHERE ride_id = $1 AND kind = 'tip'`, tip.RideID); qerr != nil {
			return nil, false, wrapDB("load existing tip payment obligation", qerr)
		}
	} else if perr != nil {
		return nil, false, wrapDB("create tip payment obligation", perr)
	}
	if _, lerr := tx.Exec(`
		INSERT INTO payment_ledger_entries
			(payment_id, ride_id, entry_type, amount_cents, currency, idempotency_key, actor)
		VALUES ($1, $2, 'tip', $3, $4, $5, $6)
		ON CONFLICT (idempotency_key) WHERE idempotency_key <> '' DO NOTHING`,
		paymentID, tip.RideID, amountCents, currency, "tip:"+tip.RideID, tip.RiderID); lerr != nil {
		return nil, false, wrapDB("create tip ledger entry", lerr)
	}

	created := &model.RideTip{}
	inserted := true
	qerr = tx.QueryRowx(`
		INSERT INTO ride_tips (ride_id, rider_id, payment_method_id, amount_cents, currency, payment_id)
		VALUES ($1, $2, $3, $4, $5, $6)
		ON CONFLICT (ride_id) DO NOTHING
		RETURNING `+rideTipColumns,
		tip.RideID, tip.RiderID, tip.PaymentMethodID, amountCents, currency, paymentID).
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
