package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
	"ride-hailing-api/internal/routing"
	"ride-hailing-api/internal/service"
)

type routeFailureNavRepo struct {
	err error
}

func (r *routeFailureNavRepo) RegisteredRegions() ([]model.RegionRef, error) {
	return []model.RegionRef{{
		RegionID: "cr-sj",
		Level:    "state",
		Default:  true,
		BBox:     [4]float64{-180, -90, 180, 90},
	}}, nil
}

func (r *routeFailureNavRepo) Snap(lat, lng float64, _, _ string) (model.SnapResult, bool) {
	return model.SnapResult{VertexID: 7, DistanceM: 12.5, Lat: lat, Lng: lng}, true
}

func (r *routeFailureNavRepo) RouteInRegion(_, _ string, _, _, _, _ float64) ([]repository.RouteResult, error) {
	return nil, r.err
}

// A hard leg failure answers the generic public 500 envelope, while the full
// cause (leg index, region/datasource, snapped vertex IDs/distances, request
// waypoints) stays attached to c.Errors for the server log only.
func TestNavigationWaypointRouteHardFailureAttachesCauseContext(t *testing.T) {
	gin.SetMode(gin.TestMode)
	nav := service.NewNavigationService(&routeFailureNavRepo{err: routing.ErrNoRoute})
	h := NewPlatformHandler(nav, nil, nil, nil, nil, 0, 0, 8)

	var attached []string
	r := gin.New()
	r.POST("/api/v1/navigation/route", func(c *gin.Context) {
		h.NavigationWaypointRoute(c)
		for _, ginErr := range c.Errors {
			attached = append(attached, ginErr.Error())
		}
	})

	body := `{
		"pickup_lat": 9.9333, "pickup_lng": -84.0833,
		"dropoff_lat": 9.9450, "dropoff_lng": -84.0350,
		"stops": [{"lat": 9.9360, "lng": -84.0500}]
	}`
	req := httptest.NewRequest(http.MethodPost, "/api/v1/navigation/route", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d, want 500 (body=%s)", w.Code, w.Body.String())
	}
	var envelope struct {
		Error struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &envelope); err != nil {
		t.Fatalf("decode error envelope: %v (body=%s)", err, w.Body.String())
	}
	if envelope.Error.Code != "INTERNAL" || envelope.Error.Message != "failed to calculate route" {
		t.Fatalf("error = %+v, want INTERNAL / generic route message", envelope.Error)
	}
	for _, leak := range []string{"itinerary leg", "vertex=", routing.ErrNoRoute.Error()} {
		if strings.Contains(w.Body.String(), leak) {
			t.Errorf("public body leaked cause %q: %s", leak, w.Body.String())
		}
	}

	if len(attached) == 0 {
		t.Fatal("hard route failure must attach a cause via c.Error for the server log")
	}
	cause := attached[0]
	for _, want := range []string{
		"waypoint route failed",
		"itinerary leg 1/2",
		"route in region \"cr-sj\"",
		"datasource=\"\"",
		"vertex=7",
		"dist=12.5m",
		"stops=1 [(9.93600,-84.05000)]",
	} {
		if !strings.Contains(cause, want) {
			t.Errorf("cause = %q, want it to contain %q", cause, want)
		}
	}
}
