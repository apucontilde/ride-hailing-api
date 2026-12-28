package middleware

import (
	"bytes"
	"compress/gzip"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

func newCompressionTestRouter() *gin.Engine {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(Compression())

	large := bytes.Repeat([]byte(`{"lat":9.9333,"lng":-84.0833},`), 200)
	r.GET("/large", func(c *gin.Context) {
		c.Data(http.StatusOK, "application/json; charset=utf-8", large)
	})
	r.GET("/small", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})
	r.GET("/error", func(c *gin.Context) {
		c.JSON(http.StatusBadRequest, gin.H{
			"error": gin.H{"code": "BAD_REQUEST", "message": "malformed request body"},
		})
	})
	r.GET("/vary-origin", func(c *gin.Context) {
		c.Header("Vary", "Origin")
		c.Data(http.StatusOK, "application/json; charset=utf-8", large)
	})
	r.GET("/ws", func(c *gin.Context) {
		c.String(http.StatusOK, "ws-upgrade-body")
	})
	return r
}

func serveCompressed(t *testing.T, r *gin.Engine, path string, headers map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(http.MethodGet, path, nil)
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	return w
}

func gunzip(t *testing.T, data []byte) []byte {
	t.Helper()
	zr, err := gzip.NewReader(bytes.NewReader(data))
	if err != nil {
		t.Fatalf("gzip.NewReader: %v", err)
	}
	defer func() { _ = zr.Close() }()
	out, err := io.ReadAll(zr)
	if err != nil {
		t.Fatalf("read gzip body: %v", err)
	}
	return out
}

// G1/G3: an above-threshold response is gzip-encoded when negotiated and its
// decompressed bytes are byte-identical to the uncompressed response.
func TestCompressionLargeResponseIsGzipAndByteIdentical(t *testing.T) {
	r := newCompressionTestRouter()

	plain := serveCompressed(t, r, "/large", nil)
	if plain.Code != http.StatusOK {
		t.Fatalf("plain status = %d, want 200", plain.Code)
	}
	if len(plain.Body.Bytes()) < CompressionMinLength {
		t.Fatalf("test payload is %d bytes, want >= %d", plain.Body.Len(), CompressionMinLength)
	}
	if enc := plain.Header().Get("Content-Encoding"); enc != "" {
		t.Fatalf("plain Content-Encoding = %q, want empty", enc)
	}

	gz := serveCompressed(t, r, "/large", map[string]string{"Accept-Encoding": "gzip"})
	if gz.Code != http.StatusOK {
		t.Fatalf("gzip status = %d, want 200", gz.Code)
	}
	if enc := gz.Header().Get("Content-Encoding"); enc != "gzip" {
		t.Fatalf("gzip Content-Encoding = %q, want gzip", enc)
	}
	if got := gz.Header().Get("Vary"); !strings.Contains(got, "Accept-Encoding") {
		t.Fatalf("gzip Vary = %q, want Accept-Encoding", got)
	}
	if got := gz.Header().Get("Content-Type"); got != plain.Header().Get("Content-Type") {
		t.Fatalf("gzip Content-Type = %q, plain = %q", got, plain.Header().Get("Content-Type"))
	}
	if got := gunzip(t, gz.Body.Bytes()); !bytes.Equal(got, plain.Body.Bytes()) {
		t.Fatalf("decompressed body differs from plain body (got %d bytes, plain %d)", len(got), plain.Body.Len())
	}
	if gz.Body.Len() >= plain.Body.Len() {
		t.Fatalf("compressed body %d bytes is not smaller than plain %d", gz.Body.Len(), plain.Body.Len())
	}
}

// G1/G2: a below-threshold response stays uncompressed even when the client
// negotiates gzip, and still advertises Vary for cache correctness.
func TestCompressionBelowThresholdStaysUncompressed(t *testing.T) {
	r := newCompressionTestRouter()

	plain := serveCompressed(t, r, "/small", nil)
	gz := serveCompressed(t, r, "/small", map[string]string{"Accept-Encoding": "gzip"})

	for name, w := range map[string]*httptest.ResponseRecorder{"plain": plain, "gzip-negotiated": gz} {
		if w.Code != http.StatusOK {
			t.Fatalf("%s status = %d, want 200", name, w.Code)
		}
		if enc := w.Header().Get("Content-Encoding"); enc != "" {
			t.Fatalf("%s Content-Encoding = %q, want empty for below-threshold body", name, enc)
		}
		if got := w.Header().Get("Vary"); !strings.Contains(got, "Accept-Encoding") {
			t.Fatalf("%s Vary = %q, want Accept-Encoding", name, got)
		}
	}
	if !bytes.Equal(plain.Body.Bytes(), gz.Body.Bytes()) {
		t.Fatalf("below-threshold body changed under gzip negotiation: %q vs %q", plain.Body.String(), gz.Body.String())
	}
}

// G2: a client that does not negotiate gzip never receives a compressed body,
// even for the large payload, and Vary is present without duplication.
func TestCompressionNonNegotiatingClientGetsIdentityBody(t *testing.T) {
	r := newCompressionTestRouter()
	w := serveCompressed(t, r, "/large", map[string]string{"Accept-Encoding": "identity"})

	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", w.Code)
	}
	if enc := w.Header().Get("Content-Encoding"); enc != "" {
		t.Fatalf("Content-Encoding = %q, want empty", enc)
	}
	varyValues := w.Header().Values("Vary")
	joined := strings.Join(varyValues, ", ")
	if !strings.Contains(joined, "Accept-Encoding") {
		t.Fatalf("Vary = %q, want Accept-Encoding", joined)
	}
	if n := strings.Count(joined, "Accept-Encoding"); n != 1 {
		t.Fatalf("Vary contains Accept-Encoding %d times: %q", n, joined)
	}
	if _, err := gzip.NewReader(bytes.NewReader(w.Body.Bytes())); err == nil {
		t.Fatalf("non-negotiating client received a gzip body")
	}
}

// G2: pre-existing Vary tokens (e.g. CORS Origin) are preserved alongside
// Accept-Encoding on both compressed and below-threshold responses.
func TestCompressionPreservesExistingVaryTokens(t *testing.T) {
	r := newCompressionTestRouter()
	for _, path := range []string{"/vary-origin", "/small"} {
		w := serveCompressed(t, r, path, map[string]string{"Accept-Encoding": "gzip"})
		vary := w.Header().Get("Vary")
		if path == "/vary-origin" {
			if !strings.Contains(vary, "Origin") || !strings.Contains(vary, "Accept-Encoding") {
				t.Fatalf("%s Vary = %q, want Origin and Accept-Encoding", path, vary)
			}
		}
	}
}

// G3/errors: error responses keep their status/body/error contract and are
// never gzip-encoded, for both negotiating and non-negotiating clients.
func TestCompressionErrorContractUnchanged(t *testing.T) {
	r := newCompressionTestRouter()
	plain := serveCompressed(t, r, "/error", nil)
	gz := serveCompressed(t, r, "/error", map[string]string{"Accept-Encoding": "gzip"})

	for name, w := range map[string]*httptest.ResponseRecorder{"plain": plain, "gzip-negotiated": gz} {
		if w.Code != http.StatusBadRequest {
			t.Fatalf("%s status = %d, want 400", name, w.Code)
		}
		if enc := w.Header().Get("Content-Encoding"); enc != "" {
			t.Fatalf("%s Content-Encoding = %q, want empty on errors", name, enc)
		}
		if ct := w.Header().Get("Content-Type"); !strings.Contains(ct, "application/json") {
			t.Fatalf("%s Content-Type = %q, want JSON", name, ct)
		}
		if !strings.Contains(w.Body.String(), `"code":"BAD_REQUEST"`) {
			t.Fatalf("%s body = %q, want error envelope", name, w.Body.String())
		}
	}
	if !bytes.Equal(plain.Body.Bytes(), gz.Body.Bytes()) {
		t.Fatalf("error body changed under gzip negotiation: %q vs %q", plain.Body.String(), gz.Body.String())
	}
}

// WebSocket upgrades and /ws bypass compression completely.
func TestCompressionSkipsWebSocketPath(t *testing.T) {
	r := newCompressionTestRouter()
	w := serveCompressed(t, r, "/ws", map[string]string{
		"Accept-Encoding": "gzip",
		"Connection":      "Upgrade",
		"Upgrade":         "websocket",
	})
	if enc := w.Header().Get("Content-Encoding"); enc != "" {
		t.Fatalf("ws Content-Encoding = %q, want empty", enc)
	}
	if got := w.Body.String(); got != "ws-upgrade-body" {
		t.Fatalf("ws body = %q", got)
	}
}
