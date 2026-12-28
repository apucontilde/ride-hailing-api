package middleware

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
)

type fakeLeaseStore struct {
	mu           sync.Mutex
	holders      map[string]string
	acquireErr   error
	releaseErr   error
	acquireCalls int
	releaseCalls int
	lastOwner    string
	lastTTL      time.Duration
}

func newFakeLeaseStore() *fakeLeaseStore {
	return &fakeLeaseStore{holders: make(map[string]string)}
}

func (f *fakeLeaseStore) Acquire(_ context.Context, key, owner string, ttl time.Duration) (bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.acquireCalls++
	f.lastOwner = owner
	f.lastTTL = ttl
	if f.acquireErr != nil {
		return false, f.acquireErr
	}
	if holder, ok := f.holders[key]; ok && holder != owner {
		return false, nil
	}
	f.holders[key] = owner
	return true, nil
}

func (f *fakeLeaseStore) Renew(_ context.Context, key, owner string, _ time.Duration) (bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.holders[key] == owner, nil
}

func (f *fakeLeaseStore) Release(_ context.Context, key, owner string) (bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.releaseCalls++
	if f.releaseErr != nil {
		return false, f.releaseErr
	}
	if f.holders[key] != owner {
		return false, nil
	}
	delete(f.holders, key)
	return true, nil
}

func (f *fakeLeaseStore) hold(key, owner string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.holders[key] = owner
}

func (f *fakeLeaseStore) heldCount() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.holders)
}

func newIdempotencyLeaseRouter(store idempotencyStore, opts idempotencyOptions, handler gin.HandlerFunc) *gin.Engine {
	return newIdempotencyLeaseRouterForUser(store, opts, "user-1", handler)
}

func newIdempotencyLeaseRouterForUser(store idempotencyStore, opts idempotencyOptions, userID string, handler gin.HandlerFunc) *gin.Engine {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(gin.Recovery())
	r.Use(func(c *gin.Context) {
		c.Set("user_id", userID)
		c.Next()
	})
	r.Use(idempotencyWithOptions(store, opts))
	r.POST("/pay", handler)
	return r
}

func idempotencyPost(key string) *http.Request {
	req := httptest.NewRequest(http.MethodPost, "/pay", strings.NewReader(`{}`))
	req.Header.Set("Idempotency-Key", key)
	return req
}

func TestIdempotencyLeaseAcquiredAndReleased(t *testing.T) {
	store := &fakeStore{}
	leases := newFakeLeaseStore()
	observer := &collectingStateObserver{}
	r := newIdempotencyLeaseRouter(store, idempotencyOptions{
		leaseStore: leases,
		owner:      "inst-a",
		lockTTL:    30 * time.Second,
		observer:   observer,
	}, func(c *gin.Context) {
		c.String(http.StatusOK, "fresh")
	})

	w := httptest.NewRecorder()
	r.ServeHTTP(w, idempotencyPost("k-1"))
	if w.Code != http.StatusOK || w.Body.String() != "fresh" {
		t.Fatalf("response = (%d, %q), want (200, fresh)", w.Code, w.Body.String())
	}
	leases.mu.Lock()
	acquireCalls, releaseCalls, owner, ttl := leases.acquireCalls, leases.releaseCalls, leases.lastOwner, leases.lastTTL
	leases.mu.Unlock()
	if acquireCalls != 1 || releaseCalls != 1 {
		t.Errorf("acquire/release calls = %d/%d, want 1/1", acquireCalls, releaseCalls)
	}
	if !strings.HasPrefix(owner, "inst-a:") {
		t.Errorf("lease owner = %q, want inst-a:<request suffix>", owner)
	}
	if ttl != 30*time.Second {
		t.Errorf("lease ttl = %v, want 30s", ttl)
	}
	if leases.heldCount() != 0 {
		t.Errorf("lease still held after response")
	}
	if store.storeCalls != 1 {
		t.Errorf("store.Store calls = %d, want 1", store.storeCalls)
	}
}

func TestIdempotencyLeaseContentionReturnsConflict(t *testing.T) {
	store := &fakeStore{}
	leases := newFakeLeaseStore()
	leases.hold("idempotency:user-1:k-busy", "other-instance:req")
	observer := &collectingStateObserver{}
	ran := false
	r := newIdempotencyLeaseRouter(store, idempotencyOptions{
		leaseStore: leases,
		owner:      "inst-a",
		observer:   observer,
	}, func(c *gin.Context) {
		ran = true
		c.Status(http.StatusOK)
	})

	w := httptest.NewRecorder()
	r.ServeHTTP(w, idempotencyPost("k-busy"))
	if ran {
		t.Error("handler ran despite another request holding the in-flight lease")
	}
	if w.Code != http.StatusConflict {
		t.Fatalf("status = %d, want 409", w.Code)
	}
	var body struct {
		Error struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode body: %v", err)
	}
	if body.Error.Code != "CONFLICT" || body.Error.Message != "request already in progress" {
		t.Errorf("error = %+v, want CONFLICT/request already in progress", body.Error)
	}
	if !hasOutcome(observer.outcomes(), "contention") {
		t.Errorf("observer outcomes = %v, want contention", observer.outcomes())
	}
	if store.storeCalls != 0 {
		t.Errorf("store.Store calls = %d, want 0", store.storeCalls)
	}
}

func TestIdempotencyLeaseStoreErrorFailsOpen(t *testing.T) {
	store := &fakeStore{}
	leases := newFakeLeaseStore()
	leases.acquireErr = errors.New("postgres down")
	observer := &collectingStateObserver{}
	ran := false
	r := newIdempotencyLeaseRouter(store, idempotencyOptions{
		leaseStore: leases,
		owner:      "inst-a",
		observer:   observer,
	}, func(c *gin.Context) {
		ran = true
		c.String(http.StatusCreated, "created")
	})

	w := httptest.NewRecorder()
	r.ServeHTTP(w, idempotencyPost("k-err"))
	if !ran || w.Code != http.StatusCreated {
		t.Fatalf("response = %d ran=%v, want 201/true (fail-open)", w.Code, ran)
	}
	outcomes := observer.outcomes()
	if !hasOutcome(outcomes, "store_error") || !hasOutcome(outcomes, "fallback_local") {
		t.Errorf("observer outcomes = %v, want store_error and fallback_local (got %v)", outcomes, outcomes)
	}
	if leases.releaseCalls != 0 {
		t.Errorf("release calls = %d, want 0 when acquire failed", leases.releaseCalls)
	}
}

func TestIdempotencyReplaySkipsLeaseAcquire(t *testing.T) {
	store := &fakeStore{
		count:           1,
		loadStatus:      http.StatusOK,
		loadContentType: "text/plain; charset=utf-8",
		loadBody:        json.RawMessage(`"cached"`),
		loadFingerprint: testRequestFingerprint(http.MethodPost, "/pay", "/pay", "{}"),
	}
	leases := newFakeLeaseStore()
	ran := false
	r := newIdempotencyLeaseRouter(store, idempotencyOptions{
		leaseStore: leases,
		owner:      "inst-a",
	}, func(c *gin.Context) {
		ran = true
		c.String(http.StatusOK, "should not run")
	})

	w := httptest.NewRecorder()
	r.ServeHTTP(w, idempotencyPost("k-cached"))
	if ran {
		t.Error("handler ran on stored replay")
	}
	if w.Code != http.StatusOK || w.Body.String() != "cached" {
		t.Fatalf("replay = (%d, %q), want (200, cached)", w.Code, w.Body.String())
	}
	leases.mu.Lock()
	acquireCalls := leases.acquireCalls
	leases.mu.Unlock()
	if acquireCalls != 0 {
		t.Errorf("acquire calls = %d, want 0 on replay", acquireCalls)
	}
}

func TestIdempotencyLeaseReleasedOnPanic(t *testing.T) {
	store := &fakeStore{}
	leases := newFakeLeaseStore()
	r := newIdempotencyLeaseRouter(store, idempotencyOptions{
		leaseStore: leases,
		owner:      "inst-a",
	}, func(c *gin.Context) {
		panic("boom")
	})

	w := httptest.NewRecorder()
	r.ServeHTTP(w, idempotencyPost("k-panic"))
	if leases.heldCount() != 0 {
		t.Errorf("lease still held after handler panic")
	}
	leases.mu.Lock()
	releaseCalls := leases.releaseCalls
	leases.mu.Unlock()
	if releaseCalls != 1 {
		t.Errorf("release calls = %d, want 1", releaseCalls)
	}
	_ = w
}
