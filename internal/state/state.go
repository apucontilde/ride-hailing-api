// Package state defines the small shared-coordination abstraction used when
// the API runs as more than one replica (api_plans/[ops]_multi_instance_state.md).
//
// Redis is intentionally NOT a dependency. The shared implementation is
// PostgreSQL-first (tables + advisory locks + LISTEN/NOTIFY) because Postgres
// is already the system of record; STATE_BACKEND=memory keeps the existing
// in-process implementations for a single API instance. Adding an external
// store later is a trigger-based decision (measured scale beyond what Postgres
// can serve), never a hidden hard dependency.
//
// Sessions are deliberately NOT part of this abstraction: JWT access tokens
// stay stateless and refresh/revocation stays in Postgres with no server-side
// JWT session cache, so revocation stays fail-closed on every replica.
package state

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"os"
	"strings"
	"time"
)

// Backend names accepted by STATE_BACKEND. memory is the safe single-instance
// default; postgres turns on cross-replica rate limits, leases, presence and
// WS fan-out.
const (
	BackendMemory   = "memory"
	BackendPostgres = "postgres"
)

// ParseBackend validates STATE_BACKEND fail-closed. Only an explicit "memory"
// or "postgres" (case-insensitive, surrounding whitespace ignored) is accepted;
// unset/empty defaults to memory. Any other value — including the retired
// "shared", "single" and "single-instance" aliases — returns an error so config
// validation fails startup instead of silently falling back to memory.
func ParseBackend(raw string) (string, error) {
	switch normalized := strings.ToLower(strings.TrimSpace(raw)); normalized {
	case "", BackendMemory:
		return BackendMemory, nil
	case BackendPostgres:
		return BackendPostgres, nil
	default:
		return "", fmt.Errorf("invalid STATE_BACKEND %q: must be %q or %q", raw, BackendMemory, BackendPostgres)
	}
}

// DefaultInstanceID returns a process-unique identity used in leases, presence
// rows and fan-out payloads when INSTANCE_ID is unset.
func DefaultInstanceID() string {
	host, err := os.Hostname()
	if err != nil || strings.TrimSpace(host) == "" {
		host = "api"
	}
	suffix := make([]byte, 6)
	if _, err := rand.Read(suffix); err != nil {
		return fmt.Sprintf("%s-%d-%d", host, os.Getpid(), time.Now().UnixNano())
	}
	return fmt.Sprintf("%s-%d-%s", host, os.Getpid(), hex.EncodeToString(suffix))
}

// RateLimitRequest is one sliding-window admission check. Now is injectable so
// tests can drive window rollover deterministically; zero uses the clock.
type RateLimitRequest struct {
	Key    string
	Limit  int
	Window time.Duration
	Now    time.Time
}

// RateLimitDecision is the admission result. Remaining mirrors the existing
// X-RateLimit-Remaining header semantics (requests left AFTER this one).
type RateLimitDecision struct {
	Allowed    bool
	Remaining  int
	RetryAfter time.Duration
}

// RateLimitStore is the rate-limit capability. Both the default in-memory
// limiter and the Postgres backend satisfy it.
type RateLimitStore interface {
	Allow(ctx context.Context, req RateLimitRequest) (RateLimitDecision, error)
}

// RateLimitPruner is an optional capability for removing hits older than a
// cutoff across all keys (background housekeeping).
type RateLimitPruner interface {
	DeleteRateLimitHitsBefore(ctx context.Context, before time.Time) (int64, error)
}

// LeaseStore provides cross-replica mutually-exclusive leases with expiry.
// A lease is held by exactly one owner; expiry allows failover after a crash.
type LeaseStore interface {
	Acquire(ctx context.Context, key, owner string, ttl time.Duration) (bool, error)
	Renew(ctx context.Context, key, owner string, ttl time.Duration) (bool, error)
	Release(ctx context.Context, key, owner string) (bool, error)
}

// PresenceEntry is one user's active WebSocket connection ownership.
type PresenceEntry struct {
	UserID       string
	InstanceID   string
	ConnectionID string
	SeenAt       time.Time
	ExpiresAt    time.Time
}

// PresenceStore is the shared WebSocket presence registry. Timestamps are
// supplied by the caller so expiry is deterministic and mirrors the local
// hub's liveness judgement.
type PresenceStore interface {
	RegisterPresence(ctx context.Context, entry PresenceEntry) error
	TouchPresence(ctx context.Context, userID, instanceID, connectionID string, seenAt, expiresAt time.Time) (bool, error)
	ClearPresence(ctx context.Context, userID, instanceID, connectionID string) error
	LookupPresence(ctx context.Context, userID string, now time.Time) (PresenceEntry, bool, error)
	IsPresent(ctx context.Context, userID string, now time.Time) (bool, error)
}

// UserMessageBus fans a JSON WebSocket frame out to the replica that owns a
// user's live socket. Postgres LISTEN/NOTIFY is the first implementation.
type UserMessageBus interface {
	PublishUserMessage(ctx context.Context, userID string, payload []byte) error
	// SubscribeUserMessages blocks until ctx is cancelled, invoking handler for
	// every published user message. Returning an error lets the caller retry.
	SubscribeUserMessages(ctx context.Context, handler func(userID string, payload []byte)) error
}

// Coordinator is the full shared-state capability set required for a
// multi-instance deployment (rate limits, leases, presence, WS fan-out).
type Coordinator interface {
	RateLimitStore
	LeaseStore
	PresenceStore
	UserMessageBus
}

// Event is a metrics/alerts hook payload for state-store outages, lease
// contention and fallback behavior. Outcomes currently emitted:
//   - "store_error": shared store call failed
//   - "contention": lease/rate-limit/in-flight lock contention
//   - "fallback_local": operation degraded to local single-instance behavior
//   - "fail_open": rate limiter allowed the request despite store outage
//   - "fail_closed": rate limiter rejected the request due to store outage
//   - "lease_lost": presence ownership was taken over by another instance
//   - "evicted": stale local socket was cleared/closed after lease loss
//   - "limited": rate limiter rejected a request with the 429 contract
type Event struct {
	Component  string
	Op         string
	Outcome    string
	InstanceID string
	Err        error
}

// Observer receives state events. Implementations must be cheap and
// non-blocking (mirrors OutboxObserver/PaymentObserver in this repo).
type Observer interface {
	ObserveState(ctx context.Context, event Event)
}

// ObserverFunc adapts a function to Observer.
type ObserverFunc func(ctx context.Context, event Event)

func (f ObserverFunc) ObserveState(ctx context.Context, event Event) {
	if f != nil {
		f(ctx, event)
	}
}

// Emit forwards an event to observer when configured. Nil-safe.
func Emit(observer Observer, ctx context.Context, event Event) {
	if observer != nil {
		observer.ObserveState(ctx, event)
	}
}
