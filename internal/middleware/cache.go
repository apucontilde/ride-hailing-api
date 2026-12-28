package middleware

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
)

const (
	cacheControlNoStore        = "no-store"
	cacheControlPrivateNoCache = "private, no-cache"
	authPathPrefix             = "/api/v1/auth"
	ifNoneMatchHeader          = "If-None-Match"
	cacheControlHeader         = "Cache-Control"
	etagHeader                 = "ETag"
)

// CacheControl implements the HTTP cache semantics from api_plans/
// [cache]_http_cache_semantics.md.
//
// D1: every response defaults to Cache-Control: no-store. Only responses that
// explicitly opt in (the larger per-user GET payloads in D3) may receive
// private, no-cache + a strong ETag; everything else — including the standard
// error envelope paths — stays uncacheable by omission.
//
// D2: /api/v1/auth/* is mandatory no-store and the rate limiter's 429 carries
// no-store itself as well.
//
// D4: realtime/state-machine routes are deliberately absent from the opt-in
// list and keep the no-store default.
//
// The middleware buffers only the opt-in GETs and auth routes: opt-in
// responses need the complete representation to compute a strong ETag and may
// become a bodyless 304, while auth routes are buffered so a handler can never
// override the mandatory no-store directive. Registration is outside
// Compression so the buffered flush preserves Compression's Vary and gzip
// bytes untouched.
func CacheControl() gin.HandlerFunc {
	return func(c *gin.Context) {
		// Safe default for every response before anything is written. Opt-in
		// routes overwrite this after the handler completes.
		c.Header(cacheControlHeader, cacheControlNoStore)

		path := c.Request.URL.Path
		authPath := isAuthPath(path)
		optIn := isETagRoute(c.Request.Method, path)
		if !authPath && !optIn {
			c.Next()
			return
		}

		original := c.Writer
		bw := &bufferedResponseWriter{ResponseWriter: original, status: http.StatusOK}
		c.Writer = bw
		defer func() { c.Writer = original }()

		c.Next()

		// Mandatory no-store on credential paths, regardless of handler headers.
		if authPath {
			original.Header().Set(cacheControlHeader, cacheControlNoStore)
			original.Header().Del(etagHeader)
			flushBuffered(original, bw.Status(), bw.body())
			return
		}

		if bw.Status() == http.StatusOK {
			body := bw.body()
			etag := strongETag(body)
			original.Header().Set(cacheControlHeader, cacheControlPrivateNoCache)
			original.Header().Set(etagHeader, etag)
			if ifNoneMatchMatches(c.GetHeader(ifNoneMatchHeader), etag) {
				writeNotModified(original)
				return
			}
			flushBuffered(original, http.StatusOK, body)
			return
		}

		// Errors (and any other non-200 outcome on an opt-in path) must not be
		// cacheable and must never carry a validator.
		original.Header().Set(cacheControlHeader, cacheControlNoStore)
		original.Header().Del(etagHeader)
		flushBuffered(original, bw.Status(), bw.body())
	}
}

func isAuthPath(path string) bool {
	return path == authPathPrefix || strings.HasPrefix(path, authPathPrefix+"/")
}

// isETagRoute mirrors D3/D4 in api_plans/[cache]_http_cache_semantics.md:
// opt-in only for the specified per-user GET payloads, never for the polled
// realtime or state-machine routes.
func isETagRoute(method, path string) bool {
	if method != http.MethodGet {
		return false
	}
	switch path {
	case "/api/v1/rides/history",
		"/api/v1/driver/rides/history",
		"/api/v1/rider/me",
		"/api/v1/driver/me",
		"/api/v1/driver/me/earnings",
		"/api/v1/rider/ratings",
		"/api/v1/driver/ratings":
		return true
	}

	segments := strings.Split(strings.TrimPrefix(path, "/"), "/")
	switch {
	case len(segments) == 4 &&
		segments[0] == "api" && segments[1] == "v1" && segments[2] == "rides":
		id := segments[3]
		return id != "" && id != "current" && id != "history"
	case len(segments) == 5 &&
		segments[0] == "api" && segments[1] == "v1" && segments[2] == "rides" &&
		segments[4] == "receipt":
		id := segments[3]
		return id != "" && id != "current" && id != "history"
	case len(segments) == 5 &&
		segments[0] == "api" && segments[1] == "v1" && segments[2] == "driver" &&
		segments[3] == "rides":
		id := segments[4]
		return id != "" && id != "current" && id != "history" && id != "queue"
	}
	return false
}

func strongETag(body []byte) string {
	sum := sha256.Sum256(body)
	return `"` + hex.EncodeToString(sum[:]) + `"`
}

// ifNoneMatchMatches implements the weak comparison required for
// If-None-Match (RFC 9110 §13.1.2): candidate tags are compared ignoring any
// W/ weak prefix, and "*" matches any current representation.
func ifNoneMatchMatches(header, etag string) bool {
	header = strings.TrimSpace(header)
	if header == "" {
		return false
	}
	for _, raw := range strings.Split(header, ",") {
		candidate := strings.TrimSpace(raw)
		if candidate == "" {
			continue
		}
		if candidate == "*" {
			return true
		}
		if len(candidate) > 1 && (candidate[0] == 'W' || candidate[0] == 'w') && candidate[1] == '/' {
			candidate = strings.TrimSpace(candidate[2:])
		}
		if candidate == etag {
			return true
		}
	}
	return false
}

// bufferedResponseWriter captures status and body without forwarding them to
// the underlying writer until CacheControl has decided the final headers.
type bufferedResponseWriter struct {
	gin.ResponseWriter
	status    int
	size      int
	buf       bytes.Buffer
	committed bool
}

func (w *bufferedResponseWriter) WriteHeader(code int) {
	if code <= 0 || w.committed {
		return
	}
	w.status = code
}

func (w *bufferedResponseWriter) WriteHeaderNow() {
	w.committed = true
}

func (w *bufferedResponseWriter) Write(data []byte) (int, error) {
	w.committed = true
	n, _ := w.buf.Write(data)
	w.size += n
	return n, nil
}

func (w *bufferedResponseWriter) WriteString(s string) (int, error) {
	return w.Write([]byte(s))
}

func (w *bufferedResponseWriter) Status() int {
	if w.status == 0 {
		return http.StatusOK
	}
	return w.status
}

func (w *bufferedResponseWriter) Size() int {
	return w.size
}

func (w *bufferedResponseWriter) Written() bool {
	return w.committed
}

// Flush intentionally does not forward: these responses are buffered in full
// for validator computation.
func (w *bufferedResponseWriter) Flush() {
	w.committed = true
}

func (w *bufferedResponseWriter) body() []byte {
	return w.buf.Bytes()
}

// flushBuffered writes the captured response through the original writer,
// preserving the body bytes byte-for-byte.
func flushBuffered(original gin.ResponseWriter, status int, body []byte) {
	if status <= 0 {
		status = http.StatusOK
	}
	original.WriteHeader(status)
	if len(body) > 0 {
		_, _ = original.Write(body)
	}
}

func writeNotModified(original gin.ResponseWriter) {
	headers := original.Header()
	// A 304 carries no representation body, so the entity framing headers that
	// belong to the suppressed 200 must not be sent.
	headers.Del("Content-Type")
	headers.Del("Content-Length")
	headers.Del("Content-Encoding")
	original.WriteHeader(http.StatusNotModified)
	original.WriteHeaderNow()
}
