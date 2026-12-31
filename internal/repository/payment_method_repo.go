package repository

import (
	"database/sql"
	"errors"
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
	// SetDefaultPaymentMethod atomically marks an owned method as the rider's
	// single default (clearing any previous default) under a per-rider lock.
	// Repeating the call for the already-default target is an idempotent no-op.
	SetDefaultPaymentMethod(riderID, id string) (*model.PaymentMethod, error)
}

var _ PaymentMethodRepository = (*PaymentMethodRepo)(nil)

type PaymentMethodRepo struct {
	db *sqlx.DB
}

func NewPaymentMethodRepo(db *sqlx.DB) *PaymentMethodRepo {
	return &PaymentMethodRepo{db: db}
}

const paymentMethodColumns = `id, rider_id, method_type, brand, last4, exp_month, exp_year, created_at, is_default`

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

	// Lock the rider row first, matching SetDefaultPaymentMethod's lock order
	// (rider -> method) so concurrent delete-vs-set-default serialize without
	// racing or deadlocking.
	if qerr := lockRiderForPaymentMethodMutation(tx, "lock rider for payment method delete", riderID); qerr != nil {
		return qerr
	}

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
	// terminal ride with a settled paid payment keeps its method TYPE snapshot
	// on rides.payment_method_type (migration 051) while the method id itself
	// keeps its history via the FK's ON DELETE SET NULL; Cash rides never carry
	// a payment_method_id.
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

// lockRiderForPaymentMethodMutation serializes all per-rider payment-method
// default/delete mutations on the riders row. Both operations lock the rider
// row before any rider_payment_methods row (rider -> method order).
func lockRiderForPaymentMethodMutation(tx *sqlx.Tx, op, riderID string) error {
	var lockedRider string
	if err := tx.Get(&lockedRider, `
		SELECT user_id FROM riders
		WHERE user_id = $1
		FOR UPDATE`, riderID); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return fmt.Errorf("%s: %w: %w", op, ErrNotFound, err)
		}
		return wrapDB(op, err)
	}
	return nil
}

// SetDefaultPaymentMethod moves the rider's single default to id inside one
// transaction. The rider row lock serializes concurrent default/delete
// mutations; the partial unique index is the final database guard. Every row
// whose is_default flag changes gets a version bump (server-side change
// tracking); repeating the already-default target is a no-op with no extra
// version bump. Default selection is last-write-wins: callers supply no
// expected_version and a stale version is never a 409.
func (r *PaymentMethodRepo) SetDefaultPaymentMethod(riderID, id string) (*model.PaymentMethod, error) {
	tx, err := r.db.Beginx()
	if err != nil {
		return nil, wrapDB("begin payment method default", err)
	}
	defer func() { _ = tx.Rollback() }()

	if qerr := lockRiderForPaymentMethodMutation(tx, "lock rider for payment method default", riderID); qerr != nil {
		return nil, qerr
	}

	target := &model.PaymentMethod{}
	if qerr := tx.Get(target, `
		SELECT `+paymentMethodColumns+`
		FROM rider_payment_methods
		WHERE id = $1 AND rider_id = $2
		FOR UPDATE`, id, riderID); qerr != nil {
		if errors.Is(qerr, sql.ErrNoRows) {
			return nil, fmt.Errorf("load payment method for default: %w: %w", ErrNotFound, qerr)
		}
		return nil, wrapDB("load payment method for default", qerr)
	}
	if target.IsDefault {
		return target, nil
	}

	// Demote the previous default (if any) before promoting the target so the
	// partial unique index is never checked against two default rows.
	if _, qerr := tx.Exec(`
		UPDATE rider_payment_methods
		SET is_default = FALSE,
		    version = version + 1
		WHERE rider_id = $1 AND is_default = TRUE`, riderID); qerr != nil {
		return nil, wrapDB("clear default payment method", qerr)
	}
	updated := &model.PaymentMethod{}
	if qerr := tx.Get(updated, `
		UPDATE rider_payment_methods
		SET is_default = TRUE,
		    version = version + 1
		WHERE id = $1 AND rider_id = $2 AND is_default = FALSE
		RETURNING `+paymentMethodColumns, id, riderID); qerr != nil {
		if errors.Is(qerr, sql.ErrNoRows) {
			return nil, fmt.Errorf("set default payment method: %w: %w", ErrNotFound, qerr)
		}
		return nil, wrapDB("set default payment method", qerr)
	}
	if err := tx.Commit(); err != nil {
		return nil, wrapDB("commit payment method default", err)
	}
	return updated, nil
}
