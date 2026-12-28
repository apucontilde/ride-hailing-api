package websocket

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/gorilla/websocket"

	"ride-hailing-api/internal/state"
)

// fakeCoordinator is an in-process stand-in for the Postgres coordinator so the
// hub's multi-instance presence/fan-out logic is unit-tested without a DB.
// The other Coordinator capabilities (rate limits/leases) are not used by Hub.
type fakeCoordinator struct {
	state.Coordinator

	mu            sync.Mutex
	presence      map[string]state.PresenceEntry
	subs          map[int]func(string, []byte)
	nextSub       int
	publishCalls  int
	lookupErr     error
	publishedUser []string
	publishedBody [][]byte
}

func newFakeCoordinator() *fakeCoordinator {
	return &fakeCoordinator{
		presence: make(map[string]state.PresenceEntry),
		subs:     make(map[int]func(string, []byte)),
	}
}

func (f *fakeCoordinator) RegisterPresence(_ context.Context, entry state.PresenceEntry) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.presence[entry.UserID] = entry
	return nil
}

func (f *fakeCoordinator) TouchPresence(_ context.Context, userID, instanceID, connectionID string, seenAt, expiresAt time.Time) (bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	entry, ok := f.presence[userID]
	if !ok || entry.InstanceID != instanceID || entry.ConnectionID != connectionID {
		return false, nil
	}
	entry.SeenAt = seenAt
	entry.ExpiresAt = expiresAt
	f.presence[userID] = entry
	return true, nil
}

func (f *fakeCoordinator) ClearPresence(_ context.Context, userID, instanceID, connectionID string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	entry, ok := f.presence[userID]
	if ok && entry.InstanceID == instanceID && entry.ConnectionID == connectionID {
		delete(f.presence, userID)
	}
	return nil
}

func (f *fakeCoordinator) LookupPresence(_ context.Context, userID string, now time.Time) (state.PresenceEntry, bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.lookupErr != nil {
		return state.PresenceEntry{}, false, f.lookupErr
	}
	entry, ok := f.presence[userID]
	if !ok || !entry.ExpiresAt.After(now) {
		return state.PresenceEntry{}, false, nil
	}
	return entry, true, nil
}

func (f *fakeCoordinator) IsPresent(ctx context.Context, userID string, now time.Time) (bool, error) {
	_, ok, err := f.LookupPresence(ctx, userID, now)
	return ok, err
}

func (f *fakeCoordinator) PublishUserMessage(_ context.Context, userID string, payload []byte) error {
	f.mu.Lock()
	f.publishCalls++
	f.publishedUser = append(f.publishedUser, userID)
	f.publishedBody = append(f.publishedBody, append([]byte(nil), payload...))
	handlers := make([]func(string, []byte), 0, len(f.subs))
	for _, h := range f.subs {
		handlers = append(handlers, h)
	}
	f.mu.Unlock()
	for _, h := range handlers {
		h(userID, append([]byte(nil), payload...))
	}
	return nil
}

func (f *fakeCoordinator) SubscribeUserMessages(ctx context.Context, handler func(userID string, payload []byte)) error {
	f.mu.Lock()
	id := f.nextSub
	f.nextSub++
	f.subs[id] = handler
	f.mu.Unlock()
	<-ctx.Done()
	f.mu.Lock()
	delete(f.subs, id)
	f.mu.Unlock()
	return nil
}

func (f *fakeCoordinator) subscriberCount() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.subs)
}

func (f *fakeCoordinator) presenceOwner(userID string) (state.PresenceEntry, bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	entry, ok := f.presence[userID]
	return entry, ok
}

func startHubWSServer(t *testing.T, hub *Hub) string {
	t.Helper()
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.GET("/ws", func(c *gin.Context) {
		c.Set("user_id", c.Query("user"))
		c.Set("role", c.Query("role"))
		hub.HandleWS(c)
	})
	srv := httptest.NewServer(r)
	t.Cleanup(srv.Close)
	return "ws" + strings.TrimPrefix(srv.URL, "http") + "/ws"
}

func dialHubWS(t *testing.T, baseURL, userID, role string) *websocket.Conn {
	t.Helper()
	conn, _, err := websocket.DefaultDialer.Dial(baseURL+"?user="+userID+"&role="+role, http.Header{})
	if err != nil {
		t.Fatalf("dial %s: %v", baseURL, err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	return conn
}

func eventually(t *testing.T, timeout time.Duration, cond func() bool, msg string) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if cond() {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal(msg)
}

func TestHubSharedPresenceFanoutAndPushSuppression(t *testing.T) {
	coord := newFakeCoordinator()
	hubA := NewHub()
	hubA.EnableSharedState(coord, "inst-a")
	defer hubA.Close()
	hubB := NewHub()
	hubB.EnableSharedState(coord, "inst-b")
	defer hubB.Close()
	eventually(t, time.Second, func() bool { return coord.subscriberCount() == 2 }, "shared subscribers did not start")

	baseB := startHubWSServer(t, hubB)
	connB := dialHubWS(t, baseB, "u1", "driver")

	// Push suppression / dispatch liveness on replica A must see the socket
	// connected to replica B through shared presence.
	eventually(t, time.Second, func() bool { return hubA.IsConnected("u1") }, "hubA did not observe remote presence")
	if !hubB.IsConnected("u1") {
		t.Error("hubB lost its own local presence")
	}

	// Send from replica A (where the user has no socket): it must fan out and
	// arrive on replica B's socket exactly once.
	hubA.SendToUser("u1", map[string]string{"type": "ride.updated", "status": "accepted"})

	if err := connB.SetReadDeadline(time.Now().Add(2 * time.Second)); err != nil {
		t.Fatalf("set deadline: %v", err)
	}
	_, frame, err := connB.ReadMessage()
	if err != nil {
		t.Fatalf("read fanout frame: %v", err)
	}
	var decoded map[string]string
	if err := json.Unmarshal(frame, &decoded); err != nil {
		t.Fatalf("decode frame %q: %v", string(frame), err)
	}
	if decoded["type"] != "ride.updated" || decoded["status"] != "accepted" {
		t.Errorf("frame = %v, want ride.updated/accepted", decoded)
	}

	// No duplicate frame from the local-origin subscriber.
	if err := connB.SetReadDeadline(time.Now().Add(150 * time.Millisecond)); err != nil {
		t.Fatalf("set duplicate deadline: %v", err)
	}
	if _, dup, err := connB.ReadMessage(); err == nil {
		t.Errorf("unexpected duplicate frame: %s", string(dup))
	}

	// Disconnect clears shared presence so push suppression stops.
	_ = connB.Close()
	eventually(t, time.Second, func() bool { return !hubA.IsConnected("u1") }, "hubA still sees user connected after disconnect")
}

func TestHubSharedStaleLocalSocketDoesNotDeliverAfterRemoteReconnect(t *testing.T) {
	coord := newFakeCoordinator()
	hubA := NewHub()
	hubA.EnableSharedState(coord, "inst-a")
	defer hubA.Close()
	hubB := NewHub()
	hubB.EnableSharedState(coord, "inst-b")
	defer hubB.Close()
	eventually(t, time.Second, func() bool { return coord.subscriberCount() == 2 }, "shared subscribers did not start")

	baseA := startHubWSServer(t, hubA)
	baseB := startHubWSServer(t, hubB)
	oldConnB := dialHubWS(t, baseB, "u2", "rider")
	eventually(t, time.Second, func() bool {
		entry, ok := coord.presenceOwner("u2")
		return ok && entry.InstanceID == "inst-b"
	}, "presence not registered on inst-b")

	newConnA := dialHubWS(t, baseA, "u2", "rider")
	eventually(t, time.Second, func() bool {
		entry, ok := coord.presenceOwner("u2")
		return ok && entry.InstanceID == "inst-a"
	}, "presence did not move to inst-a")

	// Replica B still has the old local socket in memory, but it no longer
	// owns the shared presence row: sending from B must fan out to A's socket
	// instead of double-delivering to the stale B socket.
	hubB.SendToUser("u2", map[string]string{"type": "ride.updated", "status": "driver_arrived"})

	if err := newConnA.SetReadDeadline(time.Now().Add(2 * time.Second)); err != nil {
		t.Fatalf("set deadline: %v", err)
	}
	_, frame, err := newConnA.ReadMessage()
	if err != nil {
		t.Fatalf("new socket did not receive fanout: %v", err)
	}
	var decoded map[string]string
	if err := json.Unmarshal(frame, &decoded); err != nil {
		t.Fatalf("decode frame %q: %v", string(frame), err)
	}
	if decoded["status"] != "driver_arrived" {
		t.Errorf("frame = %v, want driver_arrived", decoded)
	}

	if err := oldConnB.SetReadDeadline(time.Now().Add(150 * time.Millisecond)); err != nil {
		t.Fatalf("set old socket deadline: %v", err)
	}
	if _, dup, err := oldConnB.ReadMessage(); err == nil {
		t.Errorf("stale socket received duplicate frame: %s", string(dup))
	}
}

type hubStateObserver struct {
	mu       sync.Mutex
	outcomes []string
}

func (o *hubStateObserver) ObserveState(_ context.Context, ev state.Event) {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.outcomes = append(o.outcomes, ev.Outcome)
}

func (o *hubStateObserver) snapshot() []string {
	o.mu.Lock()
	defer o.mu.Unlock()
	return append([]string(nil), o.outcomes...)
}

func (o *hubStateObserver) has(want string) bool {
	for _, got := range o.snapshot() {
		if got == want {
			return true
		}
	}
	return false
}

func TestHubSharedPresenceStoreErrorFallsBackLocallyAndObserves(t *testing.T) {
	coord := newFakeCoordinator()
	coord.lookupErr = context.DeadlineExceeded
	observer := &hubStateObserver{}
	hub := NewHub()
	hub.SetStateObserver(observer)
	hub.EnableSharedState(coord, "inst-a")
	defer hub.Close()

	addClient(hub, "local-user", 0)

	if !hub.IsConnected("local-user") {
		t.Error("IsConnected should fall back to live local client when shared presence lookup fails")
	}
	if !observer.has("store_error") || !observer.has("fallback_local") {
		t.Errorf("observer outcomes = %v, want store_error and fallback_local", observer.snapshot())
	}
}
