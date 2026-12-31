package model

import "time"

// Driver earning settlement types (migration 051). Platform credits settle
// through the platform ledger and are withdrawable; cash ride credits are cash
// the driver already holds (settlement_type cash, shown as pending/confirmed
// for reporting, excluded from the withdrawable balance).
const (
	SettlementTypePlatform = "platform"
	SettlementTypeCash     = "cash"
)

// DriverEarning is one row of the driver earnings ledger
// (api_plans/STATUS.md [payout], migration 024; settlement split migration
// 051). The ledger is the wallet: credits are positive, debits negative,
// everything is integer cents — there is no float money and no balance column.
type DriverEarning struct {
	ID       string  `db:"id" json:"id"`
	DriverID string  `db:"driver_id" json:"driver_id"`
	RideID   *string `db:"ride_id" json:"ride_id"`
	// Kind is ride_earning | tip | adjustment | withdrawal.
	Kind string `db:"kind" json:"kind"`
	// AmountCents: credit +, debit -. A withdrawal debit is inserted
	// negative with status "pending".
	AmountCents int64 `db:"amount_cents" json:"amount_cents"`
	// Status: available/pending/paid/failed/reversed; cash ride_earning
	// credits are pending until the driver confirms receipt, then confirmed.
	Status string `db:"status" json:"status"`
	// SettlementType is platform | cash (migration 051). Withdrawals and
	// platform credits are platform; cash ride credits are cash.
	SettlementType string `db:"settlement_type" json:"settlement_type"`
	Currency       string `db:"currency" json:"currency"`
	// IdempotencyKey is the Idempotency-Key header the withdrawal was created
	// under (empty for credits). It is internal bookkeeping — never echoed to
	// a client.
	IdempotencyKey string    `db:"idempotency_key" json:"-"`
	CreatedAt      time.Time `db:"created_at" json:"created_at"`
	UpdatedAt      time.Time `db:"updated_at" json:"updated_at"`
}

// EarningsMonth is one "YYYY-MM" bucket of the ledger's credit rows, newest
// first in the summary's months list.
type EarningsMonth struct {
	Month      string `db:"month" json:"month"`
	TotalCents int64  `db:"total_cents" json:"total_cents"`
	Trips      int    `db:"trips" json:"trips"`
}

// EarningsSummary is the GET /driver/me/earnings payload (envelope key
// "earnings") and the "earnings" half of the withdraw response. Every money
// field is integer cents — these endpoints are the documented exception to the
// ride JSON's major-units rule; the client converts once at render time.
//
// Semantics (single source of truth = the ledger; settlement split migration
// 051):
//   - AvailableCents is the withdrawable balance: PLATFORM credits in status
//     available minus pending/paid withdrawal debits. Cash credits are
//     excluded for all statuses (the driver already holds the cash). A
//     failed/reversed withdrawal debit drops out of the sum, so the balance is
//     restored automatically.
//   - PendingCents is PLATFORM pending credit (money not yet available to
//     withdraw). Cash pending is reported separately in CashPendingCents.
//   - CashPendingCents is cash ride_earning credits awaiting driver receipt
//     confirmation; CashConfirmedCents is cash ride_earning credits the driver
//     confirmed; CashTotalCents = CashPendingCents + CashConfirmedCents
//     (reversed/adjustment rows are excluded).
//   - WithdrawnCents is the gross of pending+paid withdrawal debits.
//   - LifetimeCents is the gross of every credit row ever (kind
//     ride_earning/tip/adjustment), INCLUDING cash credits.
//   - Month*/Months bucket the credit rows by created_at in UTC, INCLUDING
//     cash credits.
type EarningsSummary struct {
	AvailableCents     int64           `db:"available_cents" json:"available_cents"`
	PendingCents       int64           `db:"pending_cents" json:"pending_cents"`
	CashPendingCents   int64           `db:"cash_pending_cents" json:"cash_pending_cents"`
	CashConfirmedCents int64           `db:"cash_confirmed_cents" json:"cash_confirmed_cents"`
	CashTotalCents     int64           `db:"cash_total_cents" json:"cash_total_cents"`
	WithdrawnCents     int64           `db:"withdrawn_cents" json:"withdrawn_cents"`
	LifetimeCents      int64           `db:"lifetime_cents" json:"lifetime_cents"`
	Currency           string          `db:"currency" json:"currency"`
	MonthTotalCents    int64           `db:"month_total_cents" json:"month_total_cents"`
	MonthTrips         int             `db:"month_trips" json:"month_trips"`
	CompletedTrips     int             `db:"completed_trips" json:"completed_trips"`
	Months             []EarningsMonth `json:"months"`
}
