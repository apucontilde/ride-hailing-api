//go:build integration

package state_test

import (
	"context"
	"fmt"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jmoiron/sqlx"

	"ride-hailing-api/internal/config"
	"ride-hailing-api/internal/state"
)

// sharedTestDSN mirrors the integration-test convention while translating the
// config default DB_HOST=0.0.0.0 to localhost, which is what a local native
// PostgreSQL accepts for new pool connections.
func sharedTestDSN() string {
	return strings.Replace(config.Load().DatabaseURL(), "@0.0.0.0:", "@localhost:", 1)
}

func connectStateDSN(t *testing.T, dsn string) *sqlx.DB {
	t.Helper()
	db, err := sqlx.Connect("postgres", dsn)
	if err != nil {
		t.Skipf("no database available (need `docker compose up -d`): %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db
}

// setupSharedSchema applies the real migration 041 in a dedicated schema, on
// two independent pools to mimic two API replicas sharing one Postgres.
func setupSharedSchema(t *testing.T) (*sqlx.DB, *sqlx.DB, string) {
	t.Helper()
	admin, err := sqlx.Connect("postgres", sharedTestDSN())
	if err != nil {
		t.Skipf("no database available (need `docker compose up -d`): %v", err)
	}
	t.Cleanup(func() { _ = admin.Close() })
	schema := fmt.Sprintf("state_it_%d", time.Now().UnixNano())
	if _, err := admin.Exec("CREATE SCHEMA " + schema); err != nil {
		t.Fatalf("create schema: %v", err)
	}
	t.Cleanup(func() { _, _ = admin.Exec("DROP SCHEMA IF EXISTS " + schema + " CASCADE") })

	dsn := sharedTestDSN() + "&search_path=" + schema + ",public"
	dbA := connectStateDSN(t, dsn)
	dbB := connectStateDSN(t, dsn)
	migration, err := os.ReadFile("../database/migrations/041_shared_state.up.sql")
	if err != nil {
		t.Fatalf("read migration 041: %v", err)
	}
	if _, err := dbA.Exec(string(migration)); err != nil {
		t.Fatalf("apply migration 041: %v", err)
	}
	// Self-healing: applying the same migration again must be a no-op.
	if _, err := dbB.Exec(string(migration)); err != nil {
		t.Fatalf("re-apply migration 041: %v", err)
	}
	return dbA, dbB, dsn
}

func TestPostgresRateLimitSharedAcrossReplicas(t *testing.T) {
	dbA, dbB, dsn := setupSharedSchema(t)
	storeA := state.NewPostgres(dbA, dsn)
	storeB := state.NewPostgres(dbB, dsn)
	ctx := context.Background()
	base := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	req := state.RateLimitRequest{Key: "shared-key", Limit: 2, Window: time.Minute}

	d1, err := storeA.Allow(ctx, state.RateLimitRequest{Key: req.Key, Limit: req.Limit, Window: req.Window, Now: base})
	if err != nil || !d1.Allowed || d1.Remaining != 1 {
		t.Fatalf("replica A first = (%+v, %v), want allowed remaining=1", d1, err)
	}
	d2, err := storeB.Allow(ctx, state.RateLimitRequest{Key: req.Key, Limit: req.Limit, Window: req.Window, Now: base.Add(time.Second)})
	if err != nil || !d2.Allowed || d2.Remaining != 0 {
		t.Fatalf("replica B second = (%+v, %v), want allowed remaining=0", d2, err)
	}
	d3, err := storeA.Allow(ctx, state.RateLimitRequest{Key: req.Key, Limit: req.Limit, Window: req.Window, Now: base.Add(2 * time.Second)})
	if err != nil || d3.Allowed {
		t.Fatalf("replica A third = (%+v, %v), want denied", d3, err)
	}
	if d3.RetryAfter <= 0 {
		t.Errorf("denied retryAfter = %v, want > 0", d3.RetryAfter)
	}
	// After the window rolls past every hit, the same key admits again.
	d4, err := storeB.Allow(ctx, state.RateLimitRequest{Key: req.Key, Limit: req.Limit, Window: req.Window, Now: base.Add(62 * time.Second)})
	if err != nil || !d4.Allowed {
		t.Fatalf("after window = (%+v, %v), want allowed", d4, err)
	}
}

func TestPostgresRateLimitConcurrentAdmissionsRespectLimit(t *testing.T) {
	dbA, dbB, dsn := setupSharedSchema(t)
	storeA := state.NewPostgres(dbA, dsn)
	storeB := state.NewPostgres(dbB, dsn)
	now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)

	const limit = 5
	const callers = 12
	var wg sync.WaitGroup
	results := make(chan state.RateLimitDecision, callers)
	errs := make(chan error, callers)
	for i := 0; i < callers; i++ {
		wg.Add(1)
		store := storeA
		if i%2 == 1 {
			store = storeB
		}
		go func(s *state.Postgres) {
			defer wg.Done()
			decision, err := s.Allow(context.Background(), state.RateLimitRequest{
				Key: "concurrent-key", Limit: limit, Window: time.Minute, Now: now,
			})
			if err != nil {
				errs <- err
				return
			}
			results <- decision
		}(store)
	}
	wg.Wait()
	close(results)
	close(errs)
	for err := range errs {
		t.Fatalf("Allow error: %v", err)
	}
	allowed := 0
	for d := range results {
		if d.Allowed {
			allowed++
		}
	}
	if allowed != limit {
		t.Fatalf("concurrent allowed = %d, want exactly %d across two replicas", allowed, limit)
	}
}

func TestPostgresLeaseExclusionRenewReleaseAndFailover(t *testing.T) {
	dbA, dbB, dsn := setupSharedSchema(t)
	storeA := state.NewPostgres(dbA, dsn)
	storeB := state.NewPostgres(dbB, dsn)
	ctx := context.Background()

	ok, err := storeA.Acquire(ctx, "job:outbox-relay", "replica-a", 200*time.Millisecond)
	if err != nil || !ok {
		t.Fatalf("acquire on A = (%v, %v), want true", ok, err)
	}
	ok, err = storeB.Acquire(ctx, "job:outbox-relay", "replica-b", 200*time.Millisecond)
	if err != nil || ok {
		t.Fatalf("acquire on B while held = (%v, %v), want false", ok, err)
	}
	renewed, err := storeB.Renew(ctx, "job:outbox-relay", "replica-b", 200*time.Millisecond)
	if err != nil || renewed {
		t.Fatalf("non-owner renew = (%v, %v), want false", renewed, err)
	}
	renewed, err = storeA.Renew(ctx, "job:outbox-relay", "replica-a", 200*time.Millisecond)
	if err != nil || !renewed {
		t.Fatalf("owner renew = (%v, %v), want true", renewed, err)
	}
	released, err := storeB.Release(ctx, "job:outbox-relay", "replica-b")
	if err != nil || released {
		t.Fatalf("non-owner release = (%v, %v), want false", released, err)
	}
	released, err = storeA.Release(ctx, "job:outbox-relay", "replica-a")
	if err != nil || !released {
		t.Fatalf("owner release = (%v, %v), want true", released, err)
	}

	// Failover: a crashed owner's expired lease is reclaimable by another replica.
	ok, err = storeA.Acquire(ctx, "job:failover", "replica-a", 150*time.Millisecond)
	if err != nil || !ok {
		t.Fatalf("acquire failover = (%v, %v), want true", ok, err)
	}
	time.Sleep(250 * time.Millisecond)
	ok, err = storeB.Acquire(ctx, "job:failover", "replica-b", time.Second)
	if err != nil || !ok {
		t.Fatalf("reclaim expired lease on B = (%v, %v), want true", ok, err)
	}
}

func TestPostgresPresenceAcrossReplicasAndExpiry(t *testing.T) {
	dbA, dbB, dsn := setupSharedSchema(t)
	storeA := state.NewPostgres(dbA, dsn)
	storeB := state.NewPostgres(dbB, dsn)
	ctx := context.Background()
	now := time.Now().UTC()

	expires := now.Add(time.Second)
	if err := storeA.RegisterPresence(ctx, state.PresenceEntry{
		UserID: "user-1", InstanceID: "inst-a", ConnectionID: "conn-a",
		SeenAt: now, ExpiresAt: expires,
	}); err != nil {
		t.Fatalf("register presence: %v", err)
	}
	entry, ok, err := storeB.LookupPresence(ctx, "user-1", now.Add(500*time.Millisecond))
	if err != nil || !ok || entry.InstanceID != "inst-a" || entry.ConnectionID != "conn-a" {
		t.Fatalf("lookup from B = (%+v, %v, %v), want inst-a/conn-a", entry, ok, err)
	}
	present, err := storeB.IsPresent(ctx, "user-1", now.Add(500*time.Millisecond))
	if err != nil || !present {
		t.Fatalf("isPresent live = (%v, %v), want true", present, err)
	}
	present, err = storeB.IsPresent(ctx, "user-1", expires.Add(time.Millisecond))
	if err != nil || present {
		t.Fatalf("isPresent expired = (%v, %v), want false", present, err)
	}

	// Newest registration (reconnect on B) takes ownership; A's touch loses.
	if err := storeB.RegisterPresence(ctx, state.PresenceEntry{
		UserID: "user-1", InstanceID: "inst-b", ConnectionID: "conn-b",
		SeenAt: now, ExpiresAt: expires,
	}); err != nil {
		t.Fatalf("re-register presence: %v", err)
	}
	touched, err := storeA.TouchPresence(ctx, "user-1", "inst-a", "conn-a", now, expires)
	if err != nil || touched {
		t.Fatalf("stale owner touch = (%v, %v), want false", touched, err)
	}
	touched, err = storeB.TouchPresence(ctx, "user-1", "inst-b", "conn-b", now, expires)
	if err != nil || !touched {
		t.Fatalf("new owner touch = (%v, %v), want true", touched, err)
	}
	// A stale clear cannot erase B's row.
	if err := storeA.ClearPresence(ctx, "user-1", "inst-a", "conn-a"); err != nil {
		t.Fatalf("stale clear: %v", err)
	}
	entry, ok, err = storeA.LookupPresence(ctx, "user-1", now)
	if err != nil || !ok || entry.InstanceID != "inst-b" {
		t.Fatalf("after stale clear lookup = (%+v, %v, %v), want inst-b", entry, ok, err)
	}
	if err := storeB.ClearPresence(ctx, "user-1", "inst-b", "conn-b"); err != nil {
		t.Fatalf("owner clear: %v", err)
	}
	_, ok, err = storeA.LookupPresence(ctx, "user-1", now)
	if err != nil || ok {
		t.Fatalf("after owner clear lookup ok=%v err=%v, want absent", ok, err)
	}
}

func TestPostgresFanoutListenNotifyAcrossReplicas(t *testing.T) {
	dbA, dbB, dsn := setupSharedSchema(t)
	storeA := state.NewPostgres(dbA, dsn)
	storeB := state.NewPostgres(dbB, dsn)

	ctxA, cancelA := context.WithCancel(context.Background())
	defer cancelA()
	ctxB, cancelB := context.WithCancel(context.Background())
	defer cancelB()

	type got struct {
		userID  string
		payload []byte
	}
	chA := make(chan got, 8)
	chB := make(chan got, 8)
	go func() {
		_ = storeA.SubscribeUserMessages(ctxA, func(userID string, payload []byte) {
			chA <- got{userID: userID, payload: payload}
		})
	}()
	go func() {
		_ = storeB.SubscribeUserMessages(ctxB, func(userID string, payload []byte) {
			chB <- got{userID: userID, payload: payload}
		})
	}()

	payload := []byte(`{"type":"ride.updated","status":"accepted"}`)
	var aGot, bGot *got
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) && (aGot == nil || bGot == nil) {
		if err := storeA.PublishUserMessage(context.Background(), "user-fanout", payload); err != nil {
			t.Fatalf("publish: %v", err)
		}
		wait := time.NewTimer(150 * time.Millisecond)
		for aGot == nil || bGot == nil {
			select {
			case g := <-chA:
				if aGot == nil {
					cp := g
					aGot = &cp
				}
			case g := <-chB:
				if bGot == nil {
					cp := g
					bGot = &cp
				}
			case <-wait.C:
				goto nextPublish
			}
		}
	nextPublish:
		if !wait.Stop() {
			select {
			case <-wait.C:
			default:
			}
		}
	}
	if aGot == nil || bGot == nil {
		t.Fatalf("fanout delivery a=%v b=%v, want both replicas to receive", aGot != nil, bGot != nil)
	}
	for name, g := range map[string]*got{"A": aGot, "B": bGot} {
		if g.userID != "user-fanout" || string(g.payload) != string(payload) {
			t.Errorf("replica %s got user=%q payload=%q, want user-fanout %q", name, g.userID, g.payload, payload)
		}
	}
}
