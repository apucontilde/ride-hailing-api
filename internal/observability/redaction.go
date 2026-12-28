// Package observability provides the API's dependency-free observability
// primitives: centralized redaction, structured logging, W3C trace-context
// compatible tracing, and an in-process Prometheus-text metrics registry
// (api_plans/[ops]_observability_and_audit.md).
//
// The package intentionally depends only on the standard library so it can be
// imported by middleware, services, repositories, workers and the router
// without creating cycles or adding an external metrics/tracing service.
package observability

import (
	"net/url"
	"regexp"
	"strings"
)

// Redacted replaces any value that could expose a credential, card field or
// provider secret. It is the single redaction marker for logs, spans and
// metric labels.
const Redacted = "[REDACTED]"

// SensitiveKeyTokens are lower-cased key tokens that force a value to be
// redacted regardless of its shape. Safe display fields such as brand/last4
// are deliberately absent.
var SensitiveKeyTokens = map[string]bool{
	"password":      true,
	"passwd":        true,
	"pwd":           true,
	"secret":        true,
	"token":         true,
	"authorization": true,
	"cookie":        true,
	"cvv":           true,
	"cvc":           true,
	"csc":           true,
	"pan":           true,
	"pin":           true,
	"iban":          true,
	"ssn":           true,
	"credential":    true,
	"credentials":   true,
	"signature":     true,
	"privatekey":    true,
	"accesskey":     true,
	"apikey":        true,
	"cardnumber":    true,
	"cardnum":       true,
}

var sensitiveKeyFragments = []string{
	"password",
	"passwd",
	"secret",
	"token",
	"authorization",
	"cookie",
	"cvv",
	"cvc",
	"csc",
	"cardnumber",
	"cardnum",
	"primaryaccountnumber",
	"accountnumber",
	"iban",
	"apikey",
	"privatekey",
	"accesskey",
	"credential",
	"signature",
	"webhooksecret",
	"sessionid",
}

// IsSensitiveKey reports whether a field/key names a secret or cardholder data.
func IsSensitiveKey(key string) bool {
	tokens := strings.FieldsFunc(strings.ToLower(key), func(r rune) bool {
		switch r {
		case '_', '-', '.', ' ', '/', '\\':
			return true
		}
		return false
	})
	for _, token := range tokens {
		switch {
		case SensitiveKeyTokens[token]:
			return true
		case strings.HasPrefix(token, "cvv"),
			strings.HasPrefix(token, "cvc"),
			strings.HasPrefix(token, "csc"):
			return true
		}
	}
	var b strings.Builder
	for _, r := range strings.ToLower(key) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
		}
	}
	normalized := b.String()
	if normalized == "" {
		return false
	}
	for _, fragment := range sensitiveKeyFragments {
		if strings.Contains(normalized, fragment) {
			return true
		}
	}
	return false
}

var (
	// bearerPattern masks credentials carried in Authorization headers and
	// free-form log messages ("Bearer <token>", "Basic <base64>").
	bearerPattern = regexp.MustCompile(`(?i)\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]+`)
	// secretAssignmentPattern masks password/token/secret assignments in
	// query strings, key=value log lines and DSNs.
	secretAssignmentPattern = regexp.MustCompile(`(?i)\b(password|passwd|pwd|secret|token|access_token|refresh_token|reset_token|authorization|api_key|apikey|card_number|cardnumber|pan|cvv|cvc|security_code)\b(\s*[=:]\s*)([^&\s,;"']+)`)
	// jsonSecretPattern masks JSON string/number fields in free-form strings.
	jsonSecretPattern = regexp.MustCompile(`(?i)"(password|new_password|passwd|secret|client_secret|provider_secret|webhook_secret|token|access_token|refresh_token|reset_token|authorization|api_key|apikey|card_number|cardnumber|pan|cvv|cvv2|cvc|cvc2|card_cvc|card_cvv|security_code)"\s*:\s*("[^"]*"|[^,}\s]+)`)
	// panPattern masks 13-19 digit card-number-shaped sequences with common
	// separators. Phone numbers (<=12 digits) and UUIDs are untouched.
	panPattern = regexp.MustCompile(`\b\d(?:[ -]?\d){12,18}\b`)
	// providerSecretPattern masks commonly prefixed provider secrets.
	providerSecretPattern = regexp.MustCompile(`(?i)\b(?:sk|pk|rk|whsec|shpat|ghp|xox[baprs])_[A-Za-z0-9_-]{8,}\b`)
	// cvvSpacePattern masks free-text "cvv 123" style security codes.
	cvvSpacePattern = regexp.MustCompile(`(?i)\b(cvv|cvc|security_code)\s+[0-9]{3,4}\b`)
)

// RedactString applies the centralized free-form redaction policy. It is safe
// to call on log messages, error strings, span attributes and metadata values.
func RedactString(value string) string {
	if value == "" {
		return value
	}
	out := jsonSecretPattern.ReplaceAllStringFunc(value, func(match string) string {
		loc := jsonSecretPattern.FindStringSubmatchIndex(match)
		if len(loc) >= 6 {
			key := match[loc[2]:loc[3]]
			return `"` + key + `":"***"`
		}
		return `"` + Redacted + `"`
	})
	out = bearerPattern.ReplaceAllString(out, "${1} ***")
	out = secretAssignmentPattern.ReplaceAllStringFunc(out, func(match string) string {
		loc := secretAssignmentPattern.FindStringSubmatchIndex(match)
		if len(loc) >= 8 {
			key := match[loc[2]:loc[3]]
			sep := match[loc[4]:loc[5]]
			return key + sep + "***"
		}
		return "***"
	})
	out = providerSecretPattern.ReplaceAllString(out, "***")
	out = panPattern.ReplaceAllString(out, "***")
	out = cvvSpacePattern.ReplaceAllString(out, "${1} ***")
	return out
}

// RedactValue applies key-aware redaction to an arbitrary structured value.
func RedactValue(key string, value any) any {
	if IsSensitiveKey(key) {
		if value == nil {
			return nil
		}
		return Redacted
	}
	return RedactAny(value)
}

// RedactAny recursively redacts strings, maps and slices for structured logs,
// spans and audit-safe metadata.
func RedactAny(value any) any {
	switch v := value.(type) {
	case nil:
		return nil
	case string:
		return RedactString(v)
	case map[string]any:
		out := make(map[string]any, len(v))
		for k, val := range v {
			out[k] = RedactValue(k, val)
		}
		return out
	case map[string]string:
		out := make(map[string]string, len(v))
		for k, val := range v {
			if IsSensitiveKey(k) {
				out[k] = Redacted
				continue
			}
			out[k] = RedactString(val)
		}
		return out
	case []any:
		out := make([]any, len(v))
		for i, item := range v {
			out[i] = RedactAny(item)
		}
		return out
	case []string:
		out := make([]string, len(v))
		for i, item := range v {
			out[i] = RedactString(item)
		}
		return out
	default:
		return v
	}
}

// RedactMap returns a redacted copy of fields.
func RedactMap(fields map[string]any) map[string]any {
	if fields == nil {
		return nil
	}
	out := make(map[string]any, len(fields))
	for k, v := range fields {
		out[k] = RedactValue(k, v)
	}
	return out
}

// RedactURL masks credentials in URL query strings, path-safe way. It never
// returns the raw token values.
func RedactURL(raw string) string {
	if !strings.Contains(raw, "?") {
		return RedactString(raw)
	}
	u, err := url.ParseRequestURI(raw)
	if err != nil {
		// Fall back to pattern masking so a malformed URI cannot leak a token.
		return RedactString(raw)
	}
	values := u.Query()
	masked := false
	for key := range values {
		if IsSensitiveKey(key) || strings.EqualFold(key, "code") {
			values.Set(key, "***")
			masked = true
		}
	}
	if !masked {
		return raw
	}
	return RedactString(u.Path) + "?" + values.Encode()
}

// RedactMetricLabel sanitizes a metric label value. Sensitive values and
// secret-shaped strings become a fixed marker and long values are truncated so
// arbitrary request data cannot leak into or blow up metric cardinality.
func RedactMetricLabel(key, value string) string {
	if IsSensitiveKey(key) {
		return Redacted
	}
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return ""
	}
	redacted := RedactString(trimmed)
	if redacted != trimmed {
		return Redacted
	}
	const maxLabelValueLen = 128
	if len(trimmed) > maxLabelValueLen {
		return trimmed[:maxLabelValueLen]
	}
	return trimmed
}

// MaskJSONBody masks secret/card JSON fields in a request/response body for
// debug logging while preserving safe fields like method_type/brand/last4.
// It intentionally keeps the historical *** replacement marker.
var jsonBodyFields = []struct {
	pattern string
	field   string
}{
	{`password`, "password"},
	{`new_password`, "new_password"},
	{`refresh_token`, "refresh_token"},
	{`reset_token`, "reset_token"},
	{`access_token`, "access_token"},
	{`token`, "token"},
	{`code`, "code"},
	{`authorization`, "authorization"},
	{`secret`, "secret"},
	{`client_secret`, "client_secret"},
	{`provider_secret`, "provider_secret"},
	{`webhook_secret`, "webhook_secret"},
	{`api_key`, "api_key"},
	{`apikey`, "apikey"},
	{`card[_-]?number`, "card_number"},
	{`cardnumber`, "card_number"},
	{`pan`, "pan"},
	{`cvv`, "cvv"},
	{`cvv2`, "cvv2"},
	{`cvc`, "cvc"},
	{`cvc2`, "cvc2"},
	{`card[_-]?cvc`, "card_cvc"},
	{`card[_-]?cvv`, "card_cvv"},
	{`security[_-]?code`, "security_code"},
}

var jsonBodyPatterns []struct {
	re    *regexp.Regexp
	field string
}

func init() {
	for _, item := range jsonBodyFields {
		jsonBodyPatterns = append(jsonBodyPatterns, struct {
			re    *regexp.Regexp
			field string
		}{
			re:    regexp.MustCompile(`(?i)"` + item.pattern + `"\s*:\s*(?:"[^"]*"|[^,}\s]+)`),
			field: item.field,
		})
	}
}

// MaskJSONBody masks secret fields in a JSON body for the debug logger.
func MaskJSONBody(body []byte) []byte {
	s := string(body)
	for _, fp := range jsonBodyPatterns {
		replacement := `"` + fp.field + `":"***"`
		s = fp.re.ReplaceAllString(s, replacement)
	}
	return []byte(s)
}
