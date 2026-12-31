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

func (r *routeFailureNavRepo) snap(lat, lng float64) model.SnapResult {
	return model.SnapResult{
		VertexID:  7,
		DistanceM: 12.5,
		Lat:       lat,
		Lng:       lng,
		Edge: routing.EdgeSnapResult{
			Valid: true, Lat: lat, Lng: lng, EdgeID: 1, Source: 7, Target: 8,
			SourceLat: lat, SourceLng: lng, TargetLat: lat, TargetLng: lng,
		},
	}
}

func (r *routeFailureNavRepo) Snap(lat, lng float64, _, _ string) (model.SnapResult, bool) {
	return r.snap(lat, lng), true
}

func (r *routeFailureNavRepo) SnapEdgeWithError(lat, lng float64, _, _ string) (model.SnapResult, bool, error) {
	return r.snap(lat, lng), true, nil
}

func (r *routeFailureNavRepo) RouteInRegion(_, _ string, _, _, _, _ float64) ([]repository.RouteResult, error) {
	return nil, r.err
}

func (r *routeFailureNavRepo) RouteInRegionEdges(_, _ string, _, _ routing.EdgeSnapResult) ([]repository.RouteResult, error) {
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
		"edge=1",
		"vertex=7",
		"dist=12.5m",
		"stops=1 [(9.93600,-84.05000)]",
	} {
		if !strings.Contains(cause, want) {
			t.Errorf("cause = %q, want it to contain %q", cause, want)
		}
	}
}

// routeSuccessNavRepo answers every waypoint with a covered edge snap and a
// snapped road polyline, so the handler writer's additive snapped_waypoints
// field can be asserted without a live database.
type routeSuccessNavRepo struct {
	covered bool
}

func (r *routeSuccessNavRepo) RegisteredRegions() ([]model.RegionRef, error) {
	return []model.RegionRef{{
		RegionID: "cr-sj",
		Level:    "state",
		Default:  true,
		BBox:     [4]float64{-180, -90, 180, 90},
	}}, nil
}

func (r *routeSuccessNavRepo) snap(lat, lng float64) model.SnapResult {
	projLat, projLng := lat+0.0001, lng+0.0001
	return model.SnapResult{
		VertexID: 1, DistanceM: 11.1, Lat: projLat, Lng: projLng,
		Edge: routing.EdgeSnapResult{
			Valid: true, Lat: projLat, Lng: projLng, EdgeID: 1, Source: 1, Target: 2,
			SourceLat: projLat, SourceLng: projLng, TargetLat: projLat, TargetLng: projLng,
		},
	}
}

func (r *routeSuccessNavRepo) Snap(lat, lng float64, _, _ string) (model.SnapResult, bool) {
	return r.snap(lat, lng), r.covered
}

func (r *routeSuccessNavRepo) SnapEdgeWithError(lat, lng float64, _, _ string) (model.SnapResult, bool, error) {
	return r.snap(lat, lng), r.covered, nil
}

func (r *routeSuccessNavRepo) RouteInRegion(_, _ string, _, _, _, _ float64) ([]repository.RouteResult, error) {
	return nil, routing.ErrNoRoute
}

func (r *routeSuccessNavRepo) RouteInRegionEdges(_, _ string, from, to routing.EdgeSnapResult) ([]repository.RouteResult, error) {
	return []repository.RouteResult{
		{NodeSeq: 0, Lat: from.Lat, Lng: from.Lng},
		{NodeSeq: 1, Lat: to.Lat, Lng: to.Lng, AggCost: 1000, DurationS: 90},
	}, nil
}

func TestNavigationRouteWriterIncludesSnappedWaypoints(t *testing.T) {
	gin.SetMode(gin.TestMode)
	nav := service.NewNavigationService(&routeSuccessNavRepo{covered: true})
	h := NewPlatformHandler(nav, nil, nil, nil, nil, 0, 0, 8)
	r := gin.New()
	r.GET("/api/v1/navigation/route", h.NavigationRoute)
	r.POST("/api/v1/navigation/route", h.NavigationWaypointRoute)

	t.Run("covered waypoints carry raw and snapped", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, "/api/v1/navigation/route", strings.NewReader(`{
			"pickup_lat": 9.9333, "pickup_lng": -84.0833,
			"dropoff_lat": 9.9450, "dropoff_lng": -84.0350,
			"stops": [{"lat": 9.9360, "lng": -84.0500}]
		}`))
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		if w.Code != http.StatusOK {
			t.Fatalf("status = %d body=%s", w.Code, w.Body.String())
		}
		var body struct {
			Polyline []struct {
				Lat float64 `json:"lat"`
				Lng float64 `json:"lng"`
			} `json:"polyline"`
			IsEstimate       bool `json:"is_estimate"`
			SnappedWaypoints []struct {
				RawLat     float64  `json:"raw_lat"`
				RawLng     float64  `json:"raw_lng"`
				SnappedLat *float64 `json:"snapped_lat"`
				SnappedLng *float64 `json:"snapped_lng"`
			} `json:"snapped_waypoints"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
			t.Fatalf("decode: %v body=%s", err, w.Body.String())
		}
		if body.IsEstimate {
			t.Fatal("covered route must not be estimate")
		}
		if len(body.Polyline) != 3 || body.Polyline[0].Lat == 9.9333 || body.Polyline[2].Lat == 9.9450 {
			t.Errorf("polyline = %+v, want snapped leg polyline (pickup, shared stop, dropoff) without raw pin anchors", body.Polyline)
		}
		if len(body.SnappedWaypoints) != 3 {
			t.Fatalf("snapped_waypoints = %+v, want pickup, stop, dropoff in order", body.SnappedWaypoints)
		}
		wantRaw := [][2]float64{{9.9333, -84.0833}, {9.9360, -84.05}, {9.9450, -84.035}}
		for i, want := range wantRaw {
			wp := body.SnappedWaypoints[i]
			if wp.RawLat != want[0] || wp.RawLng != want[1] {
				t.Errorf("snapped_waypoints[%d] raw = (%v,%v), want (%v,%v)", i, wp.RawLat, wp.RawLng, want[0], want[1])
			}
			if wp.SnappedLat == nil || wp.SnappedLng == nil {
				t.Errorf("snapped_waypoints[%d] missing snapped coords: %+v", i, wp)
			} else if *wp.SnappedLat == wp.RawLat && *wp.SnappedLng == wp.RawLng {
				t.Errorf("snapped_waypoints[%d] %+v must use the projected coords", i, wp)
			}
		}
	})

	t.Run("estimate omits nil snap fields", func(t *testing.T) {
		nav := service.NewNavigationService(&routeSuccessNavRepo{covered: false})
		h := NewPlatformHandler(nav, nil, nil, nil, nil, 0, 0, 8)
		r := gin.New()
		r.GET("/api/v1/navigation/route", h.NavigationRoute)
		req := httptest.NewRequest(http.MethodGet, "/api/v1/navigation/route?from_lat=9.9333&from_lng=-84.0833&to_lat=9.9450&to_lng=-84.0350", nil)
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		if w.Code != http.StatusOK {
			t.Fatalf("status = %d body=%s", w.Code, w.Body.String())
		}
		var raw struct {
			IsEstimate       bool                     `json:"is_estimate"`
			SnappedWaypoints []map[string]interface{} `json:"snapped_waypoints"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &raw); err != nil {
			t.Fatalf("decode: %v", err)
		}
		if !raw.IsEstimate || len(raw.SnappedWaypoints) != 2 {
			t.Fatalf("estimate response = %+v, want is_estimate with two waypoint records", raw)
		}
		for i, wp := range raw.SnappedWaypoints {
			if _, ok := wp["snapped_lat"]; ok {
				t.Errorf("estimate waypoint[%d] must omit snapped_lat: %+v", i, wp)
			}
			if _, ok := wp["snapped_lng"]; ok {
				t.Errorf("estimate waypoint[%d] must omit snapped_lng: %+v", i, wp)
			}
			if _, ok := wp["raw_lat"]; !ok {
				t.Errorf("estimate waypoint[%d] missing raw_lat: %+v", i, wp)
			}
		}
	})
}
