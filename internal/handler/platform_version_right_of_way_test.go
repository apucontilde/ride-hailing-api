package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"

	"ride-hailing-api/internal/config"
	"ride-hailing-api/internal/features"
)

// /api/v1/version must expose the additive global routing_right_of_way flag.
func TestVersionExposesRoutingRightOfWayFlag(t *testing.T) {
	gin.SetMode(gin.TestMode)
	h := &PlatformHandler{}
	h.SetFeatureFlags(features.NewFlags(config.FeatureFlags{RoutingRightOfWayEnabled: true}))
	r := gin.New()
	r.GET("/api/v1/version", h.Version)

	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/v1/version", nil)
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 (body=%s)", w.Code, w.Body.String())
	}
	var payload struct {
		Features map[string]features.FeatureState `json:"features"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode version payload: %v", err)
	}
	state, ok := payload.Features[features.FeatureRoutingRightOfWay]
	if !ok {
		t.Fatalf("version features missing %q: %s", features.FeatureRoutingRightOfWay, w.Body.String())
	}
	if !state.Enabled {
		t.Errorf("features.%s.enabled = false, want true", features.FeatureRoutingRightOfWay)
	}
}
