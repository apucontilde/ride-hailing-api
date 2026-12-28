package repository

import (
	"database/sql"
	"fmt"

	"github.com/jmoiron/sqlx"

	"ride-hailing-api/internal/model"
)

// PaymentMethodRepository persists rider-scoped, non-sensitive payment-method
// metadata (api_plans/STATUS.md [payments]). Every query is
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

	// Lock the owned method row FOR UPDATE before checking references, so a
	// concurrent link/update or delete serializes with this transaction.
	var lockedID string
	qerr := tx.Get(&lockedID, `
		SELECT id FROM rider_payment_methods
		WHERE id = $1 AND rider_id = $2
		FOR UPDATE`, id, riderID)
	if qerr != nil {
		if qerr == sql.ErrNoRows {
			return fmt.Errorf("delete payment method: %w: %w", ErrNotFound, sql.ErrNoRows)
		}
		return wrapDB("lock payment method for delete", qerr)
	}

	// In use = any active ride, any ride whose payment is unresolved
	// (pending/failed, including completed rides), or an active attempt. A
	// terminal ride with a settled paid payment keeps its history via the FK's
	// ON DELETE SET NULL.
	var inUse bool
	if qerr := tx.Get(&inUse, `
		SELECT
			EXISTS(
				SELECT 1 FROM rides
				WHERE payment_method_id = $1
				  AND (status IN ('pending', 'accepted', 'driver_arrived', 'in_progress')
				       OR payment_status IN ('pending', 'failed'))
			)
			OR EXISTS(
				SELECT 1 FROM payment_attempts
				WHERE payment_method_id = $1 AND status IN ('pending', 'processing')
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
