package repository

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/jmoiron/sqlx"

	"ride-hailing-api/internal/model"
)

// ReportCashPaymentInfo is the transition data passed to the audit hook inside
// ReportCashPayment's transaction.
type ReportCashPaymentInfo struct {
	RideID   string
	RiderID  string
	DriverID string
}

// ReportCashPaymentHooks lets the service layer attach its audit write inside
// the repository-owned transaction (the repository package cannot import
// service). Hooks run only on the actual first report transition, never on an
// idempotent repeat; any error rolls back the whole transaction.
type ReportCashPaymentHooks struct {
	RecordAudit func(ctx context.Context, tx *sqlx.Tx, info ReportCashPaymentInfo) error
}

// ReportCashPaymentRequest is the rider cash-report contract. ExpectedVersion,
// when supplied, guards rides.version on the first report transition; it is
// ignored on an idempotent replay (already reported or already paid).
type ReportCashPaymentRequest struct {
	RideID          string
	RiderID         string
	ExpectedVersion *int64
	Now             time.Time
	Hooks           ReportCashPaymentHooks
}

// ReportCashPaymentResult is the current ride after the report (or the
// idempotent replay). FirstReport is true only when this call set
// cash_payment_reported_at and bumped the ride version.
type ReportCashPaymentResult struct {
	Ride        *model.Ride
	FirstReport bool
}

// ReportCashPayment records the owning rider's advisory report that a completed
// Cash ride was paid directly. One transaction: lock the ride row, validate
// ownership + Cash-only + completed-only, return the current ride on an
// already-reported or already-paid replay without a bump or side effect, or
// set cash_payment_reported_at and bump version once. It deliberately mutates
// no payment obligation, ledger entry or driver earning.
func (r *PaymentDomainRepo) ReportCashPayment(ctx context.Context, req ReportCashPaymentRequest) (*ReportCashPaymentResult, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	now := req.Now
	if now.IsZero() {
		now = time.Now().UTC()
	}
	tx, err := r.db.BeginTxx(ctx, nil)
	if err != nil {
		return nil, wrapDB("begin cash payment report", err)
	}
	defer func() { _ = tx.Rollback() }()

	ride := &model.Ride{}
	if qerr := tx.GetContext(ctx, ride, `
		SELECT `+rideColumns+` FROM rides WHERE id = $1 FOR UPDATE`, req.RideID); qerr != nil {
		return nil, wrapDB("lock ride for cash payment report", qerr)
	}
	// Foreign/unknown rider is hidden as not found (authz hidden-404).
	if ride.RiderID == "" || ride.RiderID != req.RiderID {
		return nil, fmt.Errorf("lock ride for cash payment report: %w: %w", ErrNotFound, sql.ErrNoRows)
	}
	// Non-cash is rejected first, before status checks (matching the driver
	// confirmation outcome contract).
	if ride.PaymentMethodType != model.PaymentMethodTypeCash {
		return nil, fmt.Errorf("report cash payment: %w: %w", ErrConflict, ErrCashPaymentNotSupported)
	}
	if ride.Status != "completed" {
		return nil, fmt.Errorf("report cash payment: %w: %w", ErrConflict, ErrCashPaymentNotCompleted)
	}

	// Already-paid or already-reported rides are idempotent no-ops returning
	// the current state without a version bump, timestamp rewrite or side
	// effects. expected_version is ignored on replay.
	if ride.PaymentStatus == model.PaymentStatusPaid || ride.CashPaymentReportedAt != nil {
		if cerr := tx.Commit(); cerr != nil {
			return nil, wrapDB("commit cash payment report replay", cerr)
		}
		return &ReportCashPaymentResult{Ride: ride, FirstReport: false}, nil
	}
	if ride.PaymentStatus != model.PaymentStatusPending {
		return nil, fmt.Errorf("report cash payment: %w: payment_status=%s: %w",
			ErrConflict, ride.PaymentStatus, ErrCashPaymentNotConfirmable)
	}

	query := `
		UPDATE rides
		SET cash_payment_reported_at = $2,
		    updated_at = $2,
		    version = version + 1
		WHERE id = $1`
	args := []any{req.RideID, now}
	if req.ExpectedVersion != nil {
		query += ` AND version = $3`
		args = append(args, *req.ExpectedVersion)
	}
	query += ` RETURNING ` + rideColumns
	updated := &model.Ride{}
	if qerr := tx.GetContext(ctx, updated, query, args...); qerr != nil {
		if errors.Is(qerr, sql.ErrNoRows) {
			if req.ExpectedVersion != nil {
				var exists bool
				if eerr := tx.GetContext(ctx, &exists, `SELECT EXISTS(SELECT 1 FROM rides WHERE id = $1)`, req.RideID); eerr == nil && exists {
					return nil, staleVersionError("report cash payment")
				}
			}
			return nil, wrapDB("mark ride cash payment reported", qerr)
		}
		return nil, wrapDB("mark ride cash payment reported", qerr)
	}

	if req.Hooks.RecordAudit != nil {
		driverID := ""
		if updated.DriverID != nil {
			driverID = *updated.DriverID
		}
		info := ReportCashPaymentInfo{RideID: updated.ID, RiderID: updated.RiderID, DriverID: driverID}
		if herr := req.Hooks.RecordAudit(ctx, tx, info); herr != nil {
			return nil, fmt.Errorf("record cash payment report audit: %w", herr)
		}
	}
	if cerr := tx.Commit(); cerr != nil {
		return nil, wrapDB("commit cash payment report", cerr)
	}
	return &ReportCashPaymentResult{Ride: updated, FirstReport: true}, nil
}
