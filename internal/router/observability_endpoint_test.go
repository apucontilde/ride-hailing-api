package router

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"

	"ride-hailing-api/internal/config"
	"ride-hailing-api/internal/observability"
)

func TestMetricsEndpointGatedByConfigAndToken(t *testing.T) {
	gin.SetMode(gin.TestMode)

	// Disabled by default -> route is not registered.
	disabled := SetupWithRepos(&config.Config{}, nil, nil, nil, nil, nil, nil)
	for _, ri := range disabled.Routes() {
		if ri.Path == "/metrics" {
			t.Fatal("/metrics must not be registered when METRICS_ENABLED=false")
		}
	}

	reg := observability.NewRegistry()
	reg.Counter("seeded_metric_total", "seeded").Inc(nil)
	rt := observability.NewRuntime(observability.Options{
		LogFormat:        observability.LogFormatText,
		TraceSampleRatio: 0,
		Metrics:          reg,
	})
	enabled := SetupWithRepos(&config.Config{
		MetricsEnabled:   true,
		MetricsToken:     "scrape-secret",
		TraceSampleRatio: 0,
	}, nil, nil, nil, nil, nil, nil, WithObservabilityRuntime(rt))

	req := httptest.NewRequest(http.MethodGet, "/metrics", nil)
	w := httptest.NewRecorder()
	enabled.ServeHTTP(w, req)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("unauthorized /metrics status = %d, want 401", w.Code)
	}

	req = httptest.NewRequest(http.MethodGet, "/metrics", nil)
	req.Header.Set("Authorization", "Bearer scrape-secret")
	w = httptest.NewRecorder()
	enabled.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("authorized /metrics status = %d body=%s", w.Code, w.Body.String())
	}
	if !strings.Contains(w.Body.String(), "seeded_metric_total 1") {
		t.Fatalf("metrics body missing seeded metric: %s", w.Body.String())
	}

	// Audit query route is registered (strict authz is enforced in handler).
	var auditRoute bool
	for _, ri := range enabled.Routes() {
		if ri.Method == http.MethodGet && ri.Path == "/api/v1/admin/audit-logs" {
			auditRoute = true
		}
	}
	if !auditRoute {
		t.Fatal("GET /api/v1/admin/audit-logs route not registered")
	}
}
