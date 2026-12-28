package handler

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"

	"ride-hailing-api/internal/model"
)

type versionedUserRepository interface {
	UpdateRiderVersioned(rider *model.Rider, expectedVersion *int64) (*model.Rider, error)
	UpdateDriverVersioned(driver *model.Driver, expectedVersion *int64) (*model.Driver, error)
	UpdateUserVersioned(u *model.User, expectedVersion *int64) (*model.User, error)
}

type versionedPreferencesRepository interface {
	GetWithVersion(userID string) (json.RawMessage, int64, error)
	UpsertIfVersion(userID string, preferences json.RawMessage, expectedVersion *int64) (json.RawMessage, int64, error)
}

// parseExpectedVersion extracts an optional optimistic-concurrency version from
// the request body field, the If-Match header, the X-Expected-Version header or
// the expected_version query parameter (first non-empty wins). Absent means
// legacy/unconditional behaviour; malformed input is a 422 validation error.
func parseExpectedVersion(c *gin.Context, bodyValue *int64) (*int64, bool) {
	if bodyValue != nil {
		if *bodyValue < 0 {
			fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR",
				"Invalid expected_version", fmt.Errorf("expected_version must not be negative: %d", *bodyValue))
			return nil, false
		}
		v := *bodyValue
		return &v, true
	}
	raw := ""
	for _, candidate := range []string{
		c.GetHeader("X-Expected-Version"),
		c.GetHeader("If-Match"),
		c.Query("expected_version"),
	} {
		if trimmed := strings.TrimSpace(candidate); trimmed != "" {
			raw = trimmed
			break
		}
	}
	if raw == "" || raw == "*" {
		return nil, true
	}
	if strings.HasPrefix(raw, "W/") {
		raw = strings.TrimSpace(strings.TrimPrefix(raw, "W/"))
	}
	raw = strings.Trim(raw, `"`)
	raw = strings.TrimPrefix(raw, "version=")
	raw = strings.Trim(raw, `"`)
	parsed, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || parsed < 0 {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR",
			"Invalid expected_version", fmt.Errorf("invalid expected_version header/query value %q", raw))
		return nil, false
	}
	return &parsed, true
}

func setEntityVersionHeader(c *gin.Context, version int64) {
	if version > 0 {
		c.Header("X-Entity-Version", strconv.FormatInt(version, 10))
	}
}
