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
// All cursor-paginated list handlers should use this helper (or
// parseUUIDCursorQuery for UUID-keyed resources) plus cursor.Page or
// cursor.PageMeta for the response metadata.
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

// parseUUIDCursorQuery is parseCursorQuery for lists whose keyset id is a UUID
// (ride history, submitted ratings). A syntactically valid opaque cursor whose
// id is not a canonical UUID is still 422 "Invalid cursor" so it can never
// reach a Postgres uuid cast.
func parseUUIDCursorQuery(c *gin.Context, defaultLimit, maxLimit int) (CursorQuery, bool) {
	q, ok := parseCursorQuery(c, defaultLimit, maxLimit)
	if !ok {
		return CursorQuery{}, false
	}
	if q.Cursor != nil {
		if err := cursor.ValidateUUIDID(q.Cursor.ID); err != nil {
			fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Invalid cursor",
				fmt.Errorf("[cursor] invalid cursor id: %w", err))
			return CursorQuery{}, false
		}
	}
	return q, true
}

// hasLegacyPaginationParams reports whether the retired page/per_page query
// params were supplied (including with an empty value). Presence matters even
// alongside valid cursor params: a stale page client must not silently receive
// page 1.
func hasLegacyPaginationParams(c *gin.Context) bool {
	_, hasPage := c.GetQuery("page")
	_, hasPerPage := c.GetQuery("per_page")
	return hasPage || hasPerPage
}

// rejectLegacyPagination writes the 422 VALIDATION_ERROR hard-cutover error
// when page/per_page is present, returning true so the handler stops before
// querying.
func rejectLegacyPagination(c *gin.Context) bool {
	if !hasLegacyPaginationParams(c) {
		return false
	}
	fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Use limit and cursor for pagination",
		fmt.Errorf("[cursor] legacy page/per_page query parameter supplied"))
	return true
}
