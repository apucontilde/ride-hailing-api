package middleware

import (
	"crypto/subtle"
	"fmt"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"ride-hailing-api/internal/observability"
)

// RequestLoggerWith emits one structured request record per HTTP request,
// records request rate/error/latency metrics, and creates the server span with
// W3C trace-context propagation (traceparent accepted from the incoming
// request and carried on the request context into handlers/services/workers).
// It also generates/propagates X-Request-ID via ensureRequestID so every log,
// audit row and span is correlatable by request id.
//
// Register it before ErrorLogger so errors and spans share the same request id
// and trace id. It never logs request/response bodies or query strings.
func RequestLoggerWith(rt *observability.Runtime) gin.HandlerFunc {
	if rt == nil {
		rt = observability.DefaultRuntime()
	}
	return func(c *gin.Context) {
		reqID := ensureRequestID(c)
		start := time.Now()

		ctx := observability.WithRuntime(c.Request.Context(), rt)
		ctx = observability.ContextWithTraceParent(ctx, c.GetHeader(observability.TraceParentHeader))
		method := c.Request.Method
		ctx, span := rt.Tracer().StartSpan(ctx, "HTTP "+method, observability.SpanKindServer,
			observability.Attr("http.method", method),
			observability.Attr("http.request_id", reqID),
		)
		c.Request = c.Request.WithContext(ctx)
		traceID := span.TraceID()
		c.Set("trace_id", traceID)

		defer func() {
			// Recover-free bookkeeping still runs if a downstream handler panics
			// (gin.Recovery handles the response on the way out).
			latency := time.Since(start)
			status := c.Writer.Status()
			route := c.FullPath()
			if route == "" {
				// Never fall back to the raw URL path: paths can contain opaque
				// device tokens or other caller-supplied identifiers.
				route = "unmatched"
			}
			errorCode := c.GetString("error_code")
			if errorCode == "" && status >= http.StatusBadRequest {
				errorCode = errorCodeForStatus(status)
			}
			userID := c.GetString("user_id")
			role := c.GetString("role")

			statusStr := strconv.Itoa(status)
			latencyMS := math.Round(float64(latency.Microseconds())/1000.0*1000) / 1000

			fields := map[string]any{
				"method":     method,
				"route":      route,
				"status":     status,
				"latency_ms": latencyMS,
				"request_id": reqID,
			}
			if traceID != "" {
				fields["trace_id"] = traceID
			}
			if userID != "" {
				fields["user_id"] = userID
			}
			if role != "" {
				fields["role"] = role
			}
			if errorCode != "" {
				fields["error_code"] = errorCode
			}
			rt.Logger().Log("INFO", "request", fields)

			labels := map[string]string{"method": method, "route": route}
			rt.Metrics().Counter("http_requests_total", "HTTP requests by method, route and status", "method", "route", "status").
				Inc(map[string]string{"method": method, "route": route, "status": statusStr})
			rt.Metrics().Histogram("http_request_duration_seconds", "HTTP request latency in seconds", observability.DefaultHistogramBuckets, "method", "route").
				Observe(labels, latency.Seconds())
			if status >= http.StatusBadRequest {
				rt.Metrics().Counter("http_request_errors_total", "HTTP error responses by method, route, status and error code", "method", "route", "status", "error_code").
					Inc(map[string]string{"method": method, "route": route, "status": statusStr, "error_code": errorCode})
			}

			span.SetAttribute("http.route", route)
			span.SetAttribute("http.status_code", status)
			span.SetAttribute("http.latency_ms", latencyMS)
			if errorCode != "" {
				span.SetAttribute("error.code", errorCode)
			}
			if userID != "" {
				span.SetAttribute("enduser.id", userID)
			}
			if role != "" {
				span.SetAttribute("enduser.role", role)
			}
			if status >= http.StatusInternalServerError {
				span.End(fmt.Errorf("http status %d", status))
			} else {
				span.End(nil)
			}
		}()

		c.Next()
	}
}

// RequestLogger is the default-runtime wrapper.
func RequestLogger() gin.HandlerFunc { return RequestLoggerWith(observability.DefaultRuntime()) }

// ErrorLoggerWith logs every c.Error cause with request context using the
// structured logger. Text output preserves the historical local shape.
func ErrorLoggerWith(rt *observability.Runtime) gin.HandlerFunc {
	if rt == nil {
		rt = observability.DefaultRuntime()
	}
	return func(c *gin.Context) {
		method := c.Request.Method
		uri := maskQueryTokens(c.Request.URL.RequestURI())
		reqID := ensureRequestID(c)
		traceID := c.GetString("trace_id")

		c.Next()

		for _, e := range c.Errors {
			fields := map[string]any{
				"method":     method,
				"route":      safeRoute(c),
				"status":     c.Writer.Status(),
				"request_id": reqID,
				"error":      e.Error(),
			}
			if traceID != "" {
				fields["trace_id"] = traceID
			}
			rt.Logger().Log("ERROR", fmt.Sprintf("%s %s => %d", method, uri, c.Writer.Status()), fields)
		}
	}
}

// MetricsHandler serves the in-process Prometheus text format registry. The
// route is only registered when METRICS_ENABLED=true; when METRICS_TOKEN is
// configured the caller must present Authorization: Bearer <token>.
func MetricsHandler(rt *observability.Runtime, token string) gin.HandlerFunc {
	if rt == nil {
		rt = observability.DefaultRuntime()
	}
	token = strings.TrimSpace(token)
	expected := []byte("Bearer " + token)
	return func(c *gin.Context) {
		if token != "" {
			provided := []byte(strings.TrimSpace(c.GetHeader("Authorization")))
			if subtle.ConstantTimeCompare(provided, expected) != 1 {
				c.Header("Cache-Control", "no-store")
				c.Header("WWW-Authenticate", `Bearer realm="metrics"`)
				c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{
					"error": gin.H{"code": "UNAUTHORIZED", "message": "metrics authentication required"},
				})
				return
			}
		}
		c.Header("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
		c.Header("Cache-Control", "no-store")
		c.String(http.StatusOK, rt.Metrics().RenderPrometheus())
	}
}

func safeRoute(c *gin.Context) string {
	if route := c.FullPath(); route != "" {
		return route
	}
	return "unmatched"
}

func errorCodeForStatus(status int) string {
	switch status {
	case http.StatusBadRequest:
		return "BAD_REQUEST"
	case http.StatusUnauthorized:
		return "UNAUTHORIZED"
	case http.StatusForbidden:
		return "FORBIDDEN"
	case http.StatusNotFound:
		return "NOT_FOUND"
	case http.StatusConflict:
		return "CONFLICT"
	case http.StatusUnprocessableEntity:
		return "VALIDATION_ERROR"
	case http.StatusTooManyRequests:
		return "RATE_LIMITED"
	case http.StatusServiceUnavailable:
		return "SERVICE_UNAVAILABLE"
	default:
		if status >= 500 {
			return "INTERNAL"
		}
		return "HTTP_ERROR"
	}
}
