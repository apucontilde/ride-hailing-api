//go:build integration

package repository

import (
	"context"
	"encoding/json"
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

func setupPaymentDomainBackfillSchema(t *testing.T) *sqlx.DB {
	t.Helper()
	admin := connectPG(t)
	schema := fmt.Sprintf("payment_domain_backfill_%d", time.Now().UnixNano())
	mustExec(t, admin, "CREATE SCHEMA "+schema)
	t.Cleanup(func() { _, _ = admin.Exec("DROP SCHEMA IF EXISTS " + schema + " CASCADE") })
	dsn := config.Load().DatabaseURL() + "&search_path=" + schema + ",public"
	db := connectDSN(t, dsn)
	db.SetMaxOpenConns(5)
	ddl := []string{
		`CREATE TABLE users (id UUID PRIMARY KEY DEFAULT gen_random_uuid())`,
		`CREATE TABLE rider_payment_methods (
			id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
			rider_id UUID NOT NULL REFERENCES users(id),
			method_type TEXT NOT NULL CHECK (method_type IN ('card','wallet')),
			brand TEXT NOT NULL DEFAULT '',
			last4 TEXT NOT NULL DEFAULT '',
			exp_month INTEGER, exp_year INTEGER,
			created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		)`,
		`CREATE TABLE rides (
			id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
			rider_id UUID NOT NULL REFERENCES users(id),
			driver_id UUID,
			status TEXT NOT NULL DEFAULT 'pending',
			cancellation_fee DOUBLE PRECISION NOT NULL DEFAULT 0,
			total_fare DOUBLE PRECISION NOT NULL DEFAULT 0,
			fare_currency TEXT,
			payment_method_id UUID REFERENCES rider_payment_methods(id) ON DELETE SET NULL,
			payment_status TEXT NOT NULL DEFAULT 'pending' CHECK (payment_status IN ('pending','paid','failed')),
			payment_paid_at TIMESTAMPTZ,
			payment_failed_at TIMESTAMPTZ,
			payment_failure_reason TEXT NOT NULL DEFAULT '',
			created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
			updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		)`,
		`CREATE TABLE ride_tips (
			id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
			ride_id UUID NOT NULL UNIQUE REFERENCES rides(id) ON DELETE CASCADE,
			rider_id UUID NOT NULL REFERENCES users(id),
			payment_method_id UUID REFERENCES rider_payment_methods(id) ON DELETE SET NULL,
			amount DOUBLE PRECISION NOT NULL CHECK (amount > 0),
			currency TEXT NOT NULL DEFAULT 'USD',
			created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		)`,
	}
	for _, q := range ddl {
		mustExec(t, db, q)
	}
	for _, file := range []string{
		"../database/migrations/028_payment_attempts.up.sql",
		"../database/migrations/031_public_payment_failure_codes.up.sql",
	} {
		raw, err := os.ReadFile(file)
		if err != nil {
			t.Fatalf("read %s: %v", file, err)
		}
		mustExec(t, db, string(raw))
	}
	return db
}

func TestPaymentDomainMigrationBackfillAndLedgerImmutability(t *testing.T) {
	db := setupPaymentDomainBackfillSchema(t)
	mustExec(t, db, `INSERT INTO users (id) VALUES ($1)`, paymentITRider)
	mustExec(t, db, `INSERT INTO rider_payment_methods (id, rider_id, method_type, brand, last4)
		VALUES ($1, $2, 'card', 'visa', '4242')`, paymentITMethod, paymentITRider)
	paidRide := "d0000000-0000-0000-0000-000000000001"
	failedRide := "d0000000-0000-0000-0000-000000000002"
	pendingRide := "d0000000-0000-0000-0000-000000000003"
	mustExec(t, db, `INSERT INTO rides (id, rider_id, status, total_fare, cancellation_fee, fare_currency,
			payment_method_id, payment_status, payment_paid_at, payment_failure_reason)
		VALUES
			($1, $4, 'completed', 12.5, 3.5, 'USD', $5, 'paid', NOW(), ''),
			($2, $4, 'completed', 10.0, 0, 'USD', $5, 'failed', NULL, 'card_declined'),
			($3, $4, 'in_progress', 7.75, 0, 'USD', $5, 'pending', NULL, '')`,
		paidRide, failedRide, pendingRide, paymentITRider, paymentITMethod)
	mustExec(t, db, `INSERT INTO payment_attempts
			(ride_id, rider_id, payment_method_id, status, amount_cents, currency, provider_idempotency_key, provider_charge_id, finished_at)
		VALUES ($1, $2, $3, 'paid', 1250, 'USD', 'legacy_key', 'ch_legacy', NOW())`,
		paidRide, paymentITRider, paymentITMethod)
	mustExec(t, db, `INSERT INTO ride_tips (ride_id, rider_id, payment_method_id, amount, currency)
		VALUES ($1, $2, $3, 2.5, 'USD')`, paidRide, paymentITRider, paymentITMethod)

	raw, err := os.ReadFile("../database/migrations/035_payment_domain_model.up.sql")
	if err != nil {
		t.Fatalf("read 035: %v", err)
	}
	mustExec(t, db, string(raw))

	repo := NewPaymentDomainRepo(db)
	ctx := context.Background()
	ridePayment, err := repo.FindPaymentByRide(ctx, paidRide, model.PaymentKindRideFare)
	if err != nil {
		t.Fatalf("find backfilled paid payment: %v", err)
	}
	if ridePayment.AmountCents != 1250 || ridePayment.Currency != "USD" ||
		ridePayment.Status != model.PaymentDomainStatusPaid ||
		ridePayment.MethodBrand != "visa" || ridePayment.MethodLast4 != "4242" {
		t.Fatalf("backfilled paid payment = %+v", ridePayment)
	}
	entries, err := repo.ListLedgerEntries(ctx, ridePayment.ID)
	if err != nil {
		t.Fatalf("list backfilled ledger: %v", err)
	}
	if len(entries) != 1 || entries[0].EntryType != model.LedgerEntryCapture ||
		entries[0].AmountCents != 1250 || entries[0].ProviderReference != "ch_legacy" {
		t.Fatalf("backfilled paid ledger = %+v", entries)
	}
	var attempt struct {
		PaymentID   *string `db:"payment_id"`
		MethodBrand string  `db:"method_brand"`
		MethodLast4 string  `db:"method_last4"`
	}
	if err := db.Get(&attempt, `SELECT payment_id, method_brand, method_last4 FROM payment_attempts WHERE provider_idempotency_key='legacy_key'`); err != nil {
		t.Fatalf("load backfilled attempt: %v", err)
	}
	if attempt.PaymentID == nil || *attempt.PaymentID != ridePayment.ID ||
		attempt.MethodBrand != "visa" || attempt.MethodLast4 != "4242" {
		t.Fatalf("backfilled attempt = %+v, want payment %s", attempt, ridePayment.ID)
	}
	failedPayment, err := repo.FindPaymentByRide(ctx, failedRide, model.PaymentKindRideFare)
	if err != nil {
		t.Fatalf("find failed payment: %v", err)
	}
	if failedPayment.Status != model.PaymentDomainStatusFailed || failedPayment.AmountCents != 1000 {
		t.Fatalf("failed backfill = %+v", failedPayment)
	}
	if entries, _ := repo.ListLedgerEntries(ctx, failedPayment.ID); len(entries) != 0 {
		t.Fatalf("failed payment must have no capture ledger: %+v", entries)
	}
	totals, err := repo.GetPaymentTotals(ctx, failedPayment.ID)
	if err != nil || totals.NetCents != 0 || totals.CapturedCents != 0 {
		t.Fatalf("failed totals = %+v err=%v", totals, err)
	}
	pendingPayment, err := repo.FindPaymentByRide(ctx, pendingRide, model.PaymentKindRideFare)
	if err != nil || pendingPayment.Status != model.PaymentDomainStatusPending || pendingPayment.AmountCents != 775 {
		t.Fatalf("pending backfill = %+v err=%v", pendingPayment, err)
	}
	feePayment, err := repo.FindPaymentByRide(ctx, paidRide, model.PaymentKindCancellationFee)
	if err != nil || feePayment.AmountCents != 350 || feePayment.Status != model.PaymentDomainStatusPending {
		t.Fatalf("cancellation fee backfill = %+v err=%v", feePayment, err)
	}
	tipPayment, err := repo.FindPaymentByRide(ctx, paidRide, model.PaymentKindTip)
	if err != nil || tipPayment.AmountCents != 250 {
		t.Fatalf("tip payment backfill = %+v err=%v", tipPayment, err)
	}
	var tipAmountCents int64
	var tipPaymentID *string
	if err := db.Get(&tipAmountCents, `SELECT amount_cents FROM ride_tips WHERE ride_id=$1`, paidRide); err != nil {
		t.Fatalf("read tip amount_cents: %v", err)
	}
	if err := db.Get(&tipPaymentID, `SELECT payment_id FROM ride_tips WHERE ride_id=$1`, paidRide); err != nil {
		t.Fatalf("read tip payment_id: %v", err)
	}
	if tipAmountCents != 250 || tipPaymentID == nil || *tipPaymentID != tipPayment.ID {
		t.Fatalf("tip linkage amount=%d payment=%v want %s", tipAmountCents, tipPaymentID, tipPayment.ID)
	}
	if _, err := db.Exec(`UPDATE payment_ledger_entries SET amount_cents = 999 WHERE payment_id = $1`, ridePayment.ID); err == nil {
		t.Fatal("ledger UPDATE must fail (append-only immutability trigger)")
	}
	if _, err := db.Exec(`DELETE FROM payment_ledger_entries WHERE payment_id = $1`, ridePayment.ID); err == nil {
		t.Fatal("ledger DELETE must fail (append-only immutability trigger)")
	}
	if _, err := db.Exec(`UPDATE payments SET amount_cents = 999 WHERE id = $1`, ridePayment.ID); err == nil {
		t.Fatal("payment obligation amount mutation must fail")
	}
}

func seedDomainRide(t *testing.T, db *sqlx.DB, rideID, status, payStatus string, totalFare float64) {
	t.Helper()
	mustExec(t, db, `INSERT INTO rides (id, rider_id, status, pickup_lat, pickup_lng, dropoff_lat, dropoff_lng,
			payment_method_id, payment_status, total_fare, fare_currency)
		VALUES ($1, $2, $3, 9.93, -84.08, 9.94, -84.07, $4, $5, $6, 'USD')`,
		rideID, paymentITRider, status, paymentITMethod, payStatus, totalFare)
}

func TestPaymentDomainPartialRefundChargebackAndLedgerEntries(t *testing.T) {
	db := setupPaymentSchema(t)
	seedPaymentActors(t, db)
	seedDomainRide(t, db, paymentITRide1, "completed", "pending", 12.5)
	attemptRepo := NewPaymentAttemptRepo(db)
	domainRepo := NewPaymentDomainRepo(db)
	ctx := context.Background()

	attempt, err := attemptRepo.ClaimAttempt(ctx, ClaimAttemptRequest{
		RideID: paymentITRide1, RiderID: paymentITRider, PaymentMethodID: strPtr(paymentITMethod),
		AmountCents: 1250, Currency: "USD",
	})
	if err != nil {
		t.Fatalf("claim: %v", err)
	}
	if _, err := attemptRepo.FinalizeAttempt(ctx, FinalizeAttemptRequest{
		AttemptID: attempt.ID, Status: model.PaymentAttemptStatusPaid,
		ProviderChargeID: "ch_domain_1", FinishedAt: time.Now(),
	}); err != nil {
		t.Fatalf("finalize paid: %v", err)
	}
	payment, err := domainRepo.FindPaymentByRide(ctx, paymentITRide1, model.PaymentKindRideFare)
	if err != nil {
		t.Fatalf("find payment: %v", err)
	}
	if payment.Status != model.PaymentDomainStatusPaid || payment.AmountCents != 1250 {
		t.Fatalf("payment after finalize = %+v", payment)
	}
	entries, _ := domainRepo.ListLedgerEntries(ctx, payment.ID)
	if len(entries) != 1 || entries[0].EntryType != model.LedgerEntryCapture ||
		entries[0].IdempotencyKey != "capture:"+attempt.ID {
		t.Fatalf("capture ledger = %+v", entries)
	}

	refund1, created, err := domainRepo.CreateRefund(ctx, CreateRefundRequest{
		PaymentID: payment.ID, AmountCents: 500, Reason: "partial", IdempotencyKey: "rf_domain_1", Actor: "admin-1",
	})
	if err != nil || !created {
		t.Fatalf("refund1 created=%v err=%v", created, err)
	}
	replay, created, err := domainRepo.CreateRefund(ctx, CreateRefundRequest{
		PaymentID: payment.ID, AmountCents: 500, Reason: "partial", IdempotencyKey: "rf_domain_1", Actor: "admin-1",
	})
	if err != nil || created || replay.ID != refund1.ID {
		t.Fatalf("refund replay created=%v id=%s want %s err=%v", created, replay.ID, refund1.ID, err)
	}
	if _, _, err := domainRepo.CreateRefund(ctx, CreateRefundRequest{
		PaymentID: payment.ID, AmountCents: 800, IdempotencyKey: "rf_domain_too_much",
	}); !errors.Is(err, ErrConflict) {
		t.Fatalf("over-refund error = %v, want ErrConflict", err)
	}
	if _, _, err := domainRepo.CreateRefund(ctx, CreateRefundRequest{
		PaymentID: payment.ID, AmountCents: 250, IdempotencyKey: "rf_domain_2",
	}); err != nil {
		t.Fatalf("refund2: %v", err)
	}
	totals, err := domainRepo.GetPaymentTotals(ctx, payment.ID)
	if err != nil {
		t.Fatalf("totals after refunds: %v", err)
	}
	if totals.CapturedCents != 1250 || totals.RefundedCents != 750 || totals.NetCents != 500 {
		t.Fatalf("totals after refunds = %+v", totals)
	}
	if paymentNow, _ := domainRepo.FindPaymentByID(ctx, payment.ID); paymentNow.Status != model.PaymentDomainStatusPartiallyRefunded {
		t.Fatalf("payment status after partial refunds = %s", paymentNow.Status)
	}

	dispute, created, err := domainRepo.CreateDispute(ctx, CreateDisputeRequest{
		PaymentID: payment.ID, Kind: model.PaymentDisputeKindChargeback, AmountCents: 500,
		ProviderDisputeID: "dp_domain_1", Reason: "issuer", IdempotencyKey: "cb_domain_1", Actor: "admin-1",
	})
	if err != nil || !created {
		t.Fatalf("chargeback created=%v err=%v", created, err)
	}
	replayDispute, created, err := domainRepo.CreateDispute(ctx, CreateDisputeRequest{
		PaymentID: payment.ID, Kind: model.PaymentDisputeKindChargeback, AmountCents: 500,
		ProviderDisputeID: "dp_domain_1", Reason: "issuer", IdempotencyKey: "cb_domain_1", Actor: "admin-1",
	})
	if err != nil || created || replayDispute.ID != dispute.ID {
		t.Fatalf("chargeback replay created=%v id=%s err=%v", created, replayDispute.ID, err)
	}
	totals, _ = domainRepo.GetPaymentTotals(ctx, payment.ID)
	if totals.ChargebackCents != 500 || totals.NetCents != 0 {
		t.Fatalf("totals after chargeback = %+v", totals)
	}
	resolved, err := domainRepo.ResolveDispute(ctx, ResolveDisputeRequest{
		PaymentID: payment.ID, DisputeID: dispute.ID, Status: model.PaymentDisputeStatusWon, Actor: "admin-1",
	})
	if err != nil || resolved.Status != model.PaymentDisputeStatusWon {
		t.Fatalf("resolve won = %+v err=%v", resolved, err)
	}
	totals, _ = domainRepo.GetPaymentTotals(ctx, payment.ID)
	if totals.AdjustmentCents != 500 || totals.NetCents != 500 {
		t.Fatalf("totals after won adjustment = %+v", totals)
	}
	// Ledger has capture + 2 refunds + chargeback + won adjustment = 5 rows;
	// history was never mutated.
	entries, _ = domainRepo.ListLedgerEntries(ctx, payment.ID)
	if len(entries) != 5 {
		t.Fatalf("ledger entry count = %d, want 5: %+v", len(entries), entries)
	}
	resolvedAgain, err := domainRepo.ResolveDispute(ctx, ResolveDisputeRequest{
		PaymentID: payment.ID, DisputeID: dispute.ID, Status: model.PaymentDisputeStatusWon, Actor: "admin-1",
	})
	if err != nil || resolvedAgain.Status != model.PaymentDisputeStatusWon {
		t.Fatalf("resolve replay = %+v err=%v", resolvedAgain, err)
	}
	if entries, _ := domainRepo.ListLedgerEntries(ctx, payment.ID); len(entries) != 5 {
		t.Fatalf("resolve replay appended ledger: count=%d", len(entries))
	}
}

func TestPaymentDomainWebhookIdempotencyAndFailurePolicy(t *testing.T) {
	db := setupPaymentSchema(t)
	seedPaymentActors(t, db)
	seedDomainRide(t, db, paymentITRide1, "completed", "pending", 12.5)
	attemptRepo := NewPaymentAttemptRepo(db)
	domainRepo := NewPaymentDomainRepo(db)
	ctx := context.Background()

	attempt, err := attemptRepo.ClaimAttempt(ctx, ClaimAttemptRequest{
		RideID: paymentITRide1, RiderID: paymentITRider, PaymentMethodID: strPtr(paymentITMethod),
		AmountCents: 1250, Currency: "USD",
	})
	if err != nil {
		t.Fatalf("claim: %v", err)
	}
	now := time.Now().UTC()
	payload := json.RawMessage(`{"id":"evt_success_1"}`)
	result, err := domainRepo.ProcessWebhookEvent(ctx, ProcessWebhookEventRequest{
		Provider: "stripe", ProviderEventID: "evt_success_1", EventType: "payment.succeeded",
		PayloadHash: "hash1", Signature: "sig1", SignatureTimestamp: now.Unix(), Payload: payload, Now: now,
		AttemptID: attempt.ID, ProviderChargeID: "ch_hook_1", AmountCents: 1250, Currency: "USD",
	})
	if err != nil {
		t.Fatalf("process success webhook: %v", err)
	}
	if result.Duplicate || result.Event.Status != model.WebhookStatusProcessed {
		t.Fatalf("success webhook result = %+v", result)
	}
	var rideStatus, payStatus string
	if err := db.Get(&rideStatus, `SELECT payment_status FROM rides WHERE id=$1`, paymentITRide1); err != nil {
		t.Fatalf("read ride: %v", err)
	}
	payment, _ := domainRepo.FindPaymentByRide(ctx, paymentITRide1, model.PaymentKindRideFare)
	if err := db.Get(&payStatus, `SELECT status FROM payments WHERE id=$1`, payment.ID); err != nil {
		t.Fatalf("read payment: %v", err)
	}
	if rideStatus != model.PaymentStatusPaid || payStatus != model.PaymentDomainStatusPaid {
		t.Fatalf("webhook paid statuses ride=%s payment=%s", rideStatus, payStatus)
	}
	entries, _ := domainRepo.ListLedgerEntries(ctx, payment.ID)
	if len(entries) != 1 || entries[0].AmountCents != 1250 {
		t.Fatalf("webhook capture ledger = %+v", entries)
	}
	dup, err := domainRepo.ProcessWebhookEvent(ctx, ProcessWebhookEventRequest{
		Provider: "stripe", ProviderEventID: "evt_success_1", EventType: "payment.succeeded",
		PayloadHash: "hash1", Signature: "sig1", SignatureTimestamp: now.Unix(), Payload: payload, Now: now,
		AttemptID: attempt.ID, ProviderChargeID: "ch_hook_1", AmountCents: 1250, Currency: "USD",
	})
	if err != nil || !dup.Duplicate {
		t.Fatalf("duplicate webhook result=%+v err=%v", dup, err)
	}
	if entries, _ := domainRepo.ListLedgerEntries(ctx, payment.ID); len(entries) != 1 {
		t.Fatalf("duplicate webhook double-applied ledger: %+v", entries)
	}

	// Failed attempt: decline persists failed + public code, no capture ledger,
	// and a later success webhook cannot turn a failed payment into paid.
	seedDomainRide(t, db, paymentITRide2, "completed", "pending", 20)
	failedAttempt, err := attemptRepo.ClaimAttempt(ctx, ClaimAttemptRequest{
		RideID: paymentITRide2, RiderID: paymentITRider, PaymentMethodID: strPtr(paymentITMethod),
		AmountCents: 2000, Currency: "USD",
	})
	if err != nil {
		t.Fatalf("claim failed ride: %v", err)
	}
	failRes, err := domainRepo.ProcessWebhookEvent(ctx, ProcessWebhookEventRequest{
		Provider: "stripe", ProviderEventID: "evt_fail_1", EventType: "payment.failed",
		PayloadHash: "hash2", Signature: "sig2", SignatureTimestamp: now.Unix(), Payload: json.RawMessage(`{"id":"evt_fail_1"}`), Now: now,
		AttemptID: failedAttempt.ID, FailureCode: "issuer_declined", Reason: "raw provider detail",
	})
	if err != nil || failRes.Event.Status != model.WebhookStatusProcessed {
		t.Fatalf("failed webhook result=%+v err=%v", failRes, err)
	}
	var rideFailed struct {
		PaymentStatus string `db:"payment_status"`
		Reason        string `db:"payment_failure_reason"`
	}
	if err := db.Get(&rideFailed, `SELECT payment_status, payment_failure_reason FROM rides WHERE id=$1`, paymentITRide2); err != nil {
		t.Fatalf("read failed ride: %v", err)
	}
	if rideFailed.PaymentStatus != model.PaymentStatusFailed || rideFailed.Reason != model.PaymentFailureFailed {
		t.Fatalf("ride failed state = %+v", rideFailed)
	}
	failedPayment, _ := domainRepo.FindPaymentByRide(ctx, paymentITRide2, model.PaymentKindRideFare)
	if entries, _ := domainRepo.ListLedgerEntries(ctx, failedPayment.ID); len(entries) != 0 {
		t.Fatalf("failed payment must not capture ledger: %+v", entries)
	}
	lateSuccess, lateErr := domainRepo.ProcessWebhookEvent(ctx, ProcessWebhookEventRequest{
		Provider: "stripe", ProviderEventID: "evt_late_success", EventType: "payment.succeeded",
		PayloadHash: "hash3", Signature: "sig3", SignatureTimestamp: now.Unix(), Payload: json.RawMessage(`{"id":"evt_late_success"}`), Now: now,
		AttemptID: failedAttempt.ID, ProviderChargeID: "ch_late", AmountCents: 2000, Currency: "USD",
	})
	if lateErr == nil {
		t.Fatalf("late success on failed attempt should fail the webhook: %+v", lateSuccess)
	}
	var lateEventStatus string
	if err := db.Get(&lateEventStatus, `SELECT status FROM payment_webhook_events WHERE provider_event_id='evt_late_success'`); err != nil {
		t.Fatalf("read failed webhook event: %v", err)
	}
	if lateEventStatus != model.WebhookStatusFailed {
		t.Fatalf("failed webhook persisted status = %q, want failed", lateEventStatus)
	}
	if paymentNow, _ := domainRepo.FindPaymentByID(ctx, failedPayment.ID); paymentNow.Status != model.PaymentDomainStatusFailed {
		t.Fatalf("failed payment flipped to %s", paymentNow.Status)
	}
}

func TestPaymentDomainReconciliationMismatchAndOpsReport(t *testing.T) {
	db := setupPaymentSchema(t)
	seedPaymentActors(t, db)
	seedDomainRide(t, db, paymentITRide1, "completed", "pending", 12.5)
	attemptRepo := NewPaymentAttemptRepo(db)
	domainRepo := NewPaymentDomainRepo(db)
	ctx := context.Background()
	attempt, err := attemptRepo.ClaimAttempt(ctx, ClaimAttemptRequest{
		RideID: paymentITRide1, RiderID: paymentITRider, PaymentMethodID: strPtr(paymentITMethod),
		AmountCents: 1250, Currency: "USD",
	})
	if err != nil {
		t.Fatalf("claim: %v", err)
	}
	if _, err := attemptRepo.FinalizeAttempt(ctx, FinalizeAttemptRequest{
		AttemptID: attempt.ID, Status: model.PaymentAttemptStatusPaid,
		ProviderChargeID: "ch_recon_1", FinishedAt: time.Now(),
	}); err != nil {
		t.Fatalf("finalize: %v", err)
	}
	result, err := domainRepo.ReconcileBatch(ctx, ReconcileBatchRequest{
		Provider: "stripe", BatchID: "batch_1",
		Lines: []ReconciliationLine{
			{LineID: "l1", ProviderChargeID: "ch_recon_1", AmountCents: 1250, Currency: "USD"},
			{LineID: "l2", ProviderChargeID: "ch_recon_1", AmountCents: 1200, Currency: "USD"},
			{LineID: "l3", ProviderChargeID: "ch_missing", AmountCents: 900, Currency: "USD"},
		},
	})
	if err != nil {
		t.Fatalf("reconcile batch: %v", err)
	}
	if result.Matched != 1 || result.Mismatched != 1 || result.Unmatched != 1 {
		t.Fatalf("reconcile summary = %+v", result)
	}
	// Duplicate lines/batch replay idempotently with the same outcome counts.
	replay, err := domainRepo.ReconcileBatch(ctx, ReconcileBatchRequest{
		Provider: "stripe", BatchID: "batch_1",
		Lines: []ReconciliationLine{
			{LineID: "l1", ProviderChargeID: "ch_recon_1", AmountCents: 1250, Currency: "USD"},
			{LineID: "l2", ProviderChargeID: "ch_recon_1", AmountCents: 1200, Currency: "USD"},
			{LineID: "l3", ProviderChargeID: "ch_missing", AmountCents: 900, Currency: "USD"},
		},
	})
	if err != nil || replay.Matched != 1 || replay.Mismatched != 1 || replay.Unmatched != 1 {
		t.Fatalf("reconcile replay = %+v err=%v", replay, err)
	}
	var recordCount int
	if err := db.Get(&recordCount, `SELECT COUNT(*) FROM payment_reconciliation_records WHERE provider='stripe' AND batch_id='batch_1'`); err != nil {
		t.Fatalf("count reconciliation records: %v", err)
	}
	if recordCount != 3 {
		t.Fatalf("reconciliation records = %d, want 3", recordCount)
	}

	// A webhook referencing a missing attempt persists a failed event row.
	if _, err := domainRepo.ProcessWebhookEvent(ctx, ProcessWebhookEventRequest{
		Provider: "stripe", ProviderEventID: "evt_missing_attempt", EventType: "payment.succeeded",
		PayloadHash: "hash_missing", SignatureTimestamp: time.Now().Unix(),
		Payload: json.RawMessage(`{"id":"evt_missing_attempt"}`), Now: time.Now().UTC(),
		AttemptID: "ffffffff-ffff-ffff-ffff-ffffffffffff", ProviderChargeID: "ch_nope", AmountCents: 1250, Currency: "USD",
	}); err == nil {
		t.Fatal("webhook for missing attempt should fail")
	}

	// An unresolved processing attempt is visible in the ops report.
	seedDomainRide(t, db, paymentITRide2, "completed", "pending", 10)
	if _, err := attemptRepo.ClaimAttempt(ctx, ClaimAttemptRequest{
		RideID: paymentITRide2, RiderID: paymentITRider, PaymentMethodID: strPtr(paymentITMethod),
		AmountCents: 1000, Currency: "USD",
	}); err != nil {
		t.Fatalf("claim unresolved attempt: %v", err)
	}
	mustExec(t, db, `UPDATE payment_attempts SET started_at = NOW() - INTERVAL '1 hour' WHERE ride_id=$1`, paymentITRide2)
	report, err := domainRepo.PaymentOpsReport(ctx, PaymentOpsReportRequest{
		ProcessingStaleBefore: time.Now().UTC().Add(-30 * time.Second),
	})
	if err != nil {
		t.Fatalf("ops report: %v", err)
	}
	if report.FailedWebhooks == 0 || report.UnmatchedSettlements != 1 ||
		report.MismatchedSettlements != 1 || report.UnresolvedProcessingAttempts != 1 {
		t.Fatalf("ops report = %+v", report)
	}
}

func TestPaymentDomainConcurrentRefundAndWebhookIdempotency(t *testing.T) {
	db := setupPaymentSchema(t)
	seedPaymentActors(t, db)
	seedDomainRide(t, db, paymentITRide1, "completed", "pending", 12.5)
	attemptRepo := NewPaymentAttemptRepo(db)
	domainRepo := NewPaymentDomainRepo(db)
	ctx := context.Background()
	attempt, err := attemptRepo.ClaimAttempt(ctx, ClaimAttemptRequest{
		RideID: paymentITRide1, RiderID: paymentITRider, PaymentMethodID: strPtr(paymentITMethod),
		AmountCents: 1250, Currency: "USD",
	})
	if err != nil {
		t.Fatalf("claim: %v", err)
	}
	now := time.Now().UTC()
	results := make([]*WebhookProcessResult, 2)
	errs := make([]error, 2)
	start := make(chan struct{})
	var wg sync.WaitGroup
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			<-start
			results[i], errs[i] = domainRepo.ProcessWebhookEvent(ctx, ProcessWebhookEventRequest{
				Provider: "stripe", ProviderEventID: "evt_concurrent_1", EventType: "payment.succeeded",
				PayloadHash: "hash_c", Signature: "sig_c", SignatureTimestamp: now.Unix(),
				Payload: json.RawMessage(`{"id":"evt_concurrent_1"}`), Now: now,
				AttemptID: attempt.ID, ProviderChargeID: "ch_concurrent", AmountCents: 1250, Currency: "USD",
			})
		}(i)
	}
	close(start)
	wg.Wait()
	processed, duplicates := 0, 0
	for i := range results {
		if errs[i] != nil {
			t.Fatalf("concurrent webhook %d error: %v", i, errs[i])
		}
		if results[i].Duplicate {
			duplicates++
		} else {
			processed++
		}
	}
	if processed != 1 || duplicates != 1 {
		t.Fatalf("concurrent webhook processed=%d duplicates=%d, want 1/1", processed, duplicates)
	}
	payment, err := domainRepo.FindPaymentByRide(ctx, paymentITRide1, model.PaymentKindRideFare)
	if err != nil {
		t.Fatalf("find payment: %v", err)
	}
	if entries, _ := domainRepo.ListLedgerEntries(ctx, payment.ID); len(entries) != 1 {
		t.Fatalf("concurrent webhook applied ledger %d times: %+v", len(entries), entries)
	}

	// Concurrent refunds with the same idempotency key create exactly one
	// refund and one compensating ledger entry.
	refundResults := make([]*model.PaymentRefund, 2)
	createdFlags := make([]bool, 2)
	errs = make([]error, 2)
	start = make(chan struct{})
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			<-start
			refundResults[i], createdFlags[i], errs[i] = domainRepo.CreateRefund(ctx, CreateRefundRequest{
				PaymentID: payment.ID, AmountCents: 400, Reason: "concurrent",
				IdempotencyKey: "rf_concurrent_1", Actor: "admin-1",
			})
		}(i)
	}
	close(start)
	wg.Wait()
	created := 0
	for i := range refundResults {
		if errs[i] != nil {
			t.Fatalf("concurrent refund %d error: %v", i, errs[i])
		}
		if createdFlags[i] {
			created++
		}
	}
	if created != 1 {
		t.Fatalf("concurrent refunds created=%d, want exactly 1", created)
	}
	if refundResults[0].ID != refundResults[1].ID {
		t.Fatalf("concurrent idempotent refunds returned different rows: %s vs %s",
			refundResults[0].ID, refundResults[1].ID)
	}
	totals, err := domainRepo.GetPaymentTotals(ctx, payment.ID)
	if err != nil {
		t.Fatalf("totals: %v", err)
	}
	if totals.RefundedCents != 400 || totals.NetCents != 850 {
		t.Fatalf("totals after concurrent refund = %+v", totals)
	}
}

func TestPaymentAttemptSnapshotSurvivesMethodDeletion(t *testing.T) {
	db := setupPaymentSchema(t)
	seedPaymentActors(t, db)
	seedDomainRide(t, db, paymentITRide1, "in_progress", "pending", 12.5)
	attemptRepo := NewPaymentAttemptRepo(db)
	methodRepo := NewPaymentMethodRepo(db)
	domainRepo := NewPaymentDomainRepo(db)
	ctx := context.Background()
	attempt, err := attemptRepo.ClaimAttempt(ctx, ClaimAttemptRequest{
		RideID: paymentITRide1, RiderID: paymentITRider, PaymentMethodID: strPtr(paymentITMethod),
		AmountCents: 1250, Currency: "USD",
	})
	if err != nil {
		t.Fatalf("claim: %v", err)
	}
	if _, err := attemptRepo.FinalizeAttempt(ctx, FinalizeAttemptRequest{
		AttemptID: attempt.ID, Status: model.PaymentAttemptStatusPaid, ProviderChargeID: "ch_snap", FinishedAt: time.Now(),
	}); err != nil {
		t.Fatalf("finalize: %v", err)
	}
	mustExec(t, db, `UPDATE rides SET status='completed' WHERE id=$1`, paymentITRide1)
	if err := methodRepo.DeletePaymentMethod(paymentITRider, paymentITMethod); err != nil {
		t.Fatalf("delete terminal paid method: %v", err)
	}
	var snapshot struct {
		MethodID    *string `db:"payment_method_id"`
		MethodType  string  `db:"method_type"`
		MethodBrand string  `db:"method_brand"`
		MethodLast4 string  `db:"method_last4"`
	}
	if err := db.Get(&snapshot, `SELECT payment_method_id, method_type, method_brand, method_last4 FROM payment_attempts WHERE id=$1`, attempt.ID); err != nil {
		t.Fatalf("read attempt snapshot: %v", err)
	}
	if snapshot.MethodID != nil || snapshot.MethodType != "card" || snapshot.MethodBrand != "visa" || snapshot.MethodLast4 != "4242" {
		t.Fatalf("attempt snapshot after method delete = %+v", snapshot)
	}
	var paySnapshot struct {
		MethodID    *string `db:"payment_method_id"`
		MethodBrand string  `db:"method_brand"`
		MethodLast4 string  `db:"method_last4"`
	}
	payment, _ := domainRepo.FindPaymentByRide(ctx, paymentITRide1, model.PaymentKindRideFare)
	if err := db.Get(&paySnapshot, `SELECT payment_method_id, method_brand, method_last4 FROM payments WHERE id=$1`, payment.ID); err != nil {
		t.Fatalf("read payment snapshot: %v", err)
	}
	if paySnapshot.MethodID != nil || paySnapshot.MethodBrand != "visa" || paySnapshot.MethodLast4 != "4242" {
		t.Fatalf("payment snapshot after method delete = %+v", paySnapshot)
	}
}
