package handler

import (
	"strings"
	"testing"
	"time"
)

func TestValidatePaymentMethodRequestReturnsTypedError(t *testing.T) {
	now := time.Now().UTC()
	nowYear := now.Year()
	validMonth := 12
	validYear := nowYear + 1
	expiredYear := nowYear - 1

	tests := []struct {
		name    string
		req     paymentMethodRequest
		message string
		cause   string
	}{
		{
			name:    "missing method type",
			req:     paymentMethodRequest{},
			message: "method_type is required",
			cause:   "missing method_type",
		},
		{
			name:    "invalid method type",
			req:     paymentMethodRequest{MethodType: "cash"},
			message: "Invalid method_type",
			cause:   "invalid method_type",
		},
		{
			name:    "brand too long",
			req:     paymentMethodRequest{MethodType: "wallet", Brand: strings.Repeat("x", 33)},
			message: "Invalid brand",
			cause:   "brand exceeds 32 characters",
		},
		{
			name: "card last4 not four digits",
			req: paymentMethodRequest{
				MethodType: "card", Last4: "123", ExpMonth: &validMonth, ExpYear: &validYear,
			},
			message: "Invalid last4",
			cause:   "card last4 must be exactly 4 digits",
		},
		{
			name: "card exp_month out of range",
			req: paymentMethodRequest{
				MethodType: "card", Last4: "4242", ExpMonth: intPtr(13), ExpYear: &validYear,
			},
			message: "Invalid exp_month",
			cause:   "card exp_month must be 1..12",
		},
		{
			name: "card exp_year in the past",
			req: paymentMethodRequest{
				MethodType: "card", Last4: "4242", ExpMonth: &validMonth, ExpYear: &expiredYear,
			},
			message: "Invalid exp_year",
			cause:   "card exp_year must be",
		},
		{
			name: "wallet last4 invalid when present",
			req: paymentMethodRequest{
				MethodType: "wallet", Last4: "12",
			},
			message: "Invalid last4",
			cause:   "wallet last4 must be 4 digits when present",
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			pm, verr := validatePaymentMethodRequest(&tc.req)
			if verr == nil {
				t.Fatalf("validatePaymentMethodRequest = %+v, want validation error", pm)
			}
			if verr.Message != tc.message {
				t.Fatalf("public message = %q, want %q", verr.Message, tc.message)
			}
			if verr.Error() != tc.message {
				t.Fatalf("Error() = %q, want %q", verr.Error(), tc.message)
			}
			if verr.Unwrap() == nil || !strings.Contains(verr.Unwrap().Error(), tc.cause) {
				t.Fatalf("cause = %v, want it to contain %q", verr.Unwrap(), tc.cause)
			}
		})
	}

	// Same UTC year but an earlier month than now is expired; a card is valid
	// through the end of its expiry month.
	if int(now.Month()) > 1 {
		month := int(now.Month()) - 1
		req := paymentMethodRequest{
			MethodType: "card", Last4: "4242", ExpMonth: &month, ExpYear: &nowYear,
		}
		if _, verr := validatePaymentMethodRequest(&req); verr == nil || verr.Message != "Invalid expiry" {
			t.Fatalf("expired current-year month error = %+v, want Invalid expiry", verr)
		}
	}

	valid := paymentMethodRequest{
		MethodType: "card", Brand: "visa", Last4: "4242",
		ExpMonth: &validMonth, ExpYear: &validYear,
	}
	pm, verr := validatePaymentMethodRequest(&valid)
	if verr != nil {
		t.Fatalf("valid card error = %v", verr)
	}
	if pm.MethodType != "card" || pm.Brand != "visa" || pm.Last4 != "4242" ||
		pm.ExpMonth != &validMonth || pm.ExpYear != &validYear {
		t.Fatalf("valid card = %+v", pm)
	}
}

func intPtr(v int) *int { return &v }
