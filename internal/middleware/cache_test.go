package middleware

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
)

var strongETagPattern = regexp.MustCompile(`^"[0-9a-f]{64}"$`)

func serveCacheRequest(t *testing.T, r http.Handler, method, path string, headers map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(method, path, nil)
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	return w
}

func newCacheTestRouter() *gin.Engine {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(CacheControl())

	r.GET("/api/v1/version", func(c *gin.Context) {
		c.Header("Vary", "Origin")
		c.Header("X-Custom", "keep")
		c.JSON(http.StatusOK, gin.H{"version": "test"})
	})
	r.GET("/error", func(c *gin.Context) {
		c.AbortWithStatusJSON(http.StatusUnprocessableEntity, gin.H{
			"error": gin.H{"code": "VALIDATION_ERROR", "message": "Invalid Latitude"},
		})
	})
	r.POST("/api/v1/auth/login", func(c *gin.Context) {
		// A buggy handler must not be able to make the credential path cacheable.
		c.Header("Cache-Control", "public, max-age=3600")
		c.Header("ETag", `"handler-etag"`)
		c.JSON(http.StatusOK, gin.H{"access_token": "secret"})
	})
	r.GET("/api/v1/rider/me/preferences", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"preferences": gin.H{}})
	})
	r.POST("/api/v1/rides/history", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})
	return r
}

// D1/G3: default responses and the shared error envelope are no-store, while
// pre-existing headers such as Vary and custom headers survive untouched.
func TestCacheControlDefaultsToNoStore(t *testing.T) {
	r := newCacheTestRouter()

	for name, tc := range map[string]struct {
		method string
		path   string
		status int
	}{
		"success":        {http.MethodGet, "/api/v1/version", http.StatusOK},
		"error envelope": {http.MethodGet, "/error", http.StatusUnprocessableEntity},
		"non-opt GET":    {http.MethodGet, "/api/v1/rider/me/preferences", http.StatusOK},
		"write even opt": {http.MethodPost, "/api/v1/rides/history", http.StatusOK},
	} {
		t.Run(name, func(t *testing.T) {
			w := serveCacheRequest(t, r, tc.method, tc.path, nil)
			if w.Code != tc.status {
				t.Fatalf("status = %d, want %d", w.Code, tc.status)
			}
			if got := w.Header().Get("Cache-Control"); got != "no-store" {
				t.Fatalf("Cache-Control = %q, want no-store", got)
			}
			if got := w.Header().Get("ETag"); got != "" {
				t.Fatalf("ETag = %q, want empty", got)
			}
			if got := w.Header().Get("Last-Modified"); got != "" {
				t.Fatalf("Last-Modified = %q, want empty", got)
			}
			if tc.path == "/api/v1/version" {
				if got := w.Header().Get("Vary"); got != "Origin" {
					t.Fatalf("Vary = %q, want Origin preserved", got)
				}
				if got := w.Header().Get("X-Custom"); got != "keep" {
					t.Fatalf("X-Custom = %q, want keep preserved", got)
				}
				var body map[string]interface{}
				if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
					t.Fatalf("decode body: %v (body=%s)", err, w.Body.String())
				}
				if body["version"] != "test" {
					t.Fatalf("body = %v, want version=test", body)
				}
			}
			if tc.path == "/error" && !strings.Contains(w.Body.String(), `"code":"VALIDATION_ERROR"`) {
				t.Fatalf("error body = %s, want standard error envelope", w.Body.String())
			}
		})
	}
}

// D2: /api/v1/auth/* is mandatory no-store even if a handler tries to set a
// cacheable directive or validator itself.
func TestCacheControlAuthIsMandatoryNoStore(t *testing.T) {
	r := newCacheTestRouter()
	w := serveCacheRequest(t, r, http.MethodPost, "/api/v1/auth/login", nil)
	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", w.Code)
	}
	if got := w.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("Cache-Control = %q, want mandatory no-store", got)
	}
	if got := w.Header().Get("ETag"); got != "" {
		t.Fatalf("ETag = %q, want empty on auth response", got)
	}
	if !strings.Contains(w.Body.String(), `"access_token":"secret"`) {
		t.Fatalf("auth body changed: %s", w.Body.String())
	}
}

// D2/G3/G6: a 429 carries no-store itself (even without CacheControl) and the
// full middleware chain preserves Retry-After / X-RateLimit-*.
func TestRateLimit429CarriesNoStore(t *testing.T) {
	rl := NewRateLimiter(1, 60*time.Second)
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(CacheControl())
	r.POST("/api/v1/auth/login", rl.Middleware(), func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})

	first := httptest.NewRecorder()
	r.ServeHTTP(first, httptest.NewRequest(http.MethodPost, "/api/v1/auth/login", nil))
	if first.Code != http.StatusOK {
		t.Fatalf("first status = %d, want 200", first.Code)
	}
	if got := first.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("first Cache-Control = %q, want no-store", got)
	}

	second := httptest.NewRecorder()
	r.ServeHTTP(second, httptest.NewRequest(http.MethodPost, "/api/v1/auth/login", nil))
	if second.Code != http.StatusTooManyRequests {
		t.Fatalf("second status = %d, want 429", second.Code)
	}
	if got := second.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("429 Cache-Control = %q, want no-store", got)
	}
	if got := second.Header().Get("Retry-After"); got != "60" {
		t.Fatalf("429 Retry-After = %q, want 60", got)
	}
	if got := second.Header().Get("X-RateLimit-Remaining"); got != "0" {
		t.Fatalf("429 X-RateLimit-Remaining = %q, want 0", got)
	}
	if !strings.Contains(second.Body.String(), `"code":"RATE_LIMITED"`) {
		t.Fatalf("429 body = %s, want RATE_LIMITED envelope", second.Body.String())
	}

	// The limiter alone (used outside the global chain) also emits no-store.
	standalone := gin.New()
	standalone.Use(rl.Middleware())
	standalone.GET("/x", func(c *gin.Context) { c.Status(http.StatusOK) })
	so := httptest.NewRecorder()
	standalone.ServeHTTP(so, httptest.NewRequest(http.MethodGet, "/x", nil))
	if so.Code != http.StatusTooManyRequests {
		t.Fatalf("standalone limited status = %d, want 429", so.Code)
	}
	if got := so.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("standalone 429 Cache-Control = %q, want no-store", got)
	}
}

// D3/G1/G2/G5: strong ETag + conditional 304 on an opt-in GET, weak candidate
// matching, stale validators never 304 changed content, and no condition
// yields the byte-identical original body/status.
func TestCacheControlETagAndConditional304(t *testing.T) {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(CacheControl())

	body := []byte(`{"user":{"id":"u1","updated_at":"2026-12-28T10:00:00Z"}}`)
	r.GET("/api/v1/rider/me", func(c *gin.Context) {
		c.Data(http.StatusOK, "application/json; charset=utf-8", body)
	})

	plain := serveCacheRequest(t, r, http.MethodGet, "/api/v1/rider/me", nil)
	if plain.Code != http.StatusOK {
		t.Fatalf("plain status = %d, want 200", plain.Code)
	}
	if got := plain.Header().Get("Cache-Control"); got != "private, no-cache" {
		t.Fatalf("plain Cache-Control = %q, want private, no-cache", got)
	}
	etag := plain.Header().Get("ETag")
	if !strongETagPattern.MatchString(etag) {
		t.Fatalf("ETag = %q, want strong quoted sha256 validator", etag)
	}
	if strings.HasPrefix(etag, "W/") {
		t.Fatalf("ETag = %q, want strong validator", etag)
	}
	if got := plain.Header().Get("Last-Modified"); got != "" {
		t.Fatalf("Last-Modified = %q, want empty", got)
	}
	if !bytes.Equal(plain.Body.Bytes(), body) {
		t.Fatalf("plain body = %q, want %q", plain.Body.String(), string(body))
	}

	for name, header := range map[string]string{
		"exact":  etag,
		"weak":   "W/" + etag,
		"list":   `"other", ` + etag,
		"spaces": `  ` + etag + `  `,
		"star":   `*`,
	} {
		t.Run(name, func(t *testing.T) {
			w := serveCacheRequest(t, r, http.MethodGet, "/api/v1/rider/me", map[string]string{
				"If-None-Match": header,
			})
			if w.Code != http.StatusNotModified {
				t.Fatalf("status = %d, want 304 (body=%s)", w.Code, w.Body.String())
			}
			if w.Body.Len() != 0 {
				t.Fatalf("304 body = %q, want empty", w.Body.String())
			}
			if got := w.Header().Get("ETag"); got != etag {
				t.Fatalf("304 ETag = %q, want %q", got, etag)
			}
			if got := w.Header().Get("Cache-Control"); got != "private, no-cache" {
				t.Fatalf("304 Cache-Control = %q, want private, no-cache", got)
			}
			if got := w.Header().Get("Content-Length"); got != "" {
				t.Fatalf("304 Content-Length = %q, want empty", got)
			}
			if got := w.Header().Get("Content-Type"); got != "" {
				t.Fatalf("304 Content-Type = %q, want empty", got)
			}
			if got := w.Header().Get("Content-Encoding"); got != "" {
				t.Fatalf("304 Content-Encoding = %q, want empty", got)
			}
		})
	}

	// A stale validator returns the full unchanged representation.
	stale := serveCacheRequest(t, r, http.MethodGet, "/api/v1/rider/me", map[string]string{
		"If-None-Match": `"stale-etag"`,
	})
	if stale.Code != http.StatusOK {
		t.Fatalf("stale status = %d, want 200", stale.Code)
	}
	if !bytes.Equal(stale.Body.Bytes(), body) {
		t.Fatalf("stale body = %q, want %q", stale.Body.String(), string(body))
	}
	if got := stale.Header().Get("ETag"); got != etag {
		t.Fatalf("stale ETag = %q, want %q", got, etag)
	}

	// If-Modified-Since alone is ignored (no Last-Modified is emitted).
	ims := serveCacheRequest(t, r, http.MethodGet, "/api/v1/rider/me", map[string]string{
		"If-Modified-Since": "Mon, 28 Dec 2026 10:00:00 GMT",
	})
	if ims.Code != http.StatusOK {
		t.Fatalf("If-Modified-Since status = %d, want 200", ims.Code)
	}

	// G2: changed content yields a new ETag/body, and the old validator never
	// produces a 304.
	body = []byte(`{"user":{"id":"u1","updated_at":"2026-12-28T10:05:00Z"}}`)
	changed := serveCacheRequest(t, r, http.MethodGet, "/api/v1/rider/me", map[string]string{
		"If-None-Match": etag,
	})
	if changed.Code != http.StatusOK {
		t.Fatalf("changed with old validator status = %d, want 200", changed.Code)
	}
	newETag := changed.Header().Get("ETag")
	if newETag == etag || !strongETagPattern.MatchString(newETag) {
		t.Fatalf("changed ETag = %q, want new strong validator different from %q", newETag, etag)
	}
	if !bytes.Equal(changed.Body.Bytes(), body) {
		t.Fatalf("changed body = %q, want %q", changed.Body.String(), string(body))
	}
	matchedNew := serveCacheRequest(t, r, http.MethodGet, "/api/v1/rider/me", map[string]string{
		"If-None-Match": newETag,
	})
	if matchedNew.Code != http.StatusNotModified {
		t.Fatalf("new validator status = %d, want 304", matchedNew.Code)
	}
}

// D3/D4: exactly the listed routes opt in; realtime/state-machine paths and
// adjacent non-listed routes keep no-store and never answer 304.
func TestCacheControlOptInRouteMatrix(t *testing.T) {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(CacheControl())

	okHandler := func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"ok": true, "path": c.Request.URL.Path})
	}
	optIn := []string{
		"/api/v1/rides/history",
		"/api/v1/driver/rides/history",
		"/api/v1/rides/abc-123",
		"/api/v1/rides/abc-123/receipt",
		"/api/v1/driver/rides/abc-123",
		"/api/v1/rider/me",
		"/api/v1/driver/me",
		"/api/v1/driver/me/earnings",
		"/api/v1/rider/ratings",
		"/api/v1/driver/ratings",
	}
	for _, path := range optIn {
		r.GET(path, okHandler)
	}
	nonOpt := []string{
		"/api/v1/rides/current",
		"/api/v1/driver/rides/current",
		"/api/v1/driver/rides/queue",
		"/api/v1/geo/nearby-drivers",
		"/api/v1/drivers/abc-123/location",
		"/api/v1/geo/eta",
		"/api/v1/estimates/eta",
		"/api/v1/rider/me/preferences",
		"/api/v1/rides/abc-123/payment",
		"/api/v1/driver/rides/abc-123/rider",
	}
	for _, path := range nonOpt {
		r.GET(path, okHandler)
	}

	for _, path := range optIn {
		t.Run("opt-in "+path, func(t *testing.T) {
			first := serveCacheRequest(t, r, http.MethodGet, path, nil)
			if first.Code != http.StatusOK {
				t.Fatalf("status = %d, want 200", first.Code)
			}
			if got := first.Header().Get("Cache-Control"); got != "private, no-cache" {
				t.Fatalf("Cache-Control = %q, want private, no-cache", got)
			}
			etag := first.Header().Get("ETag")
			if !strongETagPattern.MatchString(etag) {
				t.Fatalf("ETag = %q, want strong validator", etag)
			}
			conditional := serveCacheRequest(t, r, http.MethodGet, path, map[string]string{
				"If-None-Match": etag,
			})
			if conditional.Code != http.StatusNotModified {
				t.Fatalf("conditional status = %d, want 304", conditional.Code)
			}
			if conditional.Body.Len() != 0 {
				t.Fatalf("304 body = %q, want empty", conditional.Body.String())
			}
		})
	}
	for _, path := range nonOpt {
		t.Run("no-store "+path, func(t *testing.T) {
			w := serveCacheRequest(t, r, http.MethodGet, path, map[string]string{
				"If-None-Match": `*`,
			})
			if w.Code != http.StatusOK {
				t.Fatalf("status = %d, want 200 (never 304 on excluded path)", w.Code)
			}
			if got := w.Header().Get("Cache-Control"); got != "no-store" {
				t.Fatalf("Cache-Control = %q, want no-store", got)
			}
			if got := w.Header().Get("ETag"); got != "" {
				t.Fatalf("ETag = %q, want empty", got)
			}
		})
	}
}

// D1/D2: an error on an opt-in route (the standard error envelope) must not be
// cacheable, must not carry a validator, and must never become a 304.
func TestCacheControlOptInErrorStaysNoStore(t *testing.T) {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(CacheControl())
	r.GET("/api/v1/rides/abc-123", func(c *gin.Context) {
		c.AbortWithStatusJSON(http.StatusNotFound, gin.H{
			"error": gin.H{"code": "NOT_FOUND", "message": "ride not found"},
		})
	})

	w := serveCacheRequest(t, r, http.MethodGet, "/api/v1/rides/abc-123", map[string]string{
		"If-None-Match": `*`,
	})
	if w.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want 404 (never 304 on error)", w.Code)
	}
	if got := w.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("Cache-Control = %q, want no-store", got)
	}
	if got := w.Header().Get("ETag"); got != "" {
		t.Fatalf("ETag = %q, want empty on error", got)
	}
	if !strings.Contains(w.Body.String(), `"code":"NOT_FOUND"`) {
		t.Fatalf("body = %s, want standard error envelope", w.Body.String())
	}
}

func cacheGunzip(t *testing.T, data []byte) []byte {
	t.Helper()
	zr, err := gzip.NewReader(bytes.NewReader(data))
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

// D5 + G1/G5: CacheControl registered outside Compression preserves Vary,
// gzip bytes and conditional 304 semantics; error responses stay uncacheable.
func TestCacheControlWithCompressionVaryAnd304(t *testing.T) {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(CacheControl())
	r.Use(Compression())

	largeBody := []byte(`{"rides":[` + strings.Repeat(`{"id":"r1","note":"`+strings.Repeat("x", 40)+`"},`, 60) + `{}]}`)
	r.GET("/api/v1/rides/history", func(c *gin.Context) {
		c.Header("Vary", "Origin")
		c.Data(http.StatusOK, "application/json; charset=utf-8", largeBody)
	})
	r.GET("/api/v1/rider/me", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})
	r.GET("/api/v1/rides/error", func(c *gin.Context) {
		c.AbortWithStatusJSON(http.StatusNotFound, gin.H{
			"error": gin.H{"code": "NOT_FOUND", "message": "ride not found"},
		})
	})

	plain := serveCacheRequest(t, r, http.MethodGet, "/api/v1/rides/history", nil)
	if plain.Code != http.StatusOK {
		t.Fatalf("plain status = %d, want 200", plain.Code)
	}
	if got := plain.Header().Get("Cache-Control"); got != "private, no-cache" {
		t.Fatalf("plain Cache-Control = %q, want private, no-cache", got)
	}
	if got := plain.Header().Get("Content-Encoding"); got != "" {
		t.Fatalf("plain Content-Encoding = %q, want empty", got)
	}
	if vary := plain.Header().Get("Vary"); !strings.Contains(vary, "Origin") || !strings.Contains(vary, "Accept-Encoding") {
		t.Fatalf("plain Vary = %q, want Origin and Accept-Encoding", vary)
	}
	if !strongETagPattern.MatchString(plain.Header().Get("ETag")) {
		t.Fatalf("plain ETag = %q, want strong validator", plain.Header().Get("ETag"))
	}
	if !bytes.Equal(plain.Body.Bytes(), largeBody) {
		t.Fatalf("plain body changed (%d bytes, want %d)", plain.Body.Len(), len(largeBody))
	}

	gz := serveCacheRequest(t, r, http.MethodGet, "/api/v1/rides/history", map[string]string{
		"Accept-Encoding": "gzip",
	})
	if gz.Code != http.StatusOK {
		t.Fatalf("gzip status = %d, want 200", gz.Code)
	}
	if enc := gz.Header().Get("Content-Encoding"); enc != "gzip" {
		t.Fatalf("gzip Content-Encoding = %q, want gzip", enc)
	}
	if got := gz.Header().Get("Cache-Control"); got != "private, no-cache" {
		t.Fatalf("gzip Cache-Control = %q, want private, no-cache", got)
	}
	if vary := gz.Header().Get("Vary"); !strings.Contains(vary, "Origin") || !strings.Contains(vary, "Accept-Encoding") {
		t.Fatalf("gzip Vary = %q, want Origin and Accept-Encoding", vary)
	}
	if got := cacheGunzip(t, gz.Body.Bytes()); !bytes.Equal(got, largeBody) {
		t.Fatalf("gzip decompressed body changed (%d bytes, want %d)", len(got), len(largeBody))
	}
	gzETag := gz.Header().Get("ETag")
	if !strongETagPattern.MatchString(gzETag) {
		t.Fatalf("gzip ETag = %q, want strong validator", gzETag)
	}

	conditional := serveCacheRequest(t, r, http.MethodGet, "/api/v1/rides/history", map[string]string{
		"Accept-Encoding": "gzip",
		"If-None-Match":   gzETag,
	})
	if conditional.Code != http.StatusNotModified {
		t.Fatalf("conditional status = %d, want 304", conditional.Code)
	}
	if conditional.Body.Len() != 0 {
		t.Fatalf("304 body = %q, want empty", conditional.Body.String())
	}
	if got := conditional.Header().Get("ETag"); got != gzETag {
		t.Fatalf("304 ETag = %q, want %q", got, gzETag)
	}
	if got := conditional.Header().Get("Cache-Control"); got != "private, no-cache" {
		t.Fatalf("304 Cache-Control = %q, want private, no-cache", got)
	}
	if got := conditional.Header().Get("Content-Encoding"); got != "" {
		t.Fatalf("304 Content-Encoding = %q, want empty", got)
	}
	if got := conditional.Header().Get("Content-Length"); got != "" {
		t.Fatalf("304 Content-Length = %q, want empty", got)
	}
	if vary := conditional.Header().Get("Vary"); !strings.Contains(vary, "Accept-Encoding") {
		t.Fatalf("304 Vary = %q, want Accept-Encoding preserved", vary)
	}

	// Below-threshold opt-in keeps Vary and supports 304 without changing body.
	small := serveCacheRequest(t, r, http.MethodGet, "/api/v1/rider/me", map[string]string{
		"Accept-Encoding": "gzip",
	})
	if small.Header().Get("Content-Encoding") != "" {
		t.Fatalf("small Content-Encoding = %q, want empty", small.Header().Get("Content-Encoding"))
	}
	if vary := small.Header().Get("Vary"); !strings.Contains(vary, "Accept-Encoding") {
		t.Fatalf("small Vary = %q, want Accept-Encoding", vary)
	}
	small304 := serveCacheRequest(t, r, http.MethodGet, "/api/v1/rider/me", map[string]string{
		"Accept-Encoding": "gzip",
		"If-None-Match":   small.Header().Get("ETag"),
	})
	if small304.Code != http.StatusNotModified {
		t.Fatalf("small conditional status = %d, want 304", small304.Code)
	}
	if vary := small304.Header().Get("Vary"); !strings.Contains(vary, "Accept-Encoding") {
		t.Fatalf("small 304 Vary = %q, want Accept-Encoding", vary)
	}

	// Error responses under compression keep no-store and the error envelope.
	errResp := serveCacheRequest(t, r, http.MethodGet, "/api/v1/rides/error", map[string]string{
		"Accept-Encoding": "gzip",
	})
	if errResp.Code != http.StatusNotFound {
		t.Fatalf("error status = %d, want 404", errResp.Code)
	}
	if got := errResp.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("error Cache-Control = %q, want no-store", got)
	}
	if got := errResp.Header().Get("ETag"); got != "" {
		t.Fatalf("error ETag = %q, want empty", got)
	}
	if got := errResp.Header().Get("Content-Encoding"); got != "" {
		t.Fatalf("error Content-Encoding = %q, want empty", got)
	}
	if !strings.Contains(errResp.Body.String(), `"code":"NOT_FOUND"`) {
		t.Fatalf("error body = %s, want error envelope", errResp.Body.String())
	}
}
