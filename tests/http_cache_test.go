package tests

import (
	"bytes"
	"io"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"

	"ride-hailing-api/internal/config"
	"ride-hailing-api/internal/router"
	"ride-hailing-api/tests/testutil"
)

var httpCacheStrongETag = regexp.MustCompile(`^"[0-9a-f]{64}"$`)

func httpCacheDo(t *testing.T, method, url, token string, body []byte, headers map[string]string) (*http.Response, []byte) {
	t.Helper()
	var reader io.Reader
	if body != nil {
		reader = bytes.NewReader(body)
	}
	req, err := http.NewRequest(method, url, reader)
	if err != nil {
		t.Fatalf("new request %s %s: %v", method, url, err)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	client := &http.Client{Transport: &http.Transport{DisableCompression: true}}
	resp, err := client.Do(req)
	if err != nil {
		t.Fatalf("%s %s: %v", method, url, err)
	}
	defer func() { _ = resp.Body.Close() }()
	respBody, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("read %s %s: %v", method, url, err)
	}
	return resp, respBody
}

func httpCacheHeaderHasToken(header, token string) bool {
	for _, part := range strings.Split(header, ",") {
		if strings.EqualFold(strings.TrimSpace(part), token) {
			return true
		}
	}
	return false
}

func newHTTPCacheTestServer(t *testing.T, mutate func(*config.Config)) *testutil.TestServer {
	t.Helper()
	cfg := config.Load()
	cfg.RateLimitRegister = 9999
	cfg.RateLimitLogin = 9999
	cfg.RateLimitGeneral = 9999
	cfg.RateLimitRide = 9999
	cfg.Auth.DevIssueCodes = true
	if mutate != nil {
		mutate(cfg)
	}
	userRepo := testutil.NewMockUserRepo()
	rideRepo := testutil.NewMockRideRepo()
	geoRepo := testutil.NewMockGeoRepo()
	placesRepo := testutil.NewMockPlacesRepo()
	deviceRepo := testutil.NewMockDeviceTokenRepo()
	feedbackRepo := testutil.NewMockFeedbackRepo()
	earningsRepo := testutil.NewMockEarningsRepo()
	promotionsRepo := testutil.NewMockPromotionRepo()

	r := router.SetupWithRepos(cfg, userRepo, rideRepo, geoRepo, testutil.NewMockNavigationRepo(), placesRepo, nil,
		router.WithDeviceTokenRepository(deviceRepo),
		router.WithFeedbackRepository(feedbackRepo),
		router.WithFareRepository(testutil.NewMockFareRepo()),
		router.WithEarningsRepository(earningsRepo),
		router.WithPromotionRepository(promotionsRepo),
	)
	srv := &testutil.TestServer{
		Server:         httptest.NewServer(r),
		Config:         cfg,
		AuthTokens:     make(map[string]string),
		UserRepo:       userRepo,
		RideRepo:       rideRepo,
		GeoRepo:        geoRepo,
		PlacesRepo:     placesRepo,
		DeviceRepo:     deviceRepo,
		FeedbackRepo:   feedbackRepo,
		EarningsRepo:   earningsRepo,
		PromotionsRepo: promotionsRepo,
	}
	t.Cleanup(srv.Close)
	return srv
}

// G1/G2/G5 end-to-end on a real opt-in route: strong ETag, conditional 304
// with no body, stale validator never 304s changed content, and normal traffic
// stays byte-identical.
func TestHTTPCacheRiderProfileConditionalAndChange(t *testing.T) {
	const (
		email = "rider.httpcache.profile@test.com"
		phone = "+7907123001"
	)
	token := registerAndLogin(t, email, phone)

	first, firstBody := httpCacheDo(t, http.MethodGet, ts.URL+"/api/v1/rider/me", token, nil, nil)
	if first.StatusCode != http.StatusOK {
		t.Fatalf("profile status = %d, want 200 (body=%s)", first.StatusCode, firstBody)
	}
	if got := first.Header.Get("Cache-Control"); got != "private, no-cache" {
		t.Fatalf("profile Cache-Control = %q, want private, no-cache", got)
	}
	etag := first.Header.Get("ETag")
	if !httpCacheStrongETag.MatchString(etag) {
		t.Fatalf("profile ETag = %q, want strong quoted sha256", etag)
	}
	if got := first.Header.Get("Last-Modified"); got != "" {
		t.Fatalf("profile Last-Modified = %q, want empty", got)
	}
	if !bytes.Contains(firstBody, []byte(email)) || !bytes.Contains(firstBody, []byte(`"updated_at"`)) {
		t.Fatalf("profile body missing email/updated_at: %s", firstBody)
	}

	notModified, body304 := httpCacheDo(t, http.MethodGet, ts.URL+"/api/v1/rider/me", token, nil, map[string]string{
		"If-None-Match": etag,
	})
	if notModified.StatusCode != http.StatusNotModified {
		t.Fatalf("conditional profile status = %d, want 304 (body=%s)", notModified.StatusCode, body304)
	}
	if len(body304) != 0 {
		t.Fatalf("304 body = %q, want empty", body304)
	}
	if got := notModified.Header.Get("ETag"); got != etag {
		t.Fatalf("304 ETag = %q, want %q", got, etag)
	}
	if got := notModified.Header.Get("Cache-Control"); got != "private, no-cache" {
		t.Fatalf("304 Cache-Control = %q, want private, no-cache", got)
	}

	weak304, weakBody := httpCacheDo(t, http.MethodGet, ts.URL+"/api/v1/rider/me", token, nil, map[string]string{
		"If-None-Match": "W/" + etag,
	})
	if weak304.StatusCode != http.StatusNotModified || len(weakBody) != 0 {
		t.Fatalf("weak conditional status=%d bodyLen=%d, want 304/0", weak304.StatusCode, len(weakBody))
	}

	// Stale validator returns the full unchanged representation.
	stale, staleBody := httpCacheDo(t, http.MethodGet, ts.URL+"/api/v1/rider/me", token, nil, map[string]string{
		"If-None-Match": `"stale-validator"`,
	})
	if stale.StatusCode != http.StatusOK {
		t.Fatalf("stale status = %d, want 200", stale.StatusCode)
	}
	if !bytes.Equal(staleBody, firstBody) {
		t.Fatalf("stale body differs from unconditional body")
	}

	// Changing the row changes the representation and validator; the old
	// validator must yield 200 with the new body, never 304.
	update := ts.DoRequest("PUT", "/api/v1/rider/me", token, map[string]string{
		"first_name": "CacheUpdated",
		"last_name":  "Rider",
		"photo_url":  "",
	})
	update.AssertStatus(t, http.StatusOK)
	if got := update.Header.Get("Cache-Control"); got != "no-store" {
		t.Fatalf("PUT profile Cache-Control = %q, want no-store", got)
	}
	if got := update.Header.Get("ETag"); got != "" {
		t.Fatalf("PUT profile ETag = %q, want empty", got)
	}

	changed, changedBody := httpCacheDo(t, http.MethodGet, ts.URL+"/api/v1/rider/me", token, nil, map[string]string{
		"If-None-Match": etag,
	})
	if changed.StatusCode != http.StatusOK {
		t.Fatalf("changed profile status = %d, want 200 (body=%s)", changed.StatusCode, changedBody)
	}
	newETag := changed.Header.Get("ETag")
	if newETag == etag || !httpCacheStrongETag.MatchString(newETag) {
		t.Fatalf("changed ETag = %q, want new strong validator different from %q", newETag, etag)
	}
	if !bytes.Contains(changedBody, []byte("CacheUpdated")) {
		t.Fatalf("changed body does not contain updated name: %s", changedBody)
	}
	again304, againBody := httpCacheDo(t, http.MethodGet, ts.URL+"/api/v1/rider/me", token, nil, map[string]string{
		"If-None-Match": newETag,
	})
	if again304.StatusCode != http.StatusNotModified || len(againBody) != 0 {
		t.Fatalf("new validator status=%d bodyLen=%d, want 304/0", again304.StatusCode, len(againBody))
	}
}

// D3: the larger per-user payloads opt in end-to-end, including history and
// driver earnings/profile.
func TestHTTPCacheHistoryRatingsAndDriverPayloads(t *testing.T) {
	const (
		riderEmail  = "rider.httpcache.history@test.com"
		driverEmail = "driver.httpcache.history@test.com"
	)
	riderToken := registerAndLogin(t, riderEmail, "+7907123011")
	driverToken := registerDriver(t, driverEmail, "+7907123012")

	cases := []struct {
		name  string
		path  string
		token string
	}{
		{"rider history", "/api/v1/rides/history", riderToken},
		{"rider ratings", "/api/v1/rider/ratings", riderToken},
		{"driver history", "/api/v1/driver/rides/history", driverToken},
		{"driver ratings", "/api/v1/driver/ratings", driverToken},
		{"driver me", "/api/v1/driver/me", driverToken},
		{"driver earnings", "/api/v1/driver/me/earnings", driverToken},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			resp, body := httpCacheDo(t, http.MethodGet, ts.URL+tc.path, tc.token, nil, nil)
			if resp.StatusCode != http.StatusOK {
				t.Fatalf("%s status = %d, want 200 (body=%s)", tc.path, resp.StatusCode, body)
			}
			if got := resp.Header.Get("Cache-Control"); got != "private, no-cache" {
				t.Fatalf("%s Cache-Control = %q, want private, no-cache", tc.path, got)
			}
			etag := resp.Header.Get("ETag")
			if !httpCacheStrongETag.MatchString(etag) {
				t.Fatalf("%s ETag = %q, want strong validator", tc.path, etag)
			}
			cond, condBody := httpCacheDo(t, http.MethodGet, ts.URL+tc.path, tc.token, nil, map[string]string{
				"If-None-Match": etag,
			})
			if cond.StatusCode != http.StatusNotModified || len(condBody) != 0 {
				t.Fatalf("%s conditional status=%d bodyLen=%d, want 304/0", tc.path, cond.StatusCode, len(condBody))
			}
		})
	}
}

// D2/D4/G3/G6: auth and errors are no-store, excluded realtime routes never
// 304, and CORS exposes ETag/Cache-Control (including the preflight expose
// header populated by the router).
func TestHTTPCacheAuthErrorsRealtimeAndCORS(t *testing.T) {
	const (
		email = "rider.httpcache.cors@test.com"
		phone = "+7907123021"
	)
	token := registerAndLogin(t, email, phone)

	// Auth responses are mandatory no-store, on both error and success.
	loginErr, loginErrBody := httpCacheDo(t, http.MethodPost, ts.URL+"/api/v1/auth/login", "",
		[]byte(`{"email":"missing.httpcache@test.com","password":"wrong-password"}`), nil)
	if loginErr.StatusCode < 400 {
		t.Fatalf("invalid login status = %d, want 4xx (body=%s)", loginErr.StatusCode, loginErrBody)
	}
	if got := loginErr.Header.Get("Cache-Control"); got != "no-store" {
		t.Fatalf("login error Cache-Control = %q, want no-store", got)
	}
	if got := loginErr.Header.Get("ETag"); got != "" {
		t.Fatalf("login error ETag = %q, want empty", got)
	}
	loginOK, loginOKBody := httpCacheDo(t, http.MethodPost, ts.URL+"/api/v1/auth/login", "",
		[]byte(`{"email":"`+email+`","password":"SecurePass1"}`), nil)
	if loginOK.StatusCode != http.StatusOK {
		t.Fatalf("login success status = %d, want 200 (body=%s)", loginOK.StatusCode, loginOKBody)
	}
	if got := loginOK.Header.Get("Cache-Control"); got != "no-store" {
		t.Fatalf("login success Cache-Control = %q, want no-store", got)
	}

	// Error envelope on an opt-in path stays no-store and never answers 304.
	missingRide := "/api/v1/rides/00000000-0000-4000-8000-000000000000"
	notFound, notFoundBody := httpCacheDo(t, http.MethodGet, ts.URL+missingRide, token, nil, map[string]string{
		"If-None-Match": `*`,
	})
	if notFound.StatusCode != http.StatusNotFound {
		t.Fatalf("missing ride status = %d, want 404 (body=%s)", notFound.StatusCode, notFoundBody)
	}
	if got := notFound.Header.Get("Cache-Control"); got != "no-store" {
		t.Fatalf("404 Cache-Control = %q, want no-store", got)
	}
	if got := notFound.Header.Get("ETag"); got != "" {
		t.Fatalf("404 ETag = %q, want empty", got)
	}
	if !bytes.Contains(notFoundBody, []byte(`"code":"NOT_FOUND"`)) {
		t.Fatalf("404 body = %s, want standard error envelope", notFoundBody)
	}

	// Polled realtime/state paths keep no-store and ignore validators.
	for _, path := range []string{
		"/api/v1/rides/current",
		"/api/v1/geo/nearby-drivers?lat=9.93&lng=-84.08",
		"/api/v1/estimates/eta?lat=9.93&lng=-84.08",
	} {
		resp, body := httpCacheDo(t, http.MethodGet, ts.URL+path, token, nil, map[string]string{
			"If-None-Match": `*`,
		})
		if resp.StatusCode == http.StatusNotModified {
			t.Fatalf("%s answered 304 despite exclusion", path)
		}
		if got := resp.Header.Get("Cache-Control"); got != "no-store" {
			t.Fatalf("%s Cache-Control = %q, want no-store (status=%d body=%s)", path, got, resp.StatusCode, body)
		}
		if got := resp.Header.Get("ETag"); got != "" {
			t.Fatalf("%s ETag = %q, want empty", path, got)
		}
	}

	// G4: CORS normal response advertises ETag and Cache-Control as exposed.
	corsResp, _ := httpCacheDo(t, http.MethodGet, ts.URL+"/api/v1/rider/me", token, nil, map[string]string{
		"Origin": "http://localhost:8092",
	})
	expose := corsResp.Header.Get("Access-Control-Expose-Headers")
	for _, header := range []string{"ETag", "Cache-Control", "Content-Length"} {
		if !httpCacheHeaderHasToken(expose, header) {
			t.Fatalf("Access-Control-Expose-Headers = %q, missing %s", expose, header)
		}
	}

	// Preflight also advertises the exposed headers and permits If-None-Match.
	preflight, _ := httpCacheDo(t, http.MethodOptions, ts.URL+"/api/v1/rider/me", "", nil, map[string]string{
		"Origin":                         "http://localhost:8092",
		"Access-Control-Request-Method":  "GET",
		"Access-Control-Request-Headers": "authorization,if-none-match",
	})
	if preflight.StatusCode != http.StatusNoContent {
		t.Fatalf("preflight status = %d, want 204", preflight.StatusCode)
	}
	preflightExpose := preflight.Header.Get("Access-Control-Expose-Headers")
	for _, header := range []string{"ETag", "Cache-Control"} {
		if !httpCacheHeaderHasToken(preflightExpose, header) {
			t.Fatalf("preflight Access-Control-Expose-Headers = %q, missing %s", preflightExpose, header)
		}
	}
	allowHeaders := preflight.Header.Get("Access-Control-Allow-Headers")
	for _, header := range []string{"Authorization", "If-None-Match"} {
		if !httpCacheHeaderHasToken(allowHeaders, header) {
			t.Fatalf("preflight Access-Control-Allow-Headers = %q, missing %s", allowHeaders, header)
		}
	}
}

// G3/G6 end-to-end: a real 429 from the production router carries no-store,
// Retry-After and X-RateLimit-* and is never replayable from a cache.
func TestHTTPCacheRateLimited429Contract(t *testing.T) {
	srv := newHTTPCacheTestServer(t, func(cfg *config.Config) {
		cfg.RateLimitLogin = 1
	})
	body := []byte(`{"email":"nobody.httpcache@test.com","password":"wrong-password"}`)

	first, firstBody := httpCacheDo(t, http.MethodPost, srv.URL+"/api/v1/auth/login", "", body, nil)
	if first.StatusCode != http.StatusUnauthorized {
		t.Fatalf("first login status = %d, want 401 (body=%s)", first.StatusCode, firstBody)
	}
	if got := first.Header.Get("Cache-Control"); got != "no-store" {
		t.Fatalf("first login Cache-Control = %q, want no-store", got)
	}

	second, secondBody := httpCacheDo(t, http.MethodPost, srv.URL+"/api/v1/auth/login", "", body, nil)
	if second.StatusCode != http.StatusTooManyRequests {
		t.Fatalf("second login status = %d, want 429 (body=%s)", second.StatusCode, secondBody)
	}
	if got := second.Header.Get("Cache-Control"); got != "no-store" {
		t.Fatalf("429 Cache-Control = %q, want no-store", got)
	}
	if got := second.Header.Get("Retry-After"); got == "" {
		t.Fatal("429 missing Retry-After")
	}
	if got := second.Header.Get("X-RateLimit-Limit"); got != "1" {
		t.Fatalf("429 X-RateLimit-Limit = %q, want 1", got)
	}
	if got := second.Header.Get("X-RateLimit-Remaining"); got != "0" {
		t.Fatalf("429 X-RateLimit-Remaining = %q, want 0", got)
	}
	if !bytes.Contains(secondBody, []byte(`"code":"RATE_LIMITED"`)) {
		t.Fatalf("429 body = %s, want RATE_LIMITED envelope", secondBody)
	}
}
