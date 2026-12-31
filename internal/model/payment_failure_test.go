package model

import "testing"

func TestNormalizePaymentFailureCode(t *testing.T) {
	tests := []struct {
		in   string
		want string
	}{
		{"card_declined", PaymentFailureCardDeclined},
		{"expired_card", PaymentFailureExpiredCard},
		{"insufficient_funds", PaymentFailureInsufficientFunds},
		{"processing_error", PaymentFailureProcessingError},
		{"payment_failed", PaymentFailureFailed},
		{"  CARD_DECLINED  ", PaymentFailureCardDeclined},
		{"", PaymentFailureFailed},
		{"stripe: card was declined by issuer", PaymentFailureFailed},
		{"issuer_declined_do_not_honor", PaymentFailureFailed},
		{"card_declined_extra", PaymentFailureFailed},
	}
	for _, tc := range tests {
		if got := NormalizePaymentFailureCode(tc.in); got != tc.want {
			t.Errorf("NormalizePaymentFailureCode(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
	if !IsPublicPaymentFailureCode(PaymentFailureFailed) {
		t.Fatal("payment_failed must be public")
	}
	if IsPublicPaymentFailureCode("stripe: card was declined by issuer") {
		t.Fatal("arbitrary provider text must not be a public code")
	}
}

func TestRidePaymentMethodChangeAllowed(t *testing.T) {
	// No payment-method switch after completion (resolved 2026-12-30): only
	// still-open rides can change method; every non-open status is locked
	// regardless of payment status.
	tests := []struct {
		status string
		want   bool
	}{
		{"pending", true},
		{"accepted", true},
		{"driver_arrived", true},
		{"in_progress", true},
		{"completed", false},
		{"cancelled", false},
		{"no_driver_available", false},
		{"", false},
	}
	for _, tc := range tests {
		if got := RidePaymentMethodChangeAllowed(tc.status); got != tc.want {
			t.Errorf("RidePaymentMethodChangeAllowed(%q) = %v, want %v", tc.status, got, tc.want)
		}
	}
	for _, open := range []string{"pending", "accepted", "driver_arrived", "in_progress"} {
		if !IsOpenRideStatus(open) {
			t.Errorf("IsOpenRideStatus(%q) = false, want true", open)
		}
	}
	for _, closed := range []string{"completed", "cancelled", "no_driver_available", ""} {
		if IsOpenRideStatus(closed) {
			t.Errorf("IsOpenRideStatus(%q) = true, want false", closed)
		}
	}
}
