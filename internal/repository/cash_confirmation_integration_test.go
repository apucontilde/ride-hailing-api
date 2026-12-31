//go:build integration

package repository

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jmoiron/sqlx"
	"github.com/lib/pq"

	"ride-hailing-api/internal/model"
)

const cashITDriver = "77777777-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
const cashITDriver2 = "88888888-aaaa-aaaa-aaaa-aaaaaaaaaaaa"

func mustCashNetEarningCents(t *testing.T, amountMinor int64, commissionRate float64) int64 {
	t.Helper()
	net, err := CashNetEarningCents(amountMinor, commissionRate)
	if err != nil {
		t.Fatalf("CashNetEarningCents(%d, %v): %v", amountMinor, commissionRate, err)
	}
	return net
}

func setupCashConfirmationSchema(t *testing.T) *sqlx.DB {
	t.Helper()
	db := setupPaymentSchema(t)
	createDriverEarningsSchema(t, db)
	t.Cleanup(func() { _, _ = db.Exec("DROP TABLE IF EXISTS driver_earnings") })
	return db
}

func seedCashConfirmationRide(t *testing.T, db *sqlx.DB, rideID, riderID, driverID, methodType, status, paymentStatus string, totalFare float64) {
	t.Helper()
	mustExec(t, db, `INSERT INTO rides (id, rider_id, driver_id, status, pickup_lat, pickup_lng, dropoff_lat, dropoff_lng,
			payment_method_type, payment_status, total_fare, fare_currency, version)
		VALUES ($1, $2, $3, $4, 9.93, -84.08, 9.94, -84.07, $5, $6, $7, 'USD', 1)`,
		rideID, riderID, driverID, status, methodType, paymentStatus, totalFare)
}

func TestConfirmCashReceivedAtomicTransactionAndReplay(t *testing.T) {
	db := setupCashConfirmationSchema(t)
	seedPaymentActors(t, db)
	repo := NewPaymentDomainRepo(db)
	earnings := NewEarningsRepo(db, "USD")
	ctx := context.Background()

	// Rejects non-cash first, unassigned driver hidden, and non-completed cash.
	seedCashConfirmationRide(t, db, "aa000000-0000-0000-0000-000000000001", paymentITRider, cashITDriver, "card", "completed", "pending", 12.5)
	if _, err := repo.ConfirmCashReceived(ctx, ConfirmCashReceivedRequest{
		RideID: "aa000000-0000-0000-0000-000000000001", DriverID: cashITDriver,
	}); !errors.Is(err, ErrConflict) || !errors.Is(err, ErrCashPaymentNotSupported) {
		t.Fatalf("non-cash confirmation error = %v, want conflict + ErrCashPaymentNotSupported", err)
	}
	seedCashConfirmationRide(t, db, "aa000000-0000-0000-0000-000000000002", paymentITRider, cashITDriver, "cash", "pending", "pending", 12.5)
	if _, err := repo.ConfirmCashReceived(ctx, ConfirmCashReceivedRequest{
		RideID: "aa000000-0000-0000-0000-000000000002", DriverID: cashITDriver,
	}); !errors.Is(err, ErrConflict) || !errors.Is(err, ErrCashPaymentNotCompleted) {
		t.Fatalf("non-completed confirmation error = %v, want conflict + ErrCashPaymentNotCompleted", err)
	}

	// Missing earning rolls back the whole transaction: no paid/side-effect rows.
	rideID := "aa000000-0000-0000-0000-000000000003"
	seedCashConfirmationRide(t, db, rideID, paymentITRider, cashITDriver, "cash", "completed", "pending", 12.5)
	if _, err := repo.ConfirmCashReceived(ctx, ConfirmCashReceivedRequest{
		RideID: rideID, DriverID: cashITDriver2,
	}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("unassigned driver error = %v, want ErrNotFound", err)
	}
	if _, err := repo.ConfirmCashReceived(ctx, ConfirmCashReceivedRequest{
		RideID: rideID, DriverID: cashITDriver,
	}); !errors.Is(err, ErrCashPaymentInconsistent) {
		t.Fatalf("missing earning error = %v, want ErrCashPaymentInconsistent", err)
	}
	var status string
	var version int64
	var rideRow struct {
		Status  string `db:"payment_status"`
		Version int64  `db:"version"`
	}
	if err := db.Get(&rideRow, `SELECT payment_status, version FROM rides WHERE id=$1`, rideID); err != nil {
		t.Fatalf("read ride after rollback: %v", err)
	}
	status, version = rideRow.Status, rideRow.Version
	if status != model.PaymentStatusPending || version != 1 {
		t.Fatalf("ride after rollback = %s/v%d, want pending/v1", status, version)
	}
	var paymentCount int
	if err := db.Get(&paymentCount, `SELECT COUNT(*) FROM payments WHERE ride_id=$1`, rideID); err != nil {
		t.Fatalf("count payments after rollback: %v", err)
	}
	if paymentCount != 0 {
		t.Fatalf("rollback left %d payment obligations", paymentCount)
	}

	// Completion-credit failure hook rolls back after writes (atomic tx proof).
	if err := earnings.CreditRideEarning(cashITDriver, rideID, 1250, model.SettlementTypeCash); err != nil {
		t.Fatalf("credit cash earning: %v", err)
	}
	hookErr := errors.New("audit write failed")
	if _, err := repo.ConfirmCashReceived(ctx, ConfirmCashReceivedRequest{
		RideID: rideID, DriverID: cashITDriver, Now: time.Now().UTC(),
		Hooks: CashConfirmationHooks{
			RecordAudit: func(context.Context, *sqlx.Tx, CashConfirmationInfo) error { return hookErr },
		},
	}); !errors.Is(err, hookErr) {
		t.Fatalf("hook failure error = %v, want hook error", err)
	}
	if err := db.Get(&status, `SELECT payment_status FROM rides WHERE id=$1`, rideID); err != nil || status != model.PaymentStatusPending {
		t.Fatalf("ride after hook rollback = %q err=%v, want pending", status, err)
	}

	// Success: one transaction across ride/payment/ledger/earning + hooks.
	hooksCalled := 0
	var expectedVersion int64
	if err := db.Get(&expectedVersion, `SELECT version FROM rides WHERE id=$1`, rideID); err != nil {
		t.Fatalf("read expected version: %v", err)
	}
	result, err := repo.ConfirmCashReceived(ctx, ConfirmCashReceivedRequest{
		RideID: rideID, DriverID: cashITDriver, ExpectedVersion: &expectedVersion, Now: time.Now().UTC(),
		Hooks: CashConfirmationHooks{
			EnqueueOutbox: func(_ context.Context, tx *sqlx.Tx, info CashConfirmationInfo) error {
				if tx == nil || info.PaymentID == "" || info.RideID != rideID || info.AmountCents != 1250 {
					t.Errorf("outbox hook info/tx = %+v tx=%v", info, tx != nil)
				}
				hooksCalled++
				return nil
			},
			RecordAudit: func(context.Context, *sqlx.Tx, CashConfirmationInfo) error {
				hooksCalled++
				return nil
			},
		},
	})
	if err != nil {
		t.Fatalf("ConfirmCashReceived: %v", err)
	}
	if result.AlreadyPaid || result.Ride.PaymentStatus != model.PaymentStatusPaid || result.Ride.Version != expectedVersion+1 {
		t.Fatalf("confirmation result = %+v", result)
	}
	if hooksCalled != 2 {
		t.Fatalf("hooks called = %d, want 2", hooksCalled)
	}
	var payment struct {
		ID         string  `db:"id"`
		Status     string  `db:"status"`
		MethodType string  `db:"method_type"`
		MethodID   *string `db:"payment_method_id"`
		Amount     int64   `db:"amount_cents"`
	}
	if err := db.Get(&payment, `SELECT id, status, method_type, payment_method_id, amount_cents FROM payments WHERE ride_id=$1 AND kind='ride_fare'`, rideID); err != nil {
		t.Fatalf("load cash payment: %v", err)
	}
	if payment.Status != model.PaymentDomainStatusPaid || payment.MethodType != "cash" || payment.MethodID != nil || payment.Amount != 1250 {
		t.Fatalf("payment after confirmation = %+v", payment)
	}
	var ledgerCount int
	var ledgerAmount int64
	var ledgerActor string
	var ledgerRow struct {
		Count  int    `db:"count"`
		Amount int64  `db:"amount"`
		Actor  string `db:"actor"`
	}
	if err := db.Get(&ledgerRow, `SELECT COUNT(*) AS count, COALESCE(SUM(amount_cents),0) AS amount, COALESCE(MIN(actor),'') AS actor FROM payment_ledger_entries WHERE payment_id=$1 AND entry_type='capture'`, payment.ID); err != nil {
		t.Fatalf("load capture ledger: %v", err)
	}
	ledgerCount, ledgerAmount, ledgerActor = ledgerRow.Count, ledgerRow.Amount, ledgerRow.Actor
	if ledgerCount != 1 || ledgerAmount != 1250 || ledgerActor != cashITDriver {
		t.Fatalf("capture ledger = count %d amount %d actor %q", ledgerCount, ledgerAmount, ledgerActor)
	}
	var earningStatus, settlementType string
	var earningRow struct {
		Status     string `db:"status"`
		Settlement string `db:"settlement_type"`
	}
	if err := db.Get(&earningRow, `SELECT status, settlement_type FROM driver_earnings WHERE ride_id=$1 AND kind='ride_earning'`, rideID); err != nil {
		t.Fatalf("load cash earning: %v", err)
	}
	earningStatus, settlementType = earningRow.Status, earningRow.Settlement
	if earningStatus != "confirmed" || settlementType != model.SettlementTypeCash {
		t.Fatalf("earning after confirmation = %s/%s", earningStatus, settlementType)
	}
	summary, err := earnings.GetEarningsSummary(cashITDriver)
	if err != nil {
		t.Fatalf("earnings summary: %v", err)
	}
	if summary.CashPendingCents != 0 || summary.CashConfirmedCents != 1250 || summary.CashTotalCents != 1250 ||
		summary.AvailableCents != 0 || summary.PendingCents != 0 || summary.LifetimeCents != 1250 {
		t.Fatalf("cash earnings summary = %+v", summary)
	}

	// Replay: idempotent 200-equivalent result, no version bump or new ledger.
	replayHooks := 0
	replay, err := repo.ConfirmCashReceived(ctx, ConfirmCashReceivedRequest{
		RideID: rideID, DriverID: cashITDriver, Now: time.Now().UTC(),
		Hooks: CashConfirmationHooks{
			RecordAudit: func(context.Context, *sqlx.Tx, CashConfirmationInfo) error {
				replayHooks++
				return nil
			},
		},
	})
	if err != nil {
		t.Fatalf("replay: %v", err)
	}
	if !replay.AlreadyPaid || replay.Ride.Version != expectedVersion+1 || replayHooks != 0 {
		t.Fatalf("replay result = %+v hooks=%d", replay, replayHooks)
	}
	if err := db.Get(&ledgerCount, `SELECT COUNT(*) FROM payment_ledger_entries WHERE payment_id=$1 AND entry_type='capture'`, payment.ID); err != nil {
		t.Fatalf("count capture ledger after replay: %v", err)
	}
	if ledgerCount != 1 {
		t.Fatalf("capture ledger entries after replay = %d, want 1", ledgerCount)
	}

	// Replay ignores a stale expected_version (retry after lost response keeps
	// the pre-transition version) and stays an idempotent no-side-effect 200.
	staleVersion := expectedVersion
	staleReplay, err := repo.ConfirmCashReceived(ctx, ConfirmCashReceivedRequest{
		RideID: rideID, DriverID: cashITDriver, ExpectedVersion: &staleVersion, Now: time.Now().UTC(),
		Hooks: CashConfirmationHooks{
			RecordAudit: func(context.Context, *sqlx.Tx, CashConfirmationInfo) error {
				t.Error("stale-version replay must not invoke hooks")
				return nil
			},
		},
	})
	if err != nil {
		t.Fatalf("stale-version replay: %v", err)
	}
	if !staleReplay.AlreadyPaid || staleReplay.Ride.Version != expectedVersion+1 {
		t.Fatalf("stale-version replay result = %+v, want already-paid version %d", staleReplay, expectedVersion+1)
	}
	if err := db.Get(&ledgerCount, `SELECT COUNT(*) FROM payment_ledger_entries WHERE payment_id=$1 AND entry_type='capture'`, payment.ID); err != nil {
		t.Fatalf("count capture ledger after stale-version replay: %v", err)
	}
	if ledgerCount != 1 {
		t.Fatalf("capture ledger entries after stale-version replay = %d, want 1", ledgerCount)
	}

	// Replay verification rejects an obligation whose status regressed to
	// pending or whose paid_at is missing/mismatched.
	if _, err := db.Exec(`UPDATE payments SET status = 'pending' WHERE id = $1`, payment.ID); err != nil {
		t.Fatalf("tamper payment status: %v", err)
	}
	if _, err := repo.ConfirmCashReceived(ctx, ConfirmCashReceivedRequest{
		RideID: rideID, DriverID: cashITDriver, Now: time.Now().UTC(),
	}); !errors.Is(err, ErrCashPaymentInconsistent) {
		t.Fatalf("replay with pending obligation error = %v, want ErrCashPaymentInconsistent", err)
	}
	if _, err := db.Exec(`UPDATE payments SET status = 'paid', paid_at = NULL WHERE id = $1`, payment.ID); err != nil {
		t.Fatalf("tamper payment paid_at: %v", err)
	}
	if _, err := repo.ConfirmCashReceived(ctx, ConfirmCashReceivedRequest{
		RideID: rideID, DriverID: cashITDriver, Now: time.Now().UTC(),
	}); !errors.Is(err, ErrCashPaymentInconsistent) {
		t.Fatalf("replay with missing obligation paid_at error = %v, want ErrCashPaymentInconsistent", err)
	}
	if _, err := db.Exec(`UPDATE payments SET paid_at = (SELECT payment_paid_at FROM rides WHERE id = $1) WHERE id = $2`, rideID, payment.ID); err != nil {
		t.Fatalf("restore payment paid_at: %v", err)
	}

	// Zero-net-fare Cash marks paid without payment/ledger/earning rows.
	zeroID := "aa000000-0000-0000-0000-000000000004"
	seedCashConfirmationRide(t, db, zeroID, paymentITRider, cashITDriver, "cash", "completed", "pending", 0)
	zero, err := repo.ConfirmCashReceived(ctx, ConfirmCashReceivedRequest{
		RideID: zeroID, DriverID: cashITDriver, Now: time.Now().UTC(),
	})
	if err != nil || zero.AlreadyPaid || zero.Ride.PaymentStatus != model.PaymentStatusPaid || zero.Ride.Version != 2 {
		t.Fatalf("zero-fare confirmation = %+v err=%v", zero, err)
	}
	if err := db.Get(&paymentCount, `SELECT COUNT(*) FROM payments WHERE ride_id=$1`, zeroID); err != nil || paymentCount != 0 {
		t.Fatalf("zero-fare obligations = %d err=%v, want 0", paymentCount, err)
	}

	// Positive-fare Cash with zero net earning (full commission / rounding to
	// zero): completion inserts no earning row, so confirmation still records
	// the payment obligation/capture and marks paid without waiting for one.
	zeroNetCases := []struct {
		id         string
		fare       float64
		commission float64
		wantAmount int64
	}{
		{"aa000000-0000-0000-0000-000000000005", 12.5, 1.0, 1250},
		{"aa000000-0000-0000-0000-000000000006", 0.01, 0.6, 1},
	}
	for _, tc := range zeroNetCases {
		seedCashConfirmationRide(t, db, tc.id, paymentITRider, cashITDriver, "cash", "completed", "pending", tc.fare)
		zn, err := repo.ConfirmCashReceived(ctx, ConfirmCashReceivedRequest{
			RideID: tc.id, DriverID: cashITDriver, Now: time.Now().UTC(), CommissionRate: tc.commission,
		})
		if err != nil || zn.AlreadyPaid || zn.Ride.PaymentStatus != model.PaymentStatusPaid || zn.Ride.Version != 2 {
			t.Fatalf("zero-net confirmation fare=%v commission=%v = %+v err=%v", tc.fare, tc.commission, zn, err)
		}
		var zPay struct {
			ID     string `db:"id"`
			Status string `db:"status"`
			Amount int64  `db:"amount_cents"`
		}
		if err := db.Get(&zPay, `SELECT id, status, amount_cents FROM payments WHERE ride_id=$1 AND kind='ride_fare'`, tc.id); err != nil {
			t.Fatalf("load zero-net payment fare=%v: %v", tc.fare, err)
		}
		if zPay.Status != model.PaymentDomainStatusPaid || zPay.Amount != tc.wantAmount {
			t.Fatalf("zero-net payment fare=%v = %+v, want paid %d", tc.fare, zPay, tc.wantAmount)
		}
		if err := db.Get(&ledgerRow, `SELECT COUNT(*) AS count, COALESCE(SUM(amount_cents),0) AS amount, COALESCE(MIN(actor),'') AS actor FROM payment_ledger_entries WHERE payment_id=$1 AND entry_type='capture'`, zPay.ID); err != nil {
			t.Fatalf("load zero-net capture ledger: %v", err)
		}
		if ledgerRow.Count != 1 || ledgerRow.Amount != tc.wantAmount || ledgerRow.Actor != cashITDriver {
			t.Fatalf("zero-net capture ledger fare=%v = %+v, want one capture of %d by driver", tc.fare, ledgerRow, tc.wantAmount)
		}
		if err := db.Get(&paymentCount, `SELECT COUNT(*) FROM driver_earnings WHERE ride_id=$1 AND kind='ride_earning'`, tc.id); err != nil || paymentCount != 0 {
			t.Fatalf("zero-net earning rows fare=%v = %d err=%v, want 0", tc.fare, paymentCount, err)
		}
		replay, err := repo.ConfirmCashReceived(ctx, ConfirmCashReceivedRequest{
			RideID: tc.id, DriverID: cashITDriver, Now: time.Now().UTC(), CommissionRate: tc.commission,
		})
		if err != nil || !replay.AlreadyPaid || replay.Ride.Version != 2 {
			t.Fatalf("zero-net replay fare=%v = %+v err=%v", tc.fare, replay, err)
		}
		if err := db.Get(&ledgerRow, `SELECT COUNT(*) AS count, COALESCE(SUM(amount_cents),0) AS amount, COALESCE(MIN(actor),'') AS actor FROM payment_ledger_entries WHERE payment_id=$1 AND entry_type='capture'`, zPay.ID); err != nil {
			t.Fatalf("reload zero-net capture ledger after replay: %v", err)
		}
		if ledgerRow.Count != 1 {
			t.Fatalf("zero-net replay duplicated capture ledger: %+v", ledgerRow)
		}
	}
}

func waitCashGoroutines(t *testing.T, wg *sync.WaitGroup, timeout time.Duration) {
	t.Helper()
	done := make(chan struct{})
	go func() {
		wg.Wait()
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(timeout):
		t.Fatal("cash confirmation concurrency test timed out (possible deadlock)")
	}
}

func isPostgresDeadlock(err error) bool {
	var pqErr *pq.Error
	return errors.As(err, &pqErr) && pqErr.Code == "40P01"
}

func cashCountIT(t *testing.T, db *sqlx.DB, query string, args ...any) int64 {
	t.Helper()
	var n int64
	if err := db.Get(&n, query, args...); err != nil {
		t.Fatalf("count query failed: %v (query: %s)", err, query)
	}
	return n
}

// seedConfirmableCashRide seeds a completed 12.50 USD Cash ride with the
// pending ride_fare obligation and pending 1250-cent cash earning that
// completion produces in production.
func seedConfirmableCashRide(t *testing.T, db *sqlx.DB, domain *PaymentDomainRepo, earnings *EarningsRepo, rideID string) string {
	t.Helper()
	seedCashConfirmationRide(t, db, rideID, paymentITRider, cashITDriver, "cash", "completed", "pending", 12.5)
	payment, err := domain.EnsureRideObligation(context.Background(), EnsurePaymentRequest{
		RideID:      rideID,
		RiderID:     paymentITRider,
		DriverID:    strPtr(cashITDriver),
		MethodType:  model.PaymentMethodTypeCash,
		Kind:        model.PaymentKindRideFare,
		AmountCents: 1250,
		Currency:    "USD",
	})
	if err != nil || payment == nil || payment.ID == "" {
		t.Fatalf("seed cash ride %s obligation: payment=%+v err=%v", rideID, payment, err)
	}
	if err := earnings.CreditRideEarning(cashITDriver, rideID, mustCashNetEarningCents(t, 1250, 0), model.SettlementTypeCash); err != nil {
		t.Fatalf("seed cash ride %s earning: %v", rideID, err)
	}
	return payment.ID
}

func assertCashRideFullyConfirmed(t *testing.T, db *sqlx.DB, rideID string, wantVersion, wantAmount int64) {
	t.Helper()
	var rideRow struct {
		PaymentStatus string     `db:"payment_status"`
		PaymentPaidAt *time.Time `db:"payment_paid_at"`
		Version       int64      `db:"version"`
	}
	if err := db.Get(&rideRow, `SELECT payment_status, payment_paid_at, version FROM rides WHERE id=$1`, rideID); err != nil {
		t.Fatalf("read ride %s after confirmation: %v", rideID, err)
	}
	if rideRow.PaymentStatus != model.PaymentStatusPaid || rideRow.PaymentPaidAt == nil || rideRow.Version != wantVersion {
		t.Fatalf("ride %s after confirmation = %+v, want paid/v%d with paid_at", rideID, rideRow, wantVersion)
	}
	var payRow struct {
		ID         string     `db:"id"`
		Status     string     `db:"status"`
		MethodType string     `db:"method_type"`
		PaidAt     *time.Time `db:"paid_at"`
	}
	if err := db.Get(&payRow, `SELECT id, status, method_type, paid_at FROM payments WHERE ride_id=$1 AND kind='ride_fare'`, rideID); err != nil {
		t.Fatalf("read ride %s payment after confirmation: %v", rideID, err)
	}
	if payRow.Status != model.PaymentDomainStatusPaid || payRow.MethodType != model.PaymentMethodTypeCash ||
		payRow.PaidAt == nil || !payRow.PaidAt.Equal(*rideRow.PaymentPaidAt) {
		t.Fatalf("ride %s payment after confirmation = %+v, ride paid_at=%v", rideID, payRow, rideRow.PaymentPaidAt)
	}
	var captureRow struct {
		Count  int64  `db:"count"`
		Amount int64  `db:"amount"`
		Actor  string `db:"actor"`
	}
	if err := db.Get(&captureRow, `
		SELECT COUNT(*)::bigint AS count, COALESCE(SUM(amount_cents),0)::bigint AS amount,
		       COALESCE(MIN(actor),'') AS actor
		FROM payment_ledger_entries
		WHERE payment_id=$1 AND entry_type='capture'`, payRow.ID); err != nil {
		t.Fatalf("read ride %s capture ledger: %v", rideID, err)
	}
	if captureRow.Count != 1 || captureRow.Amount != wantAmount || captureRow.Actor != cashITDriver {
		t.Fatalf("ride %s capture ledger = %+v, want one capture of %d by driver", rideID, captureRow, wantAmount)
	}
	if totalEntries := cashCountIT(t, db, `SELECT COUNT(*)::bigint FROM payment_ledger_entries WHERE payment_id=$1`, payRow.ID); totalEntries != 1 {
		t.Fatalf("ride %s ledger entries = %d, want exactly 1 capture", rideID, totalEntries)
	}
	var earningRow struct {
		Status         string `db:"status"`
		SettlementType string `db:"settlement_type"`
		AmountCents    int64  `db:"amount_cents"`
	}
	if err := db.Get(&earningRow, `SELECT status, settlement_type, amount_cents FROM driver_earnings WHERE ride_id=$1 AND kind='ride_earning'`, rideID); err != nil {
		t.Fatalf("read ride %s earning after confirmation: %v", rideID, err)
	}
	if earningRow.Status != "confirmed" || earningRow.SettlementType != model.SettlementTypeCash || earningRow.AmountCents != wantAmount {
		t.Fatalf("ride %s earning after confirmation = %+v, want confirmed cash %d", rideID, earningRow, wantAmount)
	}
}

// TestConfirmCashReceivedConcurrentSameRideSingleTransition proves that two
// concurrent confirmations for the same ride (two distinct client
// Idempotency-Keys both reaching the repository) serialize on the ride row:
// exactly one pending -> paid transition and side-effect set runs, while the
// other becomes a consistent already-paid replay (even with a stale
// expected_version) and never duplicates capture ledger or earning transition.
func TestConfirmCashReceivedConcurrentSameRideSingleTransition(t *testing.T) {
	db := setupCashConfirmationSchema(t)
	seedPaymentActors(t, db)
	repo := NewPaymentDomainRepo(db)
	earnings := NewEarningsRepo(db, "USD")
	ctx := context.Background()

	for i := 0; i < 4; i++ {
		rideID := fmt.Sprintf("ab000000-0000-0000-0000-%012d", i+1)
		seedConfirmableCashRide(t, db, repo, earnings, rideID)

		var outboxCalls, auditCalls int32
		results := make([]*ConfirmCashReceivedResult, 2)
		errs := make([]error, 2)
		start := make(chan struct{})
		var wg sync.WaitGroup
		for worker := 0; worker < 2; worker++ {
			wg.Add(1)
			go func(idx int) {
				defer wg.Done()
				<-start
				expected := int64(1)
				res, err := repo.ConfirmCashReceived(ctx, ConfirmCashReceivedRequest{
					RideID: rideID, DriverID: cashITDriver, ExpectedVersion: &expected, Now: time.Now().UTC(),
					Hooks: CashConfirmationHooks{
						EnqueueOutbox: func(context.Context, *sqlx.Tx, CashConfirmationInfo) error {
							atomic.AddInt32(&outboxCalls, 1)
							return nil
						},
						RecordAudit: func(context.Context, *sqlx.Tx, CashConfirmationInfo) error {
							atomic.AddInt32(&auditCalls, 1)
							return nil
						},
					},
				})
				results[idx], errs[idx] = res, err
			}(worker)
		}
		close(start)
		waitCashGoroutines(t, &wg, 15*time.Second)

		transitions, replays := 0, 0
		for idx, confirmErr := range errs {
			if confirmErr != nil {
				if isPostgresDeadlock(confirmErr) {
					t.Fatalf("ride %s concurrent confirm %d deadlocked: %v", rideID, idx, confirmErr)
				}
				t.Fatalf("ride %s concurrent confirm %d error: %v", rideID, idx, confirmErr)
			}
			res := results[idx]
			if res == nil || res.Ride == nil || res.Ride.PaymentStatus != model.PaymentStatusPaid || res.Ride.Version != 2 {
				t.Fatalf("ride %s concurrent confirm %d result = %+v, want paid/v2", rideID, idx, res)
			}
			if res.AlreadyPaid {
				replays++
			} else {
				transitions++
			}
		}
		if transitions != 1 || replays != 1 {
			t.Fatalf("ride %s transitions=%d replays=%d, want exactly 1 transition and 1 idempotent replay", rideID, transitions, replays)
		}
		if got := atomic.LoadInt32(&outboxCalls); got != 1 {
			t.Fatalf("ride %s outbox hook calls = %d, want 1", rideID, got)
		}
		if got := atomic.LoadInt32(&auditCalls); got != 1 {
			t.Fatalf("ride %s audit hook calls = %d, want 1", rideID, got)
		}
		assertCashRideFullyConfirmed(t, db, rideID, 2, 1250)
	}
}

// TestConfirmCashReceivedCompletionRaceAndFailedCreditRecovery covers the
// completion transaction seam: confirmation is rejected until the ride is
// completed, missing obligation/earning (prior completion-credit failure)
// rolls back retryably without partial paid, and a concurrent completion
// (status -> obligation -> cash earning) always converges on a valid outcome
// with exactly one capture once completion finishes.
func TestConfirmCashReceivedCompletionRaceAndFailedCreditRecovery(t *testing.T) {
	db := setupCashConfirmationSchema(t)
	seedPaymentActors(t, db)
	repo := NewPaymentDomainRepo(db)
	earnings := NewEarningsRepo(db, "USD")
	rides := NewRideRepo(db)
	ctx := context.Background()

	// Completion not yet committed: confirmation rejects with the fixed
	// not-completed conflict and writes no obligation.
	earlyID := "ac000000-0000-0000-0000-000000000001"
	seedCashConfirmationRide(t, db, earlyID, paymentITRider, cashITDriver, "cash", "in_progress", "pending", 12.5)
	if _, err := repo.ConfirmCashReceived(ctx, ConfirmCashReceivedRequest{
		RideID: earlyID, DriverID: cashITDriver, Now: time.Now().UTC(),
	}); !errors.Is(err, ErrConflict) || !errors.Is(err, ErrCashPaymentNotCompleted) {
		t.Fatalf("in-progress confirmation error = %v, want conflict + ErrCashPaymentNotCompleted", err)
	}
	if got := cashCountIT(t, db, `SELECT COUNT(*)::bigint FROM payments WHERE ride_id=$1`, earlyID); got != 0 {
		t.Fatalf("in-progress confirmation wrote %d payments, want 0", got)
	}

	// Completion committed status + pending obligation but the cash earning
	// credit failed/was not written: confirmation must fail retryably with no
	// partial paid; after recovery credit it confirms exactly once.
	failedID := "ac000000-0000-0000-0000-000000000002"
	seedCashConfirmationRide(t, db, failedID, paymentITRider, cashITDriver, "cash", "in_progress", "pending", 12.5)
	completedAt := time.Now().UTC()
	if completed, err := rides.UpdateRideStatusFrom(failedID, []string{"in_progress"}, "completed", &completedAt); err != nil || !completed {
		t.Fatalf("complete ride %s: completed=%v err=%v", failedID, completed, err)
	}
	failedPayment, err := repo.EnsureRideObligation(ctx, EnsurePaymentRequest{
		RideID: failedID, RiderID: paymentITRider, DriverID: strPtr(cashITDriver),
		MethodType: model.PaymentMethodTypeCash, Kind: model.PaymentKindRideFare,
		AmountCents: 1250, Currency: "USD",
	})
	if err != nil || failedPayment == nil {
		t.Fatalf("ensure obligation for failed-credit ride: payment=%+v err=%v", failedPayment, err)
	}
	if _, err := repo.ConfirmCashReceived(ctx, ConfirmCashReceivedRequest{
		RideID: failedID, DriverID: cashITDriver, Now: time.Now().UTC(),
	}); !errors.Is(err, ErrCashPaymentInconsistent) {
		t.Fatalf("missing completion earning error = %v, want ErrCashPaymentInconsistent", err)
	}
	var failedRow struct {
		PaymentStatus string `db:"payment_status"`
		Version       int64  `db:"version"`
	}
	if err := db.Get(&failedRow, `SELECT payment_status, version FROM rides WHERE id=$1`, failedID); err != nil {
		t.Fatalf("read failed-credit ride: %v", err)
	}
	if failedRow.PaymentStatus != model.PaymentStatusPending || failedRow.Version != 1 {
		t.Fatalf("failed-credit ride after aborted confirmation = %+v, want pending/v1", failedRow)
	}
	if got := cashCountIT(t, db, `SELECT COUNT(*)::bigint FROM payment_ledger_entries l JOIN payments p ON p.id=l.payment_id WHERE p.ride_id=$1`, failedID); got != 0 {
		t.Fatalf("failed-credit ride ledger entries = %d, want 0", got)
	}
	if err := earnings.CreditRideEarning(cashITDriver, failedID, mustCashNetEarningCents(t, 1250, 0), model.SettlementTypeCash); err != nil {
		t.Fatalf("recovery cash earning credit: %v", err)
	}
	recovered, err := repo.ConfirmCashReceived(ctx, ConfirmCashReceivedRequest{
		RideID: failedID, DriverID: cashITDriver, Now: time.Now().UTC(),
	})
	if err != nil || recovered.AlreadyPaid || recovered.Ride.PaymentStatus != model.PaymentStatusPaid || recovered.Ride.Version != 2 {
		t.Fatalf("recovered confirmation = %+v err=%v, want paid/v2 transition", recovered, err)
	}
	recoveredReplay, err := repo.ConfirmCashReceived(ctx, ConfirmCashReceivedRequest{
		RideID: failedID, DriverID: cashITDriver, Now: time.Now().UTC(),
	})
	if err != nil || !recoveredReplay.AlreadyPaid || recoveredReplay.Ride.Version != 2 {
		t.Fatalf("recovered replay = %+v err=%v, want already-paid/v2", recoveredReplay, err)
	}
	assertCashRideFullyConfirmed(t, db, failedID, 2, 1250)

	// Completion committed status but neither obligation nor earning yet: the
	// confirmation's ensured obligation rolls back with the whole tx, then a
	// recovered completion confirms cleanly on retry.
	gapID := "ac000000-0000-0000-0000-000000000003"
	seedCashConfirmationRide(t, db, gapID, paymentITRider, cashITDriver, "cash", "in_progress", "pending", 12.5)
	if completed, err := rides.UpdateRideStatusFrom(gapID, []string{"in_progress"}, "completed", &completedAt); err != nil || !completed {
		t.Fatalf("complete gap ride %s: completed=%v err=%v", gapID, completed, err)
	}
	if _, err := repo.ConfirmCashReceived(ctx, ConfirmCashReceivedRequest{
		RideID: gapID, DriverID: cashITDriver, Now: time.Now().UTC(),
	}); !errors.Is(err, ErrCashPaymentInconsistent) {
		t.Fatalf("missing obligation+earning error = %v, want ErrCashPaymentInconsistent", err)
	}
	if got := cashCountIT(t, db, `SELECT COUNT(*)::bigint FROM payments WHERE ride_id=$1`, gapID); got != 0 {
		t.Fatalf("missing-obligation confirmation rollback left %d payments, want 0", got)
	}
	if _, err := repo.EnsureRideObligation(ctx, EnsurePaymentRequest{
		RideID: gapID, RiderID: paymentITRider, DriverID: strPtr(cashITDriver),
		MethodType: model.PaymentMethodTypeCash, Kind: model.PaymentKindRideFare,
		AmountCents: 1250, Currency: "USD",
	}); err != nil {
		t.Fatalf("recover gap obligation: %v", err)
	}
	if err := earnings.CreditRideEarning(cashITDriver, gapID, mustCashNetEarningCents(t, 1250, 0), model.SettlementTypeCash); err != nil {
		t.Fatalf("recover gap earning: %v", err)
	}
	if gapRes, err := repo.ConfirmCashReceived(ctx, ConfirmCashReceivedRequest{
		RideID: gapID, DriverID: cashITDriver, Now: time.Now().UTC(),
	}); err != nil || gapRes.AlreadyPaid || gapRes.Ride.PaymentStatus != model.PaymentStatusPaid || gapRes.Ride.Version != 2 {
		t.Fatalf("gap ride confirmation = %+v err=%v, want paid/v2 transition", gapRes, err)
	}
	assertCashRideFullyConfirmed(t, db, gapID, 2, 1250)

	// True concurrent completion vs confirmation race. Completion mirrors the
	// service's three separate steps (status CAS, payment obligation, earnings
	// credit). Confirmation may reject while completion is incomplete or
	// succeed after it; either way after completion finishes there is exactly
	// one paid ride/capture/confirmed earning.
	for i := 0; i < 6; i++ {
		raceID := fmt.Sprintf("ad000000-0000-0000-0000-%012d", i+1)
		seedCashConfirmationRide(t, db, raceID, paymentITRider, cashITDriver, "cash", "in_progress", "pending", 12.5)
		start := make(chan struct{})
		var wg sync.WaitGroup
		var completionErr, confirmErr error
		var confirmResult *ConfirmCashReceivedResult
		wg.Add(2)
		go func(id string) {
			defer wg.Done()
			<-start
			now := time.Now().UTC()
			completed, err := rides.UpdateRideStatusFrom(id, []string{"in_progress"}, "completed", &now)
			if err != nil {
				completionErr = err
				return
			}
			if !completed {
				completionErr = errors.New("completion transition did not win")
				return
			}
			if _, err := repo.EnsureRideObligation(ctx, EnsurePaymentRequest{
				RideID: id, RiderID: paymentITRider, DriverID: strPtr(cashITDriver),
				MethodType: model.PaymentMethodTypeCash, Kind: model.PaymentKindRideFare,
				AmountCents: 1250, Currency: "USD",
			}); err != nil {
				completionErr = err
				return
			}
			completionErr = earnings.CreditRideEarning(cashITDriver, id, mustCashNetEarningCents(t, 1250, 0), model.SettlementTypeCash)
		}(raceID)
		go func(id string) {
			defer wg.Done()
			<-start
			confirmResult, confirmErr = repo.ConfirmCashReceived(ctx, ConfirmCashReceivedRequest{
				RideID: id, DriverID: cashITDriver, Now: time.Now().UTC(),
			})
		}(raceID)
		close(start)
		waitCashGoroutines(t, &wg, 15*time.Second)

		if completionErr != nil {
			t.Fatalf("race ride %s completion error: %v", raceID, completionErr)
		}
		if isPostgresDeadlock(confirmErr) {
			t.Fatalf("race ride %s confirmation deadlocked: %v", raceID, confirmErr)
		}
		if confirmErr == nil {
			if confirmResult == nil || confirmResult.Ride == nil || confirmResult.Ride.Version != 2 {
				t.Fatalf("race ride %s confirmed result = %+v, want v2", raceID, confirmResult)
			}
			replay, err := repo.ConfirmCashReceived(ctx, ConfirmCashReceivedRequest{
				RideID: raceID, DriverID: cashITDriver, Now: time.Now().UTC(),
			})
			if err != nil || !replay.AlreadyPaid || replay.Ride.Version != 2 {
				t.Fatalf("race ride %s replay = %+v err=%v, want already-paid/v2", raceID, replay, err)
			}
		} else {
			allowed := errors.Is(confirmErr, ErrCashPaymentNotCompleted) ||
				errors.Is(confirmErr, ErrCashPaymentInconsistent) ||
				(errors.Is(confirmErr, ErrConflict) && errors.Is(confirmErr, ErrCashPaymentNotConfirmable))
			if !allowed {
				t.Fatalf("race ride %s unexpected confirmation error: %v", raceID, confirmErr)
			}
			var preRetry struct {
				PaymentStatus string `db:"payment_status"`
				Version       int64  `db:"version"`
			}
			if err := db.Get(&preRetry, `SELECT payment_status, version FROM rides WHERE id=$1`, raceID); err != nil {
				t.Fatalf("race ride %s read pre-retry ride: %v", raceID, err)
			}
			if preRetry.PaymentStatus != model.PaymentStatusPending || preRetry.Version != 1 {
				t.Fatalf("race ride %s partial paid after rejected confirm: %+v, want pending/v1", raceID, preRetry)
			}
			if got := cashCountIT(t, db, `SELECT COUNT(*)::bigint FROM payment_ledger_entries l JOIN payments p ON p.id=l.payment_id WHERE p.ride_id=$1`, raceID); got != 0 {
				t.Fatalf("race ride %s capture ledger after rejected confirm = %d, want 0", raceID, got)
			}
			retried, err := repo.ConfirmCashReceived(ctx, ConfirmCashReceivedRequest{
				RideID: raceID, DriverID: cashITDriver, Now: time.Now().UTC(),
			})
			if err != nil || retried.AlreadyPaid || retried.Ride.PaymentStatus != model.PaymentStatusPaid || retried.Ride.Version != 2 {
				t.Fatalf("race ride %s retry = %+v err=%v, want paid/v2 transition", raceID, retried, err)
			}
		}
		assertCashRideFullyConfirmed(t, db, raceID, 2, 1250)
	}
}

// setupCashCancellationFixtures extends the payment scratch schema with the
// real migration 046 cancellation reason/policy tables so the cancel path can
// be exercised against the same browser ride row.
func setupCashCancellationFixtures(t *testing.T, db *sqlx.DB) {
	t.Helper()
	mustExec(t, db, `CREATE TABLE IF NOT EXISTS fare_regions (
		region_id TEXT PRIMARY KEY,
		currency TEXT NOT NULL,
		timezone TEXT NOT NULL DEFAULT 'UTC',
		created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
		updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
	)`)
	raw, err := os.ReadFile("../database/migrations/046_cancellation_fees_and_reasons.up.sql")
	if err != nil {
		t.Fatalf("read migration 046: %v", err)
	}
	if _, err := db.Exec(string(raw)); err != nil {
		t.Fatalf("apply migration 046 in cash scratch schema: %v", err)
	}
}

// TestConfirmCashReceivedLockOrderNoDeadlockWithAdjacentPaths races Cash
// confirmation against the payment paths that lock the same ride/payment rows
// (method change: ride->payment; payment-locking webhook: payment; cancel:
// ride->obligation; refund: payment). Confirmation's fixed lock order
// ride -> ride_fare payment -> driver earning must serialize without deadlock
// and leave every path's expected outcome intact.
func TestConfirmCashReceivedLockOrderNoDeadlockWithAdjacentPaths(t *testing.T) {
	db := setupCashConfirmationSchema(t)
	seedPaymentActors(t, db)
	setupCashCancellationFixtures(t, db)
	repo := NewPaymentDomainRepo(db)
	earnings := NewEarningsRepo(db, "USD")
	rides := NewRideRepo(db)
	cancellations := NewCancellationRepo(db)
	ctx := context.Background()

	t.Run("method-change", func(t *testing.T) {
		for i := 0; i < 3; i++ {
			rideID := fmt.Sprintf("ae000000-0000-0000-0000-%012d", i+1)
			seedConfirmableCashRide(t, db, repo, earnings, rideID)
			start := make(chan struct{})
			var wg sync.WaitGroup
			var confirmRes *ConfirmCashReceivedResult
			var confirmErr, updateErr error
			wg.Add(2)
			go func() {
				defer wg.Done()
				<-start
				confirmRes, confirmErr = repo.ConfirmCashReceived(ctx, ConfirmCashReceivedRequest{
					RideID: rideID, DriverID: cashITDriver, Now: time.Now().UTC(),
				})
			}()
			go func() {
				defer wg.Done()
				<-start
				_, updateErr = rides.UpdateRidePaymentMethodForRider(ctx, UpdateRidePaymentMethodRequest{
					RideID: rideID, RiderID: paymentITRider, PaymentMethodType: model.PaymentMethodTypeCash,
				})
			}()
			close(start)
			waitCashGoroutines(t, &wg, 15*time.Second)

			if isPostgresDeadlock(confirmErr) || isPostgresDeadlock(updateErr) {
				t.Fatalf("method-change race deadlocked: confirm=%v update=%v", confirmErr, updateErr)
			}
			if confirmErr != nil || confirmRes == nil || confirmRes.AlreadyPaid || confirmRes.Ride.Version != 2 {
				t.Fatalf("method-change race confirm = %+v err=%v, want paid/v2 transition", confirmRes, confirmErr)
			}
			if !errors.Is(updateErr, ErrPaymentMethodLocked) {
				t.Fatalf("completed-ride method change error = %v, want ErrPaymentMethodLocked", updateErr)
			}
			assertCashRideFullyConfirmed(t, db, rideID, 2, 1250)
		}
	})

	t.Run("webhook", func(t *testing.T) {
		for i := 0; i < 3; i++ {
			rideID := fmt.Sprintf("af000000-0000-0000-0000-%012d", i+1)
			paymentID := seedConfirmableCashRide(t, db, repo, earnings, rideID)
			now := time.Now().UTC()
			eventID := fmt.Sprintf("evt_cash_lock_%d", i+1)
			start := make(chan struct{})
			var wg sync.WaitGroup
			var confirmRes *ConfirmCashReceivedResult
			var confirmErr, webhookErr error
			wg.Add(2)
			go func() {
				defer wg.Done()
				<-start
				confirmRes, confirmErr = repo.ConfirmCashReceived(ctx, ConfirmCashReceivedRequest{
					RideID: rideID, DriverID: cashITDriver, Now: time.Now().UTC(),
				})
			}()
			go func() {
				defer wg.Done()
				<-start
				_, webhookErr = repo.ProcessWebhookEvent(ctx, ProcessWebhookEventRequest{
					Provider: "stripe", ProviderEventID: eventID, EventType: "refund.succeeded",
					PayloadHash: "cash-lock-hash", Signature: "cash-lock-sig", SignatureTimestamp: now.Unix(),
					Payload: json.RawMessage(`{"id":"evt_cash_lock"}`), Now: now,
					PaymentID: paymentID, AmountCents: 400, Currency: "EUR",
				})
			}()
			close(start)
			waitCashGoroutines(t, &wg, 15*time.Second)

			if isPostgresDeadlock(confirmErr) || isPostgresDeadlock(webhookErr) {
				t.Fatalf("webhook race deadlocked: confirm=%v webhook=%v", confirmErr, webhookErr)
			}
			if confirmErr != nil || confirmRes == nil || confirmRes.AlreadyPaid || confirmRes.Ride.Version != 2 {
				t.Fatalf("webhook race confirm = %+v err=%v, want paid/v2 transition", confirmRes, confirmErr)
			}
			if webhookErr == nil {
				t.Fatal("currency-mismatched refund webhook unexpectedly succeeded")
			}
			var eventStatus string
			if err := db.Get(&eventStatus, `SELECT status FROM payment_webhook_events WHERE provider='stripe' AND provider_event_id=$1`, eventID); err != nil {
				t.Fatalf("read failed webhook event: %v", err)
			}
			if eventStatus != model.WebhookStatusFailed {
				t.Fatalf("webhook event status = %q, want failed", eventStatus)
			}
			if got := cashCountIT(t, db, `SELECT COUNT(*)::bigint FROM payment_refunds WHERE payment_id=$1`, paymentID); got != 0 {
				t.Fatalf("failed refund webhook wrote %d refund rows, want 0", got)
			}
			assertCashRideFullyConfirmed(t, db, rideID, 2, 1250)
		}
	})

	t.Run("cancel", func(t *testing.T) {
		for i := 0; i < 3; i++ {
			rideID := fmt.Sprintf("b0000000-0000-0000-0000-%012d", i+1)
			seedCashConfirmationRide(t, db, rideID, paymentITRider, cashITDriver, "cash", "accepted", "pending", 12.5)
			start := make(chan struct{})
			var wg sync.WaitGroup
			var cancelRes *CancelRideResult
			var confirmErr, cancelErr error
			wg.Add(2)
			go func() {
				defer wg.Done()
				<-start
				_, confirmErr = repo.ConfirmCashReceived(ctx, ConfirmCashReceivedRequest{
					RideID: rideID, DriverID: cashITDriver, Now: time.Now().UTC(),
				})
			}()
			go func() {
				defer wg.Done()
				<-start
				cancelRes, cancelErr = cancellations.CancelRideAtomic(ctx, CancelRideRequest{
					RideID: rideID, Actor: "rider", ReasonCode: "rider_changed_plan",
					ExpectedFrom: model.ValidCancellationStatuses(), Now: time.Now().UTC(),
				})
			}()
			close(start)
			waitCashGoroutines(t, &wg, 15*time.Second)

			if isPostgresDeadlock(confirmErr) || isPostgresDeadlock(cancelErr) {
				t.Fatalf("cancel race deadlocked: confirm=%v cancel=%v", confirmErr, cancelErr)
			}
			if cancelErr != nil || cancelRes == nil || cancelRes.AlreadyCancelled || cancelRes.Ride.Status != "cancelled" {
				t.Fatalf("cancel race result = %+v err=%v, want fresh cancelled transition", cancelRes, cancelErr)
			}
			if !errors.Is(confirmErr, ErrConflict) || !errors.Is(confirmErr, ErrCashPaymentNotCompleted) {
				t.Fatalf("cancel race confirm error = %v, want conflict + ErrCashPaymentNotCompleted", confirmErr)
			}
			if got := cashCountIT(t, db, `SELECT COUNT(*)::bigint FROM payments WHERE ride_id=$1`, rideID); got != 0 {
				t.Fatalf("cancel race wrote %d payments for cancelled cash ride, want 0", got)
			}
		}
	})

	t.Run("refund", func(t *testing.T) {
		for i := 0; i < 3; i++ {
			rideID := fmt.Sprintf("b1000000-0000-0000-0000-%012d", i+1)
			paymentID := seedConfirmableCashRide(t, db, repo, earnings, rideID)
			start := make(chan struct{})
			var wg sync.WaitGroup
			var confirmRes *ConfirmCashReceivedResult
			var refundRes *model.PaymentRefund
			var confirmErr, refundErr error
			var refundCreated bool
			wg.Add(2)
			go func() {
				defer wg.Done()
				<-start
				confirmRes, confirmErr = repo.ConfirmCashReceived(ctx, ConfirmCashReceivedRequest{
					RideID: rideID, DriverID: cashITDriver, Now: time.Now().UTC(),
				})
			}()
			go func() {
				defer wg.Done()
				<-start
				refundRes, refundCreated, refundErr = repo.CreateRefund(ctx, CreateRefundRequest{
					PaymentID: paymentID, AmountCents: 400, Reason: "concurrent cash",
					IdempotencyKey: fmt.Sprintf("cash-lock-refund-%d", i+1), Actor: "admin-1",
				})
			}()
			close(start)
			waitCashGoroutines(t, &wg, 15*time.Second)

			if isPostgresDeadlock(confirmErr) || isPostgresDeadlock(refundErr) {
				t.Fatalf("refund race deadlocked: confirm=%v refund=%v", confirmErr, refundErr)
			}
			if confirmErr != nil || confirmRes == nil || confirmRes.AlreadyPaid || confirmRes.Ride.Version != 2 {
				t.Fatalf("refund race confirm = %+v err=%v, want paid/v2 transition", confirmRes, confirmErr)
			}
			if refundRes != nil || refundCreated || !errors.Is(refundErr, ErrConflict) || !errors.Is(refundErr, ErrCashPaymentOperationDenied) {
				t.Fatalf("cash refund race result = %+v created=%v err=%v, want conflict + ErrCashPaymentOperationDenied", refundRes, refundCreated, refundErr)
			}
			if got := cashCountIT(t, db, `SELECT COUNT(*)::bigint FROM payment_refunds WHERE payment_id=$1`, paymentID); got != 0 {
				t.Fatalf("cash refund race wrote %d refund rows, want 0", got)
			}
			assertCashRideFullyConfirmed(t, db, rideID, 2, 1250)
		}
	})
}

// TestConfirmCashZeroFareTamperingAndReplayVerification pins the fail-closed
// zero-fare checks: a zero-fare Cash ride must have no payment obligation,
// ledger entry or earning row on both the initial transition and the paid
// replay, and replay must validate the ride's paid timestamp/status. Positive
// fare replay must also reject a confirmed earning credited to another driver.
func TestConfirmCashZeroFareTamperingAndReplayVerification(t *testing.T) {
	db := setupCashConfirmationSchema(t)
	seedPaymentActors(t, db)
	repo := NewPaymentDomainRepo(db)
	earnings := NewEarningsRepo(db, "USD")
	ctx := context.Background()

	insertPayment := func(t *testing.T, rideID string, status string) string {
		t.Helper()
		var id string
		if err := db.Get(&id, `
			INSERT INTO payments (ride_id, rider_id, driver_id, kind, amount_cents, currency, status, method_type)
			VALUES ($1, $2, $3, 'ride_fare', 1, 'USD', $4, 'cash')
			RETURNING id`, rideID, paymentITRider, cashITDriver, status); err != nil {
			t.Fatalf("insert payment tamper for %s: %v", rideID, err)
		}
		return id
	}
	insertOtherRideLedger := func(t *testing.T, helperID string, rideID string) {
		t.Helper()
		seedCashConfirmationRide(t, db, helperID, paymentITRider, cashITDriver, "cash", "completed", "pending", 12.5)
		helperPayment, err := repo.EnsureRideObligation(ctx, EnsurePaymentRequest{
			RideID: helperID, RiderID: paymentITRider, DriverID: strPtr(cashITDriver),
			MethodType: model.PaymentMethodTypeCash, Kind: model.PaymentKindRideFare,
			AmountCents: 1250, Currency: "USD",
		})
		if err != nil || helperPayment == nil {
			t.Fatalf("seed helper obligation for ledger tamper: payment=%+v err=%v", helperPayment, err)
		}
		var ledgerID string
		if err := db.Get(&ledgerID, `
			INSERT INTO payment_ledger_entries (payment_id, ride_id, entry_type, amount_cents, currency)
			VALUES ($1, $2, 'capture', 1, 'USD')
			RETURNING id`, helperPayment.ID, rideID); err != nil {
			t.Fatalf("insert ledger tamper for %s: %v", rideID, err)
		}
	}
	insertEarning := func(t *testing.T, rideID string) {
		t.Helper()
		mustExec(t, db, `
			INSERT INTO driver_earnings (driver_id, ride_id, kind, amount_cents, status, settlement_type, currency)
			VALUES ($1, $2, 'ride_earning', 1, 'pending', 'cash', 'USD')`, cashITDriver, rideID)
	}
	assertZeroPending := func(t *testing.T, rideID string) {
		t.Helper()
		var row struct {
			PaymentStatus string `db:"payment_status"`
			Version       int64  `db:"version"`
		}
		if err := db.Get(&row, `SELECT payment_status, version FROM rides WHERE id=$1`, rideID); err != nil {
			t.Fatalf("read zero ride %s: %v", rideID, err)
		}
		if row.PaymentStatus != model.PaymentStatusPending || row.Version != 1 {
			t.Fatalf("zero ride %s after rejected confirm = %+v, want pending/v1", rideID, row)
		}
	}

	// Initial zero-fare transitions reject any pre-existing obligation,
	// ledger entry or earning row without marking the ride paid.
	for _, tc := range []struct {
		name   string
		rideID string
		tamper func(t *testing.T, rideID string)
	}{
		{"initial unexpected obligation", "b2000000-0000-0000-0000-000000000001", func(t *testing.T, rideID string) {
			insertPayment(t, rideID, model.PaymentDomainStatusPending)
		}},
		{"initial unexpected ledger", "b2000000-0000-0000-0000-000000000002", func(t *testing.T, rideID string) {
			insertOtherRideLedger(t, "b3000000-0000-0000-0000-000000000002", rideID)
		}},
		{"initial unexpected earning", "b2000000-0000-0000-0000-000000000003", func(t *testing.T, rideID string) {
			insertEarning(t, rideID)
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			seedCashConfirmationRide(t, db, tc.rideID, paymentITRider, cashITDriver, "cash", "completed", "pending", 0)
			tc.tamper(t, tc.rideID)
			if _, err := repo.ConfirmCashReceived(ctx, ConfirmCashReceivedRequest{
				RideID: tc.rideID, DriverID: cashITDriver, Now: time.Now().UTC(),
			}); !errors.Is(err, ErrCashPaymentInconsistent) {
				t.Fatalf("error = %v, want ErrCashPaymentInconsistent", err)
			}
			assertZeroPending(t, tc.rideID)
		})
	}

	// Confirmed zero-fare replay rejects missing paid timestamp, unexpected
	// obligation/ledger/earning rows, and writes no side effects.
	confirmZero := func(t *testing.T, rideID string) {
		t.Helper()
		seedCashConfirmationRide(t, db, rideID, paymentITRider, cashITDriver, "cash", "completed", "pending", 0)
		res, err := repo.ConfirmCashReceived(ctx, ConfirmCashReceivedRequest{
			RideID: rideID, DriverID: cashITDriver, Now: time.Now().UTC(),
		})
		if err != nil || res.AlreadyPaid || res.Ride.PaymentStatus != model.PaymentStatusPaid || res.Ride.Version != 2 {
			t.Fatalf("zero confirm %s = %+v err=%v, want paid/v2", rideID, res, err)
		}
	}
	for _, tc := range []struct {
		name   string
		rideID string
		tamper func(t *testing.T, rideID string)
	}{
		{"replay missing ride payment_paid_at", "b2000000-0000-0000-0000-000000000004", func(t *testing.T, rideID string) {
			mustExec(t, db, `UPDATE rides SET payment_paid_at = NULL WHERE id=$1`, rideID)
		}},
		{"replay unexpected obligation", "b2000000-0000-0000-0000-000000000005", func(t *testing.T, rideID string) {
			insertPayment(t, rideID, model.PaymentDomainStatusPaid)
		}},
		{"replay unexpected ledger", "b2000000-0000-0000-0000-000000000006", func(t *testing.T, rideID string) {
			insertOtherRideLedger(t, "b3000000-0000-0000-0000-000000000006", rideID)
		}},
		{"replay unexpected earning", "b2000000-0000-0000-0000-000000000007", func(t *testing.T, rideID string) {
			insertEarning(t, rideID)
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			confirmZero(t, tc.rideID)
			tc.tamper(t, tc.rideID)
			if _, err := repo.ConfirmCashReceived(ctx, ConfirmCashReceivedRequest{
				RideID: tc.rideID, DriverID: cashITDriver, Now: time.Now().UTC(),
			}); !errors.Is(err, ErrCashPaymentInconsistent) {
				t.Fatalf("replay error = %v, want ErrCashPaymentInconsistent", err)
			}
		})
	}

	// Positive-fare replay verifies the confirmed earning belongs to the
	// assigned driver.
	positiveID := "b2000000-0000-0000-0000-000000000008"
	seedConfirmableCashRide(t, db, repo, earnings, positiveID)
	if _, err := repo.ConfirmCashReceived(ctx, ConfirmCashReceivedRequest{
		RideID: positiveID, DriverID: cashITDriver, Now: time.Now().UTC(),
	}); err != nil {
		t.Fatalf("confirm positive cash ride: %v", err)
	}
	mustExec(t, db, `UPDATE driver_earnings SET driver_id=$2 WHERE ride_id=$1 AND kind='ride_earning'`,
		positiveID, cashITDriver2)
	if _, err := repo.ConfirmCashReceived(ctx, ConfirmCashReceivedRequest{
		RideID: positiveID, DriverID: cashITDriver, Now: time.Now().UTC(),
	}); !errors.Is(err, ErrCashPaymentInconsistent) {
		t.Fatalf("replay with wrong-driver earning error = %v, want ErrCashPaymentInconsistent", err)
	}
}
