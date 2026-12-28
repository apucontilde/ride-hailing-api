package middleware

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/gin-gonic/gin"

	"ride-hailing-api/internal/observability"
)

type captureSpanObserver struct {
	mu    sync.Mutex
	spans []observability.SpanData
}

func (c *captureSpanObserver) ObserveSpan(data observability.SpanData) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.spans = append(c.spans, data)
}

func newTestRuntime(t *testing.T, format string) (*observability.Runtime, *bytes.Buffer, *captureSpanObserver) {
	t.Helper()
	var buf bytes.Buffer
	logger := observability.NewLogger(format)
	logger.SetOutput(&buf)
	tracer := observability.NewTracer("test", 1.0)
	observer := &captureSpanObserver{}
	tracer.SetObserver(observer)
	rt := observability.NewRuntime(observability.Options{
		Logger:  logger,
		Tracer:  tracer,
		Metrics: observability.NewRegistry(),
	})
	return rt, &buf, observer
}

func TestRequestLoggerEmitsStructuredFieldsMetricsAndTracePropagation(t *testing.T) {
	gin.SetMode(gin.TestMode)
	rt, buf, observer := newTestRuntime(t, observability.LogFormatJSON)

	r := gin.New()
	r.Use(RequestLoggerWith(rt))
	r.Use(ErrorLoggerWith(rt))
	r.GET("/api/v1/test", func(c *gin.Context) {
		c.Set("user_id", "user-123")
		c.Set("role", "rider")
		c.Set("error_code", "INTERNAL")
		_ = c.Error(errors.New("provider failed Authorization: Bearer secret-tokenValue card 4111111111111111 password=hunter2"))
		c.JSON(http.StatusInternalServerError, gin.H{"error": gin.H{"code": "INTERNAL", "message": "failed"}})
	})

	req := httptest.NewRequest(http.MethodGet, "/api/v1/test?access_token=query-secret-token", nil)
	req.Header.Set("X-Request-ID", "req-abc")
	req.Header.Set(observability.TraceParentHeader, "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	lines := strings.Split(strings.TrimSpace(buf.String()), "\n")
	if len(lines) < 2 {
		t.Fatalf("expected request + error log lines, got: %s", buf.String())
	}
	var requestLog map[string]any
	var errorLog map[string]any
	for _, line := range lines {
		var parsed map[string]any
		if err := json.Unmarshal([]byte(line), &parsed); err != nil {
			t.Fatalf("invalid JSON log line: %v (%s)", err, line)
		}
		if parsed["msg"] == "request" {
			requestLog = parsed
		}
		if parsed["level"] == "error" {
			errorLog = parsed
		}
	}
	if requestLog == nil {
		t.Fatalf("missing request log: %s", buf.String())
	}
	wantFields := map[string]any{
		"request_id": "req-abc",
		"trace_id":   "4bf92f3577b34da6a3ce929d0e0e4736",
		"user_id":    "user-123",
		"role":       "rider",
		"route":      "/api/v1/test",
		"method":     "GET",
		"status":     float64(500),
		"error_code": "INTERNAL",
	}
	for k, want := range wantFields {
		if requestLog[k] != want {
			t.Errorf("request log %s = %#v, want %#v", k, requestLog[k], want)
		}
	}
	if _, ok := requestLog["latency_ms"].(float64); !ok {
		t.Errorf("request log latency_ms missing/non-numeric: %#v", requestLog["latency_ms"])
	}
	if errorLog == nil {
		t.Fatalf("missing error cause log: %s", buf.String())
	}
	if errorLog["request_id"] != "req-abc" || errorLog["trace_id"] != "4bf92f3577b34da6a3ce929d0e0e4736" {
		t.Errorf("error log correlation = %#v", errorLog)
	}
	for _, leak := range []string{"secret-tokenValue", "4111111111111111", "hunter2", "query-secret-token"} {
		if strings.Contains(buf.String(), leak) {
			t.Fatalf("logs leaked %q: %s", leak, buf.String())
		}
	}

	if len(observer.spans) != 1 {
		t.Fatalf("observed %d spans, want 1", len(observer.spans))
	}
	span := observer.spans[0]
	if span.TraceID != "4bf92f3577b34da6a3ce929d0e0e4736" || span.ParentSpanID != "00f067aa0ba902b7" {
		t.Errorf("span propagation = %+v", span)
	}
	if span.Attributes["http.route"] != "/api/v1/test" || span.Attributes["http.status_code"] != 500 {
		t.Errorf("span attributes = %#v", span.Attributes)
	}

	if v, ok := rt.Metrics().SnapshotValue("http_requests_total", map[string]string{"method": "GET", "route": "/api/v1/test", "status": "500"}); !ok || v != 1 {
		t.Errorf("http_requests_total = %v ok=%v", v, ok)
	}
	if v, ok := rt.Metrics().SnapshotValue("http_request_errors_total", map[string]string{"method": "GET", "route": "/api/v1/test", "status": "500", "error_code": "INTERNAL"}); !ok || v != 1 {
		t.Errorf("http_request_errors_total = %v ok=%v", v, ok)
	}
	if count, _, ok := rt.Metrics().SnapshotHistogramCount("http_request_duration_seconds", map[string]string{"method": "GET", "route": "/api/v1/test"}); !ok || count != 1 {
		t.Errorf("histogram count = %d ok=%v", count, ok)
	}
}

func TestMetricsHandlerGatingAndContent(t *testing.T) {
	gin.SetMode(gin.TestMode)
	rt, _, _ := newTestRuntime(t, observability.LogFormatText)
	rt.Metrics().Counter("seeded_total", "Seeded counter").Inc(nil)

	r := gin.New()
	r.GET("/metrics", MetricsHandler(rt, "scrape-secret"))

	req := httptest.NewRequest(http.MethodGet, "/metrics", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("no token status = %d, want 401", w.Code)
	}
	for _, h := range w.Header().Values("WWW-Authenticate") {
		if strings.Contains(h, "scrape-secret") {
			t.Fatalf("WWW-Authenticate leaked token: %q", h)
		}
	}

	req = httptest.NewRequest(http.MethodGet, "/metrics", nil)
	req.Header.Set("Authorization", "Bearer wrong-token")
	w = httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("wrong token status = %d, want 401", w.Code)
	}

	req = httptest.NewRequest(http.MethodGet, "/metrics", nil)
	req.Header.Set("Authorization", "Bearer scrape-secret")
	w = httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("valid token status = %d, want 200", w.Code)
	}
	if ct := w.Header().Get("Content-Type"); !strings.HasPrefix(ct, "text/plain") {
		t.Errorf("content-type = %q, want text/plain prometheus", ct)
	}
	if !strings.Contains(w.Body.String(), "seeded_total 1") {
		t.Errorf("metrics body missing seeded metric: %s", w.Body.String())
	}
	if strings.Contains(w.Body.String(), "scrape-secret") {
		t.Fatal("metrics body leaked token")
	}
}

func TestRequestLoggerJSONNeverLogsAuthorizationHeaderOrBody(t *testing.T) {
	gin.SetMode(gin.TestMode)
	rt, buf, _ := newTestRuntime(t, observability.LogFormatJSON)
	r := gin.New()
	r.Use(RequestLoggerWith(rt))
	r.POST("/api/v1/rider/payment-methods", func(c *gin.Context) {
		c.JSON(http.StatusCreated, gin.H{"ok": true})
	})
	req := httptest.NewRequest(http.MethodPost, "/api/v1/rider/payment-methods", strings.NewReader(`{"card_number":"4111111111111111","cvv":"123"}`))
	req.Header.Set("Authorization", "Bearer token-should-not-log")
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusCreated {
		t.Fatalf("status = %d", w.Code)
	}
	out := buf.String()
	for _, leak := range []string{"token-should-not-log", "4111111111111111", `"123"`} {
		if strings.Contains(out, leak) {
			t.Fatalf("request logger leaked %q: %s", leak, out)
		}
	}
}
