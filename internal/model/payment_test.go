package model

import (
	"errors"
	"math"
	"testing"
)

func TestMajorToCentsRoundingBoundaries(t *testing.T) {
	tests := []struct {
		in   float64
		want int64
	}{
		{0, 0},
		{0.004, 0},
		{0.005, 1},
		{0.015, 2},
		{1.005, 101},
		{12.5, 1250},
		{12.345, 1235},
		{10.235, 1024},
		{0.1 + 0.2, 30},
	}
	for _, tc := range tests {
		got, err := MajorToCents(tc.in)
		if err != nil {
			t.Fatalf("MajorToCents(%v) error: %v", tc.in, err)
		}
		if got != tc.want {
			t.Fatalf("MajorToCents(%v) = %d, want %d", tc.in, got, tc.want)
		}
	}
}

func TestMajorToCentsRejectsNonFinite(t *testing.T) {
	for _, in := range []float64{math.Inf(1), math.Inf(-1), math.NaN()} {
		if _, err := MajorToCents(in); !errors.Is(err, ErrInvalidMoneyAmount) {
			t.Fatalf("MajorToCents(%v) error = %v, want ErrInvalidMoneyAmount", in, err)
		}
	}
}

func TestPaymentDomainValidatorsAndCurrency(t *testing.T) {
	for _, kind := range []string{PaymentKindRideFare, PaymentKindCancellationFee, PaymentKindTip} {
		if !IsValidPaymentKind(kind) {
			t.Fatalf("kind %q should be valid", kind)
		}
	}
	if IsValidPaymentKind("bogus") {
		t.Fatal("bogus kind must be invalid")
	}
	for _, entry := range []string{LedgerEntryAuthorization, LedgerEntryCapture, LedgerEntryRefund,
		LedgerEntryChargeback, LedgerEntryFee, LedgerEntryTip, LedgerEntryAdjustment} {
		if !IsValidLedgerEntryType(entry) {
			t.Fatalf("entry %q should be valid", entry)
		}
	}
	if IsValidLedgerEntryType("mutation") {
		t.Fatal("mutation entry must be invalid")
	}
	if NormalizeCurrency(" usd ") != "USD" || NormalizeCurrency("") != "USD" {
		t.Fatalf("NormalizeCurrency unexpected")
	}
}
