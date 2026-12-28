package observability

import (
	"strings"
	"testing"
)

func TestRegistryCountersGaugesHistogramsAndPrometheusText(t *testing.T) {
	r := NewRegistry()
	req := r.Counter("http_requests_total", "HTTP requests", "method", "route", "status")
	req.Inc(map[string]string{"method": "GET", "route": "/api/v1/rides/:id", "status": "200"})
	req.Inc(map[string]string{"status": "500", "method": "POST", "route": "/api/v1/rides"})

	g := r.Gauge("ws_connections", "Active local WebSocket connections", "role")
	g.Add(map[string]string{"role": "driver"}, 1)
	g.Add(map[string]string{"role": "driver"}, 1)
	g.Add(map[string]string{"role": "driver"}, -1)

	h := r.Histogram("http_request_duration_seconds", "Latency", []float64{0.1, 1}, "route")
	h.Observe(map[string]string{"route": "/api/v1/rides"}, 0.05)
	h.Observe(map[string]string{"route": "/api/v1/rides"}, 0.5)

	text := r.RenderPrometheus()
	for _, want := range []string{
		"# TYPE http_requests_total counter",
		`http_requests_total{method="GET",route="/api/v1/rides/:id",status="200"} 1`,
		`http_requests_total{method="POST",route="/api/v1/rides",status="500"} 1`,
		"# TYPE ws_connections gauge",
		`ws_connections{role="driver"} 1`,
		"# TYPE http_request_duration_seconds histogram",
		`http_request_duration_seconds_bucket{le="0.1",route="/api/v1/rides"} 1`,
		`http_request_duration_seconds_bucket{le="+Inf",route="/api/v1/rides"} 2`,
		`http_request_duration_seconds_count{route="/api/v1/rides"} 2`,
	} {
		if !strings.Contains(text, want) {
			t.Errorf("prometheus text missing %q:\n%s", want, text)
		}
	}
	if v, ok := r.SnapshotValue("http_requests_total", map[string]string{"method": "GET", "route": "/api/v1/rides/:id", "status": "200"}); !ok || v != 1 {
		t.Errorf("snapshot counter = %v ok=%v", v, ok)
	}
	if count, sum, ok := r.SnapshotHistogramCount("http_request_duration_seconds", map[string]string{"route": "/api/v1/rides"}); !ok || count != 2 || sum < 0.54 || sum > 0.56 {
		t.Errorf("snapshot histogram = count %d sum %v ok=%v", count, sum, ok)
	}
}

func TestRegistrySanitizesLabelsAndIgnoresInvalidNames(t *testing.T) {
	r := NewRegistry()
	c := r.Counter("auth_events_total", "Auth events", "error_code", "password")
	c.Inc(map[string]string{
		"error_code": "Bearer supersecrettoken",
		"password":   "hunter2",
	})
	text := r.RenderPrometheus()
	if strings.Contains(text, "supersecrettoken") || strings.Contains(text, "hunter2") {
		t.Fatalf("metric labels leaked secrets:\n%s", text)
	}
	if !strings.Contains(text, `error_code="`+Redacted+`"`) {
		t.Errorf("sensitive label value not redacted:\n%s", text)
	}
	bad := r.Counter("bad-name", "Bad", "x")
	if bad.family != nil {
		t.Fatal("invalid metric name should be ignored")
	}
	r.Reset()
	if got := r.RenderPrometheus(); got != "" {
		t.Errorf("Reset left metrics: %s", got)
	}
}
