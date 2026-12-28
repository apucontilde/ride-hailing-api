package model

import (
	"errors"
	"fmt"
	"math"
	"math/big"
	"sort"
	"strconv"
	"strings"
)

// Money policy (api_plans/[fare]_tax_fees_currency.md).
//
// Every persisted/accounted fare, tax, fee, discount, tip and ledger amount is
// an INTEGER number of currency minor units (USD cents, JPY yen, KWD fils)
// with an explicit ISO-4217 currency. No float money is persisted by this
// domain. Major-unit floats exist ONLY at the API wire boundary and are derived
// from the integer minor amount once, using the currency's declared exponent.
//
// Rounding policy:
//   - tariff components are computed in minor units from the authored integer
//     card and rounded half-up (away from zero) ONCE into integer components;
//   - each tax/fee rule is rounded half-up per component ONCE from its integer
//     taxable base; the rule's max_amount_minor cap is applied after rounding;
//   - the total is exact integer addition/subtraction of the already-rounded
//     integer components (no second rounding);
//   - conversions never chain (major -> minor is once at the boundary, minor ->
//     major is once at display); there is no double rounding.
//
// Unsupported currencies fail closed: only currencies in the explicit table
// below have a declared minor-unit exponent. A blank or unknown code is an
// ErrUnsupportedCurrency configuration error, never an assumed 2 decimals.

// ErrUnsupportedCurrency is returned for a blank, malformed or unknown
// ISO-4217 currency code (fail-closed: no implicit 2-decimal assumption).
var ErrUnsupportedCurrency = errors.New("unsupported currency")

// ErrFareCurrencyMismatch marks a cross-currency mismatch between a fare
// component (rate card, tax/fee rule, breakdown, ledger/payment attempt) and
// the pricing region/card currency. It is never resolved with an FX guess.
var ErrFareCurrencyMismatch = errors.New("cross-currency fare mismatch")

// ErrInvalidMoneyAmount (defined in payment.go) marks a non-finite,
// negative-where-forbidden, or overflowed money amount/rounding operation; the
// fare money helpers reuse it so all integer-cent paths share one sentinel.

// CurrencyInfo describes one supported ISO-4217 currency's minor-unit
// precision (the number of decimal digits after the major-unit point).
type CurrencyInfo struct {
	Code              string
	MinorUnitExponent int
}

// supportedCurrencies is the explicit, closed currency table. It intentionally
// covers the common 2-decimal currencies plus the non-2-decimal cases the plan
// calls out (JPY/KRW/... exponent 0, KWD/BHD/OMR/... exponent 3, CLF/UYW 4).
// Anything not listed is rejected fail-closed by CanonicalCurrency.
var supportedCurrencies = map[string]int{
	// 0-decimal currencies.
	"BIF": 0, "CLP": 0, "DJF": 0, "GNF": 0, "ISK": 0, "JPY": 0,
	"KMF": 0, "KRW": 0, "PYG": 0, "RWF": 0, "UGX": 0, "UYI": 0,
	"VND": 0, "VUV": 0, "XAF": 0, "XOF": 0, "XPF": 0,
	// 2-decimal currencies.
	"AED": 2, "ARS": 2, "AUD": 2, "BBD": 2, "BDT": 2, "BGN": 2,
	"BMD": 2, "BND": 2, "BOB": 2, "BRL": 2, "BSD": 2, "BWP": 2,
	"BZD": 2, "CAD": 2, "CHF": 2, "CNY": 2, "COP": 2, "CRC": 2,
	"CUP": 2, "CZK": 2, "DKK": 2, "DOP": 2, "DZD": 2, "EGP": 2,
	"EUR": 2, "FJD": 2, "GBP": 2, "GEL": 2, "GHS": 2, "GTQ": 2,
	"HKD": 2, "HNL": 2, "HRK": 2, "HUF": 2, "IDR": 2, "ILS": 2,
	"INR": 2, "JMD": 2, "KES": 2, "KZT": 2, "LKR": 2, "MAD": 2,
	"MUR": 2, "MXN": 2, "MYR": 2, "NAD": 2, "NGN": 2, "NIO": 2,
	"NOK": 2, "NPR": 2, "NZD": 2, "PAB": 2, "PEN": 2, "PHP": 2,
	"PKR": 2, "PLN": 2, "QAR": 2, "RON": 2, "RSD": 2, "RUB": 2,
	"SAR": 2, "SEK": 2, "SGD": 2, "THB": 2, "TTD": 2, "TRY": 2,
	"TWD": 2, "TZS": 2, "UAH": 2, "USD": 2, "UYU": 2, "ZAR": 2,
	"ZMW": 2,
	// 3-decimal currencies.
	"BHD": 3, "IQD": 3, "JOD": 3, "KWD": 3, "LYD": 3, "OMR": 3, "TND": 3,
	// 4-decimal currencies.
	"CLF": 4, "UYW": 4,
}

// SupportedCurrencies returns the sorted closed currency table. It is a copy;
// callers cannot mutate the policy.
func SupportedCurrencies() []CurrencyInfo {
	codes := make([]string, 0, len(supportedCurrencies))
	for code := range supportedCurrencies {
		codes = append(codes, code)
	}
	sort.Strings(codes)
	out := make([]CurrencyInfo, 0, len(codes))
	for _, code := range codes {
		out = append(out, CurrencyInfo{Code: code, MinorUnitExponent: supportedCurrencies[code]})
	}
	return out
}

// CanonicalCurrency trims and upper-cases an ISO-4217 code and validates it
// against the explicit supported table. It fails closed with
// ErrUnsupportedCurrency for blank, malformed or unknown codes.
func CanonicalCurrency(currency string) (string, error) {
	code := strings.ToUpper(strings.TrimSpace(currency))
	if code == "" {
		return "", fmt.Errorf("%w: currency is required", ErrUnsupportedCurrency)
	}
	if _, ok := supportedCurrencies[code]; !ok {
		return "", fmt.Errorf("%w: %q has no declared minor-unit exponent", ErrUnsupportedCurrency, currency)
	}
	return code, nil
}

// CurrencyMinorUnitExponent returns the declared number of minor-unit decimal
// digits for a supported currency (e.g. USD 2, JPY 0, KWD 3).
func CurrencyMinorUnitExponent(currency string) (int, error) {
	code, err := CanonicalCurrency(currency)
	if err != nil {
		return 0, err
	}
	return supportedCurrencies[code], nil
}

// CurrencyMinorUnitScale returns 10^exponent as an int64 (1, 10, 100, 1000,
// 10000) for a supported currency.
func CurrencyMinorUnitScale(currency string) (int64, error) {
	exp, err := CurrencyMinorUnitExponent(currency)
	if err != nil {
		return 0, err
	}
	return pow10Int64(exp)
}

func pow10Int64(exp int) (int64, error) {
	if exp < 0 || exp > 9 {
		return 0, fmt.Errorf("%w: unsupported minor-unit exponent %d", ErrInvalidMoneyAmount, exp)
	}
	v := int64(1)
	for i := 0; i < exp; i++ {
		v *= 10
	}
	return v, nil
}

// MinorToMajor derives the API display major-unit value from integer minor
// units ONCE at the boundary using the currency's exponent. It is the only
// minor -> major conversion and must never be fed back into arithmetic.
func MinorToMajor(minor int64, currency string) (float64, error) {
	scale, err := CurrencyMinorUnitScale(currency)
	if err != nil {
		return 0, err
	}
	major := float64(minor) / float64(scale)
	if math.IsNaN(major) || math.IsInf(major, 0) {
		return 0, ErrInvalidMoneyAmount
	}
	return major, nil
}

// MajorToMinor converts a major-unit float boundary value to integer minor
// units ONCE using decimal half-up (away from zero) rounding. It parses the
// shortest decimal representation with math/big so float artifacts like
// 1.005 cannot round down, and derives the scale from the currency exponent
// instead of assuming 100. Unsupported currencies fail closed.
func MajorToMinor(amount float64, currency string) (int64, error) {
	if math.IsNaN(amount) || math.IsInf(amount, 0) {
		return 0, ErrInvalidMoneyAmount
	}
	scale, err := CurrencyMinorUnitScale(currency)
	if err != nil {
		return 0, err
	}
	raw := strconv.FormatFloat(amount, 'f', -1, 64)
	r, ok := new(big.Rat).SetString(raw)
	if !ok {
		return 0, ErrInvalidMoneyAmount
	}
	r.Mul(r, big.NewRat(scale, 1))
	num := r.Num()
	den := r.Denom()
	neg := num.Sign() < 0
	if neg {
		num = new(big.Int).Neg(num)
	}
	q, rem := new(big.Int).QuoRem(num, den, new(big.Int))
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

// roundDivHalfUp returns round-half-up (away from zero) of num/den for
// non-negative integer numerator and positive denominator. Using 2*num+den over
// 2*den handles even and odd denominators exactly (no float in the path).
func roundDivHalfUp(num, den int64) (int64, error) {
	if num < 0 || den <= 0 {
		return 0, fmt.Errorf("%w: invalid half-up rounding operands %d/%d", ErrInvalidMoneyAmount, num, den)
	}
	if den > math.MaxInt64-num || num > (math.MaxInt64-den)/2 {
		return 0, fmt.Errorf("%w: overflow rounding %d/%d", ErrInvalidMoneyAmount, num, den)
	}
	return (2*num + den) / (2 * den), nil
}

// RoundHalfUpFloatMinor rounds a non-negative fractional minor-unit amount
// (for example the tariff distance/time leg before the one final rounding)
// half-up to integer minor units. Non-finite or negative inputs fail closed.
func RoundHalfUpFloatMinor(value float64) (int64, error) {
	if math.IsNaN(value) || math.IsInf(value, 0) || value < 0 {
		return 0, fmt.Errorf("%w: invalid minor value %v", ErrInvalidMoneyAmount, value)
	}
	if value > float64(math.MaxInt64) {
		return 0, fmt.Errorf("%w: minor value %v overflows int64", ErrInvalidMoneyAmount, value)
	}
	// math.Round is half away from zero; value is non-negative here so it is
	// exactly half-up. Keeping this single primitive matches the landed
	// pre-tax tariff formula's one final round.
	return int64(math.Round(value)), nil
}

// ApplyBpsHalfUp computes amount × bps / 10000 with a single half-up integer
// rounding. 10000 bps == 100%. amount must be non-negative; bps in [0, 10000].
func ApplyBpsHalfUp(amount int64, bps int) (int64, error) {
	if amount < 0 || bps < 0 || bps > 10000 {
		return 0, fmt.Errorf("%w: invalid bps calculation amount=%d bps=%d", ErrInvalidMoneyAmount, amount, bps)
	}
	if bps == 0 || amount == 0 {
		return 0, nil
	}
	if amount > math.MaxInt64/int64(bps) {
		return 0, fmt.Errorf("%w: bps calculation overflows int64", ErrInvalidMoneyAmount)
	}
	return roundDivHalfUp(amount*int64(bps), 10000)
}

// ExtractInclusiveBpsHalfUp extracts the tax contained in a tax-inclusive
// amount: amount × bps / (10000 + bps), rounded half-up once. Used only for
// `inclusive = true` tax rules, where the tax is already part of the base and
// must not be added to the total a second time.
func ExtractInclusiveBpsHalfUp(amount int64, bps int) (int64, error) {
	if amount < 0 || bps < 0 || bps > 10000 {
		return 0, fmt.Errorf("%w: invalid inclusive bps calculation amount=%d bps=%d", ErrInvalidMoneyAmount, amount, bps)
	}
	if bps == 0 || amount == 0 {
		return 0, nil
	}
	den := int64(10000 + bps)
	if amount > math.MaxInt64/int64(bps) {
		return 0, fmt.Errorf("%w: inclusive bps calculation overflows int64", ErrInvalidMoneyAmount)
	}
	return roundDivHalfUp(amount*int64(bps), den)
}

// AllocateMinorComponents splits a single rounded minor-unit total into exact,
// non-negative component minor amounts proportional to raw fractional shares.
// It floors each share and distributes the leftover units (0..len-1) by
// largest fractional remainder (ties keep argument order), so the result sums
// to total EXACTLY and never double-rounds or produces a negative residual.
func AllocateMinorComponents(total int64, raw ...float64) ([]int64, error) {
	if total < 0 {
		return nil, fmt.Errorf("%w: negative total %d", ErrInvalidMoneyAmount, total)
	}
	n := len(raw)
	if n == 0 {
		if total != 0 {
			return nil, fmt.Errorf("%w: cannot allocate %d across zero components", ErrInvalidMoneyAmount, total)
		}
		return []int64{}, nil
	}
	out := make([]int64, n)
	frac := make([]float64, n)
	sum := int64(0)
	for i, v := range raw {
		if math.IsNaN(v) || math.IsInf(v, 0) || v < 0 {
			return nil, fmt.Errorf("%w: invalid component share %v", ErrInvalidMoneyAmount, v)
		}
		if v > float64(math.MaxInt64) {
			return nil, fmt.Errorf("%w: component share %v overflows int64", ErrInvalidMoneyAmount, v)
		}
		fl := math.Floor(v)
		out[i] = int64(fl)
		frac[i] = v - fl
		sum += out[i]
	}
	leftover := total - sum
	if leftover < 0 || leftover > int64(n) {
		return nil, fmt.Errorf("%w: component sum %d does not match total %d", ErrInvalidMoneyAmount, sum, total)
	}
	// Deterministic largest-remainder distribution; stable on ties.
	for k := int64(0); k < leftover; k++ {
		best := -1
		for i := 0; i < n; i++ {
			if frac[i] < 0 {
				continue
			}
			if best == -1 || frac[i] > frac[best] {
				best = i
			}
		}
		if best == -1 {
			return nil, fmt.Errorf("%w: unable to distribute component remainder", ErrInvalidMoneyAmount)
		}
		out[best]++
		frac[best] = -1
	}
	return out, nil
}
