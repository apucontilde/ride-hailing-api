package websocket

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/gorilla/websocket"

	"ride-hailing-api/internal/repository"
	"ride-hailing-api/internal/state"
)

// clientLivenessTTL is how long a registered client keeps reading as connected
// without any inbound traffic (a frame, a ping, or a pong). It must sit above
// the driver keepalive cadence (25 s, driver_app_plans
// [dispatch]_keepalive_and_offer_reliability) and below the dispatch offer
// window (30 s, internal/service/dispatch_observability.go), so a live driver
// stays visible while a half-open socket stops counting as connected well
// before an offer would be wasted on it (api_plans [dispatch]_offer_path_fixes
// §A3).
const clientLivenessTTL = 28 * time.Second

// serverPingInterval is how often the hub sends a protocol-level ping on every
// connection. The pong reply refreshes lastSeen, so a client that stays quiet
// at the application level (a rider app has no keepalive) still reads as
// connected while the TCP path works, and goes stale when it does not.
const serverPingInterval = 10 * time.Second

// controlWriteTimeout bounds the individual WriteControl calls below. It is
// not a read deadline: an idle connection is never closed for silence, only
// judged by clientLivenessTTL at the moment presence is asked for.
const controlWriteTimeout = 5 * time.Second

type DispatchHandler interface {
	HandleAccept(driverID, rideID string) error
	HandleDecline(driverID, rideID string)
}

var upgrader = websocket.Upgrader{
	CheckOrigin: func(r *http.Request) bool { return true },
}

type Client struct {
	UserID string
	Role   string
	Conn   *websocket.Conn
	mu     sync.Mutex
	// id identifies this connection in the shared presence registry. Newest
	// registration for a user owns the row; older connections lose it.
	id string
	// lastSeen is the wall-clock time (unix nanoseconds, atomic so the read
	// loop and the ping ticker can refresh it without the write mutex) of the
	// last inbound frame or control frame from this client. IsConnected judges
	// presence on it, not on map entry alone.
	lastSeen atomic.Int64
}

// touch records inbound activity on this client. It is called from the read
// loop (every frame, ping, and pong) and is safe from any goroutine.
func (c *Client) touch() {
	c.lastSeen.Store(time.Now().UnixNano())
}

// lastSeenAt returns the time of the client's last observed activity.
func (c *Client) lastSeenAt() time.Time {
	return time.Unix(0, c.lastSeen.Load())
}

func (c *Client) SendJSON(v interface{}) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.Conn.WriteJSON(v)
}

// SendRaw writes an already-marshalled JSON frame (received through the shared
// fan-out bus) under the same write mutex as SendJSON.
func (c *Client) SendRaw(payload []byte) error {
	if c == nil || c.Conn == nil {
		return errors.New("websocket: client connection is nil")
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.Conn.WriteMessage(websocket.TextMessage, payload)
}

const sharedStateTimeout = 2 * time.Second

type Hub struct {
	mu              sync.RWMutex
	clients         map[string]*Client
	dispatchHandler DispatchHandler

	// shared is nil for the default single-instance hub (STATE_BACKEND=memory).
	// With STATE_BACKEND=postgres it carries cross-replica presence and
	// LISTEN/NOTIFY fan-out while preserving the existing WS protocol/frames.
	shared         state.Coordinator
	instanceID     string
	observer       state.Observer
	presenceGauge  func(role string, delta int)
	listenerCancel context.CancelFunc
	listenerDone   chan struct{}
	nextConnID     atomic.Uint64
}

// SetPresenceObserver installs the WS presence count hook (called with +1/-1
// when a user's live local socket is added/replaced/removed). Call before
// serving.
func (h *Hub) SetPresenceObserver(observer func(role string, delta int)) {
	if h != nil {
		h.presenceGauge = observer
	}
}

func (h *Hub) notifyPresence(role string, delta int) {
	if h != nil && h.presenceGauge != nil && delta != 0 {
		h.presenceGauge(role, delta)
	}
}

func NewHub() *Hub {
	return &Hub{
		clients: make(map[string]*Client),
	}
}

// SetStateObserver installs the metrics/alerts hook for presence/fan-out
// store outages and fallback behavior. Call before serving.
func (h *Hub) SetStateObserver(observer state.Observer) {
	h.observer = observer
}

// EnableSharedState attaches the multi-instance coordinator to this hub. It is
// called once at setup before connections are served; failure to subscribe is
// logged/observed and retried while local hub behavior remains usable.
func (h *Hub) EnableSharedState(coord state.Coordinator, instanceID string) {
	if h == nil || coord == nil {
		return
	}
	instanceID = strings.TrimSpace(instanceID)
	if instanceID == "" {
		instanceID = state.DefaultInstanceID()
	}
	h.shared = coord
	h.instanceID = instanceID
	ctx, cancel := context.WithCancel(context.Background())
	h.listenerCancel = cancel
	h.listenerDone = make(chan struct{})
	go func() {
		defer close(h.listenerDone)
		for {
			subErr := coord.SubscribeUserMessages(ctx, h.handleRemoteMessage)
			if ctx.Err() != nil {
				return
			}
			if subErr != nil {
				log.Printf("websocket: shared fanout subscribe failed (retrying): %v", subErr)
				h.observe(ctx, "subscribe", "store_error", subErr)
				h.observe(ctx, "subscribe", "fallback_local", subErr)
			}
			select {
			case <-ctx.Done():
				return
			case <-time.After(time.Second):
			}
		}
	}()
}

// Close stops the shared fan-out subscriber goroutine (tests / graceful
// shutdown). Safe to call when shared state was never enabled or more than once.
func (h *Hub) Close() {
	if h == nil || h.listenerCancel == nil {
		return
	}
	h.listenerCancel()
	<-h.listenerDone
}

func (h *Hub) observe(ctx context.Context, op, outcome string, err error) {
	state.Emit(h.observer, ctx, state.Event{
		Component:  "websocket",
		Op:         op,
		Outcome:    outcome,
		InstanceID: h.instanceID,
		Err:        err,
	})
}

func (h *Hub) newConnectionID() string {
	prefix := h.instanceID
	if prefix == "" {
		prefix = "local"
	}
	return fmt.Sprintf("%s-%d", prefix, h.nextConnID.Add(1))
}

func (h *Hub) SetDispatchHandler(dh DispatchHandler) {
	h.dispatchHandler = dh
}

func (h *Hub) HandleWS(c *gin.Context) {
	userID, _ := c.Get("user_id")
	role, _ := c.Get("role")

	conn, err := upgrader.Upgrade(c.Writer, c.Request, nil)
	if err != nil {
		log.Printf("websocket upgrade failed: %v", err)
		return
	}

	userIDStr := userID.(string)
	shared := h.shared
	instanceID := h.instanceID

	seenAt := time.Now()
	client := &Client{UserID: userIDStr, Role: role.(string), Conn: conn, id: h.newConnectionID()}
	// Freshly registered clients read as connected: the handshake itself is the
	// proof of liveness.
	client.lastSeen.Store(seenAt.UnixNano())
	if shared != nil {
		regCtx, cancel := context.WithTimeout(context.Background(), sharedStateTimeout)
		regErr := shared.RegisterPresence(regCtx, state.PresenceEntry{
			UserID:       userIDStr,
			InstanceID:   instanceID,
			ConnectionID: client.id,
			SeenAt:       seenAt,
			ExpiresAt:    seenAt.Add(clientLivenessTTL),
		})
		cancel()
		if regErr != nil {
			// Fail-safe: the local socket still works; other replicas simply
			// cannot see this presence while the store is unavailable.
			log.Printf("websocket: shared presence register failed for user %s: %v", userIDStr, regErr)
			h.observe(context.Background(), "register", "store_error", regErr)
			h.observe(context.Background(), "register", "fallback_local", regErr)
		}
	}

	// Protocol-level keepalive: a ping refreshes lastSeen on arrival, and the
	// pong reply (auto-sent by any conforming client, including the Flutter
	// WebSocket implementations) refreshes it again on the way back. Together
	// with the app-level "ping" frame below, this is what makes lastSeen a
	// liveness signal rather than a connection-age counter.
	conn.SetPingHandler(func(appData string) error {
		client.touch()
		return conn.WriteControl(websocket.PongMessage, []byte(appData), time.Now().Add(controlWriteTimeout))
	})
	conn.SetPongHandler(func(appData string) error {
		client.touch()
		return nil
	})

	h.mu.Lock()
	existing, hadExisting := h.clients[userIDStr]
	if hadExisting {
		// Evicting the old socket: a Close error is not actionable here.
		_ = existing.Conn.Close()
	}
	h.clients[userIDStr] = client
	h.mu.Unlock()
	if hadExisting && existing != nil {
		h.notifyPresence(existing.Role, -1)
	}
	h.notifyPresence(client.Role, 1)

	log.Printf("websocket connected: user=%s role=%s", userIDStr, role)

	// Server-initiated pings keep quiet clients (rider apps have no heartbeat)
	// inside the liveness window while the connection is genuinely alive.
	pingDone := make(chan struct{})
	defer close(pingDone)
	go func() {
		ticker := time.NewTicker(serverPingInterval)
		defer ticker.Stop()
		for {
			select {
			case <-pingDone:
				return
			case <-ticker.C:
				// WriteControl is safe for concurrent use with the read loop's
				// pongs and the dispatch path's WriteJSON calls.
				if err := conn.WriteControl(websocket.PingMessage, nil, time.Now().Add(controlWriteTimeout)); err != nil {
					// A failed write ends the ticker; the read loop notices the
					// dead connection and unregisters the client as before.
					return
				}
				if shared != nil {
					if time.Since(client.lastSeenAt()) > clientLivenessTTL {
						// Half-open socket: stop advertising it as live so other
						// replicas stop suppressing pushes/offers for this user.
						clearCtx, clearCancel := context.WithTimeout(context.Background(), sharedStateTimeout)
						if clrErr := shared.ClearPresence(clearCtx, userIDStr, instanceID, client.id); clrErr != nil {
							log.Printf("websocket: shared presence clear failed for user %s: %v", userIDStr, clrErr)
							h.observe(context.Background(), "touch", "store_error", clrErr)
						}
						clearCancel()
						continue
					}
					now := time.Now()
					touchCtx, touchCancel := context.WithTimeout(context.Background(), sharedStateTimeout)
					owned, touchErr := shared.TouchPresence(touchCtx, userIDStr, instanceID, client.id,
						now, now.Add(clientLivenessTTL))
					touchCancel()
					if touchErr != nil {
						log.Printf("websocket: shared presence touch failed for user %s: %v", userIDStr, touchErr)
						h.observe(context.Background(), "touch", "store_error", touchErr)
						h.observe(context.Background(), "touch", "fallback_local", touchErr)
						continue
					}
					if !owned {
						// Another replica registered a newer connection for this
						// user; evict the stale local socket like the local
						// reconnect path does.
						log.Printf("websocket: evicting stale socket for user %s (presence owned by another replica)", userIDStr)
						h.observe(context.Background(), "touch", "lease_lost", nil)
						h.observe(context.Background(), "touch", "evicted", nil)
						_ = conn.Close()
						return
					}
				}
			}
		}
	}()

	defer func() {
		if shared != nil {
			clearCtx, cancel := context.WithTimeout(context.Background(), sharedStateTimeout)
			if clrErr := shared.ClearPresence(clearCtx, userIDStr, instanceID, client.id); clrErr != nil {
				log.Printf("websocket: shared presence clear failed for user %s: %v", userIDStr, clrErr)
				h.observe(context.Background(), "clear", "store_error", clrErr)
			}
			cancel()
		}
		h.mu.Lock()
		// Delete only OUR registration: a reconnect may have already evicted
		// this client and installed a newer one under the same user id, and a
		// blind delete here would unregister the new socket a moment after it
		// registered — exactly the reconnect gap dispatch then skips.
		removed := false
		if current, ok := h.clients[userIDStr]; ok && current == client {
			delete(h.clients, userIDStr)
			removed = true
		}
		h.mu.Unlock()
		if removed {
			h.notifyPresence(client.Role, -1)
		}
		_ = conn.Close()
	}()

	for {
		_, msgBytes, err := conn.ReadMessage()
		if err != nil {
			break
		}
		// Every inbound frame is proof the socket is alive.
		client.touch()

		var incoming struct {
			Type string          `json:"type"`
			Data json.RawMessage `json:"data"`
		}
		if json.Unmarshal(msgBytes, &incoming) != nil {
			continue
		}

		switch incoming.Type {
		case "ride.accept":
			var data struct {
				RideID string `json:"ride_id"`
			}
			if json.Unmarshal(incoming.Data, &data) == nil && h.dispatchHandler != nil {
				driverID, rideID := client.UserID, data.RideID
				// The authoritative accept includes the assignment write and a
				// best-effort ETA route lookup. Run it off the read loop so a
				// slow lookup cannot stall heartbeats/frames; the failure frame
				// is sent from this goroutine (Client.SendJSON is mutex-guarded).
				go func() {
					if err := h.dispatchHandler.HandleAccept(driverID, rideID); err != nil {
						log.Printf("failed to handle ride accept: %v", err)
						sendAcceptFailed(client, rideID, err)
					}
				}()
			}
		case "ride.decline":
			var data struct {
				RideID string `json:"ride_id"`
			}
			if json.Unmarshal(incoming.Data, &data) == nil && h.dispatchHandler != nil {
				h.dispatchHandler.HandleDecline(client.UserID, data.RideID)
			}
		case "ping":
			if err := client.SendJSON(map[string]string{"type": "pong"}); err != nil {
				log.Printf("failed to send pong: %v", err)
			}
		}
	}
}

// classifyAcceptFailure maps the shared accept sentinels to the canonical
// ride.accept_failed code/message. It deliberately uses errors.Is/errors.As
// predicates rather than raw type assertions so wrapped repository conflicts
// classify as RIDE_NOT_PENDING.
func classifyAcceptFailure(err error) (code, message string) {
	switch {
	case errors.Is(err, ErrNoActiveOffer):
		return AcceptFailedOfferExpired, AcceptFailedOfferExpiredMessage
	case errors.Is(err, ErrNotOffered):
		return AcceptFailedNotOffered, AcceptFailedNotOfferedMessage
	case errors.Is(err, repository.ErrConflict):
		return AcceptFailedRideNotPending, AcceptFailedRideNotPendingMessage
	default:
		// The offer was claimed before the write failed; the driver must stop
		// treating it as actionable. The cause is logged, never sent.
		return AcceptFailedOfferExpired, AcceptFailedOfferExpiredMessage
	}
}

func sendAcceptFailed(client *Client, rideID string, err error) {
	code, message := classifyAcceptFailure(err)
	if sendErr := client.SendJSON(OutgoingMessage{
		Type: TypeRideAcceptFailed,
		Data: AcceptFailedData{
			RideID:  rideID,
			Code:    code,
			Message: message,
		},
	}); sendErr != nil {
		log.Printf("failed to send ride.accept_failed to user %s: %v", client.UserID, sendErr)
	}
}

// ownsLocalClient reports whether this hub's local client is the current
// shared-presence owner. A nil shared store is always owned (single-instance
// behavior). A store error fails safe to local ownership; an absent/expired row
// also falls back to the local live socket, while a row owned by another
// instance/connection marks this local socket stale (reconnect race).
func (h *Hub) ownsLocalClient(userID string, client *Client) (bool, error) {
	if h.shared == nil {
		return true, nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), sharedStateTimeout)
	defer cancel()
	entry, ok, err := h.shared.LookupPresence(ctx, userID, time.Now())
	if err != nil {
		return true, err
	}
	if !ok {
		return true, nil
	}
	return entry.InstanceID == h.instanceID && entry.ConnectionID == client.id, nil
}

// IsConnected reports whether userID holds a live socket on ANY replica:
// registered locally (and seen within clientLivenessTTL) or in the shared
// presence registry. Map presence alone cannot tell a live connection from a
// stale entry behind a half-open TCP connection, and dispatch must not spend an
// offer on the latter (api_plans [dispatch]_offer_path_fixes §A3, bug #11).
func (h *Hub) IsConnected(userID string) bool {
	h.mu.RLock()
	client, ok := h.clients[userID]
	h.mu.RUnlock()
	localLive := ok && time.Since(client.lastSeenAt()) <= clientLivenessTTL

	if h.shared == nil {
		return localLive
	}
	if localLive {
		owned, ownErr := h.ownsLocalClient(userID, client)
		if ownErr != nil {
			log.Printf("websocket: shared presence lookup failed for user %s: %v", userID, ownErr)
			h.observe(context.Background(), "lookup", "store_error", ownErr)
			h.observe(context.Background(), "lookup", "fallback_local", ownErr)
			return true
		}
		if owned {
			return true
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), sharedStateTimeout)
	present, err := h.shared.IsPresent(ctx, userID, time.Now())
	cancel()
	if err != nil {
		log.Printf("websocket: shared presence check failed for user %s: %v", userID, err)
		h.observe(context.Background(), "present", "store_error", err)
		h.observe(context.Background(), "present", "fallback_local", err)
		return localLive
	}
	return present
}

// SendToUser delivers a frame to the user's current connection. With shared
// state enabled, a user owned by another replica is reached through the
// Postgres fan-out bus instead of being silently dropped; a stale local socket
// whose ownership moved to another replica is not used for delivery.
func (h *Hub) SendToUser(userID string, msg interface{}) {
	h.mu.RLock()
	client, ok := h.clients[userID]
	h.mu.RUnlock()

	if h.shared == nil {
		if ok {
			if err := client.SendJSON(msg); err != nil {
				log.Printf("failed to send message to user %s: %v", userID, err)
			}
		}
		return
	}

	if ok {
		owned, ownErr := h.ownsLocalClient(userID, client)
		if ownErr != nil {
			log.Printf("websocket: shared presence lookup failed during send for user %s: %v", userID, ownErr)
			h.observe(context.Background(), "send_lookup", "store_error", ownErr)
			h.observe(context.Background(), "send_lookup", "fallback_local", ownErr)
			if err := client.SendJSON(msg); err != nil {
				log.Printf("failed to send message to user %s: %v", userID, err)
			}
			return
		}
		if owned {
			if err := client.SendJSON(msg); err != nil {
				log.Printf("failed to send message to user %s: %v", userID, err)
			}
			return
		}
	}

	payload, err := json.Marshal(msg)
	if err != nil {
		log.Printf("websocket: failed to marshal shared message for user %s: %v", userID, err)
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), sharedStateTimeout)
	pubErr := h.shared.PublishUserMessage(ctx, userID, payload)
	cancel()
	if pubErr != nil {
		log.Printf("websocket: shared fanout publish failed for user %s: %v", userID, pubErr)
		h.observe(context.Background(), "publish", "store_error", pubErr)
		h.observe(context.Background(), "publish", "fallback_local", pubErr)
		// Best-effort local fallback: preserve delivery if a local socket exists
		// and the shared bus is unavailable.
		if ok {
			if err := client.SendJSON(msg); err != nil {
				log.Printf("failed to send message to user %s: %v", userID, err)
			}
		}
	}
}

// handleRemoteMessage delivers a frame received through the shared fan-out bus
// to the local socket only when this hub is still the presence owner.
func (h *Hub) handleRemoteMessage(userID string, payload []byte) {
	h.mu.RLock()
	client, ok := h.clients[userID]
	h.mu.RUnlock()
	if !ok || time.Since(client.lastSeenAt()) > clientLivenessTTL {
		return
	}
	owned, ownErr := h.ownsLocalClient(userID, client)
	if ownErr != nil {
		log.Printf("websocket: shared presence lookup failed during fanout for user %s: %v", userID, ownErr)
		h.observe(context.Background(), "fanout_lookup", "store_error", ownErr)
		h.observe(context.Background(), "fanout_lookup", "fallback_local", ownErr)
	} else if !owned {
		return
	}
	if err := client.SendRaw(payload); err != nil {
		log.Printf("failed to send shared message to user %s: %v", userID, err)
	}
}

// BroadcastToRole remains local-hub-only: no production path uses it, and the
// multi-instance plan's cross-replica requirement is per-user delivery +
// presence/push suppression (SendToUser/IsConnected).
func (h *Hub) BroadcastToRole(role string, msg interface{}) {
	h.mu.RLock()
	defer h.mu.RUnlock()
	for _, client := range h.clients {
		if client.Role == role {
			if err := client.SendJSON(msg); err != nil {
				log.Printf("failed to send message to role %s: %v", role, err)
			}
		}
	}
}
