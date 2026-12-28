package model

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
	"time"
)

// Outbox event lifecycle states (migration 030,
// api_plans/[consistency]_conditional_transitions_and_outbox.md).
//
//	pending    -> available for a relay to claim once available_at <= now
//	processing -> claimed by a worker until lease_until; reclaimable after expiry
//	processed  -> terminal success (processed_at set)
//	dead       -> terminal failure after max_attempts (processed_at set)
const (
	OutboxStatusPending    = "pending"
	OutboxStatusProcessing = "processing"
	OutboxStatusProcessed  = "processed"
	OutboxStatusDead       = "dead"
)

const (
	// DefaultOutboxMaxAttempts is the per-event delivery budget applied when a
	// producer does not choose one. A claim consumes an attempt, so a crashed
	// worker cannot retry an event forever.
	DefaultOutboxMaxAttempts = 5

	// MaxOutboxPayloadBytes bounds a serialized event payload.
	MaxOutboxPayloadBytes = 1 << 20

	// MaxOutboxDedupKeyLen bounds the producer idempotency key.
	MaxOutboxDedupKeyLen = 255

	// MaxOutboxLastErrorLen bounds the persisted diagnostic text.
	MaxOutboxLastErrorLen = 2048
)

// OutboxEvent is one durable outbox row. Identity/payload fields are written
// once on enqueue; lifecycle fields are owned by the relay repository.
// DedupKey is nil when the producer did not supply one and translates to SQL
// NULL so the partial unique index only guards supplied keys.
type OutboxEvent struct {
	ID            string          `db:"id" json:"id"`
	AggregateType string          `db:"aggregate_type" json:"aggregate_type"`
	AggregateID   string          `db:"aggregate_id" json:"aggregate_id"`
	EventType     string          `db:"event_type" json:"event_type"`
	Payload       json.RawMessage `db:"payload" json:"payload"`
	DedupKey      *string         `db:"dedup_key" json:"dedup_key,omitempty"`
	Status        string          `db:"status" json:"status"`
	CreatedAt     time.Time       `db:"created_at" json:"created_at"`
	AvailableAt   time.Time       `db:"available_at" json:"available_at"`
	Attempts      int             `db:"attempts" json:"attempts"`
	MaxAttempts   int             `db:"max_attempts" json:"max_attempts"`
	LastError     string          `db:"last_error" json:"last_error"`
	ClaimedBy     *string         `db:"claimed_by" json:"claimed_by,omitempty"`
	ClaimedAt     *time.Time      `db:"claimed_at" json:"claimed_at,omitempty"`
	LeaseUntil    *time.Time      `db:"lease_until" json:"lease_until,omitempty"`
	ProcessedAt   *time.Time      `db:"processed_at" json:"processed_at,omitempty"`
	// TraceParent is the W3C traceparent captured from the producer context so
	// the outbox relay worker continues the same trace. It is internal
	// observability metadata and deliberately omitted from JSON payloads.
	TraceParent string `db:"traceparent" json:"-"`
}

// IsValidOutboxStatus reports whether status is one of the closed lifecycle
// states accepted by migration 030.
func IsValidOutboxStatus(status string) bool {
	switch status {
	case OutboxStatusPending, OutboxStatusProcessing, OutboxStatusProcessed, OutboxStatusDead:
		return true
	}
	return false
}

// IsTerminal reports whether the event will never be retried again.
func (e *OutboxEvent) IsTerminal() bool {
	if e == nil {
		return false
	}
	return e.Status == OutboxStatusProcessed || e.Status == OutboxStatusDead
}

// IsDeadLetter reports whether the event exhausted its delivery budget.
func (e *OutboxEvent) IsDeadLetter() bool {
	return e != nil && e.Status == OutboxStatusDead
}

// NormalizeOutboxPayload validates the JSON object policy and returns a
// compact JSON object. Empty/null payloads become {}. Arrays, scalars and
// invalid/trailing JSON are rejected.
func NormalizeOutboxPayload(raw json.RawMessage) (json.RawMessage, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return json.RawMessage(`{}`), nil
	}

	dec := json.NewDecoder(bytes.NewReader(trimmed))
	dec.UseNumber()
	var generic any
	if err := dec.Decode(&generic); err != nil {
		return nil, fmt.Errorf("payload must be valid JSON: %w", err)
	}
	var trailing any
	if err := dec.Decode(&trailing); !errors.Is(err, io.EOF) {
		if err == nil {
			return nil, errors.New("payload must not contain trailing data")
		}
		return nil, fmt.Errorf("payload must be valid JSON: %w", err)
	}
	obj, ok := generic.(map[string]any)
	if !ok {
		return nil, errors.New("payload must be a JSON object")
	}
	out, err := json.Marshal(obj)
	if err != nil {
		return nil, fmt.Errorf("encode payload: %w", err)
	}
	if len(out) > MaxOutboxPayloadBytes {
		return nil, fmt.Errorf("payload exceeds %d bytes", MaxOutboxPayloadBytes)
	}
	return json.RawMessage(out), nil
}

// NormalizeOutboxDedupKey trims a producer dedup key and maps blank keys to
// nil so the partial unique index only tracks meaningful keys.
func NormalizeOutboxDedupKey(key *string) (*string, error) {
	if key == nil {
		return nil, nil
	}
	trimmed := strings.TrimSpace(*key)
	if trimmed == "" {
		return nil, nil
	}
	if len(trimmed) > MaxOutboxDedupKeyLen {
		return nil, fmt.Errorf("dedup_key exceeds %d bytes", MaxOutboxDedupKeyLen)
	}
	return &trimmed, nil
}

// Validate checks the database-independent invariants of an enqueueable,
// normalized outbox event. Repository Enqueue* normalizes fields before
// calling it.
func (e *OutboxEvent) Validate() error {
	if e == nil {
		return errors.New("outbox event is nil")
	}
	if strings.TrimSpace(e.AggregateType) == "" {
		return errors.New("aggregate_type is required")
	}
	if strings.TrimSpace(e.AggregateID) == "" {
		return errors.New("aggregate_id is required")
	}
	if strings.TrimSpace(e.EventType) == "" {
		return errors.New("event_type is required")
	}
	if e.Payload != nil {
		trimmed := bytes.TrimSpace(e.Payload)
		if len(trimmed) > 0 {
			if !json.Valid(trimmed) {
				return errors.New("payload must be valid JSON")
			}
			var obj map[string]json.RawMessage
			if err := json.Unmarshal(trimmed, &obj); err != nil || obj == nil {
				return errors.New("payload must be a JSON object")
			}
			if len(trimmed) > MaxOutboxPayloadBytes {
				return fmt.Errorf("payload exceeds %d bytes", MaxOutboxPayloadBytes)
			}
		}
	}
	if e.DedupKey != nil {
		if strings.TrimSpace(*e.DedupKey) == "" {
			return errors.New("dedup_key must not be blank when supplied")
		}
		if len(*e.DedupKey) > MaxOutboxDedupKeyLen {
			return fmt.Errorf("dedup_key exceeds %d bytes", MaxOutboxDedupKeyLen)
		}
	}
	if !IsValidOutboxStatus(e.Status) {
		return fmt.Errorf("status %q is invalid", e.Status)
	}
	if e.Attempts < 0 {
		return errors.New("attempts must not be negative")
	}
	if e.MaxAttempts <= 0 {
		return errors.New("max_attempts must be positive")
	}
	if e.LastError != "" && len(e.LastError) > MaxOutboxLastErrorLen {
		return fmt.Errorf("last_error exceeds %d bytes", MaxOutboxLastErrorLen)
	}
	return nil
}

// OutboxBackoff computes the exponential retry delay for an event that has
// just failed on its attempts-th try: base * 2^(attempts-1), clamped to max.
// The first failure (attempts=1) waits base. Non-positive base/max fall back
// to safe defaults so a misconfigured relay still makes progress.
func OutboxBackoff(attempts int, base, max time.Duration) time.Duration {
	const (
		defaultBase = time.Second
		defaultMax  = time.Hour
	)
	if base <= 0 {
		base = defaultBase
	}
	if max <= 0 {
		max = defaultMax
	}
	if max < base {
		max = base
	}
	if attempts < 1 {
		attempts = 1
	}
	delay := base
	for i := 1; i < attempts; i++ {
		if delay >= max || delay > max/2 {
			return max
		}
		delay *= 2
	}
	if delay > max {
		return max
	}
	return delay
}

// TruncateOutboxError bounds a persisted error string without splitting a
// UTF-8 rune mid-sequence.
func TruncateOutboxError(msg string) string {
	if len(msg) <= MaxOutboxLastErrorLen {
		return msg
	}
	limit := MaxOutboxLastErrorLen
	for limit > 0 && (msg[limit]&0xC0) == 0x80 {
		limit--
	}
	if limit <= 0 {
		return ""
	}
	return msg[:limit]
}
