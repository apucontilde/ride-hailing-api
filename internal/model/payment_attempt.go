package model

import "time"

// PaymentAttempt lifecycle states (migration 028,
// api_plans/STATUS.md [payments]). The state machine is
// pending → processing → paid | failed; a row is the durable record of one
// provider charge contract and carries the stable provider idempotency key so
// retries/recovery never start a second charge for an unresolved attempt.
const (
	PaymentAttemptStatusPending    = "pending"
	PaymentAttemptStatusProcessing = "processing"
	PaymentAttemptStatusPaid       = "paid"
	PaymentAttemptStatusFailed     = "failed"
)

// PaymentAttempt is one durable attempt to collect a ride's payment through
// the external provider seam. Money is integer minor units at this boundary;
// the ride's major-unit fare is converted once in the payment service before
// the attempt is created.
type PaymentAttempt struct {
	ID                     string     `db:"id" json:"id"`
	PaymentID              *string    `db:"payment_id" json:"payment_id"`
	RideID                 string     `db:"ride_id" json:"ride_id"`
	RiderID                string     `db:"rider_id" json:"rider_id"`
	PaymentMethodID        *string    `db:"payment_method_id" json:"payment_method_id"`
	MethodType             string     `db:"method_type" json:"method_type"`
	MethodBrand            string     `db:"method_brand" json:"method_brand"`
	MethodLast4            string     `db:"method_last4" json:"method_last4"`
	Status                 string     `db:"status" json:"status"`
	AmountCents            int64      `db:"amount_cents" json:"amount_cents"`
	Currency               string     `db:"currency" json:"currency"`
	Provider               string     `db:"provider" json:"provider"`
	ProviderIdempotencyKey string     `db:"provider_idempotency_key" json:"-"`
	ProviderChargeID       string     `db:"provider_charge_id" json:"provider_charge_id"`
	ProviderEventID        string     `db:"provider_event_id" json:"provider_event_id"`
	FailureCode            string     `db:"failure_code" json:"failure_code"`
	FailureDetail          string     `db:"failure_detail" json:"-"`
	CreatedAt              time.Time  `db:"created_at" json:"created_at"`
	StartedAt              time.Time  `db:"started_at" json:"started_at"`
	FinishedAt             *time.Time `db:"finished_at" json:"finished_at"`
}

// IsOpenRideStatus reports whether status is one of the shared open-ride
// statuses that still accept payment-method changes (and other pre-completion
// mutations). It is deliberately an explicit allowlist, never a "not terminal"
// denylist: no_driver_available and any future terminal status are rejected.
func IsOpenRideStatus(status string) bool {
	switch status {
	case "pending", "accepted", "driver_arrived", "in_progress":
		return true
	default:
		return false
	}
}

// RidePaymentMethodChangeAllowed is the ONE status predicate that allows a
// rider to attach/replace a ride's payment method: any still-open ride, or a
// completed ride whose payment is not already paid (pending/failed, including
// a completed ride with no method attached yet, so the rider can recover it).
// Paid or cancelled rides and non-completed terminal statuses such as
// no_driver_available stay locked. Used by the production transaction, the
// authz policy and the in-memory mock.
func RidePaymentMethodChangeAllowed(status, paymentStatus string) bool {
	if IsOpenRideStatus(status) {
		return true
	}
	return status == "completed" && paymentStatus != PaymentStatusPaid
}
