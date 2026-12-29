// Package cursor implements the standard opaque keyset-pagination contract for
// every list endpoint (api_plans/STATUS.md [contract]); there is no page-based
// exception.
//
// A cursor encodes (created_at DESC, id DESC) position as
// base64url("RFC3339Nano UTC|id"). Clients must treat it as opaque; the wire
// format matches the promotions and audit/admin list cursors.
package cursor

import (
	"encoding/base64"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// Default and maximum page-size contract for cursor endpoints. Endpoints may
// pass endpoint-specific limits to ParseLimit; these are the shared defaults
// used by new list endpoints.
const (
	DefaultLimit = 20
	MaxLimit     = 50

	// MaxCursorLength bounds attacker-controlled cursor input before decoding.
	MaxCursorLength = 1024
	// MaxIDLength bounds the id component of a decoded cursor.
	MaxIDLength = 128
)

var (
	// ErrInvalidCursor marks a malformed or non-opaque cursor. Handlers map it
	// to 422 VALIDATION_ERROR "Invalid cursor".
	ErrInvalidCursor = errors.New("invalid cursor")
	// ErrInvalidLimit marks a non-integer or non-positive limit. Handlers map
	// it to 422 VALIDATION_ERROR "Invalid limit".
	ErrInvalidLimit = errors.New("invalid limit")
)

// Key is the decoded keyset position: the last row of the previous page.
type Key struct {
	CreatedAt time.Time
	ID        string
}

// Encode builds the opaque cursor for the last row of a page. It always
// formats created_at in UTC so the same instant produces the same cursor.
func Encode(createdAt time.Time, id string) string {
	raw := createdAt.UTC().Format(time.RFC3339Nano) + "|" + strings.TrimSpace(id)
	return base64.RawURLEncoding.EncodeToString([]byte(raw))
}

// Decode parses an opaque cursor. An empty cursor returns (nil, nil), matching
// the "no cursor = first page" contract. Any malformed value returns
// ErrInvalidCursor (wrapped with context) and never leaks parser/database text
// to callers that map the sentinel.
func Decode(raw string) (*Key, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, nil
	}
	if len(raw) > MaxCursorLength {
		return nil, fmt.Errorf("%w: too long", ErrInvalidCursor)
	}
	decoded, err := base64.RawURLEncoding.DecodeString(raw)
	if err != nil {
		return nil, fmt.Errorf("%w: not base64url", ErrInvalidCursor)
	}
	parts := strings.SplitN(string(decoded), "|", 2)
	if len(parts) != 2 {
		return nil, fmt.Errorf("%w: missing separator", ErrInvalidCursor)
	}
	id := strings.TrimSpace(parts[1])
	if id == "" || len(id) > MaxIDLength {
		return nil, fmt.Errorf("%w: invalid id", ErrInvalidCursor)
	}
	for i := 0; i < len(id); i++ {
		if id[i] < 0x21 || id[i] > 0x7e {
			return nil, fmt.Errorf("%w: invalid id characters", ErrInvalidCursor)
		}
	}
	createdAt, err := time.Parse(time.RFC3339Nano, parts[0])
	if err != nil {
		return nil, fmt.Errorf("%w: invalid timestamp", ErrInvalidCursor)
	}
	return &Key{CreatedAt: createdAt.UTC(), ID: id}, nil
}

// ParseLimit parses the query "limit": empty uses defaultLimit; a non-integer
// or non-positive value returns ErrInvalidLimit; a value above maxLimit is
// clamped to maxLimit (the documented audit-log/promotions behavior).
func ParseLimit(raw string, defaultLimit, maxLimit int) (int, error) {
	if defaultLimit <= 0 {
		defaultLimit = DefaultLimit
	}
	if maxLimit <= 0 {
		maxLimit = MaxLimit
	}
	if maxLimit < defaultLimit {
		maxLimit = defaultLimit
	}
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return defaultLimit, nil
	}
	parsed, err := strconv.Atoi(raw)
	if err != nil || parsed <= 0 {
		return 0, fmt.Errorf("%w: must be a positive integer", ErrInvalidLimit)
	}
	if parsed > maxLimit {
		parsed = maxLimit
	}
	return parsed, nil
}

var uuidIDRE = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)

// ValidateUUIDID verifies that a decoded cursor's id component is a canonical
// hyphenated UUID, as required by UUID-keyed lists (rides, ratings). Invalid
// ids return ErrInvalidCursor so handlers map them to the standard 422
// "Invalid cursor" envelope without leaking SQL/parser detail.
func ValidateUUIDID(id string) error {
	if !uuidIDRE.MatchString(strings.TrimSpace(id)) {
		return fmt.Errorf("%w: invalid id", ErrInvalidCursor)
	}
	return nil
}

// Page is the standard cursor-pagination response metadata. NextCursor is
// omitted on the final page; HasMore is always present.
type Page struct {
	NextCursor string `json:"next_cursor,omitempty"`
	HasMore    bool   `json:"has_more"`
}

// PageMeta builds the response metadata for a page. Pass hasMore=false on the
// final page. When hasMore is true, lastCreatedAt/lastID must be the last row's
// keyset position.
func PageMeta(hasMore bool, lastCreatedAt time.Time, lastID string) Page {
	if !hasMore || strings.TrimSpace(lastID) == "" {
		return Page{HasMore: false}
	}
	return Page{NextCursor: Encode(lastCreatedAt, lastID), HasMore: true}
}

// PageMetaFromCursor derives metadata for endpoints whose service already
// returned a next cursor.
func PageMetaFromCursor(nextCursor string) Page {
	nextCursor = strings.TrimSpace(nextCursor)
	return Page{NextCursor: nextCursor, HasMore: nextCursor != ""}
}
