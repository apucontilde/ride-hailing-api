package repository

import (
	"errors"
	"math"
	"testing"

	"ride-hailing-api/internal/model"
)

func TestCashNetEarningCentsMinorUnitsAndHalfUp(t *testing.T) {
	cases := []struct {
		name       string
		amount     int64
		commission float64
		want       int64
	}{
		{"USD exact", 1250, 0, 1250},
		{"USD fifteen percent", 1234, 0.15, 1049},
		{"USD half-cent rounds up", 101, 0.5, 51},
		{"USD single minor half rounds up", 1, 0.5, 1},
		{"USD rounds to zero", 1, 0.6, 0},
		{"JPY zero exponent", 1000, 0.15, 850},
		{"JPY single yen half rounds up", 1, 0.5, 1},
		{"KWD three exponent", 12345, 0.15, 10493},
		{"KWD half rounds up", 1001, 0.5, 501},
		{"full commission zero", 1250, 1, 0},
		{"zero amount zero", 0, 0.5, 0},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, err := CashNetEarningCents(tc.amount, tc.commission)
			if err != nil {
				t.Fatalf("CashNetEarningCents(%d, %v): %v", tc.amount, tc.commission, err)
			}
			if got != tc.want {
				t.Errorf("CashNetEarningCents(%d, %v) = %d, want %d", tc.amount, tc.commission, got, tc.want)
			}
		})
	}

	for _, rate := range []float64{-0.01, 1.01, math.NaN(), math.Inf(1), math.Inf(-1)} {
		if _, err := CashNetEarningCents(1000, rate); err == nil {
			t.Errorf("CashNetEarningCents(1000, %v) error = nil, want invalid commission error", rate)
		}
	}
	if _, err := CashNetEarningCents(-1, 0); !errors.Is(err, model.ErrInvalidMoneyAmount) {
		t.Errorf("CashNetEarningCents(-1, 0) error = %v, want ErrInvalidMoneyAmount", err)
	}
}

func TestCashRideAmountMinorAuthoritativeAndCurrencyExponent(t *testing.T) {
	currency := func(s string) *string { return &s }
	minor := func(v int64) *int64 { return &v }

	cases := []struct {
		name       string
		ride       *model.Ride
		wantAmount int64
		wantCur    string
	}{
		{
			name:       "USD half-cent float drift uses currency exponent",
			ride:       &model.Ride{ID: "r1", TotalFare: 1.005, FareCurrency: currency("USD")},
			wantAmount: 101,
			wantCur:    "USD",
		},
		{
			name:       "authoritative FareTotalMinor overrides float total",
			ride:       &model.Ride{ID: "r2", TotalFare: 999, FareTotalMinor: minor(1250), FareCurrency: currency("USD")},
			wantAmount: 1250,
			wantCur:    "USD",
		},
		{
			name:       "JPY zero exponent",
			ride:       &model.Ride{ID: "r3", TotalFare: 1000, FareCurrency: currency("JPY")},
			wantAmount: 1000,
			wantCur:    "JPY",
		},
		{
			name:       "KWD three exponent",
			ride:       &model.Ride{ID: "r4", TotalFare: 12.345, FareCurrency: currency("KWD")},
			wantAmount: 12345,
			wantCur:    "KWD",
		},
		{
			name:       "lowercase currency canonicalized",
			ride:       &model.Ride{ID: "r5", TotalFare: 12.5, FareCurrency: currency(" usd ")},
			wantAmount: 1250,
			wantCur:    "USD",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			gotAmount, gotCur, err := CashRideAmountMinor(tc.ride)
			if err != nil {
				t.Fatalf("CashRideAmountMinor: %v", err)
			}
			if gotAmount != tc.wantAmount || gotCur != tc.wantCur {
				t.Errorf("CashRideAmountMinor = %d %s, want %d %s", gotAmount, gotCur, tc.wantAmount, tc.wantCur)
			}
		})
	}

	errorCases := []struct {
		name string
		ride *model.Ride
		want error
	}{
		{"nil ride", nil, nil},
		{"missing currency", &model.Ride{ID: "e1", TotalFare: 12.5}, model.ErrUnsupportedCurrency},
		{"blank currency", &model.Ride{ID: "e2", TotalFare: 12.5, FareCurrency: currency("   ")}, model.ErrUnsupportedCurrency},
		{"unsupported currency", &model.Ride{ID: "e3", TotalFare: 12.5, FareCurrency: currency("XYZ")}, model.ErrUnsupportedCurrency},
		{"negative authoritative minor", &model.Ride{ID: "e4", FareTotalMinor: minor(-1), FareCurrency: currency("USD")}, model.ErrInvalidMoneyAmount},
		{"negative float total", &model.Ride{ID: "e5", TotalFare: -1, FareCurrency: currency("USD")}, model.ErrInvalidMoneyAmount},
		{"NaN float total", &model.Ride{ID: "e6", TotalFare: math.NaN(), FareCurrency: currency("USD")}, model.ErrInvalidMoneyAmount},
	}
	for _, tc := range errorCases {
		t.Run(tc.name, func(t *testing.T) {
			_, _, err := CashRideAmountMinor(tc.ride)
			if err == nil {
				t.Fatal("CashRideAmountMinor error = nil, want error")
			}
			if tc.want != nil && !errors.Is(err, tc.want) {
				t.Errorf("CashRideAmountMinor error = %v, want %v", err, tc.want)
			}
		})
	}
}
