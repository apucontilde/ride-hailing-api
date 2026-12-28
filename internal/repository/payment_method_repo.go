package repository

import (
	"database/sql"
	"fmt"

	"github.com/jmoiron/sqlx"

	"ride-hailing-api/internal/model"
)

// PaymentMethodRepository persists rider-scoped, non-sensitive payment-method
// metadata (api_plans/[payments]_rider_payment_methods.md). Every query is
// scoped by the calling rider: another rider's id is indistinguishable from an
// unknown id.
type PaymentMethodRepository interface {
	ListByRider(riderID string) ([]model.PaymentMethod, error)
	CreatePaymentMethod(riderID string, pm *model.PaymentMethod) error
	DeletePaymentMethod(riderID, id string) error
	// FindByRiderAndID returns one method scoped to riderID. Another rider's
	// id and an unknown id both answer repository.ErrNotFound, so callers can
	// turn a failed ownership check into the same 404 without leaking existence.
	FindByRiderAndID(riderID, id string) (*model.PaymentMethod, error)
}

var _ PaymentMethodRepository = (*PaymentMethodRepo)(nil)

type PaymentMethodRepo struct {
	db *sqlx.DB
}

func NewPaymentMethodRepo(db *sqlx.DB) *PaymentMethodRepo {
	return &PaymentMethodRepo{db: db}
}

const paymentMethodColumns = `id, rider_id, method_type, brand, last4, exp_month, exp_year, created_at`

func (r *PaymentMethodRepo) ListByRider(riderID string) ([]model.PaymentMethod, error) {
	methods := []model.PaymentMethod{}
	err := r.db.Select(&methods, `
		SELECT `+paymentMethodColumns+`
		FROM rider_payment_methods
		WHERE rider_id = $1
		ORDER BY created_at DESC, id DESC`, riderID)
	if err != nil {
		return nil, wrapDB("list payment methods", err)
	}
	return methods, nil
}

func (r *PaymentMethodRepo) CreatePaymentMethod(riderID string, pm *model.PaymentMethod) error {
	err := r.db.QueryRowx(`
		INSERT INTO rider_payment_methods
			(rider_id, method_type, brand, last4, exp_month, exp_year)
		VALUES ($1, $2, $3, $4, $5, $6)
		RETURNING `+paymentMethodColumns,
		riderID, pm.MethodType, pm.Brand, pm.Last4, pm.ExpMonth, pm.ExpYear).
		StructScan(pm)
	if err != nil {
		return wrapDB("create payment method", err)
	}
	return nil
}

func (r *PaymentMethodRepo) DeletePaymentMethod(riderID, id string) error {
	tx, err := r.db.Beginx()
	if err != nil {
		return wrapDB("begin payment method delete", err)
	}
	defer func() { _ = tx.Rollback() }()

	var owned bool
	if qerr := tx.Get(&owned, `
		SELECT EXISTS(
			SELECT 1 FROM rider_payment_methods
			WHERE id = $1 AND rider_id = $2
		)`, id, riderID); qerr != nil {
		return wrapDB("check payment method owner", qerr)
	}
	if !owned {
		return fmt.Errorf("delete payment method: %w: %w", ErrNotFound, sql.ErrNoRows)
	}

	// A method backing an active ride or an unresolved failed payment is in
	// use: deleting it would silently unlink the ride (ON DELETE SET NULL) and
	// strand the payment lifecycle. Completed/cancelled rides with no failed
	// payment keep their historical row intact through SET NULL.
	var inUse bool
	if qerr := tx.Get(&inUse, `
		SELECT EXISTS(
			SELECT 1 FROM rides
			WHERE payment_method_id = $1
			  AND (status IN ('pending', 'accepted', 'driver_arrived', 'in_progress')
			       OR payment_status = 'failed')
		)`, id); qerr != nil {
		return wrapDB("check payment method use", qerr)
	}
	if inUse {
		return fmt.Errorf("delete payment method: %w: payment method is used by a ride", ErrConflict)
	}

	res, err := tx.Exec(`
		DELETE FROM rider_payment_methods
		WHERE id = $1 AND rider_id = $2`, id, riderID)
	if err != nil {
		return wrapDB("delete payment method", err)
	}
	n, err := res.RowsAffected()
	if err != nil {
		return wrapDB("delete payment method rows affected", err)
	}
	if n == 0 {
		return fmt.Errorf("delete payment method: %w: %w", ErrNotFound, sql.ErrNoRows)
	}
	if err := tx.Commit(); err != nil {
		return wrapDB("commit payment method delete", err)
	}
	return nil
}

func (r *PaymentMethodRepo) FindByRiderAndID(riderID, id string) (*model.PaymentMethod, error) {
	pm := &model.PaymentMethod{}
	err := r.db.Get(pm, `
		SELECT `+paymentMethodColumns+`
		FROM rider_payment_methods
		WHERE id = $1 AND rider_id = $2`, id, riderID)
	if err != nil {
		return nil, wrapDB("load payment method", err)
	}
	return pm, nil
}
