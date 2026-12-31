package model

import "time"

// PaymentMethod is the safe, non-sensitive display metadata of a rider's
// payment method (api_plans/STATUS.md [payments]). It never
// carries a full PAN, CVV or provider secret.
type PaymentMethod struct {
	ID         string    `db:"id" json:"id"`
	RiderID    string    `db:"rider_id" json:"-"`
	MethodType string    `db:"method_type" json:"method_type"`
	Brand      string    `db:"brand" json:"brand"`
	Last4      string    `db:"last4" json:"last4"`
	ExpMonth   *int      `db:"exp_month" json:"exp_month"`
	ExpYear    *int      `db:"exp_year" json:"exp_year"`
	CreatedAt  time.Time `db:"created_at" json:"created_at"`
	IsDefault  bool      `db:"is_default" json:"is_default"`
}

// Payment lifecycle states stored on rides.payment_status (migration 027,
// api_plans/STATUS.md [payments]). They are accounting states
// only; no external charge provider is implied by PaymentStatusPaid.
const (
	PaymentStatusPending = "pending"
	PaymentStatusPaid    = "paid"
	PaymentStatusFailed  = "failed"
)

// IsValidPaymentStatus reports whether status is one of the public ride
// payment lifecycle enum values (pending/paid/failed). Empty or unknown values
// must never be serialized on enum-typed wire fields.
func IsValidPaymentStatus(status string) bool {
	switch status {
	case PaymentStatusPending, PaymentStatusPaid, PaymentStatusFailed:
		return true
	default:
		return false
	}
}

// Ride payment-method types (migration 051). Cash means the rider pays the
// driver directly; the app only records the driver's receipt confirmation.
// Card/wallet are saved rider_payment_methods rows snapshotted onto the ride.
const (
	PaymentMethodTypeCash   = "cash"
	PaymentMethodTypeCard   = "card"
	PaymentMethodTypeWallet = "wallet"
)

// IsValidPaymentMethodType reports whether methodType is one of the public
// ride payment-method enum values (cash/card/wallet). Empty/legacy/unknown
// values must never be serialized on enum-typed wire fields.
func IsValidPaymentMethodType(methodType string) bool {
	switch methodType {
	case PaymentMethodTypeCash, PaymentMethodTypeCard, PaymentMethodTypeWallet:
		return true
	default:
		return false
	}
}

// RideTip is the accounting record of a rider's tip on a completed ride
// (api_plans/STATUS.md [payments]). No external charge or payout provider is
// involved in this stage.
type RideTip struct {
	ID              string  `db:"id" json:"id"`
	RideID          string  `db:"ride_id" json:"ride_id"`
	RiderID         string  `db:"rider_id" json:"-"`
	PaymentMethodID *string `db:"payment_method_id" json:"-"`
	// AmountCents is the authoritative integer minor-unit accounting amount
	// with its ISO-4217 Currency (migrations 035/048). There is no parallel
	// major-unit float mirror on the wire or in the model.
	AmountCents int64     `db:"amount_cents" json:"amount_cents"`
	Currency    string    `db:"currency" json:"currency"`
	PaymentID   *string   `db:"payment_id" json:"payment_id"`
	CreatedAt   time.Time `db:"created_at" json:"created_at"`
}
