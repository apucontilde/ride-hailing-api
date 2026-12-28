package state

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"strings"
	"sync"
	"time"

	"github.com/jmoiron/sqlx"
	"github.com/lib/pq"
)

const (
	// userMessageChannel is the single Postgres LISTEN/NOTIFY channel for
	// cross-replica WebSocket user fan-out. Payloads are JSON envelopes carrying
	// the target user id and the already-marshalled WS frame bytes.
	userMessageChannel = "ridehailing_ws_user_messages"
	// maxNotifyPayloadBytes stays under PostgreSQL's 8000-byte NOTIFY payload
	// limit, leaving room for the envelope. Larger frames are rejected by
	// PublishUserMessage so the caller can log/fallback rather than silently
	// losing a notification.
	maxNotifyPayloadBytes = 7000
)

// Postgres is the Postgres-backed Coordinator: sliding-window rate limits,
// leases, WebSocket presence and LISTEN/NOTIFY fan-out. It adds no dependency
// beyond the database already required by the API.
type Postgres struct {
	db       *sqlx.DB
	dsn      string
	mu       sync.RWMutex
	observer Observer
}

var _ Coordinator = (*Postgres)(nil)

// NewPostgres builds the shared-state implementation over the existing pool.
// dsn is used only by the LISTEN/NOTIFY subscriber (pq.Listener needs a DSN);
// pass cfg.DatabaseURL(). Presence/rate-limit/lease queries use db so a test
// schema search_path on the pool is honored.
func NewPostgres(db *sqlx.DB, dsn string) *Postgres {
	return &Postgres{db: db, dsn: dsn}
}

// SetObserver installs the metrics/alerts hook.
func (p *Postgres) SetObserver(observer Observer) {
	if p == nil {
		return
	}
	p.mu.Lock()
	p.observer = observer
	p.mu.Unlock()
}

func (p *Postgres) emit(ctx context.Context, op, outcome string, err error) {
	if p == nil {
		return
	}
	p.mu.RLock()
	observer := p.observer
	p.mu.RUnlock()
	Emit(observer, ctx, Event{Component: "state_postgres", Op: op, Outcome: outcome, Err: err})
}

func (p *Postgres) ready() error {
	if p == nil || p.db == nil {
		return errors.New("shared state: postgres store is not configured")
	}
	return nil
}

// Allow performs one atomic sliding-window admission check. A per-key
// transaction takes pg_advisory_xact_lock so concurrent replicas serialize on
// that key, then prunes expires hits, counts the remaining window and inserts
// the new hit in one transaction. No double-counting across replicas.
func (p *Postgres) Allow(ctx context.Context, req RateLimitRequest) (RateLimitDecision, error) {
	if err := p.ready(); err != nil {
		return RateLimitDecision{}, err
	}
	if ctx == nil {
		ctx = context.Background()
	}
	key := strings.TrimSpace(req.Key)
	if key == "" {
		return RateLimitDecision{}, errors.New("rate limit: key is required")
	}
	if req.Limit <= 0 {
		return RateLimitDecision{Allowed: false, Remaining: 0, RetryAfter: req.Window}, nil
	}
	if req.Window <= 0 {
		return RateLimitDecision{}, errors.New("rate limit: window must be positive")
	}

	tx, err := p.db.BeginTxx(ctx, nil)
	if err != nil {
		return RateLimitDecision{}, fmt.Errorf("rate limit: begin transaction: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.ExecContext(ctx,
		`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`,
		"rate_limit:"+key); err != nil {
		return RateLimitDecision{}, fmt.Errorf("rate limit: lock key: %w", err)
	}

	now := req.Now
	if now.IsZero() {
		if err := tx.GetContext(ctx, &now, `SELECT NOW()`); err != nil {
			return RateLimitDecision{}, fmt.Errorf("rate limit: read database clock: %w", err)
		}
	}
	now = now.UTC()
	cutoff := now.Add(-req.Window)

	if _, err := tx.ExecContext(ctx,
		`DELETE FROM rate_limit_hits WHERE limit_key = $1 AND hit_at <= $2`,
		key, cutoff); err != nil {
		return RateLimitDecision{}, fmt.Errorf("rate limit: prune window: %w", err)
	}

	var window struct {
		Count  int64        `db:"cnt"`
		Oldest sql.NullTime `db:"oldest"`
	}
	if err := tx.GetContext(ctx, &window, `
		SELECT COUNT(*) AS cnt, MIN(hit_at) AS oldest
		FROM rate_limit_hits
		WHERE limit_key = $1 AND hit_at > $2`, key, cutoff); err != nil {
		return RateLimitDecision{}, fmt.Errorf("rate limit: count window: %w", err)
	}

	if int(window.Count) >= req.Limit {
		retryAfter := time.Duration(0)
		if window.Oldest.Valid {
			retryAfter = window.Oldest.Time.Add(req.Window).Sub(now)
			if retryAfter < 0 {
				retryAfter = 0
			}
		}
		if err := tx.Commit(); err != nil {
			return RateLimitDecision{}, fmt.Errorf("rate limit: commit rejected window: %w", err)
		}
		return RateLimitDecision{Allowed: false, Remaining: 0, RetryAfter: retryAfter}, nil
	}

	if _, err := tx.ExecContext(ctx,
		`INSERT INTO rate_limit_hits (limit_key, hit_at) VALUES ($1, $2)`,
		key, now); err != nil {
		return RateLimitDecision{}, fmt.Errorf("rate limit: record hit: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return RateLimitDecision{}, fmt.Errorf("rate limit: commit hit: %w", err)
	}
	remaining := req.Limit - int(window.Count) - 1
	if remaining < 0 {
		remaining = 0
	}
	return RateLimitDecision{Allowed: true, Remaining: remaining}, nil
}

// DeleteRateLimitHitsBefore prunes old rows across keys (background sweep).
func (p *Postgres) DeleteRateLimitHitsBefore(ctx context.Context, before time.Time) (int64, error) {
	if err := p.ready(); err != nil {
		return 0, err
	}
	if ctx == nil {
		ctx = context.Background()
	}
	res, err := p.db.ExecContext(ctx,
		`DELETE FROM rate_limit_hits WHERE hit_at <= $1`, before.UTC())
	if err != nil {
		return 0, fmt.Errorf("rate limit: prune old hits: %w", err)
	}
	affected, err := res.RowsAffected()
	if err != nil {
		return 0, fmt.Errorf("rate limit: prune old hits rows: %w", err)
	}
	return affected, nil
}

// Acquire claims a lease for owner when free, expired, or already owned. It
// uses database time so all replicas agree on expiry.
func (p *Postgres) Acquire(ctx context.Context, key, owner string, ttl time.Duration) (bool, error) {
	if err := p.ready(); err != nil {
		return false, err
	}
	if ctx == nil {
		ctx = context.Background()
	}
	key = strings.TrimSpace(key)
	owner = strings.TrimSpace(owner)
	if key == "" || owner == "" {
		return false, errors.New("lease: key and owner are required")
	}
	if ttl <= 0 {
		return false, errors.New("lease: ttl must be positive")
	}
	var got string
	err := p.db.GetContext(ctx, &got, `
		INSERT INTO state_leases (lease_key, owner, expires_at, updated_at)
		VALUES ($1, $2, NOW() + make_interval(secs => $3::double precision), NOW())
		ON CONFLICT (lease_key) DO UPDATE
			SET owner = EXCLUDED.owner,
			    expires_at = EXCLUDED.expires_at,
			    updated_at = NOW()
			WHERE state_leases.expires_at <= NOW()
			   OR state_leases.owner = EXCLUDED.owner
		RETURNING owner`,
		key, owner, ttl.Seconds())
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("lease: acquire %q: %w", key, err)
	}
	return got == owner, nil
}

// Renew extends a lease still owned by owner. False means the lease was lost or
// expired and is no longer ours.
func (p *Postgres) Renew(ctx context.Context, key, owner string, ttl time.Duration) (bool, error) {
	if err := p.ready(); err != nil {
		return false, err
	}
	if ctx == nil {
		ctx = context.Background()
	}
	key = strings.TrimSpace(key)
	owner = strings.TrimSpace(owner)
	if key == "" || owner == "" {
		return false, errors.New("lease: key and owner are required")
	}
	if ttl <= 0 {
		return false, errors.New("lease: ttl must be positive")
	}
	res, err := p.db.ExecContext(ctx, `
		UPDATE state_leases
		SET expires_at = NOW() + make_interval(secs => $3::double precision),
		    updated_at = NOW()
		WHERE lease_key = $1 AND owner = $2 AND expires_at > NOW()`,
		key, owner, ttl.Seconds())
	if err != nil {
		return false, fmt.Errorf("lease: renew %q: %w", key, err)
	}
	affected, err := res.RowsAffected()
	if err != nil {
		return false, fmt.Errorf("lease: renew %q rows: %w", key, err)
	}
	return affected > 0, nil
}

// Release removes a lease only when still owned by owner.
func (p *Postgres) Release(ctx context.Context, key, owner string) (bool, error) {
	if err := p.ready(); err != nil {
		return false, err
	}
	if ctx == nil {
		ctx = context.Background()
	}
	key = strings.TrimSpace(key)
	owner = strings.TrimSpace(owner)
	if key == "" || owner == "" {
		return false, errors.New("lease: key and owner are required")
	}
	res, err := p.db.ExecContext(ctx,
		`DELETE FROM state_leases WHERE lease_key = $1 AND owner = $2`, key, owner)
	if err != nil {
		return false, fmt.Errorf("lease: release %q: %w", key, err)
	}
	affected, err := res.RowsAffected()
	if err != nil {
		return false, fmt.Errorf("lease: release %q rows: %w", key, err)
	}
	return affected > 0, nil
}

// RegisterPresence upserts the user's active connection ownership. Newest
// registration wins (matching the single-instance hub's evict-on-reconnect).
func (p *Postgres) RegisterPresence(ctx context.Context, entry PresenceEntry) error {
	if err := p.ready(); err != nil {
		return err
	}
	if ctx == nil {
		ctx = context.Background()
	}
	entry.UserID = strings.TrimSpace(entry.UserID)
	entry.InstanceID = strings.TrimSpace(entry.InstanceID)
	entry.ConnectionID = strings.TrimSpace(entry.ConnectionID)
	if entry.UserID == "" || entry.InstanceID == "" || entry.ConnectionID == "" {
		return errors.New("presence: user, instance and connection ids are required")
	}
	if entry.ExpiresAt.IsZero() {
		return errors.New("presence: expires_at is required")
	}
	seenAt := entry.SeenAt
	if seenAt.IsZero() {
		seenAt = time.Now()
	}
	_, err := p.db.ExecContext(ctx, `
		INSERT INTO ws_presence (user_id, instance_id, connection_id, last_seen, expires_at)
		VALUES ($1, $2, $3, $4, $5)
		ON CONFLICT (user_id) DO UPDATE
			SET instance_id = EXCLUDED.instance_id,
			    connection_id = EXCLUDED.connection_id,
			    last_seen = EXCLUDED.last_seen,
			    expires_at = EXCLUDED.expires_at`,
		entry.UserID, entry.InstanceID, entry.ConnectionID, seenAt.UTC(), entry.ExpiresAt.UTC())
	if err != nil {
		return fmt.Errorf("presence: register %q: %w", entry.UserID, err)
	}
	return nil
}

// TouchPresence refreshes liveness only when the caller still owns the row.
// False tells the hub another replica has evicted this socket.
func (p *Postgres) TouchPresence(ctx context.Context, userID, instanceID, connectionID string, seenAt, expiresAt time.Time) (bool, error) {
	if err := p.ready(); err != nil {
		return false, err
	}
	if ctx == nil {
		ctx = context.Background()
	}
	if seenAt.IsZero() {
		seenAt = time.Now()
	}
	if expiresAt.IsZero() {
		return false, errors.New("presence: expires_at is required")
	}
	res, err := p.db.ExecContext(ctx, `
		UPDATE ws_presence
		SET last_seen = $4, expires_at = $5
		WHERE user_id = $1 AND instance_id = $2 AND connection_id = $3`,
		userID, instanceID, connectionID, seenAt.UTC(), expiresAt.UTC())
	if err != nil {
		return false, fmt.Errorf("presence: touch %q: %w", userID, err)
	}
	affected, err := res.RowsAffected()
	if err != nil {
		return false, fmt.Errorf("presence: touch %q rows: %w", userID, err)
	}
	return affected > 0, nil
}

// ClearPresence deletes the row only when it still belongs to this connection,
// so a disconnect after a reconnect cannot erase the new socket's presence.
func (p *Postgres) ClearPresence(ctx context.Context, userID, instanceID, connectionID string) error {
	if err := p.ready(); err != nil {
		return err
	}
	if ctx == nil {
		ctx = context.Background()
	}
	_, err := p.db.ExecContext(ctx, `
		DELETE FROM ws_presence
		WHERE user_id = $1 AND instance_id = $2 AND connection_id = $3`,
		userID, instanceID, connectionID)
	if err != nil {
		return fmt.Errorf("presence: clear %q: %w", userID, err)
	}
	return nil
}

// LookupPresence returns the live presence row for userID, or false when absent
// or expired relative to now.
func (p *Postgres) LookupPresence(ctx context.Context, userID string, now time.Time) (PresenceEntry, bool, error) {
	if err := p.ready(); err != nil {
		return PresenceEntry{}, false, err
	}
	if ctx == nil {
		ctx = context.Background()
	}
	if now.IsZero() {
		now = time.Now()
	}
	var row struct {
		UserID       string    `db:"user_id"`
		InstanceID   string    `db:"instance_id"`
		ConnectionID string    `db:"connection_id"`
		LastSeen     time.Time `db:"last_seen"`
		ExpiresAt    time.Time `db:"expires_at"`
	}
	err := p.db.GetContext(ctx, &row, `
		SELECT user_id, instance_id, connection_id, last_seen, expires_at
		FROM ws_presence
		WHERE user_id = $1 AND expires_at > $2`,
		userID, now.UTC())
	if errors.Is(err, sql.ErrNoRows) {
		return PresenceEntry{}, false, nil
	}
	if err != nil {
		return PresenceEntry{}, false, fmt.Errorf("presence: lookup %q: %w", userID, err)
	}
	return PresenceEntry{
		UserID:       row.UserID,
		InstanceID:   row.InstanceID,
		ConnectionID: row.ConnectionID,
		SeenAt:       row.LastSeen,
		ExpiresAt:    row.ExpiresAt,
	}, true, nil
}

// IsPresent reports whether userID has a live connection on any replica.
func (p *Postgres) IsPresent(ctx context.Context, userID string, now time.Time) (bool, error) {
	if err := p.ready(); err != nil {
		return false, err
	}
	if ctx == nil {
		ctx = context.Background()
	}
	if now.IsZero() {
		now = time.Now()
	}
	var present bool
	if err := p.db.GetContext(ctx, &present, `
		SELECT EXISTS(
			SELECT 1 FROM ws_presence
			WHERE user_id = $1 AND expires_at > $2
		)`, userID, now.UTC()); err != nil {
		return false, fmt.Errorf("presence: is present %q: %w", userID, err)
	}
	return present, nil
}

type userMessageEnvelope struct {
	UserID  string          `json:"user_id"`
	Payload json.RawMessage `json:"payload"`
}

// PublishUserMessage notifies all replicas of a WS frame for userID via
// pg_notify. The payload is the JSON-marshalled frame.
func (p *Postgres) PublishUserMessage(ctx context.Context, userID string, payload []byte) error {
	if err := p.ready(); err != nil {
		return err
	}
	if ctx == nil {
		ctx = context.Background()
	}
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return errors.New("fanout: user id is required")
	}
	if len(payload) > maxNotifyPayloadBytes {
		return fmt.Errorf("fanout: payload is %d bytes, exceeds %d-byte notify limit", len(payload), maxNotifyPayloadBytes)
	}
	envelope, err := json.Marshal(userMessageEnvelope{UserID: userID, Payload: payload})
	if err != nil {
		return fmt.Errorf("fanout: encode envelope: %w", err)
	}
	if len(envelope) > 8000 {
		return fmt.Errorf("fanout: envelope is %d bytes, exceeds notify limit", len(envelope))
	}
	if _, err := p.db.ExecContext(ctx,
		`SELECT pg_notify($1, $2)`, userMessageChannel, string(envelope)); err != nil {
		return fmt.Errorf("fanout: publish to %q: %w", userID, err)
	}
	return nil
}

// SubscribeUserMessages listens on the fan-out channel until ctx is cancelled.
// pq.Listener handles reconnects; a returned error lets the hub retry.
func (p *Postgres) SubscribeUserMessages(ctx context.Context, handler func(userID string, payload []byte)) error {
	if p == nil || strings.TrimSpace(p.dsn) == "" {
		return errors.New("fanout: postgres DSN is required for LISTEN/NOTIFY")
	}
	if handler == nil {
		return errors.New("fanout: handler is required")
	}
	if ctx == nil {
		ctx = context.Background()
	}
	listener := pq.NewListener(p.dsn, 500*time.Millisecond, 30*time.Second,
		func(event pq.ListenerEventType, eventErr error) {
			if eventErr != nil && ctx.Err() == nil {
				log.Printf("state: ws fanout listener event=%v err=%v", event, eventErr)
				p.emit(ctx, "subscribe", "store_error", eventErr)
			}
		})
	// Listen can block indefinitely while reconnecting; ctx cancellation must
	// close the listener to unblock it (important for Hub.Close/tests).
	var closeOnce sync.Once
	closeListener := func() { closeOnce.Do(func() { _ = listener.Close() }) }
	done := make(chan struct{})
	defer func() {
		close(done)
		closeListener()
	}()
	go func() {
		select {
		case <-ctx.Done():
			closeListener()
		case <-done:
		}
	}()
	if err := listener.Listen(userMessageChannel); err != nil {
		if ctx.Err() != nil {
			return nil
		}
		return fmt.Errorf("fanout: listen %s: %w", userMessageChannel, err)
	}

	ping := time.NewTicker(30 * time.Second)
	defer ping.Stop()
	for {
		select {
		case <-ctx.Done():
			return nil
		case <-ping.C:
			if err := listener.Ping(); err != nil {
				log.Printf("state: ws fanout listener ping failed: %v", err)
				p.emit(ctx, "subscribe_ping", "store_error", err)
			}
		case notification, ok := <-listener.NotificationChannel():
			if !ok {
				return nil
			}
			if notification == nil || notification.Channel != userMessageChannel {
				continue
			}
			var envelope userMessageEnvelope
			if err := json.Unmarshal([]byte(notification.Extra), &envelope); err != nil {
				log.Printf("state: ws fanout decode notification failed: %v", err)
				p.emit(ctx, "subscribe_decode", "store_error", err)
				continue
			}
			if strings.TrimSpace(envelope.UserID) == "" {
				continue
			}
			handler(envelope.UserID, append([]byte(nil), envelope.Payload...))
		}
	}
}
