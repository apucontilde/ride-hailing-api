package tests

import (
	"encoding/json"
	"testing"

	"ride-hailing-api/tests/testutil"
)

// decodeJSONObject decodes a response body into a raw-key map so tests can
// assert both presence and absence of optional cursor metadata fields.
func decodeJSONObject(t *testing.T, body []byte) map[string]json.RawMessage {
	t.Helper()
	var obj map[string]json.RawMessage
	if err := json.Unmarshal(body, &obj); err != nil {
		t.Fatalf("decode response object: %v (body=%s)", err, body)
	}
	return obj
}

// assertNoLegacyPageFields pins the hard cutover: no list response may carry
// the removed page-based metadata.
func assertNoLegacyPageFields(t *testing.T, body []byte) {
	t.Helper()
	obj := decodeJSONObject(t, body)
	for _, field := range []string{"total", "page", "per_page", "total_pages"} {
		if _, present := obj[field]; present {
			t.Errorf("legacy pagination field %q present in response: %s", field, body)
		}
	}
}

// assertCursorMeta asserts the shared cursor envelope contract: has_more is
// always present, next_cursor is present iff has_more is true, and no legacy
// page fields remain.
func assertCursorMeta(t *testing.T, body []byte, wantHasMore, wantNextCursor bool) {
	t.Helper()
	obj := decodeJSONObject(t, body)
	rawHasMore, ok := obj["has_more"]
	if !ok {
		t.Fatalf("has_more missing from response: %s", body)
	}
	var hasMore bool
	if err := json.Unmarshal(rawHasMore, &hasMore); err != nil {
		t.Fatalf("decode has_more: %v (raw=%s)", err, rawHasMore)
	}
	if hasMore != wantHasMore {
		t.Errorf("has_more = %v, want %v (body=%s)", hasMore, wantHasMore, body)
	}

	rawNext, hasNext := obj["next_cursor"]
	if hasNext != wantNextCursor {
		t.Errorf("next_cursor present = %v, want %v (body=%s)", hasNext, wantNextCursor, body)
	}
	if hasNext {
		var next string
		if err := json.Unmarshal(rawNext, &next); err != nil {
			t.Fatalf("decode next_cursor: %v (raw=%s)", err, rawNext)
		}
		if next == "" {
			t.Errorf("next_cursor is empty on a non-final page: %s", body)
		}
	}
	assertNoLegacyPageFields(t, body)
}

func assertValidationError(t *testing.T, resp *testutil.TestResponse, wantStatus int, wantMessage string) {
	t.Helper()
	resp.AssertStatus(t, wantStatus)
	var envelope struct {
		Error struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := json.Unmarshal(resp.Body, &envelope); err != nil {
		t.Fatalf("decode error envelope: %v (body=%s)", err, resp.Body)
	}
	if envelope.Error.Code != "VALIDATION_ERROR" {
		t.Errorf("error.code = %q, want VALIDATION_ERROR (body=%s)", envelope.Error.Code, resp.Body)
	}
	if wantMessage != "" && envelope.Error.Message != wantMessage {
		t.Errorf("error.message = %q, want %q (body=%s)", envelope.Error.Message, wantMessage, resp.Body)
	}
}
