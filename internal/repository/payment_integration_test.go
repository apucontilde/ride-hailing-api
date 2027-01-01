//go:build integration

package repository

import (
	"context"
	"errors"
	"fmt"
	"os"
	"sync"
	"testing"
	"time"

	"github.com/jmoiron/sqlx"

	"ride-hailing-api/internal/config"
	"ride-hailing-api/internal/model"
)

const (
	paymentITRider   = "11111111-1111-1111-1111-111111111111"
	paymentITRider2  = "22222222-2222-2222-2222-222222222222"
	paymentITMethod  = "33333333-3333-3333-3333-333333333333"
	paymentITMethod2 = "44444444-4444-4444-4444-444444444444"
	paymentITRide1   = "55555555-5555-5555-5555-555555555555"
	paymentITRide2   = "66666666-6666-6666-6666-666666666666"
)

// setupPaymentSchema builds a dedicated per-test schema so the real SQL
// locks/constraints can be exercised across multiple pooled connections. It
// executes the actual migration 028 file (not a hand-rolled subset), which is
// also the schema-oracle check for the new table/indexes.
func setupPaymentSchema(t *testing.T) *sqlx.DB {
	t.Helper()
	admin := connectPG(t)
	schema := fmt.Sprintf("payment_it_%d", time.Now().UnixNano())
	mustExec(t, admin, "CREATE SCHEMA "+schema)
	t.Cleanup(func() { _, _ = admin.Exec("DROP SCHEMA IF EXISTS " + schema + " CASCADE") })

	dsn := config.Load().DatabaseURL() + "&search_path=" + schema + ",public"
	db := connectDSN(t, dsn)
	db.SetMaxOpenConns(10)

	mustExec(t, db, `CREATE TABLE users (id UUID PRIMARY KEY)`)
	mustExec(t, db, `CREATE TABLE riders (user_id UUID PRIMARY KEY REFERENCES users(id))`)
	mustExec(t, db, `CREATE TABLE rider_payment_methods (
		id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
		rider_id UUID NOT NULL REFERENCES users(id),
		method_type TEXT NOT NULL CHECK (method_type IN ('card','wallet')),
		brand TEXT NOT NULL DEFAULT '',
		last4 TEXT NOT NULL DEFAULT '',
		exp_month INTEGER,
		exp_year INTEGER,
		created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
		version BIGINT NOT NULL DEFAULT 1
	)`)
	mustExec(t, db, `CREATE TABLE rides (
		id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
		rider_id UUID NOT NULL REFERENCES users(id),
		driver_id UUID,
		status TEXT NOT NULL DEFAULT 'pending',
		pickup_lat DOUBLE PRECISION NOT NULL DEFAULT 0,
		pickup_lng DOUBLE PRECISION NOT NULL DEFAULT 0,
		dropoff_lat DOUBLE PRECISION NOT NULL DEFAULT 0,
		dropoff_lng DOUBLE PRECISION NOT NULL DEFAULT 0,
		pickup_snapped_lat DOUBLE PRECISION,
		pickup_snapped_lng DOUBLE PRECISION,
		dropoff_snapped_lat DOUBLE PRECISION,
		dropoff_snapped_lng DOUBLE PRECISION,
		pickup_address TEXT NOT NULL DEFAULT '',
		dropoff_address TEXT NOT NULL DEFAULT '',
		vehicle_type TEXT NOT NULL DEFAULT 'sedan',
		idempotency_key TEXT NOT NULL DEFAULT '',
		base_fare DOUBLE PRECISION NOT NULL DEFAULT 0,
		distance_fare DOUBLE PRECISION NOT NULL DEFAULT 0,
		time_fare DOUBLE PRECISION NOT NULL DEFAULT 0,
		surge_multiplier DOUBLE PRECISION NOT NULL DEFAULT 1,
		total_fare DOUBLE PRECISION NOT NULL DEFAULT 0,
		fare_region_id TEXT,
		fare_rate_id UUID,
		fare_currency TEXT,
		fare_minor_unit_exponent SMALLINT,
		fare_base_minor BIGINT,
		fare_distance_minor BIGINT,
		fare_time_minor BIGINT,
		fare_subtotal_minor BIGINT,
		fare_tax_minor BIGINT,
		fare_tax_added_minor BIGINT,
		fare_tax_included_minor BIGINT,
		fare_fee_minor BIGINT,
		fare_discount_minor BIGINT,
		fare_total_minor BIGINT,
		fare_rules_snapshot JSONB,
		fare_breakdown_lines JSONB,
		fare_breakdown_updated_at TIMESTAMPTZ,
		grade_uplift_pct NUMERIC(6,4),
		grade_ascent_m DOUBLE PRECISION,
		actual_duration_s INTEGER,
		actual_distance_m DOUBLE PRECISION,
		payment_method_id UUID REFERENCES rider_payment_methods(id) ON DELETE SET NULL,
		payment_method_type TEXT NOT NULL DEFAULT 'cash',
		payment_status TEXT NOT NULL DEFAULT 'pending'
			CHECK (payment_status IN ('pending','paid','failed')),
		payment_paid_at TIMESTAMPTZ,
		payment_failed_at TIMESTAMPTZ,
		payment_failure_reason TEXT NOT NULL DEFAULT '',
		cash_payment_reported_at TIMESTAMPTZ,
		quoted_base_fare DOUBLE PRECISION,
		quoted_distance_fare DOUBLE PRECISION,
		quoted_time_fare DOUBLE PRECISION,
		quoted_surge_multiplier DOUBLE PRECISION,
		quoted_total_fare DOUBLE PRECISION,
		quoted_grade_uplift_pct NUMERIC(6,4),
		requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
		accepted_at TIMESTAMPTZ,
		driver_arrived_at TIMESTAMPTZ,
		started_at TIMESTAMPTZ,
		completed_at TIMESTAMPTZ,
		cancelled_at TIMESTAMPTZ,
		version BIGINT NOT NULL DEFAULT 1,
		cancelled_by TEXT NOT NULL DEFAULT '',
		cancellation_reason_code TEXT NOT NULL DEFAULT '',
		cancellation_reason_label TEXT NOT NULL DEFAULT '',
		cancellation_note TEXT NOT NULL DEFAULT '',
		cancellation_fee_cents BIGINT NOT NULL DEFAULT 0,
		cancellation_currency TEXT NOT NULL DEFAULT '',
		cancellation_fee_policy_id UUID,
		cancellation_fee_policy_snapshot JSONB,
		cancellation_fee_waiver_reason TEXT NOT NULL DEFAULT '',
		cancellation_assessed_at TIMESTAMPTZ,
		created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
		updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
	)`)
	mustExec(t, db, `CREATE TABLE ride_tips (
		id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
		ride_id UUID NOT NULL UNIQUE REFERENCES rides(id) ON DELETE CASCADE,
		rider_id UUID NOT NULL REFERENCES users(id),
		payment_method_id UUID REFERENCES rider_payment_methods(id) ON DELETE SET NULL,
		amount_cents BIGINT NOT NULL CHECK (amount_cents > 0),
		currency TEXT NOT NULL DEFAULT 'USD',
		created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
	)`)

	for _, file := range []string{
		"../database/migrations/028_payment_attempts.up.sql",
		"../database/migrations/031_public_payment_failure_codes.up.sql",
		"../database/migrations/035_payment_domain_model.up.sql",
		"../database/migrations/047_cancellation_fee_payment_attempts.up.sql",
		"../database/migrations/049_rider_payment_method_default.up.sql",
	} {
		migration, err := os.ReadFile(file)
		if err != nil {
			t.Fatalf("read migration %s: %v", file, err)
		}
		if _, err := db.Exec(string(migration)); err != nil {
			t.Fatalf("apply migration %s: %v", file, err)
		}
	}
	return db
}

func seedPaymentActors(t *testing.T, db *sqlx.DB) {
	t.Helper()
	mustExec(t, db, `INSERT INTO users (id) VALUES ($1), ($2)`, paymentITRider, paymentITRider2)
	mustExec(t, db, `INSERT INTO riders (user_id) VALUES ($1), ($2)`, paymentITRider, paymentITRider2)
	mustExec(t, db, `INSERT INTO rider_payment_methods (id, rider_id, method_type, brand, last4)
		VALUES ($1, $2, 'card', 'visa', '4242'), ($3, $2, 'card', 'mastercard', '4444')`,
		paymentITMethod, paymentITRider, paymentITMethod2)
}

func seedPaymentRide(t *testing.T, db *sqlx.DB, rideID, riderID, methodID, status, paymentStatus string, totalFare float64) {
	t.Helper()
	var method any
	methodType := model.PaymentMethodTypeCash
	if methodID != "" {
		method = methodID
		methodType = model.PaymentMethodTypeCard
	}
	mustExec(t, db, `INSERT INTO rides (id, rider_id, status, pickup_lat, pickup_lng, dropoff_lat, dropoff_lng,
			payment_method_id, payment_method_type, payment_status, total_fare, fare_currency)
		VALUES ($1, $2, $3, 9.93, -84.08, 9.94, -84.07, $4, $5, $6, $7, 'USD')`,
		rideID, riderID, status, method, methodType, paymentStatus, totalFare)
}

func TestPaymentAttemptsMigrationSchemaConstraints(t *testing.T) {
	db := setupPaymentSchema(t)
	seedPaymentActors(t, db)
	seedPaymentRide(t, db, paymentITRide1, paymentITRider, paymentITMethod, "completed", "pending", 12.5)

	insertAttempt := func(status, key string, amount int64) error {
		_, err := db.Exec(`
			INSERT INTO payment_attempts
				(ride_id, rider_id, payment_method_id, status, amount_cents, currency, provider_idempotency_key)
			VALUES ($1, $2, $3, $4, $5, 'USD', $6)`,
			paymentITRide1, paymentITRider, paymentITMethod, status, amount, key)
		return err
	}

	if err := insertAttempt("processing", "key-active-1", 1250); err != nil {
		t.Fatalf("insert active attempt: %v", err)
	}
	// Partial unique index: a second non-terminal attempt for the same ride is
	// impossible even if a caller bypasses the repository lock.
	if err := insertAttempt("pending", "key-active-2", 1250); err == nil {
		t.Fatal("second active attempt for the same ride must violate uq_payment_attempts_active_ride")
	}
	if err := insertAttempt("processing", "key-active-3", 1250); err == nil {
		t.Fatal("second processing attempt for the same ride must violate uq_payment_attempts_active_ride")
	}
	// Terminal attempts are outside the partial predicate and may coexist.
	if err := insertAttempt("paid", "key-paid", 1250); err != nil {
		t.Fatalf("terminal paid attempt should be allowed alongside active: %v", err)
	}
	if err := insertAttempt("failed", "key-failed", 1250); err != nil {
		t.Fatalf("terminal failed attempt should be allowed alongside active: %v", err)
	}
	// Provider idempotency key is globally unique.
	if err := insertAttempt("failed", "key-paid", 1250); err == nil {
		t.Fatal("duplicate provider_idempotency_key must violate UNIQUE")
	}
	// CHECKs: amount > 0 and status enum.
	if err := insertAttempt("failed", "key-zero", 0); err == nil {
		t.Fatal("amount_cents = 0 must violate CHECK")
	}
	if err := insertAttempt("bogus", "key-bogus", 1250); err == nil {
		t.Fatal("invalid status must violate CHECK")
	}
}

func TestPaymentAttemptRepoConcurrentClaimAndFinalize(t *testing.T) {
	db := setupPaymentSchema(t)
	seedPaymentActors(t, db)
	seedPaymentRide(t, db, paymentITRide1, paymentITRider, paymentITMethod, "completed", "pending", 12.5)
	repo := NewPaymentAttemptRepo(db)

	// N concurrent claimers on one ride: exactly one wins, the rest conflict.
	const workers = 8
	start := make(chan struct{})
	results := make([]error, workers)
	attempts := make([]*model.PaymentAttempt, workers)
	var wg sync.WaitGroup
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			<-start
			a, err := repo.ClaimAttempt(context.Background(), ClaimAttemptRequest{
				RideID:          paymentITRide1,
				RiderID:         paymentITRider,
				PaymentMethodID: strPtr(paymentITMethod),
				AmountCents:     1250,
				Currency:        "USD",
			})
			attempts[i] = a
			results[i] = err
		}(i)
	}
	close(start)
	wg.Wait()

	var winner *model.PaymentAttempt
	conflicts := 0
	for i, err := range results {
		switch {
		case err == nil && winner == nil:
			winner = attempts[i]
		case errors.Is(err, ErrPaymentAttemptInProgress):
			conflicts++
		default:
			t.Fatalf("worker %d: unexpected result attempt=%+v err=%v", i, attempts[i], err)
		}
	}
	if winner == nil {
		t.Fatal("no claim winner")
	}
	if conflicts != workers-1 {
		t.Fatalf("conflicts = %d, want %d", conflicts, workers-1)
	}

	// Fresh processing attempt cannot be claimed again.
	if _, err := repo.ClaimAttempt(context.Background(), ClaimAttemptRequest{
		RideID: paymentITRide1, RiderID: paymentITRider, AmountCents: 1250, Currency: "USD",
	}); !errors.Is(err, ErrPaymentAttemptInProgress) {
		t.Fatalf("fresh claim error = %v, want ErrPaymentAttemptInProgress", err)
	}

	// A stale processing attempt is reclaimed with the SAME row and key.
	reclaimed, err := repo.ClaimAttempt(context.Background(), ClaimAttemptRequest{
		RideID: paymentITRide1, RiderID: paymentITRider, AmountCents: 1250, Currency: "USD",
		StaleBefore: time.Now().Add(time.Minute),
	})
	if err != nil {
		t.Fatalf("stale reclaim: %v", err)
	}
	if reclaimed.ID != winner.ID || reclaimed.ProviderIdempotencyKey != winner.ProviderIdempotencyKey {
		t.Fatalf("reclaim created a new contract: got id=%s key=%s, want id=%s key=%s",
			reclaimed.ID, reclaimed.ProviderIdempotencyKey, winner.ID, winner.ProviderIdempotencyKey)
	}
	list, err := repo.FindAttemptsByRide(context.Background(), paymentITRide1)
	if err != nil {
		t.Fatalf("list attempts: %v", err)
	}
	if len(list) != 1 {
		t.Fatalf("attempt count after concurrent claims/reclaim = %d, want 1", len(list))
	}

	// Finalize paid updates attempt + ride atomically and conditionally.
	finished := time.Now()
	finalized, err := repo.FinalizeAttempt(context.Background(), FinalizeAttemptRequest{
		AttemptID: winner.ID, Status: model.PaymentAttemptStatusPaid,
		ProviderChargeID: "ch_123", FinishedAt: finished,
	})
	if err != nil {
		t.Fatalf("finalize paid: %v", err)
	}
	if finalized.Status != model.PaymentAttemptStatusPaid || finalized.ProviderChargeID != "ch_123" {
		t.Fatalf("finalized = %+v", finalized)
	}
	var ride struct {
		PaymentStatus string `db:"payment_status"`
		MethodID      string `db:"payment_method_id"`
	}
	if err := db.Get(&ride, `SELECT payment_status, payment_method_id FROM rides WHERE id=$1`, paymentITRide1); err != nil {
		t.Fatalf("read ride: %v", err)
	}
	if ride.PaymentStatus != model.PaymentStatusPaid {
		t.Fatalf("ride payment_status = %q, want paid", ride.PaymentStatus)
	}
	// A second finalize cannot rewrite a terminal attempt or the ride.
	if _, err := repo.FinalizeAttempt(context.Background(), FinalizeAttemptRequest{
		AttemptID: winner.ID, Status: model.PaymentAttemptStatusFailed, FailureCode: "late_failure", FinishedAt: finished,
	}); !errors.Is(err, ErrPaymentAttemptConflict) {
		t.Fatalf("second finalize error = %v, want ErrPaymentAttemptConflict", err)
	}
	if err := db.Get(&ride, `SELECT payment_status, payment_method_id FROM rides WHERE id=$1`, paymentITRide1); err != nil {
		t.Fatalf("read ride: %v", err)
	}
	if ride.PaymentStatus != model.PaymentStatusPaid {
		t.Fatalf("second finalize overwrote ride payment_status = %q", ride.PaymentStatus)
	}
	// A retry must not create a new attempt against an already-paid ride.
	if _, err := repo.ClaimAttempt(context.Background(), ClaimAttemptRequest{
		RideID: paymentITRide1, RiderID: paymentITRider, AmountCents: 1250, Currency: "USD",
	}); !errors.Is(err, ErrPaymentAttemptConflict) {
		t.Fatalf("claim after paid error = %v, want ErrPaymentAttemptConflict", err)
	}
}

func TestPaymentAttemptFinalizeIsConditionalOnMethodAndFailedRetryCreatesNewAttempt(t *testing.T) {
	db := setupPaymentSchema(t)
	seedPaymentActors(t, db)
	seedPaymentRide(t, db, paymentITRide1, paymentITRider, paymentITMethod, "completed", "pending", 12.5)
	repo := NewPaymentAttemptRepo(db)

	a, err := repo.ClaimAttempt(context.Background(), ClaimAttemptRequest{
		RideID: paymentITRide1, RiderID: paymentITRider, PaymentMethodID: strPtr(paymentITMethod),
		AmountCents: 1250, Currency: "USD",
	})
	if err != nil {
		t.Fatalf("claim: %v", err)
	}
	// Simulate a later method reset out of band. Finalizing the old attempt must
	// not overwrite the ride's new method/pending lifecycle.
	mustExec(t, db, `UPDATE rides SET payment_method_id=$1, payment_status='pending' WHERE id=$2`,
		paymentITMethod2, paymentITRide1)
	if _, err := repo.FinalizeAttempt(context.Background(), FinalizeAttemptRequest{
		AttemptID: a.ID, Status: model.PaymentAttemptStatusPaid, ProviderChargeID: "ch_old",
	}); err != nil {
		t.Fatalf("finalize old attempt: %v", err)
	}
	var ride struct {
		PaymentStatus string `db:"payment_status"`
		MethodID      string `db:"payment_method_id"`
	}
	if err := db.Get(&ride, `SELECT payment_status, payment_method_id FROM rides WHERE id=$1`, paymentITRide1); err != nil {
		t.Fatalf("read ride: %v", err)
	}
	if ride.PaymentStatus != model.PaymentStatusPending || ride.MethodID != paymentITMethod2 {
		t.Fatalf("old attempt overwrote later method reset: status=%q method=%q", ride.PaymentStatus, ride.MethodID)
	}

	// Failed attempt is terminal; a new claim creates a distinct attempt/key.
	seedPaymentRide(t, db, paymentITRide2, paymentITRider, paymentITMethod, "completed", "pending", 20)
	b1, err := repo.ClaimAttempt(context.Background(), ClaimAttemptRequest{
		RideID: paymentITRide2, RiderID: paymentITRider, AmountCents: 2000, Currency: "USD",
	})
	if err != nil {
		t.Fatalf("claim ride2: %v", err)
	}
	if _, err := repo.FinalizeAttempt(context.Background(), FinalizeAttemptRequest{
		AttemptID: b1.ID, Status: model.PaymentAttemptStatusFailed, FailureCode: "card_declined",
		FailureDetail: "issuer declined", FinishedAt: time.Now(),
	}); err != nil {
		t.Fatalf("finalize failed: %v", err)
	}
	b2, err := repo.ClaimAttempt(context.Background(), ClaimAttemptRequest{
		RideID: paymentITRide2, RiderID: paymentITRider, AmountCents: 2000, Currency: "USD",
	})
	if err != nil {
		t.Fatalf("claim after failed: %v", err)
	}
	if b2.ID == b1.ID || b2.ProviderIdempotencyKey == b1.ProviderIdempotencyKey {
		t.Fatalf("explicit retry reused terminal attempt: b1=%+v b2=%+v", b1, b2)
	}
	latest, err := repo.LatestAttempt(context.Background(), paymentITRide2)
	if err != nil {
		t.Fatalf("latest attempt: %v", err)
	}
	if latest.ID != b2.ID {
		t.Fatalf("latest attempt = %s, want %s", latest.ID, b2.ID)
	}
}

func TestPaymentAttemptActiveUniquenessScopedPerPaymentKind(t *testing.T) {
	db := setupPaymentSchema(t)
	seedPaymentActors(t, db)
	seedPaymentRide(t, db, paymentITRide1, paymentITRider, paymentITMethod, "cancelled", "pending", 12.5)
	attemptRepo := NewPaymentAttemptRepo(db)
	domainRepo := NewPaymentDomainRepo(db)
	ctx := context.Background()

	farePayment, err := domainRepo.EnsureRideObligation(ctx, EnsurePaymentRequest{
		RideID: paymentITRide1, RiderID: paymentITRider, PaymentMethodID: strPtr(paymentITMethod),
		Kind: model.PaymentKindRideFare, AmountCents: 1250, Currency: "USD",
	})
	if err != nil {
		t.Fatalf("ensure fare obligation: %v", err)
	}
	cancelPayment, err := domainRepo.EnsureRideObligation(ctx, EnsurePaymentRequest{
		RideID: paymentITRide1, RiderID: paymentITRider, PaymentMethodID: strPtr(paymentITMethod),
		Kind: model.PaymentKindCancellationFee, AmountCents: 350, Currency: "USD",
	})
	if err != nil {
		t.Fatalf("ensure cancellation fee obligation: %v", err)
	}
	fareAttempt, err := attemptRepo.ClaimAttempt(ctx, ClaimAttemptRequest{
		RideID: paymentITRide1, RiderID: paymentITRider, AmountCents: 1250, Currency: "USD",
		Kind: model.PaymentKindRideFare,
	})
	if err != nil {
		t.Fatalf("claim fare attempt: %v", err)
	}
	if fareAttempt.PaymentID == nil || *fareAttempt.PaymentID != farePayment.ID {
		t.Fatalf("fare attempt payment_id = %+v, want %s", fareAttempt.PaymentID, farePayment.ID)
	}
	cancelAttempt, err := attemptRepo.ClaimAttempt(ctx, ClaimAttemptRequest{
		RideID: paymentITRide1, RiderID: paymentITRider, AmountCents: 350, Currency: "USD",
		Kind: model.PaymentKindCancellationFee,
	})
	if err != nil {
		t.Fatalf("claim cancellation fee attempt alongside active fare attempt: %v", err)
	}
	if cancelAttempt.PaymentID == nil || *cancelAttempt.PaymentID != cancelPayment.ID ||
		cancelAttempt.AmountCents != 350 {
		t.Fatalf("cancellation attempt = %+v, want payment %s amount 350", cancelAttempt, cancelPayment.ID)
	}
	if _, err := attemptRepo.ClaimAttempt(ctx, ClaimAttemptRequest{
		RideID: paymentITRide1, RiderID: paymentITRider, AmountCents: 350, Currency: "USD",
		Kind: model.PaymentKindCancellationFee,
	}); !errors.Is(err, ErrPaymentAttemptInProgress) {
		t.Fatalf("second cancellation fee claim error = %v, want ErrPaymentAttemptInProgress", err)
	}
	finished := time.Now().UTC()
	if _, err := attemptRepo.FinalizeAttempt(ctx, FinalizeAttemptRequest{
		AttemptID: cancelAttempt.ID, Status: model.PaymentAttemptStatusPaid,
		ProviderChargeID: "ch_cancel_kind_1", FinishedAt: finished,
	}); err != nil {
		t.Fatalf("finalize cancellation fee attempt: %v", err)
	}
	var ridePaymentStatus string
	if err := db.Get(&ridePaymentStatus, `SELECT payment_status FROM rides WHERE id=$1`, paymentITRide1); err != nil {
		t.Fatalf("read ride payment status: %v", err)
	}
	if ridePaymentStatus != model.PaymentStatusPending {
		t.Fatalf("ride.payment_status = %q after cancellation-fee finalize, want pending", ridePaymentStatus)
	}
	paidCancel, err := domainRepo.FindPaymentByID(ctx, cancelPayment.ID)
	if err != nil || paidCancel.Status != model.PaymentDomainStatusPaid {
		t.Fatalf("cancellation payment = %+v err=%v, want paid", paidCancel, err)
	}
	totals, err := domainRepo.GetPaymentTotals(ctx, cancelPayment.ID)
	if err != nil || totals.CapturedCents != 350 || totals.NetCents != 350 {
		t.Fatalf("cancellation totals = %+v err=%v, want captured/net 350", totals, err)
	}
	var fareAttemptStatus string
	if err := db.Get(&fareAttemptStatus, `SELECT status FROM payment_attempts WHERE id=$1`, fareAttempt.ID); err != nil {
		t.Fatalf("read fare attempt status: %v", err)
	}
	if fareAttemptStatus != model.PaymentAttemptStatusProcessing {
		t.Fatalf("fare attempt status = %q after cancellation-fee finalize, want processing", fareAttemptStatus)
	}
}

func TestRidePaymentMethodUpdateLocksAndDeleteRules(t *testing.T) {
	db := setupPaymentSchema(t)
	seedPaymentActors(t, db)
	seedPaymentRide(t, db, paymentITRide1, paymentITRider, paymentITMethod, "in_progress", "pending", 12.5)
	rideRepo := NewRideRepo(db)
	methodRepo := NewPaymentMethodRepo(db)
	attemptRepo := NewPaymentAttemptRepo(db)

	// Ownership + foreign method.
	if _, err := rideRepo.UpdateRidePaymentMethodForRider(context.Background(), UpdateRidePaymentMethodRequest{
		RideID: paymentITRide1, RiderID: paymentITRider2, PaymentMethodID: strPtr(paymentITMethod2),
	}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("foreign ride update error = %v, want ErrNotFound", err)
	}
	mustExec(t, db, `INSERT INTO users (id) VALUES ($1)`, "77777777-7777-7777-7777-777777777777")
	mustExec(t, db, `INSERT INTO rider_payment_methods (id, rider_id, method_type, brand, last4)
		VALUES ($1, $2, 'card', 'visa', '9999')`, "88888888-8888-8888-8888-888888888888", "77777777-7777-7777-7777-777777777777")
	if _, err := rideRepo.UpdateRidePaymentMethodForRider(context.Background(), UpdateRidePaymentMethodRequest{
		RideID: paymentITRide1, RiderID: paymentITRider, PaymentMethodID: strPtr("88888888-8888-8888-8888-888888888888"),
	}); !errors.Is(err, ErrPaymentMethodNotFound) {
		t.Fatalf("foreign method update error = %v, want ErrPaymentMethodNotFound", err)
	}

	// Successful update resets lifecycle.
	mustExec(t, db, `UPDATE rides SET payment_status='failed', payment_failed_at=NOW(), payment_failure_reason='card_declined' WHERE id=$1`, paymentITRide1)
	updated, err := rideRepo.UpdateRidePaymentMethodForRider(context.Background(), UpdateRidePaymentMethodRequest{
		RideID: paymentITRide1, RiderID: paymentITRider, PaymentMethodID: strPtr(paymentITMethod2),
	})
	if err != nil {
		t.Fatalf("update payment method: %v", err)
	}
	if updated.PaymentMethodID == nil || *updated.PaymentMethodID != paymentITMethod2 ||
		updated.PaymentStatus != model.PaymentStatusPending || updated.PaymentFailureReason != "" || updated.PaymentFailedAt != nil {
		t.Fatalf("updated ride did not reset payment lifecycle: %+v", updated)
	}

	// Active attempt blocks method changes.
	attempt, err := attemptRepo.ClaimAttempt(context.Background(), ClaimAttemptRequest{
		RideID: paymentITRide1, RiderID: paymentITRider, AmountCents: 1250, Currency: "USD",
	})
	if err != nil {
		t.Fatalf("claim: %v", err)
	}
	if _, err := rideRepo.UpdateRidePaymentMethodForRider(context.Background(), UpdateRidePaymentMethodRequest{
		RideID: paymentITRide1, RiderID: paymentITRider, PaymentMethodID: strPtr(paymentITMethod),
	}); !errors.Is(err, ErrPaymentAttemptInProgress) {
		t.Fatalf("active-attempt update error = %v, want ErrPaymentAttemptInProgress", err)
	}
	if _, err := attemptRepo.FinalizeAttempt(context.Background(), FinalizeAttemptRequest{
		AttemptID: attempt.ID, Status: model.PaymentAttemptStatusFailed, FailureCode: "card_declined",
	}); err != nil {
		t.Fatalf("finalize failed: %v", err)
	}

	// Delete rules: active/ pending/failed rides block; terminal paid allows
	// deletion and ON DELETE SET NULL keeps history.
	if err := methodRepo.DeletePaymentMethod(paymentITRider, paymentITMethod2); !errors.Is(err, ErrConflict) {
		t.Fatalf("delete while ride failed = %v, want ErrConflict", err)
	}
	mustExec(t, db, `UPDATE rides SET status='completed', payment_status='paid' WHERE id=$1`, paymentITRide1)
	if err := methodRepo.DeletePaymentMethod(paymentITRider, paymentITMethod2); err != nil {
		t.Fatalf("delete terminal paid method: %v", err)
	}
	var afterMethod *string
	if err := db.Get(&afterMethod, `SELECT payment_method_id FROM rides WHERE id=$1`, paymentITRide1); err != nil {
		t.Fatalf("read ride after delete: %v", err)
	}
	if afterMethod != nil {
		t.Fatalf("ride payment_method_id = %v after method delete, want NULL (ON DELETE SET NULL)", *afterMethod)
	}

	// Completed pending payment also blocks delete.
	seedPaymentRide(t, db, paymentITRide2, paymentITRider, paymentITMethod, "completed", "pending", 12.5)
	if err := methodRepo.DeletePaymentMethod(paymentITRider, paymentITMethod); !errors.Is(err, ErrConflict) {
		t.Fatalf("delete method used by completed pending ride = %v, want ErrConflict", err)
	}
	// Other rider's method id is indistinguishable from unknown.
	if err := methodRepo.DeletePaymentMethod(paymentITRider2, paymentITMethod); !errors.Is(err, ErrNotFound) {
		t.Fatalf("delete foreign method error = %v, want ErrNotFound", err)
	}
}

func TestRideStatusTransitionFromIsConditional(t *testing.T) {
	db := setupPaymentSchema(t)
	seedPaymentActors(t, db)
	seedPaymentRide(t, db, paymentITRide1, paymentITRider, paymentITMethod, "in_progress", "pending", 12.5)
	rideRepo := NewRideRepo(db)

	start := make(chan struct{})
	results := make([]bool, 2)
	errs := make([]error, 2)
	var wg sync.WaitGroup
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			<-start
			results[i], errs[i] = rideRepo.UpdateRideStatusFrom(paymentITRide1, []string{"in_progress"}, "completed", nil)
		}(i)
	}
	close(start)
	wg.Wait()
	wins := 0
	for i := range results {
		if errs[i] != nil {
			t.Fatalf("worker %d error: %v", i, errs[i])
		}
		if results[i] {
			wins++
		}
	}
	if wins != 1 {
		t.Fatalf("transition winners = %d, want exactly 1", wins)
	}
}

func TestDeletePaymentMethodVsLinkRace(t *testing.T) {
	db := setupPaymentSchema(t)
	seedPaymentActors(t, db)
	rideRepo := NewRideRepo(db)
	methodRepo := NewPaymentMethodRepo(db)

	for i := 0; i < 5; i++ {
		rideID := fmt.Sprintf("10000000-0000-0000-0000-%012d", i+1)
		methodID := fmt.Sprintf("20000000-0000-0000-0000-%012d", i+1)
		mustExec(t, db, `INSERT INTO rider_payment_methods (id, rider_id, method_type, brand, last4)
			VALUES ($1, $2, 'card', 'visa', '4242')`, methodID, paymentITRider)
		seedPaymentRide(t, db, rideID, paymentITRider, "", "pending", "pending", 12.5)
		start := make(chan struct{})
		var wg sync.WaitGroup
		errs := make([]error, 2)
		wg.Add(2)
		go func() {
			defer wg.Done()
			<-start
			errs[0] = methodRepo.DeletePaymentMethod(paymentITRider, methodID)
		}()
		go func() {
			defer wg.Done()
			<-start
			id := methodID
			_, errs[1] = rideRepo.UpdateRidePaymentMethodForRider(context.Background(), UpdateRidePaymentMethodRequest{
				RideID: rideID, RiderID: paymentITRider, PaymentMethodID: &id,
			})
		}()
		close(start)
		done := make(chan struct{})
		go func() { wg.Wait(); close(done) }()
		select {
		case <-done:
		case <-time.After(10 * time.Second):
			t.Fatal("delete-vs-link race deadlocked")
		}

		var exists bool
		if err := db.Get(&exists, `SELECT EXISTS(SELECT 1 FROM rider_payment_methods WHERE id=$1)`, methodID); err != nil {
			t.Fatalf("check method exists: %v", err)
		}
		var rideMethod *string
		if err := db.Get(&rideMethod, `SELECT payment_method_id FROM rides WHERE id=$1`, rideID); err != nil {
			t.Fatalf("check ride method: %v", err)
		}
		if exists && rideMethod == nil && errs[1] == nil {
			t.Fatalf("iteration %d: update claimed success but ride is unlinked", i)
		}
		if !exists && rideMethod != nil {
			t.Fatalf("iteration %d: method deleted while ride still linked", i)
		}
		if errs[0] == nil && errs[1] == nil {
			t.Fatalf("iteration %d: both delete and link succeeded", i)
		}
		if errs[0] != nil && !errors.Is(errs[0], ErrConflict) && !errors.Is(errs[0], ErrNotFound) {
			t.Fatalf("iteration %d: delete error = %v, want ErrConflict or ErrNotFound", i, errs[0])
		}
	}
}

func strPtr(s string) *string { return &s }
