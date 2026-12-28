package model

import (
	"errors"
	"math"
	"testing"
)

func TestCurrencyMinorUnitPrecision(t *testing.T) {
	cases := []struct {
		code string
		want int
	}{
		{"USD", 2},
		{"usd", 2},
		{"EUR", 2},
		{"JPY", 0},
		{"KRW", 0},
		{"KWD", 3},
		{"BHD", 3},
		{"OMR", 3},
		{"CLF", 4},
	}
	for _, tc := range cases {
		got, err := CurrencyMinorUnitExponent(tc.code)
		if err != nil {
			t.Fatalf("CurrencyMinorUnitExponent(%q): %v", tc.code, err)
		}
		if got != tc.want {
			t.Errorf("CurrencyMinorUnitExponent(%q) = %d, want %d", tc.code, got, tc.want)
		}
	}

	for _, bad := range []string{"", "   ", "XYZ", "US", "USDT", "KWDX"} {
		if _, err := CurrencyMinorUnitExponent(bad); !errors.Is(err, ErrUnsupportedCurrency) {
			t.Errorf("CurrencyMinorUnitExponent(%q) error = %v, want ErrUnsupportedCurrency", bad, err)
		}
	}
	// The shipped table is non-trivial and sorted.
	supported := SupportedCurrencies()
	if len(supported) < 20 {
		t.Fatalf("supported currencies = %d, want the broad explicit table", len(supported))
	}
	for i := 1; i < len(supported); i++ {
		if supported[i-1].Code >= supported[i].Code {
			t.Fatalf("SupportedCurrencies not strictly sorted at %d: %q >= %q",
				i, supported[i-1].Code, supported[i].Code)
		}
	}
}

func TestMinorMajorPrecisionConversion(t *testing.T) {
	cases := []struct {
		minor    int64
		currency string
		want     float64
	}{
		{12345, "USD", 123.45},
		{12345, "JPY", 12345},
		{12345, "KWD", 12.345},
		{12345, "CLF", 1.2345},
		{0, "USD", 0},
	}
	for _, tc := range cases {
		got, err := MinorToMajor(tc.minor, tc.currency)
		if err != nil {
			t.Fatalf("MinorToMajor(%d,%s): %v", tc.minor, tc.currency, err)
		}
		if math.Abs(got-tc.want) > 1e-12 {
			t.Errorf("MinorToMajor(%d,%s) = %v, want %v", tc.minor, tc.currency, got, tc.want)
		}
	}
	if _, err := MinorToMajor(1, "XYZ"); !errors.Is(err, ErrUnsupportedCurrency) {
		t.Errorf("MinorToMajor unsupported currency error = %v", err)
	}
}

func TestMajorToMinorDecimalHalfUp(t *testing.T) {
	cases := []struct {
		amount   float64
		currency string
		want     int64
	}{
		{1.005, "USD", 101}, // float artifact must still round half-up
		{1.004, "USD", 100},
		{12.345, "KWD", 12345},
		{12.3455, "KWD", 12346},
		{123.5, "JPY", 124},
		{123.4, "JPY", 123},
		{-1.005, "USD", -101},
	}
	for _, tc := range cases {
		got, err := MajorToMinor(tc.amount, tc.currency)
		if err != nil {
			t.Fatalf("MajorToMinor(%v,%s): %v", tc.amount, tc.currency, err)
		}
		if got != tc.want {
			t.Errorf("MajorToMinor(%v,%s) = %d, want %d", tc.amount, tc.currency, got, tc.want)
		}
	}
	for _, bad := range []float64{math.NaN(), math.Inf(1), math.Inf(-1)} {
		if _, err := MajorToMinor(bad, "USD"); !errors.Is(err, ErrInvalidMoneyAmount) {
			t.Errorf("MajorToMinor(%v) error = %v, want ErrInvalidMoneyAmount", bad, err)
		}
	}
	if _, err := MajorToMinor(1, "XYZ"); !errors.Is(err, ErrUnsupportedCurrency) {
		t.Errorf("MajorToMinor unsupported currency error = %v", err)
	}
}

func TestApplyBpsHalfUpBoundaries(t *testing.T) {
	cases := []struct {
		amount int64
		bps    int
		want   int64
	}{
		{100, 10000, 100},
		{1, 5000, 1},    // exact .5 rounds up
		{1, 4999, 0},    // just below .5 rounds down
		{5, 1000, 1},    // 0.5 -> 1
		{4, 1000, 0},    // 0.4 -> 0
		{101, 5000, 51}, // 50.5 -> 51
		{100, 0, 0},
		{0, 2500, 0},
		{10000, 1250, 1250},
	}
	for _, tc := range cases {
		got, err := ApplyBpsHalfUp(tc.amount, tc.bps)
		if err != nil {
			t.Fatalf("ApplyBpsHalfUp(%d,%d): %v", tc.amount, tc.bps, err)
		}
		if got != tc.want {
			t.Errorf("ApplyBpsHalfUp(%d,%d) = %d, want %d", tc.amount, tc.bps, got, tc.want)
		}
	}
	if _, err := ApplyBpsHalfUp(100, 10001); !errors.Is(err, ErrInvalidMoneyAmount) {
		t.Errorf("bps > 10000 error = %v", err)
	}
	if _, err := ApplyBpsHalfUp(-1, 100); !errors.Is(err, ErrInvalidMoneyAmount) {
		t.Errorf("negative amount error = %v", err)
	}
	if _, err := ApplyBpsHalfUp(math.MaxInt64, 10000); !errors.Is(err, ErrInvalidMoneyAmount) {
		t.Errorf("overflow amount error = %v", err)
	}
}

func TestExtractInclusiveBpsHalfUp(t *testing.T) {
	cases := []struct {
		amount int64
		bps    int
		want   int64
	}{
		{110, 1000, 10}, // 10% inclusive: tax = 110*1000/11000 = 10
		{100, 1000, 9},  // 9.09 -> 9
		{105, 500, 5},   // 5% inclusive: 5.0
		{100, 0, 0},
		{0, 1000, 0},
	}
	for _, tc := range cases {
		got, err := ExtractInclusiveBpsHalfUp(tc.amount, tc.bps)
		if err != nil {
			t.Fatalf("ExtractInclusiveBpsHalfUp(%d,%d): %v", tc.amount, tc.bps, err)
		}
		if got != tc.want {
			t.Errorf("ExtractInclusiveBpsHalfUp(%d,%d) = %d, want %d", tc.amount, tc.bps, got, tc.want)
		}
	}
}

func TestAllocateMinorComponentsExactAndNonNegative(t *testing.T) {
	cases := []struct {
		total int64
		raw   []float64
		want  []int64
	}{
		{1628, []float64{500, 750, 454.0 / 60.0 * 50.0}, []int64{500, 750, 378}},
		{100, []float64{33.6, 33.6, 33.6}, []int64{34, 33, 33}},
		{1, []float64{0.4, 0.4, 0.4}, []int64{1, 0, 0}},
		{0, []float64{0, 0, 0}, []int64{0, 0, 0}},
	}
	for _, tc := range cases {
		got, err := AllocateMinorComponents(tc.total, tc.raw...)
		if err != nil {
			t.Fatalf("AllocateMinorComponents(%d,%v): %v", tc.total, tc.raw, err)
		}
		var sum int64
		for i := range got {
			if got[i] < 0 {
				t.Errorf("negative component %d in %v", i, got)
			}
			if got[i] != tc.want[i] {
				t.Errorf("AllocateMinorComponents(%d,%v)[%d] = %d, want %d", tc.total, tc.raw, i, got[i], tc.want[i])
			}
			sum += got[i]
		}
		if sum != tc.total {
			t.Errorf("component sum = %d, want %d", sum, tc.total)
		}
	}
	if _, err := AllocateMinorComponents(-1, 1, 1); !errors.Is(err, ErrInvalidMoneyAmount) {
		t.Errorf("negative total error = %v", err)
	}
	if _, err := AllocateMinorComponents(1, math.NaN()); !errors.Is(err, ErrInvalidMoneyAmount) {
		t.Errorf("NaN share error = %v", err)
	}
}

func TestRoundHalfUpFloatMinor(t *testing.T) {
	cases := []struct {
		v    float64
		want int64
	}{
		{2.5, 3},
		{2.4999, 2},
		{0, 0},
		{1628.333, 1628},
	}
	for _, tc := range cases {
		got, err := RoundHalfUpFloatMinor(tc.v)
		if err != nil {
			t.Fatalf("RoundHalfUpFloatMinor(%v): %v", tc.v, err)
		}
		if got != tc.want {
			t.Errorf("RoundHalfUpFloatMinor(%v) = %d, want %d", tc.v, got, tc.want)
		}
	}
	for _, bad := range []float64{-0.1, math.NaN(), math.Inf(1)} {
		if _, err := RoundHalfUpFloatMinor(bad); !errors.Is(err, ErrInvalidMoneyAmount) {
			t.Errorf("RoundHalfUpFloatMinor(%v) error = %v, want ErrInvalidMoneyAmount", bad, err)
		}
	}
}
