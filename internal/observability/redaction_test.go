package observability

import (
	"strings"
	"testing"
)

func TestRedactStringMasksSecretsAndCardData(t *testing.T) {
	inputs := []string{
		`Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.secret.sig`,
		`Basic dXNlcjpwYXNzd29yZA==`,
		`password=hunter2&user=alice`,
		`token=abc123secret`,
		`{"card_number":"4111 1111 1111 1111","cvv":"123","secret":"topsecret"}`,
		`provider secret whsec_abcdef1234567890`,
		`key sk_live_1234567890abcdef`,
		`PAN 5555-5555-5555-4444`,
		`{"access_token":"tok-xyz","client_secret":"s3cr3t"}`,
	}
	for _, input := range inputs {
		out := RedactString(input)
		for _, leak := range []string{
			"eyJhbGciOiJIUzI1NiJ9.secret.sig",
			"dXNlcjpwYXNzd29yZA==",
			"hunter2",
			"abc123secret",
			"4111 1111 1111 1111",
			"topsecret",
			"whsec_abcdef1234567890",
			"sk_live_1234567890abcdef",
			"5555-5555-5555-4444",
			"tok-xyz",
			"s3cr3t",
		} {
			if strings.Contains(out, leak) {
				t.Errorf("RedactString(%q) leaked %q: %s", input, leak, out)
			}
		}
	}
}

func TestRedactMapRedactsSensitiveKeysAndPreservesSafeFields(t *testing.T) {
	in := map[string]any{
		"brand":         "visa",
		"last4":         "4242",
		"authorization": "Bearer abc.def.ghi",
		"password":      "hunter2",
		"card_number":   "4111111111111111",
		"cvv":           "123",
		"nested": map[string]any{
			"client_secret": "s3cr3t",
			"note":          "Bearer nestedtokenvalue",
		},
	}
	out := RedactMap(in)
	if out["brand"] != "visa" || out["last4"] != "4242" {
		t.Fatalf("safe fields changed: %#v", out)
	}
	for _, key := range []string{"authorization", "password", "card_number", "cvv"} {
		if out[key] != Redacted {
			t.Errorf("key %q = %#v, want %q", key, out[key], Redacted)
		}
	}
	nested := out["nested"].(map[string]any)
	if nested["client_secret"] != Redacted {
		t.Errorf("nested client_secret = %#v", nested["client_secret"])
	}
	if strings.Contains(nested["note"].(string), "nestedtokenvalue") {
		t.Errorf("nested note leaked token: %#v", nested["note"])
	}
}

func TestMaskJSONBodyAndRedactURL(t *testing.T) {
	body := []byte(`{"method_type":"card","brand":"visa","last4":"4242","card_number":"4111111111111111","cvv":"123","authorization":"Bearer tok"}`)
	masked := string(MaskJSONBody(body))
	for _, leak := range []string{"4111111111111111", `"123"`, "Bearer tok"} {
		if strings.Contains(masked, leak) {
			t.Fatalf("MaskJSONBody leaked %q: %s", leak, masked)
		}
	}
	if !strings.Contains(masked, `"method_type":"card"`) || !strings.Contains(masked, `"last4":"4242"`) {
		t.Fatalf("MaskJSONBody removed safe fields: %s", masked)
	}
	uri := RedactURL(`/ws?access_token=secret-token&token=other&foo=bar`)
	if strings.Contains(uri, "secret-token") || strings.Contains(uri, "other") {
		t.Fatalf("RedactURL leaked token: %s", uri)
	}
	if !strings.Contains(uri, "foo=bar") {
		t.Fatalf("RedactURL removed non-sensitive query: %s", uri)
	}
}

func TestRedactMetricLabelBlocksSensitiveValuesAndTruncates(t *testing.T) {
	if got := RedactMetricLabel("route", "/api/v1/rides"); got != "/api/v1/rides" {
		t.Errorf("safe label = %q", got)
	}
	for _, value := range []string{"Bearer abc", "4111111111111111", "sk_live_1234567890"} {
		if got := RedactMetricLabel("error_code", value); got != Redacted {
			t.Errorf("sensitive label %q = %q, want %q", value, got, Redacted)
		}
	}
	if got := RedactMetricLabel("password", "anything"); got != Redacted {
		t.Errorf("sensitive key label = %q", got)
	}
	long := strings.Repeat("a", 200)
	if got := RedactMetricLabel("route", long); len(got) != 128 {
		t.Errorf("long label len = %d, want 128", len(got))
	}
}
