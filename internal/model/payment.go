package model

import (
	"errors"
	"math"
	"math/big"
	"strconv"
	"strings"
	"time"
)

// Payment obligation kinds (migration 035,
// api_plans/[payments]_payment_domain_model.md). A ride has at most one
// logical obligation per kind; cancellation fee and tip records reuse the same
// ledger and idempotency rules as the ride fare.
const (
	PaymentKindRideFare        = "ride_fare"
	PaymentKindCancellationFee = "cancellation_fee"
	PaymentKindTip             = "tip"
)

// Payment lifecycle states. The ride JSON keeps the historical pending/paid/
// failed set; the payment domain carries the richer accounting states used by
// refunds, disputes and chargebacks.
const (
	PaymentDomainStatusPending           = "pending"
	PaymentDomainStatusProcessing        = "processing"
	PaymentDomainStatusAuthorized        = "authorized"
	PaymentDomainStatusPaid              = "paid"
	PaymentDomainStatusFailed            = "failed"
	PaymentDomainStatusPartiallyRefunded = "partially_refunded"
	PaymentDomainStatusRefunded          = "refunded"
	PaymentDomainStatusDisputed          = "disputed"
	PaymentDomainStatusChargeback        = "chargeback"
	PaymentDomainStatusCancelled         = "cancelled"
)

// Payment ledger entry types (migration 035). Entries are append-only and
// signed: credits/captures positive, refunds/chargebacks negative, adjustments
// either direction.
const (
	LedgerEntryAuthorization = "authorization"
	LedgerEntryCapture       = "capture"
	LedgerEntryRefund        = "refund"
	LedgerEntryChargeback    = "chargeback"
	LedgerEntryFee           = "fee"
	LedgerEntryTip           = "tip"
	LedgerEntryAdjustment    = "adjustment"
)

// Refund states and dispute kinds/statuses.
const (
	PaymentRefundStatusPending   = "pending"
	PaymentRefundStatusSucceeded = "succeeded"
	PaymentRefundStatusFailed    = "failed"
	PaymentRefundStatusCancelled = "cancelled"
)

const (
	PaymentDisputeKindDispute    = "dispute"
	PaymentDisputeKindChargeback = "chargeback"
)

const (
	PaymentDisputeStatusOpen     = "open"
	PaymentDisputeStatusWon      = "won"
	PaymentDisputeStatusLost     = "lost"
	PaymentDisputeStatusAccepted = "accepted"
	PaymentDisputeStatusClosed   = "closed"
)

// Webhook processing states and reconciliation outcomes.
const (
	WebhookStatusReceived  = "received"
	WebhookStatusProcessed = "processed"
	WebhookStatusFailed    = "failed"
	WebhookStatusIgnored   = "ignored"
)

const (
	ReconciliationMatched    = "matched"
	ReconciliationMismatched = "mismatched"
	ReconciliationUnmatched  = "unmatched"
)

// Payment is one logical financial obligation for a ride (fare, cancellation
// fee or tip). Money is ALWAYS integer minor units (cents). Provider references
// and idempotency keys are server-side fields and never serialized to riders.
type Payment struct {
	ID                string     `db:"id" json:"id"`
	RideID            string     `db:"ride_id" json:"ride_id"`
	RiderID           string     `db:"rider_id" json:"rider_id"`
	DriverID          *string    `db:"driver_id" json:"driver_id"`
	Kind              string     `db:"kind" json:"kind"`
	AmountCents       int64      `db:"amount_cents" json:"amount_cents"`
	Currency          string     `db:"currency" json:"currency"`
	Status            string     `db:"status" json:"status"`
	FailureReason     string     `db:"failure_reason" json:"failure_reason"`
	PaymentMethodID   *string    `db:"payment_method_id" json:"payment_method_id"`
	MethodType        string     `db:"method_type" json:"method_type"`
	MethodBrand       string     `db:"method_brand" json:"method_brand"`
	MethodLast4       string     `db:"method_last4" json:"method_last4"`
	Provider          string     `db:"provider" json:"-"`
	ProviderPaymentID string     `db:"provider_payment_id" json:"-"`
	AuthorizedAt      *time.Time `db:"authorized_at" json:"authorized_at"`
	PaidAt            *time.Time `db:"paid_at" json:"paid_at"`
	FailedAt          *time.Time `db:"failed_at" json:"failed_at"`
	CancelledAt       *time.Time `db:"cancelled_at" json:"cancelled_at"`
	CreatedAt         time.Time  `db:"created_at" json:"created_at"`
	UpdatedAt         time.Time  `db:"updated_at" json:"updated_at"`
}

// PaymentLedgerEntry is one append-only, signed accounting row. Never updated
// or deleted; corrections are compensating entries with their own idempotency
// key.
type PaymentLedgerEntry struct {
	ID                string    `db:"id" json:"id"`
	PaymentID         string    `db:"payment_id" json:"payment_id"`
	RideID            *string   `db:"ride_id" json:"ride_id"`
	EntryType         string    `db:"entry_type" json:"entry_type"`
	AmountCents       int64     `db:"amount_cents" json:"amount_cents"`
	Currency          string    `db:"currency" json:"currency"`
	ProviderReference string    `db:"provider_reference" json:"-"`
	IdempotencyKey    string    `db:"idempotency_key" json:"-"`
	Actor             string    `db:"actor" json:"-"`
	CreatedAt         time.Time `db:"created_at" json:"created_at"`
}

// PaymentRefund records a (partial or full) refund linked to a payment and its
// compensating ledger entry.
type PaymentRefund struct {
	ID               string    `db:"id" json:"id"`
	PaymentID        string    `db:"payment_id" json:"payment_id"`
	AmountCents      int64     `db:"amount_cents" json:"amount_cents"`
	Currency         string    `db:"currency" json:"currency"`
	Status           string    `db:"status" json:"status"`
	Reason           string    `db:"reason" json:"reason"`
	ProviderRefundID string    `db:"provider_refund_id" json:"-"`
	IdempotencyKey   string    `db:"idempotency_key" json:"-"`
	Actor            string    `db:"actor" json:"-"`
	CreatedAt        time.Time `db:"created_at" json:"created_at"`
	UpdatedAt        time.Time `db:"updated_at" json:"updated_at"`
}

// PaymentDispute records a dispute or chargeback and its reversal lifecycle.
type PaymentDispute struct {
	ID                string     `db:"id" json:"id"`
	PaymentID         string     `db:"payment_id" json:"payment_id"`
	Kind              string     `db:"kind" json:"kind"`
	ProviderDisputeID string     `db:"provider_dispute_id" json:"-"`
	ProviderEventID   string     `db:"provider_event_id" json:"-"`
	AmountCents       int64      `db:"amount_cents" json:"amount_cents"`
	Currency          string     `db:"currency" json:"currency"`
	Status            string     `db:"status" json:"status"`
	Reason            string     `db:"reason" json:"reason"`
	IdempotencyKey    string     `db:"idempotency_key" json:"-"`
	CreatedAt         time.Time  `db:"created_at" json:"created_at"`
	UpdatedAt         time.Time  `db:"updated_at" json:"updated_at"`
	ResolvedAt        *time.Time `db:"resolved_at" json:"resolved_at"`
}

// PaymentWebhookEvent is the verified provider callback log. Provider event id
// is unique per provider so replaying a webhook never double-applies ledger
// entries. Raw payload/signature are server-side evidence only.
type PaymentWebhookEvent struct {
	ID                 string     `db:"id" json:"id"`
	Provider           string     `db:"provider" json:"provider"`
	ProviderEventID    string     `db:"provider_event_id" json:"provider_event_id"`
	EventType          string     `db:"event_type" json:"event_type"`
	PayloadHash        string     `db:"payload_hash" json:"payload_hash"`
	Signature          string     `db:"signature" json:"-"`
	SignatureTimestamp int64      `db:"signature_timestamp" json:"-"`
	Payload            []byte     `db:"payload" json:"-"`
	Status             string     `db:"status" json:"status"`
	Error              string     `db:"error" json:"error"`
	Attempts           int        `db:"attempts" json:"attempts"`
	ReceivedAt         time.Time  `db:"received_at" json:"received_at"`
	ProcessedAt        *time.Time `db:"processed_at" json:"processed_at"`
}

// PaymentReconciliationRecord is one provider settlement/batch line matched to
// attempts/ledger entries. Unmatched/mismatched outcomes stay actionable.
type PaymentReconciliationRecord struct {
	ID                  string    `db:"id" json:"id"`
	Provider            string    `db:"provider" json:"provider"`
	BatchID             string    `db:"batch_id" json:"batch_id"`
	LineID              string    `db:"line_id" json:"line_id"`
	ProviderChargeID    string    `db:"provider_charge_id" json:"provider_charge_id"`
	PaymentID           *string   `db:"payment_id" json:"payment_id"`
	AttemptID           *string   `db:"attempt_id" json:"attempt_id"`
	AmountCents         int64     `db:"amount_cents" json:"amount_cents"`
	Currency            string    `db:"currency" json:"currency"`
	ExpectedAmountCents int64     `db:"expected_amount_cents" json:"expected_amount_cents"`
	Outcome             string    `db:"outcome" json:"outcome"`
	Detail              string    `db:"detail" json:"detail"`
	CreatedAt           time.Time `db:"created_at" json:"created_at"`
}

// PaymentTotals is a ledger-derived accounting summary. All values are integer
// cents; none are computed from floats.
type PaymentTotals struct {
	PaymentID       string `db:"payment_id" json:"payment_id"`
	Currency        string `db:"currency" json:"currency"`
	AmountCents     int64  `db:"amount_cents" json:"amount_cents"`
	CapturedCents   int64  `db:"captured_cents" json:"captured_cents"`
	RefundedCents   int64  `db:"refunded_cents" json:"refunded_cents"`
	ChargebackCents int64  `db:"chargeback_cents" json:"chargeback_cents"`
	AdjustmentCents int64  `db:"adjustment_cents" json:"adjustment_cents"`
	NetCents        int64  `db:"net_cents" json:"net_cents"`
	TipCents        int64  `db:"tip_cents" json:"tip_cents"`
	FeeCents        int64  `db:"fee_cents" json:"fee_cents"`
}

// PaymentOpsReport aggregates the actionable payment operational signals.
type PaymentOpsReport struct {
	FailedWebhooks               int64 `db:"failed_webhooks" json:"failed_webhooks"`
	ReceivedWebhooks             int64 `db:"received_webhooks" json:"received_webhooks"`
	UnmatchedSettlements         int64 `db:"unmatched_settlements" json:"unmatched_settlements"`
	MismatchedSettlements        int64 `db:"mismatched_settlements" json:"mismatched_settlements"`
	UnresolvedProcessingAttempts int64 `db:"unresolved_processing_attempts" json:"unresolved_processing_attempts"`
	FailedPayments               int64 `db:"failed_payments" json:"failed_payments"`
	OpenDisputes                 int64 `db:"open_disputes" json:"open_disputes"`
	PendingPayments              int64 `db:"pending_payments" json:"pending_payments"`
}

// IsValidPaymentKind reports whether kind is one of the supported obligation
// kinds.
func IsValidPaymentKind(kind string) bool {
	switch kind {
	case PaymentKindRideFare, PaymentKindCancellationFee, PaymentKindTip:
		return true
	}
	return false
}

// IsValidLedgerEntryType reports whether entryType is a supported ledger entry
// type.
func IsValidLedgerEntryType(entryType string) bool {
	switch entryType {
	case LedgerEntryAuthorization, LedgerEntryCapture, LedgerEntryRefund,
		LedgerEntryChargeback, LedgerEntryFee, LedgerEntryTip, LedgerEntryAdjustment:
		return true
	}
	return false
}

// IsValidPaymentDisputeKind reports whether kind is a dispute or chargeback.
func IsValidPaymentDisputeKind(kind string) bool {
	return kind == PaymentDisputeKindDispute || kind == PaymentDisputeKindChargeback
}

// IsValidPaymentDisputeStatus reports whether status is a valid dispute state.
func IsValidPaymentDisputeStatus(status string) bool {
	switch status {
	case PaymentDisputeStatusOpen, PaymentDisputeStatusWon, PaymentDisputeStatusLost,
		PaymentDisputeStatusAccepted, PaymentDisputeStatusClosed:
		return true
	}
	return false
}

// ErrInvalidMoneyAmount marks a non-finite or unsupported money conversion.
var ErrInvalidMoneyAmount = errors.New("invalid money amount")

// MajorToCents converts a major-unit float amount to integer cents ONCE at the
// domain boundary using decimal half-up (away from zero) rounding. It parses
// the shortest decimal representation of amount with math/big so classic float
// artifacts such as 1.005*100 = 100.49999999999999 still round to 101 cents.
// Persistence and domain code must only ever carry the resulting integer cents.
func MajorToCents(amount float64) (int64, error) {
	if math.IsNaN(amount) || math.IsInf(amount, 0) {
		return 0, ErrInvalidMoneyAmount
	}
	raw := strconv.FormatFloat(amount, 'f', -1, 64)
	r, ok := new(big.Rat).SetString(raw)
	if !ok {
		return 0, ErrInvalidMoneyAmount
	}
	r.Mul(r, big.NewRat(100, 1))
	num := r.Num()
	den := r.Denom()
	neg := num.Sign() < 0
	if neg {
		num = new(big.Int).Neg(num)
	}
	q, rem := new(big.Int).QuoRem(num, den, new(big.Int))
	// Half away from zero: round up when 2*remainder >= denominator.
	twiceRem := new(big.Int).Lsh(rem, 1)
	if twiceRem.Cmp(den) >= 0 {
		q.Add(q, big.NewInt(1))
	}
	if neg {
		q.Neg(q)
	}
	if !q.IsInt64() {
		return 0, ErrInvalidMoneyAmount
	}
	return q.Int64(), nil
}

// NormalizeCurrency trims and upper-cases an ISO-4217 currency code, defaulting
// blank to USD at the domain edge (matching FARE_CURRENCY's documented default).
func NormalizeCurrency(currency string) string {
	trimmed := strings.ToUpper(strings.TrimSpace(currency))
	if trimmed == "" {
		return "USD"
	}
	return trimmed
}
