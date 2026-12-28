package model

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
	"time"
	"unicode/utf8"
)

// Audit log outcomes (migration 029,
// api_plans/[ops]_observability_and_audit.md). Outcome is a closed set so
// support/compliance queries never have to guess whether a write succeeded,
// was denied by policy, failed operationally, or was emitted by a system job.
const (
	AuditOutcomeSuccess = "success"
	AuditOutcomeDenied  = "denied"
	AuditOutcomeFailure = "failure"
	AuditOutcomeSystem  = "system"
)

const (
	// AuditRedactedValue replaces any metadata value whose key or shape could
	// expose a secret or cardholder data.
	AuditRedactedValue = "[REDACTED]"

	// MaxAuditMetadataBytes bounds the serialized safe metadata object so an
	// unbounded request payload cannot bloat the audit table.
	MaxAuditMetadataBytes = 16 * 1024

	maxAuditMetadataDepth = 16
)

// AuditLog is one append-only audit record. ActorID is nil for system actions;
// it is a pointer so SQL NULL and an empty actor are distinct in the database.
// Metadata carries only sanitized, non-secret context (never PAN/CVV/provider
// credentials) and is persisted as a JSON object.
type AuditLog struct {
	ID           string          `db:"id" json:"id"`
	ActorID      *string         `db:"actor_id" json:"actor_id"`
	ActorRole    string          `db:"actor_role" json:"actor_role"`
	ActorScope   string          `db:"actor_scope" json:"actor_scope"`
	Action       string          `db:"action" json:"action"`
	ResourceType string          `db:"resource_type" json:"resource_type"`
	ResourceID   string          `db:"resource_id" json:"resource_id"`
	RequestID    string          `db:"request_id" json:"request_id"`
	Outcome      string          `db:"outcome" json:"outcome"`
	Metadata     json.RawMessage `db:"metadata" json:"metadata"`
	CreatedAt    time.Time       `db:"created_at" json:"created_at"`
}

// IsValidAuditOutcome reports whether outcome is one of the closed audit
// outcomes accepted by migration 029.
func IsValidAuditOutcome(outcome string) bool {
	switch outcome {
	case AuditOutcomeSuccess, AuditOutcomeDenied, AuditOutcomeFailure, AuditOutcomeSystem:
		return true
	}
	return false
}

// Validate checks the database-independent invariants of an audit record.
// Callers should trim inputs before calling; the repository normalizes fields
// defensively before this runs.
func (a *AuditLog) Validate() error {
	if a == nil {
		return errors.New("audit log is nil")
	}
	if strings.TrimSpace(a.Action) == "" {
		return errors.New("action is required")
	}
	if strings.TrimSpace(a.ResourceType) == "" {
		return errors.New("resource_type is required")
	}
	if strings.TrimSpace(a.ResourceID) == "" {
		return errors.New("resource_id is required")
	}
	if !IsValidAuditOutcome(a.Outcome) {
		return fmt.Errorf("outcome %q is invalid", a.Outcome)
	}
	if a.Metadata != nil && len(bytes.TrimSpace(a.Metadata)) > 0 && !json.Valid(a.Metadata) {
		return errors.New("metadata must be valid JSON")
	}
	return nil
}

// SanitizeAuditMetadata converts a caller-supplied metadata map into the safe
// JSON object stored in audit_logs. Secret-shaped keys and card-number-shaped
// values are replaced recursively; the result is capped at
// MaxAuditMetadataBytes.
func SanitizeAuditMetadata(metadata map[string]any) (json.RawMessage, error) {
	if metadata == nil {
		return json.RawMessage(`{}`), nil
	}
	safe := sanitizeAuditMap(metadata, 0)
	raw, err := json.Marshal(safe)
	if err != nil {
		return nil, fmt.Errorf("encode audit metadata: %w", err)
	}
	if len(raw) > MaxAuditMetadataBytes {
		return nil, fmt.Errorf("audit metadata exceeds %d bytes", MaxAuditMetadataBytes)
	}
	return json.RawMessage(raw), nil
}

// SanitizeAuditMetadataJSON parses a raw metadata document, rejects anything
// that is not a JSON object, and applies the same redaction policy as
// SanitizeAuditMetadata. It is used by the repository so even a direct caller
// cannot persist unsanitized metadata.
func SanitizeAuditMetadataJSON(raw json.RawMessage) (json.RawMessage, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return json.RawMessage(`{}`), nil
	}

	dec := json.NewDecoder(bytes.NewReader(trimmed))
	dec.UseNumber()
	var generic any
	if err := dec.Decode(&generic); err != nil {
		return nil, fmt.Errorf("decode audit metadata: %w", err)
	}
	var trailing any
	if err := dec.Decode(&trailing); !errors.Is(err, io.EOF) {
		if err == nil {
			return nil, errors.New("decode audit metadata: trailing data")
		}
		return nil, fmt.Errorf("decode audit metadata: %w", err)
	}

	obj, ok := generic.(map[string]any)
	if !ok {
		return nil, errors.New("audit metadata must be a JSON object")
	}
	safe := sanitizeAuditMap(obj, 0)
	out, err := json.Marshal(safe)
	if err != nil {
		return nil, fmt.Errorf("encode audit metadata: %w", err)
	}
	if len(out) > MaxAuditMetadataBytes {
		return nil, fmt.Errorf("audit metadata exceeds %d bytes", MaxAuditMetadataBytes)
	}
	return json.RawMessage(out), nil
}

func sanitizeAuditMap(in map[string]any, depth int) map[string]any {
	out := make(map[string]any, len(in))
	if depth > maxAuditMetadataDepth {
		out["_truncated"] = true
		return out
	}
	for key, value := range in {
		if IsSensitiveAuditKey(key) {
			out[key] = AuditRedactedValue
			continue
		}
		out[key] = sanitizeAuditValue(value, depth+1)
	}
	return out
}

func sanitizeAuditValue(value any, depth int) any {
	if depth > maxAuditMetadataDepth {
		return AuditRedactedValue
	}
	switch v := value.(type) {
	case nil:
		return nil
	case string:
		return sanitizeAuditString(v)
	case bool,
		int, int8, int16, int32, int64,
		uint, uint8, uint16, uint32, uint64,
		float32, float64,
		json.Number:
		return v
	case map[string]any:
		return sanitizeAuditMap(v, depth)
	case map[string]string:
		m := make(map[string]any, len(v))
		for key, val := range v {
			if IsSensitiveAuditKey(key) {
				m[key] = AuditRedactedValue
				continue
			}
			m[key] = sanitizeAuditString(val)
		}
		return m
	case []any:
		out := make([]any, len(v))
		for i, item := range v {
			out[i] = sanitizeAuditValue(item, depth+1)
		}
		return out
	case []string:
		out := make([]any, len(v))
		for i, item := range v {
			out[i] = sanitizeAuditString(item)
		}
		return out
	default:
		// Normalize structs and typed slices/maps through JSON so the result is
		// guaranteed to be JSON-encodable and then subject it to the same
		// redaction pass.
		encoded, err := json.Marshal(v)
		if err != nil {
			return AuditRedactedValue
		}
		dec := json.NewDecoder(bytes.NewReader(encoded))
		dec.UseNumber()
		var generic any
		if err := dec.Decode(&generic); err != nil {
			return AuditRedactedValue
		}
		return sanitizeAuditValue(generic, depth+1)
	}
}

func sanitizeAuditString(value string) string {
	if looksLikePAN(value) || looksLikeBearerCredential(value) {
		return AuditRedactedValue
	}
	return value
}

// IsSensitiveAuditKey reports whether a metadata key names a secret, auth
// token, card security code, PAN-like field, or another credential. Safe
// display fields such as brand/last4 are intentionally not matched.
func IsSensitiveAuditKey(key string) bool {
	tokens := strings.FieldsFunc(strings.ToLower(key), func(r rune) bool {
		switch r {
		case '_', '-', '.', ' ', '/', '\\':
			return true
		}
		return false
	})
	for _, token := range tokens {
		switch {
		case sensitiveAuditKeyTokens[token]:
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
	for _, fragment := range sensitiveAuditKeyFragments {
		if strings.Contains(normalized, fragment) {
			return true
		}
	}
	return false
}

var sensitiveAuditKeyTokens = map[string]bool{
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

var sensitiveAuditKeyFragments = []string{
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

// looksLikePAN flags a 13–19 digit string (allowing common separators) so a
// card number cannot slip into metadata under an unexpected key.
func looksLikePAN(value string) bool {
	var digits strings.Builder
	for _, r := range strings.TrimSpace(value) {
		switch {
		case r >= '0' && r <= '9':
			digits.WriteRune(r)
		case r == ' ' || r == '-' || r == '.':
			continue
		default:
			return false
		}
	}
	n := utf8.RuneCountInString(digits.String())
	return n >= 13 && n <= 19
}

func looksLikeBearerCredential(value string) bool {
	lower := strings.ToLower(strings.TrimSpace(value))
	return strings.HasPrefix(lower, "bearer ") || strings.HasPrefix(lower, "basic ")
}
