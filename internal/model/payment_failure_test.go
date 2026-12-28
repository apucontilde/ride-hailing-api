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
	tests := []struct {
		status, payStatus string
		want              bool
	}{
		{"pending", PaymentStatusPending, true},
		{"accepted", PaymentStatusPaid, true},
		{"driver_arrived", PaymentStatusFailed, true},
		{"in_progress", "", true},
		{"completed", PaymentStatusPending, true},
		{"completed", PaymentStatusFailed, true},
		{"completed", "", true},
		{"completed", PaymentStatusPaid, false},
		{"cancelled", PaymentStatusPending, false},
		{"cancelled", PaymentStatusFailed, false},
		{"no_driver_available", PaymentStatusPending, false},
		{"no_driver_available", PaymentStatusFailed, false},
	}
	for _, tc := range tests {
		if got := RidePaymentMethodChangeAllowed(tc.status, tc.payStatus); got != tc.want {
			t.Errorf("RidePaymentMethodChangeAllowed(%q, %q) = %v, want %v",
				tc.status, tc.payStatus, got, tc.want)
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
