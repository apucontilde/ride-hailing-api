package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gin-gonic/gin"

	"ride-hailing-api/internal/cursor"
)

func TestParseCursorQueryDefaultsAndClamps(t *testing.T) {
	gin.SetMode(gin.TestMode)
	c, _ := newTestContext()
	c.Request = httptest.NewRequest(http.MethodGet, "/?limit=999", nil)
	q, ok := parseCursorQuery(c, 20, 50)
	if !ok {
		t.Fatal("parseCursorQuery returned false for a valid limit")
	}
	if q.Limit != 50 || q.Cursor != nil || q.RawCursor != "" {
		t.Fatalf("query = %+v, want limit 50 and no cursor", q)
	}

	encoded := cursor.Encode(time.Date(2026, 12, 28, 0, 0, 0, 0, time.UTC), "11111111-1111-1111-1111-111111111111")
	c2, _ := newTestContext()
	c2.Request = httptest.NewRequest(http.MethodGet, "/?cursor="+encoded, nil)
	q2, ok := parseCursorQuery(c2, 20, 50)
	if !ok || q2.Limit != 20 || q2.Cursor == nil || q2.Cursor.ID != "11111111-1111-1111-1111-111111111111" {
		t.Fatalf("query2 = %+v ok=%v", q2, ok)
	}
}

func TestParseCursorQueryValidationErrors(t *testing.T) {
	gin.SetMode(gin.TestMode)
	for _, target := range []string{"/?cursor=not-a-cursor", "/?limit=0", "/?limit=nope"} {
		c, w := newTestContext()
		c.Request = httptest.NewRequest(http.MethodGet, target, nil)
		if _, ok := parseCursorQuery(c, 20, 50); ok {
			t.Fatalf("parseCursorQuery(%s) returned ok=true", target)
		}
		if w.Code != http.StatusUnprocessableEntity {
			t.Fatalf("%s status = %d, want 422", target, w.Code)
		}
		var resp ErrorResponse
		if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
			t.Fatalf("decode envelope: %v", err)
		}
		if resp.Error.Code != "VALIDATION_ERROR" {
			t.Fatalf("%s code = %q, want VALIDATION_ERROR", target, resp.Error.Code)
		}
		if resp.Error.Message != "Invalid cursor" && resp.Error.Message != "Invalid limit" {
			t.Fatalf("%s message = %q", target, resp.Error.Message)
		}
	}
}
