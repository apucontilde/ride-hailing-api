package model

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func validOutboxEvent() *OutboxEvent {
	return &OutboxEvent{
		AggregateType: "ride",
		AggregateID:   "ride-1",
		EventType:     "ride.updated",
		Payload:       json.RawMessage(`{"status":"accepted"}`),
		Status:        OutboxStatusPending,
		MaxAttempts:   DefaultOutboxMaxAttempts,
	}
}

func TestOutboxEventValidate(t *testing.T) {
	if err := validOutboxEvent().Validate(); err != nil {
		t.Fatalf("valid event rejected: %v", err)
	}

	cases := []struct {
		name   string
		mutate func(*OutboxEvent)
	}{
		{"nil", nil},
		{"empty aggregate_type", func(e *OutboxEvent) { e.AggregateType = "  " }},
		{"empty aggregate_id", func(e *OutboxEvent) { e.AggregateID = "" }},
		{"empty event_type", func(e *OutboxEvent) { e.EventType = "\t" }},
		{"invalid status", func(e *OutboxEvent) { e.Status = "bogus" }},
		{"negative attempts", func(e *OutboxEvent) { e.Attempts = -1 }},
		{"zero max attempts", func(e *OutboxEvent) { e.MaxAttempts = 0 }},
		{"invalid payload json", func(e *OutboxEvent) { e.Payload = json.RawMessage(`{`) }},
		{"array payload", func(e *OutboxEvent) { e.Payload = json.RawMessage(`[]`) }},
		{"scalar payload", func(e *OutboxEvent) { e.Payload = json.RawMessage(`"x"`) }},
		{"null payload", func(e *OutboxEvent) { e.Payload = json.RawMessage(`null`) }},
		{"blank dedup key", func(e *OutboxEvent) { k := "   "; e.DedupKey = &k }},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if tc.mutate == nil {
				var e *OutboxEvent
				if err := e.Validate(); err == nil {
					t.Fatal("nil event must error")
				}
				return
			}
			e := validOutboxEvent()
			tc.mutate(e)
			if err := e.Validate(); err == nil {
				t.Fatal("expected validation error")
			}
		})
	}
}

func TestOutboxEventStatusHelpers(t *testing.T) {
	for _, status := range []string{OutboxStatusPending, OutboxStatusProcessing, OutboxStatusProcessed, OutboxStatusDead} {
		if !IsValidOutboxStatus(status) {
			t.Errorf("IsValidOutboxStatus(%q) = false", status)
		}
	}
	if IsValidOutboxStatus("") || IsValidOutboxStatus("done") {
		t.Error("unknown status accepted")
	}

	e := &OutboxEvent{Status: OutboxStatusProcessed}
	if !e.IsTerminal() || e.IsDeadLetter() {
		t.Errorf("processed terminal/dead = %v/%v", e.IsTerminal(), e.IsDeadLetter())
	}
	e.Status = OutboxStatusDead
	if !e.IsTerminal() || !e.IsDeadLetter() {
		t.Errorf("dead terminal/dead = %v/%v", e.IsTerminal(), e.IsDeadLetter())
	}
	e.Status = OutboxStatusPending
	if e.IsTerminal() || e.IsDeadLetter() {
		t.Errorf("pending terminal/dead = %v/%v", e.IsTerminal(), e.IsDeadLetter())
	}
	var nilEvent *OutboxEvent
	if nilEvent.IsTerminal() || nilEvent.IsDeadLetter() {
		t.Error("nil event helpers must be false")
	}
}

func TestNormalizeOutboxPayload(t *testing.T) {
	for _, raw := range []json.RawMessage{nil, {}, json.RawMessage("  "), json.RawMessage("null")} {
		got, err := NormalizeOutboxPayload(raw)
		if err != nil {
			t.Fatalf("NormalizeOutboxPayload(%q): %v", raw, err)
		}
		if string(got) != "{}" {
			t.Errorf("NormalizeOutboxPayload(%q) = %s, want {}", raw, got)
		}
	}

	got, err := NormalizeOutboxPayload(json.RawMessage(` { "b": 2, "a": [1, true] } `))
	if err != nil {
		t.Fatalf("NormalizeOutboxPayload object: %v", err)
	}
	var obj map[string]any
	if err := json.Unmarshal(got, &obj); err != nil {
		t.Fatalf("normalized payload invalid: %v", err)
	}
	if string(got) != `{"a":[1,true],"b":2}` {
		t.Errorf("normalized payload = %s", got)
	}

	for _, raw := range []string{`[]`, `"x"`, `123`, `true`, `{`, `{} {}`} {
		if _, err := NormalizeOutboxPayload(json.RawMessage(raw)); err == nil {
			t.Errorf("NormalizeOutboxPayload(%s) = nil error, want error", raw)
		}
	}

	oversized := `{"x":"` + strings.Repeat("a", MaxOutboxPayloadBytes) + `"}`
	if _, err := NormalizeOutboxPayload(json.RawMessage(oversized)); err == nil {
		t.Error("oversized payload accepted")
	}
}

func TestNormalizeOutboxDedupKey(t *testing.T) {
	if got, err := NormalizeOutboxDedupKey(nil); err != nil || got != nil {
		t.Fatalf("nil key = %v, %v", got, err)
	}
	blank := "   "
	if got, err := NormalizeOutboxDedupKey(&blank); err != nil || got != nil {
		t.Fatalf("blank key = %v, %v", got, err)
	}
	key := "  ride:1:completed  "
	got, err := NormalizeOutboxDedupKey(&key)
	if err != nil || got == nil || *got != "ride:1:completed" {
		t.Fatalf("trimmed key = %v, %v", got, err)
	}
	long := strings.Repeat("k", MaxOutboxDedupKeyLen+1)
	if _, err := NormalizeOutboxDedupKey(&long); err == nil {
		t.Error("oversized dedup key accepted")
	}
}

func TestOutboxBackoff(t *testing.T) {
	base := time.Second
	max := 5 * time.Second
	cases := []struct {
		attempts int
		want     time.Duration
	}{
		{0, time.Second},
		{1, time.Second},
		{2, 2 * time.Second},
		{3, 4 * time.Second},
		{4, 5 * time.Second},
		{5, 5 * time.Second},
		{60, 5 * time.Second},
	}
	for _, tc := range cases {
		if got := OutboxBackoff(tc.attempts, base, max); got != tc.want {
			t.Errorf("OutboxBackoff(%d) = %v, want %v", tc.attempts, got, tc.want)
		}
	}
	if got := OutboxBackoff(3, 0, 0); got != 4*time.Second {
		t.Errorf("default OutboxBackoff(3) = %v, want 4s", got)
	}
	if got := OutboxBackoff(2, 3*time.Second, time.Second); got != 3*time.Second {
		t.Errorf("max<base OutboxBackoff = %v, want base", got)
	}
}

func TestTruncateOutboxError(t *testing.T) {
	if got := TruncateOutboxError("short"); got != "short" {
		t.Errorf("short truncated: %q", got)
	}
	msg := strings.Repeat("é", MaxOutboxLastErrorLen)
	got := TruncateOutboxError(msg)
	if len(got) > MaxOutboxLastErrorLen || !strings.HasPrefix(msg, got) {
		t.Fatalf("truncated length %d invalid prefix", len(got))
	}
}
