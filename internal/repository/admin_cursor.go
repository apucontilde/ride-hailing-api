package repository

import (
	"fmt"
	"time"

	"ride-hailing-api/internal/cursor"
)

const (
	// DefaultAdminPageLimit is the default page size for admin list endpoints.
	DefaultAdminPageLimit = 50
	// MaxAdminPageLimit bounds admin list pages so an operator cannot request an
	// unbounded scan.
	MaxAdminPageLimit = 200
)

// ErrInvalidAdminCursor marks a malformed/opaque cursor supplied to an admin
// cursor-paginated list query; handlers map it to 422 VALIDATION_ERROR. It is
// the shared contract cursor sentinel so error mapping stays uniform.
var ErrInvalidAdminCursor = cursor.ErrInvalidCursor

// EncodeAdminCursor encodes a (created_at, id) keyset cursor using the shared
// api_plans/[contract] opaque cursor format.
func EncodeAdminCursor(createdAt time.Time, id string) string {
	return cursor.Encode(createdAt, id)
}

// DecodeAdminCursor decodes an opaque admin keyset cursor via the shared
// internal/cursor helper.
func DecodeAdminCursor(raw string) (time.Time, string, error) {
	key, err := cursor.Decode(raw)
	if err != nil {
		return time.Time{}, "", fmt.Errorf("%w: %v", ErrInvalidAdminCursor, err)
	}
	if key == nil {
		return time.Time{}, "", nil
	}
	return key.CreatedAt, key.ID, nil
}

func normalizeAdminLimit(limit int) int {
	if limit <= 0 {
		return DefaultAdminPageLimit
	}
	if limit > MaxAdminPageLimit {
		return MaxAdminPageLimit
	}
	return limit
}
