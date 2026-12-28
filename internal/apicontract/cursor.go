package apicontract

// CursorPaginationContractVersion documents the standard cursor-pagination
// contract exposed in the OpenAPI extension and RIDER_API_GUIDE.md.
const CursorPaginationContractVersion = "1.0"

// CursorPaginationContract is emitted into docs/swagger.json as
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
			"has_more":    "boolean indicating whether another page exists (additive on new cursor endpoints)",
		},
		"ordering":      "stable keyset order (created_at DESC, id DESC)",
		"legacy_pages":  "ride history and submitted ratings retain page/per_page/total/total_pages during the unreleased transition (defaults page=1, per_page=20, max 50)",
		"opaque_format": "base64url(RFC3339Nano UTC created_at || '|' || id); clients must treat it as opaque",
	}
}
