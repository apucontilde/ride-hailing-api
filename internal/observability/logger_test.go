package observability

import (
	"bytes"
	"encoding/json"
	"log"
	"strings"
	"testing"
)

func TestLoggerTextAndJSONRedactSecrets(t *testing.T) {
	t.Run("text", func(t *testing.T) {
		var buf bytes.Buffer
		prev := log.Writer()
		prevFlags := log.Flags()
		log.SetOutput(&buf)
		log.SetFlags(0)
		t.Cleanup(func() {
			log.SetOutput(prev)
			log.SetFlags(prevFlags)
		})
		logger := NewLogger(LogFormatText)
		logger.Error("login failed", map[string]any{
			"request_id":  "req-1",
			"error":       "Authorization: Bearer supersecrettoken",
			"password":    "hunter2",
			"card_number": "4111111111111111",
		})
		out := buf.String()
		if !strings.HasPrefix(out, "[ERROR] login failed") {
			t.Fatalf("text output = %q", out)
		}
		if !strings.Contains(out, "request_id=req-1") {
			t.Fatalf("missing request_id: %q", out)
		}
		for _, leak := range []string{"supersecrettoken", "hunter2", "4111111111111111"} {
			if strings.Contains(out, leak) {
				t.Fatalf("text log leaked %q: %s", leak, out)
			}
		}
	})

	t.Run("json", func(t *testing.T) {
		var buf bytes.Buffer
		logger := NewLogger(LogFormatJSON)
		logger.SetOutput(&buf)
		logger.Info("request", map[string]any{
			"request_id": "req-2",
			"status":     200,
			"route":      "/api/v1/rides",
			"token":      "tok-secret",
			"note":       "password=hunter2",
		})
		var parsed map[string]any
		if err := json.Unmarshal(buf.Bytes(), &parsed); err != nil {
			t.Fatalf("invalid JSON log: %v (%s)", err, buf.String())
		}
		if parsed["level"] != "info" || parsed["msg"] != "request" || parsed["request_id"] != "req-2" {
			t.Errorf("json log fields = %#v", parsed)
		}
		if parsed["token"] != Redacted {
			t.Errorf("token = %#v, want %q", parsed["token"], Redacted)
		}
		if strings.Contains(buf.String(), "tok-secret") || strings.Contains(buf.String(), "hunter2") {
			t.Fatalf("json log leaked secret: %s", buf.String())
		}
	})
}

func TestLoggerNilSafe(t *testing.T) {
	var buf bytes.Buffer
	prev := log.Writer()
	prevFlags := log.Flags()
	log.SetOutput(&buf)
	log.SetFlags(0)
	t.Cleanup(func() {
		log.SetOutput(prev)
		log.SetFlags(prevFlags)
	})
	var logger *Logger
	logger.Info("nil-safe", map[string]any{"k": "v"})
	if !strings.Contains(buf.String(), "nil-safe") {
		t.Fatalf("nil logger wrote %q", buf.String())
	}
}
