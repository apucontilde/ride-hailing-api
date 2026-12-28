package model

import "time"

// PaymentMethod is the safe, non-sensitive display metadata of a rider's
// payment method (api_plans/[payments]_rider_payment_methods.md). It never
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
}

// Payment lifecycle states stored on rides.payment_status (migration 027,
// api_plans/[payments]_ride_payment_lifecycle.md). They are accounting states
// only; no external charge provider is implied by PaymentStatusPaid.
const (
	PaymentStatusPending = "pending"
	PaymentStatusPaid    = "paid"
	PaymentStatusFailed  = "failed"
)

// RideTip is the accounting record of a rider's tip on a completed ride
// (api_plans/[tips]_rider_tips.md). No external charge or payout provider is
// involved in this stage.
type RideTip struct {
	ID              string    `db:"id" json:"id"`
	RideID          string    `db:"ride_id" json:"ride_id"`
	RiderID         string    `db:"rider_id" json:"-"`
	PaymentMethodID *string   `db:"payment_method_id" json:"-"`
	Amount          float64   `db:"amount" json:"amount"`
	Currency        string    `db:"currency" json:"currency"`
	CreatedAt       time.Time `db:"created_at" json:"created_at"`
}
