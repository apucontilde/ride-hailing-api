//go:build integration

package middleware

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jmoiron/sqlx"

	"ride-hailing-api/internal/config"
	"ride-hailing-api/internal/database"
	"ride-hailing-api/internal/state"
)

func connectMiddlewareTestDB(t *testing.T) (*sqlx.DB, string) {
	t.Helper()
	dsn := strings.Replace(config.Load().DatabaseURL(), "@0.0.0.0:", "@localhost:", 1)
	db, err := sqlx.Connect("postgres", dsn)
	if err != nil {
		t.Skipf("no database available (need `docker compose up -d`): %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if err := database.RunMigrations(db); err != nil {
		t.Fatalf("RunMigrations: %v", err)
	}
	return db, dsn
}

func TestRateLimiterSharedPostgresAcrossInstances(t *testing.T) {
	db, dsn := connectMiddlewareTestDB(t)
	shared := state.NewPostgres(db, dsn)
	scope := "it-shared-" + time.Now().Format("150405.000000000")
	t.Cleanup(func() {
		_, _ = db.Exec(`DELETE FROM rate_limit_hits WHERE limit_key LIKE $1`, scope+"|%")
	})

	opts := RateLimiterOptions{Scope: scope, InstanceID: "inst-a"}
	rlA := NewRateLimiterWithState(shared, 2, time.Minute, opts)
	rlB := NewRateLimiterWithState(shared, 2, time.Minute, RateLimiterOptions{Scope: scope, InstanceID: "inst-b"})
	rA := newRateLimitTestRouter(rlA, "")
	rB := newRateLimitTestRouter(rlB, "")

	// Two replicas share one window: A admits, B admits, then A must reject.
	for i, r := range []*gin.Engine{rA, rB} {
		w := httptest.NewRecorder()
		r.ServeHTTP(w, rateLimitRequest("198.51.100.40"))
		if w.Code != http.StatusOK {
			t.Fatalf("replica request %d status = %d, want 200", i+1, w.Code)
		}
	}
	w := httptest.NewRecorder()
	rA.ServeHTTP(w, rateLimitRequest("198.51.100.40"))
	if w.Code != http.StatusTooManyRequests {
		t.Fatalf("third request across replicas status = %d, want 429", w.Code)
	}
	if got := w.Header().Get("Retry-After"); got != "60" {
		t.Errorf("Retry-After = %q, want 60", got)
	}
}

func TestIdempotencySharedLeaseAcrossPostgresInstances(t *testing.T) {
	db, dsn := connectMiddlewareTestDB(t)
	user := insertStoreTestUser(t, db, "shared-lease")
	key := "shared-lease-" + time.Now().Format("150405.000000000")
	t.Cleanup(func() {
		_, _ = db.Exec(`DELETE FROM idempotency_keys WHERE user_id = $1`, user)
		_, _ = db.Exec(`DELETE FROM state_leases WHERE lease_key LIKE $1`, "%:"+key)
		_, _ = db.Exec(`DELETE FROM users WHERE id = $1`, user)
	})

	sharedA := state.NewPostgres(db, dsn)
	sharedB := state.NewPostgres(db, dsn)
	store := &sqlIdempotencyStore{db: db}

	started := make(chan struct{})
	release := make(chan struct{})
	handlerRuns := make(chan struct{}, 4)
	handler := func(c *gin.Context) {
		handlerRuns <- struct{}{}
		<-started
		<-release
		c.String(http.StatusOK, "created-body")
	}
	rA := newIdempotencyLeaseRouterForUser(store, idempotencyOptions{
		leaseStore: sharedA, owner: "inst-a", lockTTL: 30 * time.Second,
	}, user, handler)
	rB := newIdempotencyLeaseRouterForUser(store, idempotencyOptions{
		leaseStore: sharedB, owner: "inst-b", lockTTL: 30 * time.Second,
	}, user, handler)

	firstDone := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		w := httptest.NewRecorder()
		rA.ServeHTTP(w, idempotencyPost(key))
		firstDone <- w
	}()
	<-handlerRuns
	close(started)

	// Replica B receives the same (user, key) while A is still running the
	// handler: the shared lease must reject it rather than double-process.
	wB := httptest.NewRecorder()
	rB.ServeHTTP(wB, idempotencyPost(key))
	if wB.Code != http.StatusConflict {
		t.Fatalf("concurrent same-key status on B = %d, want 409 (body=%s)", wB.Code, wB.Body.String())
	}
	var conflict struct {
		Error struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	if err := json.Unmarshal(wB.Body.Bytes(), &conflict); err != nil {
		t.Fatalf("decode 409 body: %v", err)
	}
	if conflict.Error.Code != "CONFLICT" {
		t.Errorf("conflict code = %q, want CONFLICT", conflict.Error.Code)
	}

	close(release)
	select {
	case wA := <-firstDone:
		if wA.Code != http.StatusOK || wA.Body.String() != "created-body" {
			t.Fatalf("first response = (%d, %q), want (200, created-body)", wA.Code, wA.Body.String())
		}
	case <-time.After(5 * time.Second):
		t.Fatal("first request did not complete")
	}

	// After A stores + releases, a retry on B replays without running the handler.
	wReplay := httptest.NewRecorder()
	rB.ServeHTTP(wReplay, idempotencyPost(key))
	if wReplay.Code != http.StatusOK || wReplay.Body.String() != "created-body" {
		t.Fatalf("replay response = (%d, %q), want (200, created-body)", wReplay.Code, wReplay.Body.String())
	}
	select {
	case <-handlerRuns:
		// The first run was already consumed above; any extra run means replay
		// re-executed the handler.
		t.Fatal("handler ran again on replay across replicas")
	default:
	}
}
