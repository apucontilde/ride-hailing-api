package model

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestIsSensitiveAuditKey(t *testing.T) {
	sensitive := []string{
		"password", "password_hash", "card_number", "PAN", "cvv", "cvv2", "cvc",
		"provider_secret", "clientSecret", "access_token", "authorization",
		"api_key", "private_key", "webhook_secret", "signature", "iban", "pin",
		"credential", "cardNumber", "primary_account_number",
	}
	for _, key := range sensitive {
		if !IsSensitiveAuditKey(key) {
			t.Errorf("IsSensitiveAuditKey(%q) = false, want true", key)
		}
	}

	safe := []string{
		"email", "brand", "last4", "exp_month", "exp_year", "provider", "action",
		"status", "amount_cents", "currency", "ride_id", "payment_method_id",
		"reason", "outcome", "shipping_address",
	}
	for _, key := range safe {
		if IsSensitiveAuditKey(key) {
			t.Errorf("IsSensitiveAuditKey(%q) = true, want false", key)
		}
	}
}

func TestSanitizeAuditMetadataRedactsSecretsAndPAN(t *testing.T) {
	raw, err := SanitizeAuditMetadata(map[string]any{
		"email":       "rider@example.com",
		"brand":       "visa",
		"last4":       "4242",
		"card_number": "4242 4242 4242 4242",
		"password":    "hunter2",
		"cvv":         "123",
		"api_key":     "sk_test_123",
		"nested": map[string]any{
			"provider_secret": "shh",
			"authorization":   "Bearer abc",
			"note":            "4111-1111-1111-1111",
			"safe":            "kept",
		},
		"items": []any{
			map[string]any{"cvv": "999", "ok": true},
			"4242424242424242",
		},
	})
	if err != nil {
		t.Fatalf("SanitizeAuditMetadata: %v", err)
	}
	encoded := string(raw)
	for _, leaked := range []string{
		"4242 4242 4242 4242", "hunter2", "sk_test_123", "shh",
		"Bearer abc", "4111-1111-1111-1111", "4242424242424242", `"999"`,
	} {
		if strings.Contains(encoded, leaked) {
			t.Errorf("sanitized metadata leaked %q: %s", leaked, encoded)
		}
	}

	var got map[string]any
	if err := json.Unmarshal(raw, &got); err != nil {
		t.Fatalf("unmarshal sanitized metadata: %v", err)
	}
	if got["email"] != "rider@example.com" || got["brand"] != "visa" || got["last4"] != "4242" {
		t.Errorf("safe fields changed: %#v", got)
	}
	if got["card_number"] != AuditRedactedValue || got["password"] != AuditRedactedValue ||
		got["cvv"] != AuditRedactedValue || got["api_key"] != AuditRedactedValue {
		t.Errorf("sensitive fields not redacted: %#v", got)
	}
	nested, ok := got["nested"].(map[string]any)
	if !ok {
		t.Fatalf("nested = %T, want object", got["nested"])
	}
	if nested["safe"] != "kept" {
		t.Errorf("nested safe field = %v, want kept", nested["safe"])
	}
	if nested["provider_secret"] != AuditRedactedValue ||
		nested["authorization"] != AuditRedactedValue ||
		nested["note"] != AuditRedactedValue {
		t.Errorf("nested secrets not redacted: %#v", nested)
	}
}

func TestSanitizeAuditMetadataJSONRejectsNonObject(t *testing.T) {
	for _, raw := range []json.RawMessage{
		json.RawMessage(`[]`),
		json.RawMessage(`"secret"`),
		json.RawMessage(`123`),
		json.RawMessage(`true`),
		json.RawMessage(`{`),
		json.RawMessage(`{} {}`),
	} {
		if _, err := SanitizeAuditMetadataJSON(raw); err == nil {
			t.Errorf("SanitizeAuditMetadataJSON(%s) = nil error, want rejection", raw)
		}
	}

	for _, raw := range []json.RawMessage{nil, json.RawMessage(``), json.RawMessage(`null`)} {
		got, err := SanitizeAuditMetadataJSON(raw)
		if err != nil {
			t.Fatalf("SanitizeAuditMetadataJSON(%q): %v", raw, err)
		}
		if string(got) != `{}` {
			t.Errorf("SanitizeAuditMetadataJSON(%q) = %s, want {}", raw, got)
		}
	}
}

func TestSanitizeAuditMetadataJSONRedacts(t *testing.T) {
	raw, err := SanitizeAuditMetadataJSON(json.RawMessage(
		`{"card_number":"4111111111111111","safe":{"token":"abc","last4":"1111"}}`))
	if err != nil {
		t.Fatalf("SanitizeAuditMetadataJSON: %v", err)
	}
	encoded := string(raw)
	if strings.Contains(encoded, "4111111111111111") || strings.Contains(encoded, "abc") {
		t.Fatalf("raw JSON metadata leaked secrets: %s", encoded)
	}
	if !strings.Contains(encoded, `"last4":"1111"`) || !strings.Contains(encoded, AuditRedactedValue) {
		t.Fatalf("unexpected sanitized JSON: %s", encoded)
	}
}

func TestSanitizeAuditMetadataRejectsTooLarge(t *testing.T) {
	_, err := SanitizeAuditMetadata(map[string]any{
		"note": strings.Repeat("x", MaxAuditMetadataBytes+1),
	})
	if err == nil {
		t.Fatal("expected oversized metadata error")
	}
}

func TestAuditLogValidate(t *testing.T) {
	valid := &AuditLog{
		Action:       "payment_method.link",
		ResourceType: "payment_method",
		ResourceID:   "pm-1",
		Outcome:      AuditOutcomeSuccess,
		Metadata:     json.RawMessage(`{}`),
	}
	if err := valid.Validate(); err != nil {
		t.Fatalf("valid audit log rejected: %v", err)
	}

	cases := []struct {
		name string
		edit func(*AuditLog)
	}{
		{"missing action", func(a *AuditLog) { a.Action = " " }},
		{"missing resource type", func(a *AuditLog) { a.ResourceType = "" }},
		{"missing resource id", func(a *AuditLog) { a.ResourceID = "" }},
		{"bad outcome", func(a *AuditLog) { a.Outcome = "ok" }},
		{"bad json", func(a *AuditLog) { a.Metadata = json.RawMessage(`{`) }},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			a := *valid
			tc.edit(&a)
			if err := a.Validate(); err == nil {
				t.Fatal("expected validation error")
			}
		})
	}

	var nilLog *AuditLog
	if err := nilLog.Validate(); err == nil {
		t.Fatal("nil audit log must fail validation")
	}
}
