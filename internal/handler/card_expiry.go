package handler

import "time"

// CardExpiryValid reports whether a card expiry (expMonth 1..12, expYear) is
// the current or a later UTC month. A card is valid through the END of its
// expiry month, so in the current year only months before the current UTC month
// are expired.
//
// validatePaymentMethodRequest calls this rule for card methods
// (api_plans/STATUS.md [payments] #34).
func CardExpiryValid(expMonth, expYear int, now time.Time) bool {
	if expMonth < 1 || expMonth > 12 {
		return false
	}
	utcNow := now.UTC()
	currentYear := utcNow.Year()
	currentMonth := int(utcNow.Month())
	if expYear != currentYear {
		return expYear > currentYear
	}
	return expMonth >= currentMonth
}
