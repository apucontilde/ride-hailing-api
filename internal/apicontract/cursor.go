package apicontract

// CursorPaginationContractVersion documents the standard cursor-pagination
// contract exposed in the OpenAPI extension and RIDER_API_GUIDE.md. 1.1 removes
// the legacy page-based exception (ride history and submitted ratings are now
// cursor-paginated too).
const CursorPaginationContractVersion = "1.1"

// CursorPaginationContract is emitted into docs/openapi.json as
// x-cursor-pagination and kept in sync with internal/cursor and the guide.
func CursorPaginationContract() map[string]any {
	return map[string]any{
		"version": CursorPaginationContractVersion,
		"query": map[string]any{
			"limit":  "optional integer page size; invalid/non-positive -> 422 VALIDATION_ERROR; values above the endpoint maximum are clamped",
			"cursor": "optional opaque keyset cursor returned as next_cursor by the previous page; malformed/replayed against another resource -> 422 VALIDATION_ERROR",
		},
		"response": map[string]any{
			"next_cursor": "opaque cursor for the next page; omitted on the final page",
			"has_more":    "boolean indicating whether another page exists (always present)",
		},
		"ordering":      "stable keyset order (created_at DESC, id DESC)",
		"opaque_format": "base64url(RFC3339Nano UTC created_at || '|' || id); clients must treat it as opaque",
	}
}
