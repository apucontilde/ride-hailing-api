package middleware

import (
	"github.com/gin-gonic/gin"

	"ride-hailing-api/internal/observability"
)

// ErrorLogger logs every error attached with c.Error(err) in every
// environment, so server-side failures stay visible even when body/request
// debugging (DebugLogger) is off. Handlers keep returning a stable public
// message to the client; this prints the raw error (redacted) with its request
// context.
//
// Register it unconditionally. When debug logging is enabled it must run
// before DebugLogger so both middlewares share the same request_id and each
// error is logged exactly once.
func ErrorLogger() gin.HandlerFunc {
	return ErrorLoggerWith(observability.DefaultRuntime())
}
