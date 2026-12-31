package tests

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"ride-hailing-api/internal/config"
	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
	"ride-hailing-api/internal/router"
	"ride-hailing-api/internal/routing"
	"ride-hailing-api/tests/testutil"
)

// largeNavigationRepo returns a polyline long enough to cross the 2048-byte
// compression threshold, exercising the real GET /api/v1/navigation/route
// handler through the production middleware chain (api_plans/STATUS.md [perf] G1-G3).
type largeNavigationRepo struct {
	points []repository.RouteResult
}

func (m largeNavigationRepo) RegisteredRegions() ([]model.RegionRef, error) {
	return []model.RegionRef{{
		RegionID: "cr-sj",
		Level:    "state",
		Default:  true,
		BBox:     [4]float64{-180, -90, 180, 90},
	}}, nil
}

func (m largeNavigationRepo) Snap(lat, lng float64, _, _ string) (model.SnapResult, bool) {
	return model.SnapResult{
		VertexID: 1, DistanceM: 0, Lat: lat, Lng: lng,
		Edge: routing.EdgeSnapResult{
			Valid: true, Lat: lat, Lng: lng, EdgeID: 1, Source: 1, Target: 2,
			SourceLat: lat, SourceLng: lng, TargetLat: lat, TargetLng: lng,
		},
	}, true
}

func (m largeNavigationRepo) SnapEdgeWithError(lat, lng float64, datasource, regionID string) (model.SnapResult, bool, error) {
	snap, ok := m.Snap(lat, lng, datasource, regionID)
	return snap, ok, nil
}

func (m largeNavigationRepo) RouteInRegion(_, _ string, _, _, _, _ float64) ([]repository.RouteResult, error) {
	return m.points, nil
}

func (m largeNavigationRepo) RouteInRegionEdges(_, _ string, _, _ routing.EdgeSnapResult) ([]repository.RouteResult, error) {
	return m.points, nil
}

func newLargeRouteTestServer(t *testing.T) *testutil.TestServer {
	t.Helper()
	cfg := config.Load()
	cfg.RateLimitRegister = 9999
	cfg.RateLimitLogin = 9999
	cfg.RateLimitGeneral = 9999
	cfg.RateLimitRide = 9999
	cfg.Auth.DevIssueCodes = true

	points := make([]repository.RouteResult, 0, 400)
	for i := 0; i < 400; i++ {
		points = append(points, repository.RouteResult{
			NodeID:  i + 1,
			NodeSeq: i,
			Cost:    10,
			AggCost: float64((i + 1) * 10),
			Lat:     9.93 + float64(i)*0.0001,
			Lng:     -84.08 - float64(i)*0.0001,
		})
	}

	userRepo := testutil.NewMockUserRepo()
	rideRepo := testutil.NewMockRideRepo()
	geoRepo := testutil.NewStrictMockGeoRepo()
	placesRepo := testutil.NewMockPlacesRepo()
	deviceRepo := testutil.NewMockDeviceTokenRepo()
	feedbackRepo := testutil.NewMockFeedbackRepo()
	earningsRepo := testutil.NewMockEarningsRepo()
	promotionsRepo := testutil.NewMockPromotionRepo()

	r := router.SetupWithRepos(cfg, userRepo, rideRepo, geoRepo, largeNavigationRepo{points: points}, placesRepo, nil,
		router.WithDeviceTokenRepository(deviceRepo),
		router.WithFeedbackRepository(feedbackRepo),
		router.WithFareRepository(testutil.NewMockFareRepo()),
		router.WithEarningsRepository(earningsRepo),
		router.WithPromotionRepository(promotionsRepo),
	)

	srv := &testutil.TestServer{
		Server:     httptest.NewServer(r),
		Config:     cfg,
		AuthTokens: make(map[string]string),
		UserRepo:   userRepo,
		RideRepo:   rideRepo,
		GeoRepo:    geoRepo,
		PlacesRepo: placesRepo,
	}
	t.Cleanup(srv.Close)
	return srv
}

func rawGet(t *testing.T, baseURL, path, token string, headers map[string]string) (*http.Response, []byte) {
	t.Helper()
	req, err := http.NewRequest(http.MethodGet, baseURL+path, nil)
	if err != nil {
		t.Fatalf("new request: %v", err)
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	// DisableCompression keeps Go's automatic Accept-Encoding / transparent
	// gunzip out of the assertions.
	client := &http.Client{Transport: &http.Transport{DisableCompression: true}}
	resp, err := client.Do(req)
	if err != nil {
		t.Fatalf("GET %s: %v", path, err)
	}
	defer func() { _ = resp.Body.Close() }()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("read GET %s: %v", path, err)
	}
	return resp, body
}

func decompressGzip(t *testing.T, body []byte) []byte {
	t.Helper()
	zr, err := gzip.NewReader(bytes.NewReader(body))
	if err != nil {
		t.Fatalf("gzip.NewReader: %v", err)
	}
	defer func() { _ = zr.Close() }()
	out, err := io.ReadAll(zr)
	if err != nil {
		t.Fatalf("gzip read: %v", err)
	}
	return out
}

func TestNavigationRouteCompressionContract(t *testing.T) {
	srv := newLargeRouteTestServer(t)

	regResp := srv.DoRequest("POST", "/api/v1/auth/register", "", map[string]string{
		"email":    "compression-rider@example.com",
		"phone":    "123450001",
		"password": "password123",
	})
	if regResp.StatusCode != http.StatusCreated && regResp.StatusCode != http.StatusOK {
		t.Fatalf("register status = %d, want 201/200 (body=%s)", regResp.StatusCode, regResp.Body)
	}
	srv.LoginAsRider("compression-rider@example.com", "password123")
	token := srv.AuthTokens["rider"]
	if token == "" {
		t.Fatal("empty rider token after login")
	}

	routePath := "/api/v1/navigation/route?from_lat=9.93&from_lng=-84.08&to_lat=9.94&to_lng=-84.07"

	// G1/G3: the polyline is above the threshold and gzip-encoded when asked;
	// decompressed bytes are byte-identical to the identity response.
	plainResp, plainBody := rawGet(t, srv.URL, routePath, token, nil)
	if plainResp.StatusCode != http.StatusOK {
		t.Fatalf("plain route status = %d, want 200 (body=%s)", plainResp.StatusCode, plainBody)
	}
	if len(plainBody) < 2048 {
		t.Fatalf("plain polyline body = %d bytes, want >= 2048", len(plainBody))
	}
	var decoded map[string]interface{}
	if err := json.Unmarshal(plainBody, &decoded); err != nil {
		t.Fatalf("plain route is not JSON: %v", err)
	}
	if poly, ok := decoded["polyline"].([]interface{}); !ok || len(poly) < 400 {
		t.Fatalf("plain polyline has fewer than 400 points: %v", decoded["polyline"])
	}
	if enc := plainResp.Header.Get("Content-Encoding"); enc != "" {
		t.Fatalf("plain route Content-Encoding = %q, want empty", enc)
	}
	if vary := plainResp.Header.Get("Vary"); !strings.Contains(vary, "Accept-Encoding") {
		t.Fatalf("plain route Vary = %q, want Accept-Encoding", vary)
	}

	gzResp, gzBody := rawGet(t, srv.URL, routePath, token, map[string]string{"Accept-Encoding": "gzip"})
	if gzResp.StatusCode != http.StatusOK {
		t.Fatalf("gzip route status = %d, want 200", gzResp.StatusCode)
	}
	if enc := gzResp.Header.Get("Content-Encoding"); enc != "gzip" {
		t.Fatalf("gzip route Content-Encoding = %q, want gzip", enc)
	}
	if vary := gzResp.Header.Get("Vary"); !strings.Contains(vary, "Accept-Encoding") {
		t.Fatalf("gzip route Vary = %q, want Accept-Encoding", vary)
	}
	if got := decompressGzip(t, gzBody); !bytes.Equal(got, plainBody) {
		t.Fatalf("decompressed route body differs from identity body (got %d bytes, plain %d)", len(got), len(plainBody))
	}
	if len(gzBody) >= len(plainBody) {
		t.Fatalf("compressed route %d bytes is not smaller than identity %d", len(gzBody), len(plainBody))
	}

	// G1/G2: a small public response stays uncompressed even under gzip
	// negotiation, and non-negotiating clients never get a gzip body.
	versionPath := "/api/v1/version"
	smallPlainResp, smallPlainBody := rawGet(t, srv.URL, versionPath, "", nil)
	if smallPlainResp.StatusCode != http.StatusOK {
		t.Fatalf("plain version status = %d, want 200", smallPlainResp.StatusCode)
	}
	if len(smallPlainBody) >= 2048 {
		t.Fatalf("version body = %d bytes, expected below threshold", len(smallPlainBody))
	}
	smallGzResp, smallGzBody := rawGet(t, srv.URL, versionPath, "", map[string]string{"Accept-Encoding": "gzip"})
	if enc := smallGzResp.Header.Get("Content-Encoding"); enc != "" {
		t.Fatalf("small gzip-negotiated Content-Encoding = %q, want empty", enc)
	}
	if vary := smallGzResp.Header.Get("Vary"); !strings.Contains(vary, "Accept-Encoding") {
		t.Fatalf("small Vary = %q, want Accept-Encoding", vary)
	}
	if !bytes.Equal(smallPlainBody, smallGzBody) {
		t.Fatalf("small response body changed under gzip negotiation")
	}

	noGzResp, noGzBody := rawGet(t, srv.URL, routePath, token, map[string]string{"Accept-Encoding": "identity"})
	if enc := noGzResp.Header.Get("Content-Encoding"); enc != "" {
		t.Fatalf("non-negotiating route Content-Encoding = %q, want empty", enc)
	}
	if !bytes.Equal(noGzBody, plainBody) {
		t.Fatalf("non-negotiating route body differs from identity body")
	}

	// G3/errors: validation errors keep their status/error envelope and are
	// never compressed for negotiating or non-negotiating clients.
	errPath := "/api/v1/navigation/route?from_lat=abc&from_lng=def"
	errPlainResp, errPlainBody := rawGet(t, srv.URL, errPath, token, nil)
	errGzResp, errGzBody := rawGet(t, srv.URL, errPath, token, map[string]string{"Accept-Encoding": "gzip"})
	for name, pair := range map[string]struct {
		resp *http.Response
		body []byte
	}{"plain": {errPlainResp, errPlainBody}, "gzip-negotiated": {errGzResp, errGzBody}} {
		if pair.resp.StatusCode != http.StatusUnprocessableEntity {
			t.Fatalf("%s validation status = %d, want 422", name, pair.resp.StatusCode)
		}
		if enc := pair.resp.Header.Get("Content-Encoding"); enc != "" {
			t.Fatalf("%s validation Content-Encoding = %q, want empty", name, enc)
		}
		if !strings.Contains(string(pair.body), `"code":"VALIDATION_ERROR"`) {
			t.Fatalf("%s validation body = %s, want VALIDATION_ERROR envelope", name, pair.body)
		}
	}
	if !bytes.Equal(errPlainBody, errGzBody) {
		t.Fatal("validation error body differs between negotiating and non-negotiating clients")
	}
}
