//go:build integration

package service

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
	"ride-hailing-api/internal/repository"
	"ride-hailing-api/internal/websocket"
)

const (
	paymentSvcRider  = "91111111-1111-1111-1111-111111111111"
	paymentSvcMethod = "92222222-2222-2222-2222-222222222222"
	paymentSvcRide   = "93333333-3333-3333-3333-333333333333"
	paymentSvcDriver = "94444444-4444-4444-4444-444444444444"
)

func connectPaymentSvcPG(t *testing.T) *sqlx.DB {
	t.Helper()
	db, err := sqlx.Connect("postgres", config.Load().DatabaseURL())
	if err != nil {
		t.Skipf("no database available (need `docker compose up -d`): %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db
}

func setupServicePaymentSchema(t *testing.T) *sqlx.DB {
	t.Helper()
	admin := connectPaymentSvcPG(t)
	schema := fmt.Sprintf("payment_svc_it_%d", time.Now().UnixNano())
	if _, err := admin.Exec("CREATE SCHEMA " + schema); err != nil {
		t.Fatalf("create schema: %v", err)
	}
	t.Cleanup(func() { _, _ = admin.Exec("DROP SCHEMA IF EXISTS " + schema + " CASCADE") })

	dsn := config.Load().DatabaseURL() + "&search_path=" + schema + ",public"
	db, err := sqlx.Connect("postgres", dsn)
	if err != nil {
		t.Skipf("no database available: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	db.SetMaxOpenConns(10)

	ddl := []string{
		`CREATE TABLE users (id UUID PRIMARY KEY)`,
		`CREATE TABLE rider_payment_methods (
			id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
			rider_id UUID NOT NULL REFERENCES users(id),
			method_type TEXT NOT NULL CHECK (method_type IN ('card','wallet')),
			brand TEXT NOT NULL DEFAULT '',
			last4 TEXT NOT NULL DEFAULT '',
			exp_month INTEGER,
			exp_year INTEGER,
			created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
			version BIGINT NOT NULL DEFAULT 1,
			is_default BOOLEAN NOT NULL DEFAULT FALSE
		)`,
		`CREATE TABLE rides (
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
			created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
			updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		)`,
		`CREATE TABLE ride_events (
			id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
			ride_id UUID NOT NULL REFERENCES rides(id) ON DELETE CASCADE,
			from_status TEXT NOT NULL DEFAULT '',
			to_status TEXT NOT NULL DEFAULT '',
			actor TEXT NOT NULL DEFAULT '',
			reason TEXT NOT NULL DEFAULT '',
			created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		)`,
		`CREATE TABLE outbox_events (
			id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
			aggregate_type TEXT NOT NULL,
			aggregate_id TEXT NOT NULL,
			event_type TEXT NOT NULL,
			payload JSONB NOT NULL DEFAULT '{}'::jsonb,
			dedup_key TEXT,
			status TEXT NOT NULL DEFAULT 'pending',
			created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
			available_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
			attempts INTEGER NOT NULL DEFAULT 0,
			max_attempts INTEGER NOT NULL DEFAULT 5,
			last_error TEXT NOT NULL DEFAULT '',
			claimed_by TEXT,
			claimed_at TIMESTAMPTZ,
			lease_until TIMESTAMPTZ,
			processed_at TIMESTAMPTZ,
			traceparent TEXT
		)`,
		`CREATE UNIQUE INDEX uq_outbox_events_dedup_key
			ON outbox_events(dedup_key) WHERE dedup_key IS NOT NULL`,
	}
	for _, q := range ddl {
		if _, err := db.Exec(q); err != nil {
			t.Fatalf("schema ddl failed: %v", err)
		}
	}
	for _, file := range []string{
		"../database/migrations/028_payment_attempts.up.sql",
		"../database/migrations/031_public_payment_failure_codes.up.sql",
		"../database/migrations/035_payment_domain_model.up.sql",
		"../database/migrations/047_cancellation_fee_payment_attempts.up.sql",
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

func seedServicePaymentFixture(t *testing.T, db *sqlx.DB, status, paymentStatus string) {
	t.Helper()
	if _, err := db.Exec(`INSERT INTO users (id) VALUES ($1)`, paymentSvcRider); err != nil {
		t.Fatalf("seed user: %v", err)
	}
	if _, err := db.Exec(`INSERT INTO rider_payment_methods (id, rider_id, method_type, brand, last4)
		VALUES ($1, $2, 'card', 'visa', '4242')`, paymentSvcMethod, paymentSvcRider); err != nil {
		t.Fatalf("seed method: %v", err)
	}
	if _, err := db.Exec(`INSERT INTO rides (id, rider_id, driver_id, status, pickup_lat, pickup_lng, dropoff_lat, dropoff_lng,
			payment_method_id, payment_method_type, payment_status, total_fare, fare_currency, base_fare, distance_fare, time_fare)
		VALUES ($1, $2, $3, $4, 9.93, -84.08, 9.94, -84.07, $5, 'card', $6, 12.5, 'USD', 2, 8, 2.5)`,
		paymentSvcRide, paymentSvcRider, paymentSvcDriver, status, paymentSvcMethod, paymentStatus); err != nil {
		t.Fatalf("seed ride: %v", err)
	}
}

type recordingPaymentProviderAdapter struct {
	mu         sync.Mutex
	started    chan struct{}
	release    chan struct{}
	block      bool
	chargeID   string
	requests   []PaymentProviderRequest
	deadlineOK []bool
}

func (p *recordingPaymentProviderAdapter) Authorize(context.Context, PaymentProviderRequest) (PaymentProviderResult, error) {
	return PaymentProviderResult{}, nil
}

func (p *recordingPaymentProviderAdapter) Capture(ctx context.Context, req PaymentProviderRequest) (PaymentProviderResult, error) {
	p.mu.Lock()
	p.requests = append(p.requests, req)
	_, hasDeadline := ctx.Deadline()
	p.deadlineOK = append(p.deadlineOK, hasDeadline)
	block := p.block
	p.block = false
	started := p.started
	release := p.release
	p.mu.Unlock()
	if block && started != nil {
		started <- struct{}{}
		<-release
	}
	chargeID := p.chargeID
	if chargeID == "" {
		chargeID = "ch_test"
	}
	return PaymentProviderResult{ProviderReference: chargeID}, nil
}

func (p *recordingPaymentProviderAdapter) Refund(context.Context, PaymentProviderRequest) (PaymentProviderResult, error) {
	return PaymentProviderResult{}, nil
}

func (p *recordingPaymentProviderAdapter) Void(context.Context, PaymentProviderRequest) (PaymentProviderResult, error) {
	return PaymentProviderResult{}, nil
}

func (p *recordingPaymentProviderAdapter) LookupStatus(context.Context, PaymentProviderRequest) (PaymentProviderResult, error) {
	return PaymentProviderResult{}, nil
}

func (p *recordingPaymentProviderAdapter) snapshot() ([]PaymentProviderRequest, []bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	return append([]PaymentProviderRequest(nil), p.requests...), append([]bool(nil), p.deadlineOK...)
}

func TestPaymentServiceConcurrentRetryInvokesProviderOnce(t *testing.T) {
	db := setupServicePaymentSchema(t)
	seedServicePaymentFixture(t, db, "completed", model.PaymentStatusFailed)
	rideRepo := repository.NewRideRepo(db)
	attemptRepo := repository.NewPaymentAttemptRepo(db)
	methodRepo := repository.NewPaymentMethodRepo(db)

	proc := &recordingPaymentProviderAdapter{
		block:   true,
		started: make(chan struct{}, 1),
		release: make(chan struct{}),
	}
	domainRepo := repository.NewPaymentDomainRepo(db)
	svc := NewRideService(rideRepo, nil, websocket.NewHub(), nil)
	svc.SetPaymentMethodRepository(methodRepo)
	svc.SetPaymentAttemptRepository(attemptRepo)
	svc.SetPaymentDomainRepository(domainRepo)
	svc.SetPaymentProviderAdapter(proc)
	svc.SetPaymentChargeTimeout(5 * time.Second)

	firstDone := make(chan error, 1)
	go func() {
		_, err := svc.RetryPayment(paymentSvcRide, paymentSvcRider)
		firstDone <- err
	}()
	select {
	case <-proc.started:
	case <-time.After(5 * time.Second):
		t.Fatal("first charge did not start")
	}

	// While the first attempt is processing, a concurrent retry must conflict
	// without invoking the provider again.
	secondDone := make(chan error, 1)
	go func() {
		_, err := svc.RetryPayment(paymentSvcRide, paymentSvcRider)
		secondDone <- err
	}()
	select {
	case err := <-secondDone:
		if !errors.Is(err, repository.ErrPaymentAttemptInProgress) {
			t.Fatalf("concurrent retry error = %v, want ErrPaymentAttemptInProgress", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("concurrent retry blocked instead of conflicting on the active attempt")
	}
	close(proc.release)
	if err := <-firstDone; err != nil {
		t.Fatalf("winning retry: %v", err)
	}
	reqs, deadlines := proc.snapshot()
	if len(reqs) != 1 {
		t.Fatalf("provider calls = %d, want exactly 1", len(reqs))
	}
	if reqs[0].IdempotencyKey == "" || reqs[0].AttemptID == "" {
		t.Fatalf("charge request missing attempt/key: %+v", reqs[0])
	}
	if reqs[0].AmountCents != 1250 || reqs[0].Currency != "USD" {
		t.Fatalf("charge request amount = %d %s, want 1250 USD", reqs[0].AmountCents, reqs[0].Currency)
	}
	if len(deadlines) != 1 || !deadlines[0] {
		t.Fatalf("provider context deadline missing: %v", deadlines)
	}
	var rideStatus string
	if err := db.Get(&rideStatus, `SELECT payment_status FROM rides WHERE id=$1`, paymentSvcRide); err != nil {
		t.Fatalf("read ride: %v", err)
	}
	if rideStatus != model.PaymentStatusPaid {
		t.Fatalf("ride payment_status = %q, want paid", rideStatus)
	}
}

func TestPaymentServiceFinalizeFailureRecoversSameAttemptKey(t *testing.T) {
	db := setupServicePaymentSchema(t)
	seedServicePaymentFixture(t, db, "in_progress", model.PaymentStatusPending)
	rideRepo := repository.NewRideRepo(db)
	attemptRepo := repository.NewPaymentAttemptRepo(db)
	methodRepo := repository.NewPaymentMethodRepo(db)

	proc := &recordingPaymentProviderAdapter{chargeID: "ch_success"}
	domainRepo := repository.NewPaymentDomainRepo(db)
	svc := NewRideService(rideRepo, nil, websocket.NewHub(), nil)
	svc.SetPaymentMethodRepository(methodRepo)
	svc.SetPaymentAttemptRepository(attemptRepo)
	svc.SetPaymentDomainRepository(domainRepo)
	svc.SetPaymentProviderAdapter(proc)
	svc.SetPaymentChargeTimeout(5 * time.Second)

	// Simulate a DB failure while finalizing the successful completion charge.
	svc.payments.attempts = &failOnceFinalizeRepo{PaymentAttemptRepository: attemptRepo, remaining: 1}
	if _, err := svc.AdvanceStatus(paymentSvcRide, "completed", "driver", paymentSvcDriver); err == nil {
		t.Fatal("completion with failed payment finalize must answer an error (5xx), not success")
	}
	var status string
	if err := db.Get(&status, `SELECT payment_status FROM rides WHERE id=$1`, paymentSvcRide); err != nil {
		t.Fatalf("read ride: %v", err)
	}
	if status != model.PaymentStatusPending {
		t.Fatalf("ride payment_status = %q after failed finalize, want pending", status)
	}
	var attempt struct {
		ID     string `db:"id"`
		Status string `db:"status"`
		Key    string `db:"provider_idempotency_key"`
	}
	if err := db.Get(&attempt, `SELECT id, status, provider_idempotency_key FROM payment_attempts WHERE ride_id=$1`, paymentSvcRide); err != nil {
		t.Fatalf("read attempt: %v", err)
	}
	if attempt.Status != model.PaymentAttemptStatusProcessing {
		t.Fatalf("attempt status = %q after failed finalize, want processing", attempt.Status)
	}

	// Immediate retry conflicts (no second provider call / no new key).
	beforeReqs, _ := proc.snapshot()
	if _, err := svc.RetryPayment(paymentSvcRide, paymentSvcRider); !errors.Is(err, repository.ErrPaymentAttemptInProgress) {
		t.Fatalf("immediate retry error = %v, want ErrPaymentAttemptInProgress", err)
	}
	afterReqs, _ := proc.snapshot()
	if len(afterReqs) != len(beforeReqs) {
		t.Fatalf("conflicting retry invoked provider: before=%d after=%d", len(beforeReqs), len(afterReqs))
	}

	// Once the stale processing attempt is recoverable, retry reuses the SAME
	// attempt/idempotency key and completes.
	if _, err := db.Exec(`UPDATE payment_attempts SET started_at = NOW() - INTERVAL '1 hour' WHERE ride_id=$1`, paymentSvcRide); err != nil {
		t.Fatalf("backdate attempt: %v", err)
	}
	if _, err := svc.RetryPayment(paymentSvcRide, paymentSvcRider); err != nil {
		t.Fatalf("recovery retry: %v", err)
	}
	reqs, _ := proc.snapshot()
	if len(reqs) != 2 {
		t.Fatalf("provider calls = %d, want 2 (initial + recovery)", len(reqs))
	}
	if reqs[0].IdempotencyKey != reqs[1].IdempotencyKey || reqs[0].AttemptID != reqs[1].AttemptID {
		t.Fatalf("recovery used a new charge contract: first=%+v second=%+v", reqs[0], reqs[1])
	}
	if err := db.Get(&status, `SELECT payment_status FROM rides WHERE id=$1`, paymentSvcRide); err != nil {
		t.Fatalf("read ride after recovery: %v", err)
	}
	if status != model.PaymentStatusPaid {
		t.Fatalf("ride payment_status after recovery = %q, want paid", status)
	}
	var attemptCount int
	if err := db.Get(&attemptCount, `SELECT COUNT(*) FROM payment_attempts WHERE ride_id=$1`, paymentSvcRide); err != nil {
		t.Fatalf("count attempts: %v", err)
	}
	if attemptCount != 1 {
		t.Fatalf("attempt count = %d, want 1 (recovery must reuse the existing attempt)", attemptCount)
	}
}

type failOnceFinalizeRepo struct {
	repository.PaymentAttemptRepository
	mu        sync.Mutex
	remaining int
}

func (r *failOnceFinalizeRepo) FinalizeAttempt(ctx context.Context, req repository.FinalizeAttemptRequest) (*model.PaymentAttempt, error) {
	r.mu.Lock()
	fail := r.remaining > 0
	if fail {
		r.remaining--
	}
	r.mu.Unlock()
	if fail {
		return nil, fmt.Errorf("injected finalize persistence failure")
	}
	return r.PaymentAttemptRepository.FinalizeAttempt(ctx, req)
}
