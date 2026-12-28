package model

import "strings"

// Public payment failure codes are the ONLY values allowed to cross the public
// API boundary in ride.payment_failure_reason (and the attempt's failure_code).
// Provider-specific messages/codes stay server-side in failure_detail/logs.
// The set is mirrored by the CHECK constraints in migration 031.
const (
	PaymentFailureCardDeclined      = "card_declined"
	PaymentFailureExpiredCard       = "expired_card"
	PaymentFailureInsufficientFunds = "insufficient_funds"
	PaymentFailureProcessingError   = "processing_error"
	PaymentFailureFailed            = "payment_failed"
)

var publicPaymentFailureCodes = map[string]struct{}{
	PaymentFailureCardDeclined:      {},
	PaymentFailureExpiredCard:       {},
	PaymentFailureInsufficientFunds: {},
	PaymentFailureProcessingError:   {},
	PaymentFailureFailed:            {},
}

// IsPublicPaymentFailureCode reports whether code is one of the fixed public
// failure codes. The match is exact: callers normalize with
// NormalizePaymentFailureCode (case/whitespace tolerant) before comparing.
func IsPublicPaymentFailureCode(code string) bool {
	_, ok := publicPaymentFailureCodes[code]
	return ok
}

// NormalizePaymentFailureCode maps any provider-supplied code/reason to the
// fixed public set. Empty, arbitrary, overlong or unknown text becomes the
// generic payment_failed code so raw provider strings can never be stored in
// payment_failure_reason or an attempt's public failure_code field.
func NormalizePaymentFailureCode(code string) string {
	normalized := strings.ToLower(strings.TrimSpace(code))
	if _, ok := publicPaymentFailureCodes[normalized]; ok {
		return normalized
	}
	return PaymentFailureFailed
}
