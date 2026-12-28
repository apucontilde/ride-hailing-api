//go:build integration

package websocket

import (
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jmoiron/sqlx"

	"ride-hailing-api/internal/config"
	"ride-hailing-api/internal/state"
)

func connectWSTestDSN(t *testing.T, dsn string) *sqlx.DB {
	t.Helper()
	db, err := sqlx.Connect("postgres", dsn)
	if err != nil {
		t.Skipf("no database available (need `docker compose up -d`): %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db
}

func setupWSSharedSchema(t *testing.T) (*sqlx.DB, *sqlx.DB, string) {
	t.Helper()
	baseDSN := strings.Replace(config.Load().DatabaseURL(), "@0.0.0.0:", "@localhost:", 1)
	admin, err := sqlx.Connect("postgres", baseDSN)
	if err != nil {
		t.Skipf("no database available (need `docker compose up -d`): %v", err)
	}
	t.Cleanup(func() { _ = admin.Close() })
	schema := fmt.Sprintf("ws_it_%d", time.Now().UnixNano())
	if _, err := admin.Exec("CREATE SCHEMA " + schema); err != nil {
		t.Fatalf("create schema: %v", err)
	}
	t.Cleanup(func() { _, _ = admin.Exec("DROP SCHEMA IF EXISTS " + schema + " CASCADE") })

	dsn := baseDSN + "&search_path=" + schema + ",public"
	dbA := connectWSTestDSN(t, dsn)
	dbB := connectWSTestDSN(t, dsn)
	migration, err := os.ReadFile("../database/migrations/041_shared_state.up.sql")
	if err != nil {
		t.Fatalf("read migration 041: %v", err)
	}
	if _, err := dbA.Exec(string(migration)); err != nil {
		t.Fatalf("apply migration 041: %v", err)
	}
	return dbA, dbB, dsn
}

func TestHubSharedPostgresPresenceAndFanout(t *testing.T) {
	dbA, dbB, dsn := setupWSSharedSchema(t)
	storeA := state.NewPostgres(dbA, dsn)
	storeB := state.NewPostgres(dbB, dsn)

	hubA := NewHub()
	hubA.EnableSharedState(storeA, "ws-inst-a")
	defer hubA.Close()
	hubB := NewHub()
	hubB.EnableSharedState(storeB, "ws-inst-b")
	defer hubB.Close()
	// Give the pq.Listener subscriptions time to issue LISTEN before publishing.
	time.Sleep(300 * time.Millisecond)

	baseB := startHubWSServer(t, hubB)
	connB := dialHubWS(t, baseB, "ws-user-1", "rider")

	eventually(t, 3*time.Second, func() bool { return hubA.IsConnected("ws-user-1") },
		"replica A never observed replica B's socket in Postgres presence")

	hubA.SendToUser("ws-user-1", map[string]string{"type": "ride.updated", "status": "accepted"})
	if err := connB.SetReadDeadline(time.Now().Add(3 * time.Second)); err != nil {
		t.Fatalf("set read deadline: %v", err)
	}
	_, frame, err := connB.ReadMessage()
	if err != nil {
		t.Fatalf("read fanout frame via LISTEN/NOTIFY: %v", err)
	}
	var decoded map[string]string
	if err := json.Unmarshal(frame, &decoded); err != nil {
		t.Fatalf("decode frame %q: %v", string(frame), err)
	}
	if decoded["type"] != "ride.updated" || decoded["status"] != "accepted" {
		t.Errorf("frame = %v, want ride.updated/accepted", decoded)
	}

	_ = connB.Close()
	eventually(t, 2*time.Second, func() bool { return !hubA.IsConnected("ws-user-1") },
		"replica A still sees presence after disconnect cleared Postgres row")
}
