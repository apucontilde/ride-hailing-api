package middleware

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"

	"ride-hailing-api/internal/state"
)

func newRateLimitTestRouter(rl *RateLimiter, userID string) *gin.Engine {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	if userID != "" {
		r.Use(func(c *gin.Context) {
			c.Set("user_id", userID)
			c.Next()
		})
	}
	r.Use(rl.Middleware())
	r.GET("/x", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})
	return r
}

func rateLimitRequest(ip string) *http.Request {
	req := httptest.NewRequest(http.MethodGet, "/x", nil)
	req.RemoteAddr = ip + ":12345"
	return req
}

// TestRateLimiterInMemoryPreservesContract pins the single-instance behavior:
// sliding window per IP, headers on allow, and the exact 429 envelope/retry
// header on reject.
func TestRateLimiterInMemoryPreservesContract(t *testing.T) {
	rl := NewRateLimiter(2, 60*time.Second)
	r := newRateLimitTestRouter(rl, "")

	wantRemaining := []string{"1", "0"}
	for i := 0; i < 2; i++ {
		w := httptest.NewRecorder()
		r.ServeHTTP(w, rateLimitRequest("203.0.113.10"))
		if w.Code != http.StatusOK {
			t.Fatalf("request %d status = %d, want 200", i+1, w.Code)
		}
		if got := w.Header().Get("X-RateLimit-Limit"); got != "2" {
			t.Errorf("X-RateLimit-Limit = %q, want 2", got)
		}
		if got := w.Header().Get("X-RateLimit-Remaining"); got != wantRemaining[i] {
			t.Errorf("request %d X-RateLimit-Remaining = %q, want %q", i+1, got, wantRemaining[i])
		}
	}

	w := httptest.NewRecorder()
	r.ServeHTTP(w, rateLimitRequest("203.0.113.10"))
	if w.Code != http.StatusTooManyRequests {
		t.Fatalf("third request status = %d, want 429", w.Code)
	}
	if got := w.Header().Get("Retry-After"); got != "60" {
		t.Errorf("Retry-After = %q, want 60", got)
	}
	if got := w.Header().Get("X-RateLimit-Limit"); got != "2" {
		t.Errorf("429 X-RateLimit-Limit = %q, want 2", got)
	}
	if got := w.Header().Get("X-RateLimit-Remaining"); got != "0" {
		t.Errorf("429 X-RateLimit-Remaining = %q, want 0", got)
	}
	var body struct {
		Error struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode 429 body %q: %v", w.Body.String(), err)
	}
	if body.Error.Code != "RATE_LIMITED" || body.Error.Message != "too many requests" {
		t.Errorf("429 error = %+v, want RATE_LIMITED/too many requests", body.Error)
	}

	// A different IP has its own window.
	w = httptest.NewRecorder()
	r.ServeHTTP(w, rateLimitRequest("203.0.113.11"))
	if w.Code != http.StatusOK {
		t.Fatalf("different IP status = %d, want 200", w.Code)
	}
}

type fakeRateLimitStore struct {
	mu       sync.Mutex
	calls    []state.RateLimitRequest
	decision state.RateLimitDecision
	err      error
}

func (f *fakeRateLimitStore) Allow(_ context.Context, req state.RateLimitRequest) (state.RateLimitDecision, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, req)
	return f.decision, f.err
}

type collectingStateObserver struct {
	mu     sync.Mutex
	events []state.Event
}

func (o *collectingStateObserver) ObserveState(_ context.Context, ev state.Event) {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.events = append(o.events, ev)
}

func (o *collectingStateObserver) outcomes() []string {
	o.mu.Lock()
	defer o.mu.Unlock()
	out := make([]string, 0, len(o.events))
	for _, ev := range o.events {
		out = append(out, ev.Outcome)
	}
	return out
}

func hasOutcome(outcomes []string, want string) bool {
	for _, got := range outcomes {
		if got == want {
			return true
		}
	}
	return false
}

func TestRateLimiterSharedStoreUsesScopedUserKey(t *testing.T) {
	now := time.Date(2026, 12, 28, 10, 0, 0, 0, time.UTC)
	store := &fakeRateLimitStore{decision: state.RateLimitDecision{Allowed: true, Remaining: 7}}
	observer := &collectingStateObserver{}
	rl := NewRateLimiterWithState(store, 8, 60*time.Second, RateLimiterOptions{
		Scope:      "login",
		InstanceID: "inst-a",
		Observer:   observer,
		Now:        func() time.Time { return now },
	})
	r := newRateLimitTestRouter(rl, "user-42")

	w := httptest.NewRecorder()
	r.ServeHTTP(w, rateLimitRequest("203.0.113.20"))
	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", w.Code)
	}
	if got := w.Header().Get("X-RateLimit-Limit"); got != "8" {
		t.Errorf("X-RateLimit-Limit = %q, want 8", got)
	}
	if got := w.Header().Get("X-RateLimit-Remaining"); got != "7" {
		t.Errorf("X-RateLimit-Remaining = %q, want 7", got)
	}
	store.mu.Lock()
	calls := append([]state.RateLimitRequest(nil), store.calls...)
	store.mu.Unlock()
	if len(calls) != 1 {
		t.Fatalf("store calls = %d, want 1", len(calls))
	}
	got := calls[0]
	if got.Key != "login|user:user-42" {
		t.Errorf("store key = %q, want login|user:user-42", got.Key)
	}
	if got.Limit != 8 || got.Window != 60*time.Second || !got.Now.Equal(now) {
		t.Errorf("store request = %+v, want limit=8 window=60s now=%v", got, now)
	}

	// Unauthenticated scoped request falls back to the per-IP key.
	store.mu.Lock()
	store.decision = state.RateLimitDecision{Allowed: false}
	store.mu.Unlock()
	w = httptest.NewRecorder()
	newRateLimitTestRouter(rl, "").ServeHTTP(w, rateLimitRequest("203.0.113.21"))
	if w.Code != http.StatusTooManyRequests {
		t.Fatalf("limited status = %d, want 429", w.Code)
	}
	store.mu.Lock()
	last := store.calls[len(store.calls)-1]
	store.mu.Unlock()
	if last.Key != "login|ip:203.0.113.21" {
		t.Errorf("unauthenticated key = %q, want login|ip:203.0.113.21", last.Key)
	}
}

func TestRateLimiterSharedStoreOutageFailClosed(t *testing.T) {
	store := &fakeRateLimitStore{err: errors.New("postgres down")}
	observer := &collectingStateObserver{}
	rl := NewRateLimiterWithState(store, 5, 60*time.Second, RateLimiterOptions{
		Scope:      "general",
		InstanceID: "inst-a",
		Observer:   observer,
	})
	handlerRan := false
	r := gin.New()
	r.Use(rl.Middleware())
	r.GET("/x", func(c *gin.Context) {
		handlerRan = true
		c.Status(http.StatusOK)
	})

	w := httptest.NewRecorder()
	r.ServeHTTP(w, rateLimitRequest("203.0.113.30"))
	if w.Code != http.StatusServiceUnavailable {
		t.Fatalf("outage status = %d, want 503", w.Code)
	}
	if handlerRan {
		t.Error("handler ran despite fail-closed rate limiter outage")
	}
	if got := w.Header().Get("Retry-After"); got != "1" {
		t.Errorf("Retry-After = %q, want 1", got)
	}
	var body struct {
		Error struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode outage body: %v", err)
	}
	if body.Error.Code != "RATE_LIMIT_UNAVAILABLE" {
		t.Errorf("error code = %q, want RATE_LIMIT_UNAVAILABLE", body.Error.Code)
	}
	outcomes := observer.outcomes()
	if !hasOutcome(outcomes, "store_error") || !hasOutcome(outcomes, "fail_closed") {
		t.Errorf("observer outcomes = %v, want store_error and fail_closed", outcomes)
	}
}

func TestRateLimiterSharedStoreOutageFailOpenIsObservable(t *testing.T) {
	store := &fakeRateLimitStore{err: errors.New("postgres down")}
	observer := &collectingStateObserver{}
	rl := NewRateLimiterWithState(store, 5, 60*time.Second, RateLimiterOptions{
		Scope:      "general",
		FailOpen:   true,
		InstanceID: "inst-a",
		Observer:   observer,
	})
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(rl.Middleware())
	ran := false
	r.GET("/x", func(c *gin.Context) {
		ran = true
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})

	w := httptest.NewRecorder()
	r.ServeHTTP(w, rateLimitRequest("203.0.113.31"))
	if w.Code != http.StatusOK || !ran {
		t.Fatalf("fail-open response = %d ran=%v, want 200/true", w.Code, ran)
	}
	if got := w.Header().Get("X-RateLimit-Limit"); got != "5" {
		t.Errorf("X-RateLimit-Limit = %q, want 5", got)
	}
	if got := w.Header().Get("X-RateLimit-Remaining"); got != "4" {
		t.Errorf("X-RateLimit-Remaining = %q, want 4", got)
	}
	outcomes := observer.outcomes()
	if !hasOutcome(outcomes, "store_error") || !hasOutcome(outcomes, "fail_open") {
		t.Errorf("observer outcomes = %v, want store_error and fail_open", outcomes)
	}
}
