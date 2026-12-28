package middleware

import (
	"net/http"
	"strings"

	"github.com/gin-contrib/gzip"
	"github.com/gin-gonic/gin"
)

// CompressionMinLength is the gzip threshold from api_plans/
// [perf]_response_compression_and_pools.md D1: responses below 2048 bytes keep
// their identity framing because the gzip header/trailer can cost more than it
// saves, while the navigation polyline (the API's largest payload) and other
// large JSON envelopes are compressed.
const CompressionMinLength = 2048

const acceptEncoding = "Accept-Encoding"

// Compression returns the response-compression middleware (api_plans/
// [perf]_response_compression_and_pools.md D1/D2).
//
// Gzip itself is delegated to gin-contrib/gzip with WithMinLength(2048).
// Brotli/zstd are deliberately not enabled (D1). HTTP/2 is deliberately not
// enabled over cleartext (D3): cleartext h2c stays deferred to a future TLS
// terminator, and the /ws WebSocket upgrade path bypasses compression entirely
// so the gorilla/websocket handshake is untouched.
//
// Vary correctness (D2) is enforced around the library rather than assumed:
// gin-contrib/gzip v1.2.6 only adds Vary: Accept-Encoding when it actually
// compresses a response, and it deletes Vary on below-threshold and error
// responses (its defer calls Header().Del("Vary")). That is unsafe for shared
// caches and inconsistent for non-negotiating clients, so varyWriter restores
// Vary: Accept-Encoding on every successful response whose headers are flushed,
// while the gzip library still owns Content-Encoding and the compressed body.
func Compression() gin.HandlerFunc {
	gz := gzip.Gzip(
		gzip.DefaultCompression,
		gzip.WithMinLength(CompressionMinLength),
		gzip.WithExcludedPaths([]string{"/ws"}),
	)
	return func(c *gin.Context) {
		// WebSocket upgrades (and the /ws route even on a malformed plain GET)
		// must never pass through the compression writer: the handshake needs
		// the real Hijacker/Flusher path and HTTP/1.1 upgrade semantics.
		if isWebSocketCompressionBypass(c) {
			c.Next()
			return
		}

		original := c.Writer
		c.Writer = &varyWriter{
			ResponseWriter: original,
			initialVary:    append([]string(nil), original.Header().Values("Vary")...),
		}
		defer func() { c.Writer = original }()
		gz(c)
		// gin-contrib/gzip returns early without calling c.Next when the client
		// does not negotiate gzip (or the path is excluded). Advance the chain
		// ourselves so the varyWriter stays installed for the handler in that
		// case; when gzip already ran c.Next this is a harmless no-op.
		c.Next()
	}
}

func isWebSocketCompressionBypass(c *gin.Context) bool {
	if c.Request.URL.Path == "/ws" {
		return true
	}
	if strings.EqualFold(c.GetHeader("Upgrade"), "websocket") {
		return true
	}
	return strings.Contains(strings.ToLower(c.GetHeader("Connection")), "upgrade")
}

// varyWriter wraps gin.ResponseWriter to guarantee Vary: Accept-Encoding on
// successful (<400) responses. It also restores any pre-existing Vary tokens
// the gzip library deletes on its below-threshold path (for example CORS's
// Vary: Origin).
type varyWriter struct {
	gin.ResponseWriter
	initialVary []string
}

func (w *varyWriter) ensureVary() {
	if w.Status() >= http.StatusBadRequest {
		return
	}
	header := w.Header()
	var tokens []string
	addToken := func(value string) {
		for _, part := range strings.Split(value, ",") {
			part = strings.TrimSpace(part)
			if part == "" {
				continue
			}
			for _, existing := range tokens {
				if strings.EqualFold(existing, part) {
					return
				}
			}
			tokens = append(tokens, part)
		}
	}
	for _, value := range w.initialVary {
		addToken(value)
	}
	for _, value := range header.Values("Vary") {
		addToken(value)
	}
	hasAcceptEncoding := false
	for _, token := range tokens {
		if strings.EqualFold(token, acceptEncoding) {
			hasAcceptEncoding = true
			break
		}
	}
	if !hasAcceptEncoding {
		tokens = append(tokens, acceptEncoding)
	}
	header.Set("Vary", strings.Join(tokens, ", "))
}

func (w *varyWriter) WriteHeader(code int) {
	w.ResponseWriter.WriteHeader(code)
}

func (w *varyWriter) WriteHeaderNow() {
	w.ensureVary()
	w.ResponseWriter.WriteHeaderNow()
}

func (w *varyWriter) Write(data []byte) (int, error) {
	w.ensureVary()
	return w.ResponseWriter.Write(data)
}

func (w *varyWriter) WriteString(s string) (int, error) {
	w.ensureVary()
	return w.ResponseWriter.WriteString(s)
}

func (w *varyWriter) Flush() {
	w.ensureVary()
	w.ResponseWriter.Flush()
}
