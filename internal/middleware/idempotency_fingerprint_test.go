package middleware

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

func fingerprintRouter(store idempotencyStore, handler gin.HandlerFunc) *gin.Engine {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(gin.Recovery())
	r.Use(func(c *gin.Context) {
		c.Set("user_id", "user-1")
		c.Next()
	})
	r.Use(idempotencyWithStore(store))
	r.POST("/x", handler)
	r.POST("/x/:id", handler)
	r.POST("/y", handler)
	return r
}

func fingerprintRequest(r *gin.Engine, target, key, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodPost, target, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Idempotency-Key", key)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	return w
}

func TestIdempotencyFingerprintConflictOnDifferentPayloadQueryPathOrRoute(t *testing.T) {
	const key = "k-fp"
	const original = `{"a":1,"b":{"c":2,"d":3}}`
	firstStore := &fakeStore{}
	ran := 0
	handler := func(c *gin.Context) {
		ran++
		c.JSON(http.StatusCreated, gin.H{"ok": true})
	}
	first := fingerprintRequest(fingerprintRouter(firstStore, handler), "/x?b=2&a=1", key, original)
	if first.Code != http.StatusCreated || ran != 1 {
		t.Fatalf("first = (%d, ran=%d), want (201, 1)", first.Code, ran)
	}
	if firstStore.storeFingerprint == "" {
		t.Fatal("first request did not store a request fingerprint")
	}

	// Semantically equivalent JSON and query ordering must replay, not conflict.
	replayStore := &fakeStore{
		count: 1, loadStatus: firstStore.storeStatus, loadContentType: firstStore.storeCT,
		loadBody: append(json.RawMessage(nil), firstStore.storeBody...), loadFingerprint: firstStore.storeFingerprint,
	}
	replay := fingerprintRequest(fingerprintRouter(replayStore, handler), "/x?a=1&b=2", key, " { \"b\": {\"d\":3,\"c\":2}, \"a\": 1 } ")
	if replay.Code != http.StatusCreated || replay.Body.String() != first.Body.String() || ran != 1 {
		t.Fatalf("equivalent replay = (%d, body=%s, ran=%d), want stored 201 replay", replay.Code, replay.Body.String(), ran)
	}

	for _, tc := range []struct {
		name   string
		target string
		body   string
	}{
		{"different payload", "/x?a=1&b=2", `{"a":1,"b":{"c":2,"d":4}}`},
		{"different query", "/x?a=1&b=3", original},
		{"different path param", "/x/abc?a=1&b=2", original},
		{"different route", "/y?a=1&b=2", original},
	} {
		t.Run(tc.name, func(t *testing.T) {
			store := &fakeStore{
				count: 1, loadStatus: firstStore.storeStatus, loadContentType: firstStore.storeCT,
				loadBody: append(json.RawMessage(nil), firstStore.storeBody...), loadFingerprint: firstStore.storeFingerprint,
			}
			before := ran
			w := fingerprintRequest(fingerprintRouter(store, handler), tc.target, key, tc.body)
			if w.Code != http.StatusConflict {
				t.Fatalf("status = %d, want 409 (body=%s)", w.Code, w.Body.String())
			}
			if ran != before {
				t.Fatalf("handler ran on fingerprint conflict")
			}
			if !strings.Contains(w.Body.String(), `"code":"IDEMPOTENCY_KEY_REUSED"`) {
				t.Errorf("body = %s, want IDEMPOTENCY_KEY_REUSED", w.Body.String())
			}
			if store.storeCalls != 0 {
				t.Errorf("Store called %d times on conflict, want 0", store.storeCalls)
			}
		})
	}
}

func TestIdempotencyLegacyRowWithoutFingerprintConflicts(t *testing.T) {
	store := &fakeStore{
		count: 1, loadStatus: http.StatusCreated, loadContentType: "application/json",
		loadBody: json.RawMessage(`"{\"legacy\":true}"`),
	}
	ran := 0
	w := fingerprintRequest(fingerprintRouter(store, func(c *gin.Context) {
		ran++
		c.String(http.StatusOK, "fresh")
	}), "/x", "k-legacy", `{}`)
	if w.Code != http.StatusConflict {
		t.Fatalf("status = %d, want 409 (body=%s)", w.Code, w.Body.String())
	}
	if ran != 0 {
		t.Fatal("handler ran for a legacy row without a fingerprint")
	}
	if !strings.Contains(w.Body.String(), `"code":"IDEMPOTENCY_KEY_REUSED"`) {
		t.Errorf("body = %s, want IDEMPOTENCY_KEY_REUSED", w.Body.String())
	}
}

func TestIdempotencyFingerprintReadsButRestoresRequestBody(t *testing.T) {
	store := &fakeStore{}
	const body = `{"pickup":"A"}`
	var got string
	w := fingerprintRequest(fingerprintRouter(store, func(c *gin.Context) {
		raw, err := io.ReadAll(c.Request.Body)
		if err != nil {
			t.Fatalf("handler body read: %v", err)
		}
		got = string(raw)
		c.JSON(http.StatusCreated, gin.H{"ok": true})
	}), "/x", "k-body", body)
	if w.Code != http.StatusCreated {
		t.Fatalf("status = %d, want 201", w.Code)
	}
	if got != body {
		t.Fatalf("handler saw body %q, want %q", got, body)
	}
	if store.storeFingerprint == "" {
		t.Fatal("fingerprint not stored")
	}
}

func TestIdempotencyFingerprintCashSelectionFields(t *testing.T) {
	baseBody := `{"pickup_lat":1,"payment_method_type":"cash"}`
	reordered := `{"payment_method_type": "cash", "pickup_lat": 1}`
	baseReq := httptest.NewRequest(http.MethodPost, "/api/v1/rides", strings.NewReader(baseBody))
	baseFP := idempotencyRequestFingerprint(baseReq, "/api/v1/rides", []byte(baseBody))
	reorderedReq := httptest.NewRequest(http.MethodPost, "/api/v1/rides", strings.NewReader(reordered))
	if got := idempotencyRequestFingerprint(reorderedReq, "/api/v1/rides", []byte(reordered)); got != baseFP {
		t.Fatalf("reordered cash selection fingerprint = %q, want %q", got, baseFP)
	}
	// A different explicit selection (saved method id vs cash) must conflict.
	idBody := `{"pickup_lat":1,"payment_method_id":"33333333-3333-3333-3333-333333333333"}`
	idReq := httptest.NewRequest(http.MethodPost, "/api/v1/rides", strings.NewReader(idBody))
	if got := idempotencyRequestFingerprint(idReq, "/api/v1/rides", []byte(idBody)); got == baseFP {
		t.Fatal("saved payment_method_id and payment_method_type cash produced the same fingerprint")
	}
}

func TestIdempotencyFingerprintNormalization(t *testing.T) {
	same := []struct {
		name   string
		method string
		target string
		route  string
		body   string
	}{
		{"compact", http.MethodPost, "/x?a=1&b=2", "/x", `{"a":1,"b":2}`},
		{"reordered and whitespace", http.MethodPost, "/x?b=2&a=1", "/x", " {\n\"b\": 2, \"a\": 1\n} "},
	}
	base := httptest.NewRequest(same[0].method, same[0].target, strings.NewReader(same[0].body))
	baseFP := idempotencyRequestFingerprint(base, same[0].route, []byte(same[0].body))
	for _, tc := range same[1:] {
		req := httptest.NewRequest(tc.method, tc.target, strings.NewReader(tc.body))
		if got := idempotencyRequestFingerprint(req, tc.route, []byte(tc.body)); got != baseFP {
			t.Errorf("%s fingerprint = %q, want %q", tc.name, got, baseFP)
		}
	}
	diff := []struct {
		name   string
		method string
		target string
		route  string
		body   string
	}{
		{"payload", http.MethodPost, "/x?a=1&b=2", "/x", `{"a":1,"b":3}`},
		{"query", http.MethodPost, "/x?a=1&b=3", "/x", `{"a":1,"b":2}`},
		{"path", http.MethodPost, "/x/1?a=1&b=2", "/x/:id", `{"a":1,"b":2}`},
		{"route", http.MethodPost, "/y?a=1&b=2", "/y", `{"a":1,"b":2}`},
		{"method", http.MethodPut, "/x?a=1&b=2", "/x", `{"a":1,"b":2}`},
		{"raw non-json whitespace", http.MethodPost, "/x", "/x", "{not json"},
	}
	for _, tc := range diff {
		req := httptest.NewRequest(tc.method, tc.target, strings.NewReader(tc.body))
		if got := idempotencyRequestFingerprint(req, tc.route, []byte(tc.body)); got == baseFP {
			t.Errorf("%s fingerprint unexpectedly matches base %q", tc.name, baseFP)
		}
	}
}
