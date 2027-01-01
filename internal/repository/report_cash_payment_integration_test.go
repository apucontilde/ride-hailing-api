//go:build integration

package repository

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/jmoiron/sqlx"

	"ride-hailing-api/internal/model"
)

func TestReportCashPaymentCASIdempotencyAndNoMutation(t *testing.T) {
	db := setupCashConfirmationSchema(t)
	seedPaymentActors(t, db)
	repo := NewPaymentDomainRepo(db)
	ctx := context.Background()

	rideID := "bb000000-0000-0000-0000-000000000001"
	seedCashConfirmationRide(t, db, rideID, paymentITRider, cashITDriver, "cash", "completed", "pending", 12.5)

	// Non-owner hidden as not found; non-cash rejected first; non-completed 409.
	other := "22222222-2222-2222-2222-222222222222"
	if _, err := repo.ReportCashPayment(ctx, ReportCashPaymentRequest{
		RideID: rideID, RiderID: other,
	}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("foreign rider report error = %v, want ErrNotFound", err)
	}
	cardID := "bb000000-0000-0000-0000-000000000002"
	seedCashConfirmationRide(t, db, cardID, paymentITRider, cashITDriver, "card", "completed", "pending", 12.5)
	if _, err := repo.ReportCashPayment(ctx, ReportCashPaymentRequest{
		RideID: cardID, RiderID: paymentITRider,
	}); !errors.Is(err, ErrConflict) || !errors.Is(err, ErrCashPaymentNotSupported) {
		t.Fatalf("non-cash report error = %v, want conflict + ErrCashPaymentNotSupported", err)
	}
	openID := "bb000000-0000-0000-0000-000000000003"
	seedCashConfirmationRide(t, db, openID, paymentITRider, cashITDriver, "cash", "in_progress", "pending", 12.5)
	if _, err := repo.ReportCashPayment(ctx, ReportCashPaymentRequest{
		RideID: openID, RiderID: paymentITRider,
	}); !errors.Is(err, ErrConflict) || !errors.Is(err, ErrCashPaymentNotCompleted) {
		t.Fatalf("non-completed report error = %v, want conflict + ErrCashPaymentNotCompleted", err)
	}

	// Stale expected_version conflicts without mutation.
	var version int64
	if err := db.Get(&version, `SELECT version FROM rides WHERE id=$1`, rideID); err != nil {
		t.Fatalf("read version: %v", err)
	}
	stale := version + 99
	if _, err := repo.ReportCashPayment(ctx, ReportCashPaymentRequest{
		RideID: rideID, RiderID: paymentITRider, ExpectedVersion: &stale,
	}); !errors.Is(err, ErrStaleVersion) || !errors.Is(err, ErrConflict) {
		t.Fatalf("stale report error = %v, want ErrStaleVersion + ErrConflict", err)
	}
	var reportedAt *time.Time
	if err := db.Get(&reportedAt, `SELECT cash_payment_reported_at FROM rides WHERE id=$1`, rideID); err != nil {
		t.Fatalf("read reported_at after stale: %v", err)
	}
	if reportedAt != nil {
		t.Fatalf("stale report set timestamp = %v", reportedAt)
	}

	// First report sets timestamp + bumps version once; audit hook runs once.
	now := time.Now().UTC().Truncate(time.Microsecond)
	hooks := 0
	first, err := repo.ReportCashPayment(ctx, ReportCashPaymentRequest{
		RideID: rideID, RiderID: paymentITRider, ExpectedVersion: &version, Now: now,
		Hooks: ReportCashPaymentHooks{RecordAudit: func(_ context.Context, tx *sqlx.Tx, info ReportCashPaymentInfo) error {
			if tx == nil || info.RideID != rideID || info.RiderID != paymentITRider || info.DriverID != cashITDriver {
				t.Errorf("audit hook info/tx = %+v tx=%v", info, tx != nil)
			}
			hooks++
			return nil
		}},
	})
	if err != nil {
		t.Fatalf("ReportCashPayment: %v", err)
	}
	if !first.FirstReport || first.Ride.Version != version+1 || first.Ride.CashPaymentReportedAt == nil ||
		!first.Ride.CashPaymentReportedAt.Equal(now) {
		t.Fatalf("first report result = %+v", first)
	}
	if first.Ride.PaymentStatus != model.PaymentStatusPending {
		t.Fatalf("report changed payment_status = %s, want pending", first.Ride.PaymentStatus)
	}
	if hooks != 1 {
		t.Fatalf("audit hook calls = %d, want 1", hooks)
	}

	// Hook failure rolls back the report write.
	rollbackID := "bb000000-0000-0000-0000-000000000004"
	seedCashConfirmationRide(t, db, rollbackID, paymentITRider, cashITDriver, "cash", "completed", "pending", 12.5)
	hookErr := errors.New("audit failed")
	if _, err := repo.ReportCashPayment(ctx, ReportCashPaymentRequest{
		RideID: rollbackID, RiderID: paymentITRider, Now: time.Now().UTC(),
		Hooks: ReportCashPaymentHooks{RecordAudit: func(context.Context, *sqlx.Tx, ReportCashPaymentInfo) error { return hookErr }},
	}); !errors.Is(err, hookErr) {
		t.Fatalf("hook failure report error = %v, want hook error", err)
	}
	var rollbackAt *time.Time
	var rollbackVersion int64
	if err := db.QueryRow(`SELECT cash_payment_reported_at, version FROM rides WHERE id=$1`, rollbackID).Scan(&rollbackAt, &rollbackVersion); err != nil {
		t.Fatalf("read rollback ride: %v", err)
	}
	if rollbackAt != nil || rollbackVersion != 1 {
		t.Fatalf("hook failure left reported_at=%v version=%d, want nil/v1", rollbackAt, rollbackVersion)
	}

	// Repeat is idempotent: original timestamp, no bump, no hook.
	replay, err := repo.ReportCashPayment(ctx, ReportCashPaymentRequest{
		RideID: rideID, RiderID: paymentITRider, Now: now.Add(time.Hour),
		Hooks: ReportCashPaymentHooks{RecordAudit: func(context.Context, *sqlx.Tx, ReportCashPaymentInfo) error {
			t.Error("audit hook ran on idempotent replay")
			return nil
		}},
	})
	if err != nil {
		t.Fatalf("replay ReportCashPayment: %v", err)
	}
	if replay.FirstReport || replay.Ride.Version != version+1 || replay.Ride.CashPaymentReportedAt == nil ||
		!replay.Ride.CashPaymentReportedAt.Equal(now) {
		t.Fatalf("replay result = %+v, want original timestamp/version", replay)
	}

	// Paid ride is also an idempotent no-op returning current state.
	paidID := "bb000000-0000-0000-0000-000000000005"
	seedCashConfirmationRide(t, db, paidID, paymentITRider, cashITDriver, "cash", "completed", "paid", 12.5)
	paidReplay, err := repo.ReportCashPayment(ctx, ReportCashPaymentRequest{
		RideID: paidID, RiderID: paymentITRider,
	})
	if err != nil {
		t.Fatalf("paid replay ReportCashPayment: %v", err)
	}
	if paidReplay.FirstReport || paidReplay.Ride.PaymentStatus != model.PaymentStatusPaid || paidReplay.Ride.CashPaymentReportedAt != nil {
		t.Fatalf("paid replay result = %+v, want current paid state unchanged", paidReplay)
	}

	// No payment obligation/ledger/earning rows were created by reporting.
	var paymentCount, ledgerCount, earningCount int
	if err := db.Get(&paymentCount, `SELECT COUNT(*) FROM payments WHERE ride_id=$1`, rideID); err != nil {
		t.Fatalf("count payments: %v", err)
	}
	if err := db.Get(&ledgerCount, `SELECT COUNT(*) FROM payment_ledger_entries WHERE ride_id=$1`, rideID); err != nil {
		t.Fatalf("count ledger: %v", err)
	}
	if err := db.Get(&earningCount, `SELECT COUNT(*) FROM driver_earnings WHERE ride_id=$1`, rideID); err != nil {
		t.Fatalf("count earnings: %v", err)
	}
	if paymentCount != 0 || ledgerCount != 0 || earningCount != 0 {
		t.Fatalf("report mutated payment/ledger/earning rows: payments=%d ledger=%d earnings=%d", paymentCount, ledgerCount, earningCount)
	}
}
