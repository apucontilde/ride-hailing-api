package middleware

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

func runRequiredIdempotency(t *testing.T, store idempotencyStore, method, path, key string) (*httptest.ResponseRecorder, *int) {
	t.Helper()
	gin.SetMode(gin.TestMode)
	ran := new(int)
	r := gin.New()
	r.Handle(method, path, func(c *gin.Context) { c.Set("user_id", "user-1"); c.Next() }, idempotencyWithStore(store), func(c *gin.Context) {
		*ran++
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})
	req := httptest.NewRequest(method, strings.ReplaceAll(path, ":id", "11111111-1111-1111-1111-111111111111"), nil)
	if key != "" {
		req.Header.Set("Idempotency-Key", key)
	}
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	return w, ran
}

func TestRequiredIdempotencyKeyIsEnforcedCentrally(t *testing.T) {
	for _, tc := range []struct {
		name   string
		method string
		path   string
	}{
		{"ride create", http.MethodPost, "/api/v1/rides"},
		{"ride cancel", http.MethodPost, "/api/v1/rides/:id/cancel"},
		{"destination change", http.MethodPut, "/api/v1/rides/:id/destination"},
		{"accept", http.MethodPost, "/api/v1/driver/rides/:id/accept"},
		{"decline", http.MethodPost, "/api/v1/driver/rides/:id/decline"},
		{"stop pass", http.MethodPost, "/api/v1/driver/rides/:id/stops/:sequence/pass"},
		{"ride payment", http.MethodPut, "/api/v1/rides/:id/payment"},
		{"payment attempts", http.MethodPost, "/api/v1/rides/:id/payment/attempts"},
		{"tip", http.MethodPost, "/api/v1/rides/:id/tip"},
		{"payment method create", http.MethodPost, "/api/v1/rider/payment-methods"},
		{"payment method delete", http.MethodDelete, "/api/v1/rider/payment-methods/:id"},
		{"payment method set default", http.MethodPut, "/api/v1/rider/payment-methods/:id/default"},
		{"withdraw", http.MethodPost, "/api/v1/driver/earnings/withdraw"},
	} {
		t.Run(tc.name+" missing key", func(t *testing.T) {
			w, ran := runRequiredIdempotency(t, nil, tc.method, tc.path, "")
			if *ran != 0 {
				t.Fatalf("handler ran %d times, want 0 without a required key", *ran)
			}
			if w.Code != http.StatusUnprocessableEntity {
				t.Fatalf("status = %d, want 422 (body=%s)", w.Code, w.Body.String())
			}
			var envelope struct {
				Error struct {
					Code    string `json:"code"`
					Message string `json:"message"`
				} `json:"error"`
			}
			if err := json.Unmarshal(w.Body.Bytes(), &envelope); err != nil {
				t.Fatalf("decode envelope: %v", err)
			}
			if envelope.Error.Code != "VALIDATION_ERROR" || envelope.Error.Message != "Idempotency-Key header is required" {
				t.Fatalf("envelope = %+v", envelope.Error)
			}
		})
	}
}

func TestRequiredIdempotencyKeyRejectsMalformedValues(t *testing.T) {
	for _, key := range []string{"has space", "tab\tkey", strings.Repeat("a", 256)} {
		store := &fakeStore{}
		w, ran := runRequiredIdempotency(t, store, http.MethodPost, "/api/v1/rides", key)
		if *ran != 0 {
			t.Errorf("key %q: handler ran %d times, want 0", key, *ran)
		}
		if w.Code != http.StatusUnprocessableEntity {
			t.Errorf("key %q: status = %d, want 422", key, w.Code)
		}
		if !strings.Contains(w.Body.String(), `"code":"VALIDATION_ERROR"`) || !strings.Contains(w.Body.String(), `"message":"Invalid Idempotency-Key"`) {
			t.Errorf("key %q: body = %s, want Invalid Idempotency-Key envelope", key, w.Body.String())
		}
		if store.countCalls != 0 || store.loadCalls != 0 || store.storeCalls != 0 {
			t.Errorf("key %q: store touched for a malformed key", key)
		}
	}
}

func TestRequiredIdempotencyKeyValidRunsAndReplays(t *testing.T) {
	// No store (db-less): presence validation still applies, handler runs.
	w, ran := runRequiredIdempotency(t, nil, http.MethodPost, "/api/v1/rides", "idem-key-1")
	if *ran != 1 || w.Code != http.StatusOK {
		t.Fatalf("keyless store: ran=%d status=%d", *ran, w.Code)
	}

	// With a store: replay semantics are unchanged (original status/body).
	const storedBody = `{"ride":{"id":"r-1"}}`
	store := &fakeStore{
		count: 1, loadStatus: http.StatusCreated, loadContentType: "application/json; charset=utf-8",
		loadBody:        replayableBody([]byte(storedBody)),
		loadFingerprint: testRequestFingerprint(http.MethodPost, "/api/v1/rides", "/api/v1/rides", ""),
	}
	w2, ran2 := runRequiredIdempotency(t, store, http.MethodPost, "/api/v1/rides", "idem-key-1")
	if *ran2 != 0 || w2.Code != http.StatusCreated || w2.Body.String() != storedBody {
		t.Fatalf("replay: ran=%d status=%d body=%s", *ran2, w2.Code, w2.Body.String())
	}
	if store.countUser != "user-1" {
		t.Errorf("replay user = %q, want user-1", store.countUser)
	}
}

func TestStopPassIdempotencyReplayDoesNotRerunHandler(t *testing.T) {
	const route = "/api/v1/driver/rides/:id/stops/:sequence/pass"
	const concrete = "/api/v1/driver/rides/11111111-1111-1111-1111-111111111111/stops/2/pass"
	const storedBody = `{"ride_id":"11111111-1111-1111-1111-111111111111","stop":{"sequence":2,"status":"passed"}}`
	fp := idempotencyRequestFingerprint(httptest.NewRequest(http.MethodPost, concrete, nil), route, nil)
	store := &fakeStore{
		count: 1, loadStatus: http.StatusOK, loadContentType: "application/json; charset=utf-8",
		loadBody: replayableBody([]byte(storedBody)), loadFingerprint: fp,
	}
	gin.SetMode(gin.TestMode)
	ran := 0
	r := gin.New()
	r.POST(route,
		func(c *gin.Context) { c.Set("user_id", "driver-1"); c.Next() },
		idempotencyWithStore(store),
		func(c *gin.Context) { ran++; c.JSON(http.StatusOK, gin.H{"fresh": true}) },
	)
	req := httptest.NewRequest(http.MethodPost, concrete, nil)
	req.Header.Set("Idempotency-Key", "stop-pass-replay-key")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK || w.Body.String() != storedBody {
		t.Fatalf("replay = (%d, %s), want stored 200 body", w.Code, w.Body.String())
	}
	if ran != 0 {
		t.Fatalf("handler ran %d times on replay, want 0", ran)
	}
	if store.storeCalls != 0 {
		t.Fatalf("Store called %d times on replay, want 0", store.storeCalls)
	}
}

func TestDefaultPaymentMethodIdempotencyReplayDoesNotRerunHandler(t *testing.T) {
	const route = "/api/v1/rider/payment-methods/:id/default"
	const concrete = "/api/v1/rider/payment-methods/11111111-1111-1111-1111-111111111111/default"
	const storedBody = `{"message":"default payment method updated","payment_method":{"id":"11111111-1111-1111-1111-111111111111","is_default":true}}`
	fp := idempotencyRequestFingerprint(httptest.NewRequest(http.MethodPut, concrete, nil), route, nil)
	store := &fakeStore{
		count: 1, loadStatus: http.StatusOK, loadContentType: "application/json; charset=utf-8",
		loadBody: replayableBody([]byte(storedBody)), loadFingerprint: fp,
	}
	gin.SetMode(gin.TestMode)
	ran := 0
	r := gin.New()
	r.PUT(route,
		func(c *gin.Context) { c.Set("user_id", "rider-1"); c.Next() },
		idempotencyWithStore(store),
		func(c *gin.Context) { ran++; c.JSON(http.StatusOK, gin.H{"fresh": true}) },
	)
	req := httptest.NewRequest(http.MethodPut, concrete, nil)
	req.Header.Set("Idempotency-Key", "pm-default-replay-key")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK || w.Body.String() != storedBody {
		t.Fatalf("replay = (%d, %s), want stored 200 body", w.Code, w.Body.String())
	}
	if ran != 0 {
		t.Fatalf("handler ran %d times on replay, want 0", ran)
	}
	if store.storeCalls != 0 {
		t.Fatalf("Store called %d times on replay, want 0", store.storeCalls)
	}
}

func TestNonRequiredRoutesUnaffectedByRequiredKeyEnforcement(t *testing.T) {
	for _, tc := range []struct{ method, path string }{
		{http.MethodGet, "/api/v1/rides/history"},
		{http.MethodPost, "/api/v1/promotions/apply"},
		{http.MethodPost, "/api/v1/auth/login"},
	} {
		store := &fakeStore{}
		w, ran := runRequiredIdempotency(t, store, tc.method, tc.path, "")
		if *ran != 1 || w.Code != http.StatusOK {
			t.Errorf("%s %s without key: ran=%d status=%d", tc.method, tc.path, *ran, w.Code)
		}
		if store.countCalls != 0 || store.loadCalls != 0 || store.storeCalls != 0 {
			t.Errorf("%s %s: store touched without a key", tc.method, tc.path)
		}
	}
}
