package handler

import (
	"fmt"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"

	"ride-hailing-api/internal/cursor"
)

// CursorQuery is the validated query state of a cursor-paginated list handler.
type CursorQuery struct {
	Limit     int
	Cursor    *cursor.Key
	RawCursor string
}

// parseCursorQuery parses and validates the standard limit + cursor query
// contract. On invalid input it writes the standard 422 VALIDATION_ERROR
// envelope (never leaking parser internals) and returns ok=false.
//
// New high-volume list endpoints should use this helper plus cursor.Page or
// cursor.PageMeta for the response metadata; existing promotions/audit
// endpoints keep their compatible implementations.
func parseCursorQuery(c *gin.Context, defaultLimit, maxLimit int) (CursorQuery, bool) {
	limit, err := cursor.ParseLimit(c.Query("limit"), defaultLimit, maxLimit)
	if err != nil {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Invalid limit",
			fmt.Errorf("[cursor] invalid limit query: %w", err))
		return CursorQuery{}, false
	}
	rawCursor := strings.TrimSpace(c.Query("cursor"))
	key, err := cursor.Decode(rawCursor)
	if err != nil {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Invalid cursor",
			fmt.Errorf("[cursor] invalid cursor query: %w", err))
		return CursorQuery{}, false
	}
	return CursorQuery{Limit: limit, Cursor: key, RawCursor: rawCursor}, true
}
