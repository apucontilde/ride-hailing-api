//go:build integration

package repository

import (
	"context"
	"errors"
	"testing"

	"ride-hailing-api/internal/model"
)

func TestMigration031EnforcesFixedPublicPaymentFailureCodes(t *testing.T) {
	db := setupPaymentSchema(t)
	seedPaymentActors(t, db)
	seedPaymentRide(t, db, paymentITRide1, paymentITRider, paymentITMethod, "completed", "failed", 12.5)

	if _, err := db.Exec(`UPDATE rides SET payment_failure_reason = 'stripe: declined by issuer' WHERE id = $1`, paymentITRide1); err == nil {
		t.Fatal("rides.payment_failure_reason accepted raw provider text")
	}
	mustExec(t, db, `UPDATE rides SET payment_failure_reason = $2 WHERE id = $1`, paymentITRide1, model.PaymentFailureCardDeclined)

	if _, err := db.Exec(`
		INSERT INTO payment_attempts
			(ride_id, rider_id, payment_method_id, status, amount_cents, currency,
			 provider_idempotency_key, failure_code)
		VALUES ($1, $2, $3, 'failed', 1250, 'USD', 'raw-code-key', 'issuer: do not honor')`,
		paymentITRide1, paymentITRider, paymentITMethod); err == nil {
		t.Fatal("payment_attempts.failure_code accepted raw provider text")
	}
	mustExec(t, db, `
		INSERT INTO payment_attempts
			(ride_id, rider_id, payment_method_id, status, amount_cents, currency,
			 provider_idempotency_key, failure_code)
		VALUES ($1, $2, $3, 'failed', 1250, 'USD', 'valid-code-key', $4)`,
		paymentITRide1, paymentITRider, paymentITMethod, model.PaymentFailureInsufficientFunds)
}

func TestCompletedPendingRidePaymentMethodUpdateAndRetryStates(t *testing.T) {
	db := setupPaymentSchema(t)
	seedPaymentActors(t, db)
	seedPaymentRide(t, db, paymentITRide1, paymentITRider, paymentITMethod, "completed", "pending", 12.5)
	rideRepo := NewRideRepo(db)

	updated, err := rideRepo.UpdateRidePaymentMethodForRider(context.Background(), UpdateRidePaymentMethodRequest{
		RideID:          paymentITRide1,
		RiderID:         paymentITRider,
		PaymentMethodID: strPtr(paymentITMethod2),
	})
	if err != nil {
		t.Fatalf("completed pending update: %v", err)
	}
	if updated.PaymentMethodID == nil || *updated.PaymentMethodID != paymentITMethod2 ||
		updated.PaymentStatus != model.PaymentStatusPending {
		t.Fatalf("updated ride = %+v", updated)
	}

	// Completed paid is locked.
	seedPaymentRide(t, db, paymentITRide2, paymentITRider, paymentITMethod, "completed", "paid", 12.5)
	if _, err := rideRepo.UpdateRidePaymentMethodForRider(context.Background(), UpdateRidePaymentMethodRequest{
		RideID:          paymentITRide2,
		RiderID:         paymentITRider,
		PaymentMethodID: strPtr(paymentITMethod2),
	}); !errors.Is(err, ErrPaymentMethodLocked) {
		t.Fatalf("completed paid update error = %v, want ErrPaymentMethodLocked", err)
	}
}
