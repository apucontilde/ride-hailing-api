package middleware

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jmoiron/sqlx"

	"ride-hailing-api/internal/apicontract"
	"ride-hailing-api/internal/state"
)

// maxIdempotencyBodyBytes caps the response copy a keyed request holds in
// memory. Past the cap nothing more is captured and nothing is stored: a
// truncated body would replay as a corrupt success.
const maxIdempotencyBodyBytes = 1 << 20 // 1 MiB

const (
	// defaultIdempotencyLockTTL bounds the in-flight lease for a keyed request.
	// It is longer than the payment charge timeout so a slow legitimate handler
	// is not racing a second replica; a crashed instance's lease expires and
	// another replica can proceed with the same key.
	defaultIdempotencyLockTTL = 60 * time.Second
	idempotencyStoreOpTimeout = 2 * time.Second
	// idempotencyKeyTTL is the documented replay-window lifetime of a stored
	// idempotency key. Rows older than this are ignored by Count/Load; the
	// key may then be reused. The row itself is left for operational cleanup.
	idempotencyKeyTTL = 24 * time.Hour
)

type idempotencyOptions struct {
	leaseStore state.LeaseStore
	owner      string
	lockTTL    time.Duration
	observer   state.Observer
}

func newIdempotencyLeaseOwner(base string) string {
	if strings.TrimSpace(base) == "" {
		base = state.DefaultInstanceID()
	}
	suffix := make([]byte, 8)
	if _, err := rand.Read(suffix); err == nil {
		return base + ":" + hex.EncodeToString(suffix)
	}
	return fmt.Sprintf("%s:%d", base, time.Now().UnixNano())
}

// idempotencyStore is the persistence seam for Idempotency. It exists so the
// middleware is unit-testable without a live database: the repo has no
// go-sqlmock, and the branches that matter (an unreadable stored pair, a losing
// Store) are unreachable through a real *sqlx.DB without fault injection.
type idempotencyStore interface {
	Count(key, userID string) (int, error)
	// Load returns the stored status, the Content-Type the handler wrote, the
	// body as it sits in the JSONB column, and the request fingerprint. Legacy
	// rows have an empty fingerprint and are never replayed.
	Load(key, userID string) (int, string, json.RawMessage, string, error)
	// Store reports whether the row was written; false with a nil error means
	// the pair was already recorded.
	Store(key, userID string, status int, contentType string, body []byte, fingerprint string) (bool, error)
}

// sqlIdempotencyStore is the production idempotencyStore, backed by the
// idempotency_keys table (migration 007; scoped by migration 017; request
// fingerprints added by migration 047). Its unique key is (key, user_id), so two
// users may reuse the same key without colliding or reading back each other's
// replay.
type sqlIdempotencyStore struct {
	db *sqlx.DB
}

func (s *sqlIdempotencyStore) Count(key, userID string) (int, error) {
	var count int
	err := s.db.Get(&count,
		"SELECT COUNT(*) FROM idempotency_keys WHERE key = $1 AND user_id = $2 AND created_at > NOW() - make_interval(secs => $3)",
		key, userID, idempotencyKeyTTL.Seconds())
	return count, err
}

func (s *sqlIdempotencyStore) Load(key, userID string) (int, string, json.RawMessage, string, error) {
	// One row read: a failure of any column must abort the replay, because a
	// zero status, a nil body or a missing content type would answer the client
	// with a lie. A single scan cannot half-succeed, so the property the old
	// two-read comment protected still holds. Rows older than the documented
	// replay TTL are treated as absent (sql.ErrNoRows -> re-run handler).
	var row struct {
		Status      int             `db:"response_status"`
		ContentType string          `db:"response_content_type"`
		Body        json.RawMessage `db:"response_body"`
		Fingerprint string          `db:"request_fingerprint"`
	}
	if err := s.db.Get(&row,
		"SELECT response_status, response_content_type, response_body, COALESCE(request_fingerprint, '') AS request_fingerprint FROM idempotency_keys WHERE key = $1 AND user_id = $2 AND created_at > NOW() - make_interval(secs => $3)",
		key, userID, idempotencyKeyTTL.Seconds()); err != nil {
		return 0, "", nil, "", err
	}
	return row.Status, row.ContentType, row.Body, row.Fingerprint, nil
}

func (s *sqlIdempotencyStore) Store(key, userID string, status int, contentType string, body []byte, fingerprint string) (bool, error) {
	res, err := s.db.Exec(
		"INSERT INTO idempotency_keys (key, user_id, response_status, response_content_type, response_body, request_fingerprint) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (key, user_id) DO NOTHING",
		key, userID, status, contentType, string(body), fingerprint,
	)
	if err != nil {
		return false, err
	}
	// ON CONFLICT DO NOTHING reports success while writing nothing, so the row
	// count is the only way to notice a dropped write.
	affected, err := res.RowsAffected()
	if err != nil {
		return false, err
	}
	return affected > 0, nil
}

func Idempotency(db *sqlx.DB) gin.HandlerFunc {
	// A nil *sqlx.DB means "no idempotency available" (the test suite wires the
	// router with db=nil) and must disable the middleware entirely; a non-nil
	// store over a nil db would panic on every call.
	if db == nil {
		return idempotencyWithStore(nil)
	}
	return idempotencyWithStore(&sqlIdempotencyStore{db: db})
}

// IdempotencyWithState wires the shared in-flight lease when a multi-instance
// coordinator is configured (STATE_BACKEND=postgres). Concurrent replicas
// receiving the same (user, Idempotency-Key) cannot both execute the handler:
// one acquires the lease and the other answers 409 CONFLICT (request already in
// progress) instead of double-processing a money/state mutation. A nil db keeps
// the middleware inert exactly like Idempotency(nil); a lease-store outage
// fails open (logged + observed) so the existing store remains the replay
// authority.
func IdempotencyWithState(db *sqlx.DB, leases state.LeaseStore, instanceID string) gin.HandlerFunc {
	return IdempotencyWithStateObserver(db, leases, instanceID, nil)
}

// IdempotencyWithStateObserver is IdempotencyWithState with the shared-state
// observer attached, so lease-store failures/contention are exported through
// the metrics/alert seam instead of only logged.
func IdempotencyWithStateObserver(db *sqlx.DB, leases state.LeaseStore, instanceID string, observer state.Observer) gin.HandlerFunc {
	if db == nil {
		return idempotencyWithStore(nil)
	}
	return idempotencyWithOptions(&sqlIdempotencyStore{db: db}, idempotencyOptions{
		leaseStore: leases,
		owner:      instanceID,
		lockTTL:    defaultIdempotencyLockTTL,
		observer:   observer,
	})
}

// captureWriter tees the handler's body so the real payload can be stored for
// replay. It wraps the real writer rather than replacing it, so the handler,
// the logger and gin keep the same ResponseWriter they had.
type captureWriter struct {
	gin.ResponseWriter
	buf      bytes.Buffer
	overflow bool
}

// reserve reports whether n more bytes fit under the cap, latching overflow so
// capture stops for the rest of the response.
func (w *captureWriter) reserve(n int) bool {
	if w.overflow || w.buf.Len()+n > maxIdempotencyBodyBytes {
		w.overflow = true
		return false
	}
	return true
}

func (w *captureWriter) Write(b []byte) (int, error) {
	// The tee must not fail the request; a bytes.Buffer write cannot error.
	if w.reserve(len(b)) {
		_, _ = w.buf.Write(b)
	}
	return w.ResponseWriter.Write(b)
}

// WriteString must be overridden, not promoted: gin implements it as
// io.WriteString(w.ResponseWriter, s) (gin/response_writer.go), which bypasses
// Write, so the promoted method would capture nothing. No gin render path uses
// it — c.String and c.JSON both go through Write — but a handler calling
// io.WriteString(c.Writer, …) does, and capturing nothing is the bug this
// middleware exists to prevent.
func (w *captureWriter) WriteString(s string) (int, error) {
	if w.reserve(len(s)) {
		_, _ = w.buf.WriteString(s)
	}
	return w.ResponseWriter.WriteString(s)
}

func (w *captureWriter) body() []byte { return w.buf.Bytes() }

// contentType is the header the handler wrote, captured with the body so a
// replay can echo it. Read after c.Next(), once every write has happened.
func (w *captureWriter) contentType() string { return w.Header().Get("Content-Type") }

// Only 200 and 201 are recorded: a 4xx/5xx is exactly what a retry must not be
// pinned to, and the other 2xx statuses (202, 204, 205, 304) either carry no
// body to replay or must not carry one.
func isReplayableStatus(status int) bool {
	return status == http.StatusOK || status == http.StatusCreated
}

// idempotencyWithStore is Idempotency with an injected store; the router must
// keep calling the public Idempotency(db) constructor.
func idempotencyWithStore(store idempotencyStore) gin.HandlerFunc {
	return idempotencyWithOptions(store, idempotencyOptions{})
}

// idempotencyWithOptions is the testable core: existing callers pass no lease
// store and keep the historical single-instance behavior; shared-state wiring
// adds the cross-replica in-flight lease.
func idempotencyWithOptions(store idempotencyStore, opts idempotencyOptions) gin.HandlerFunc {
	observe := func(c *gin.Context, op, outcome string, err error) {
		state.Emit(opts.observer, c.Request.Context(), state.Event{
			Component:  "idempotency_lease",
			Op:         op,
			Outcome:    outcome,
			InstanceID: opts.owner,
			Err:        err,
		})
	}
	return func(c *gin.Context) {
		key := c.GetHeader("Idempotency-Key")
		required := apicontract.IdempotencyKeyRequired(c.Request.Method, c.FullPath())
		if required {
			trimmed := strings.TrimSpace(key)
			if trimmed == "" {
				abortIdempotencyValidation(c, "Idempotency-Key header is required",
					fmt.Errorf("idempotency: required header missing for %s %s", c.Request.Method, c.FullPath()))
				return
			}
			if !apicontract.ValidIdempotencyKey(trimmed) {
				abortIdempotencyValidation(c, "Invalid Idempotency-Key",
					fmt.Errorf("idempotency: malformed Idempotency-Key header on %s %s", c.Request.Method, c.FullPath()))
				return
			}
			key = trimmed
		}
		if key == "" || store == nil {
			c.Next()
			return
		}

		userID, _ := c.Get("user_id")
		userIDStr, _ := userID.(string)

		bodyBytes, bodyErr := readAndRestoreRequestBody(c.Request)
		if bodyErr != nil {
			abortIdempotencyBadRequest(c, "Malformed request body", bodyErr)
			return
		}
		fingerprint := idempotencyRequestFingerprint(c.Request, c.FullPath(), bodyBytes)

		if count, err := store.Count(key, userIDStr); err == nil && count > 0 {
			status, contentType, body, storedFingerprint, readErr := store.Load(key, userIDStr)
			switch {
			case readErr != nil:
				log.Printf("idempotency: stored response for key %q unreadable (%v); re-running handler", key, readErr)
			case storedFingerprint == "" || storedFingerprint != fingerprint:
				// A legacy row without a fingerprint, a different route, a
				// different path/query, or a different normalized body is a key
				// reuse conflict: never replay or execute it under another request.
				abortIdempotencyConflict(c, key)
				return
			case status < 100 || status > 599:
				// gin treats WriteHeader(0) as a no-op, so replaying an
				// out-of-range status would answer a silent, bodyless 200.
				log.Printf("idempotency: stored response for key %q has implausible status %d; re-running handler", key, status)
			default:
				replay, replayErr := replayBody(body)
				if replayErr != nil {
					// Legacy raw-JSON or null-sentinel rows (and corrupt
					// values) are not the canonical JSON-string storage shape
					// and must not replay a misleading response.
					log.Printf("idempotency: stored response for key %q has invalid body shape (%v); re-running handler", key, replayErr)
					break
				}
				// Replay under the ORIGINAL Content-Type, not JSON: a
				// text/plain or HTML body stored as a JSON string must come
				// back as those bytes, not as a JSON-quoted/escaped document.
				c.Abort()
				c.Data(status, replayContentType(contentType), replay)
				return
			}
		}

		if opts.leaseStore != nil {
			leaseKey := "idempotency:" + userIDStr + ":" + key
			leaseOwner := newIdempotencyLeaseOwner(opts.owner)
			ttl := opts.lockTTL
			if ttl <= 0 {
				ttl = defaultIdempotencyLockTTL
			}
			leaseCtx, cancel := context.WithTimeout(c.Request.Context(), idempotencyStoreOpTimeout)
			acquired, leaseErr := opts.leaseStore.Acquire(leaseCtx, leaseKey, leaseOwner, ttl)
			cancel()
			switch {
			case leaseErr != nil:
				// Fail open: the lease is a coordination optimization; the
				// idempotency row remains the replay authority, and a store
				// outage must not turn an idempotent endpoint into a 5xx.
				log.Printf("idempotency: shared lease acquire for key %q failed (%v); continuing without in-flight lock", key, leaseErr)
				observe(c, "acquire", "store_error", leaseErr)
				observe(c, "acquire", "fallback_local", leaseErr)
			case !acquired:
				log.Printf("idempotency: shared lease contention for key %q (already in progress on another request)", key)
				observe(c, "acquire", "contention", nil)
				c.AbortWithStatusJSON(http.StatusConflict, gin.H{
					"error": gin.H{"code": "CONFLICT", "message": "request already in progress"},
				})
				return
			default:
				defer func() {
					releaseCtx, releaseCancel := context.WithTimeout(context.Background(), idempotencyStoreOpTimeout)
					released, releaseErr := opts.leaseStore.Release(releaseCtx, leaseKey, leaseOwner)
					releaseCancel()
					if releaseErr != nil {
						log.Printf("idempotency: shared lease release for key %q failed: %v", key, releaseErr)
						observe(c, "release", "store_error", releaseErr)
					} else if !released {
						observe(c, "release", "lease_lost", nil)
					}
				}()
			}
		}

		c.Set("idempotency_key", key)

		// Installed before c.Next() and read after: that window is the only time
		// the handler's writes are observable. Deferred so a panicking handler
		// cannot leave the request writing into a dead buffer.
		cw := &captureWriter{ResponseWriter: c.Writer}
		c.Writer = cw
		defer func() { c.Writer = cw.ResponseWriter }()

		c.Next()

		status := c.Writer.Status()
		if !isReplayableStatus(status) {
			return
		}
		rawKey, exists := c.Get("idempotency_key")
		storedKey, isString := rawKey.(string)
		if !exists || !isString {
			return
		}
		if cw.overflow {
			log.Printf("idempotency: response for key %q exceeded the %d-byte capture cap; not stored",
				storedKey, maxIdempotencyBodyBytes)
			return
		}
		// Best-effort: the store is a replay cache, not part of the transaction,
		// so a failed INSERT must never change a response the client is due.
		contentType := cw.contentType()
		stored, err := store.Store(storedKey, userIDStr, status, contentType, replayableBody(cw.body()), fingerprint)
		switch {
		case err != nil:
			log.Printf("idempotency: failed to store response for key %q: %v", storedKey, err)
		case !stored:
			// The pair was already recorded (a concurrent retry of the same
			// request), so this response is dropped. With UNIQUE(key, user_id)
			// a different user reusing the key no longer collides here.
			log.Printf("WARNING: idempotency: key %q already recorded for this user, response not stored; a retry will re-run the handler", storedKey)
		}
	}
}

func abortIdempotencyConflict(c *gin.Context, key string) {
	c.Set("error_code", apicontract.CodeIdempotencyKeyReused)
	_ = c.Error(fmt.Errorf("idempotency: key %q reused with a different request fingerprint", key))
	c.AbortWithStatusJSON(http.StatusConflict, gin.H{
		"error": gin.H{
			"code":    apicontract.CodeIdempotencyKeyReused,
			"message": "Idempotency-Key was already used for a different request",
		},
	})
}

func abortIdempotencyBadRequest(c *gin.Context, message string, cause error) {
	c.Set("error_code", apicontract.CodeBadRequest)
	if cause != nil {
		_ = c.Error(cause)
	}
	c.AbortWithStatusJSON(http.StatusBadRequest, gin.H{
		"error": gin.H{"code": apicontract.CodeBadRequest, "message": message},
	})
}

// abortIdempotencyValidation writes the standard error envelope for a
// missing/malformed Idempotency-Key header and logs the cause. The message is
// public and fixed; the cause never reaches the response.
func abortIdempotencyValidation(c *gin.Context, message string, cause error) {
	c.Set("error_code", apicontract.CodeValidationError)
	if cause != nil {
		_ = c.Error(cause)
	}
	c.AbortWithStatusJSON(http.StatusUnprocessableEntity, gin.H{
		"error": gin.H{"code": apicontract.CodeValidationError, "message": message},
	})
}

// replayableBody normalises a captured body into a valid JSONB document for the
// idempotency_keys.response_body column, which is NOT NULL.
//
// The body is stored as a JSON string holding the EXACT captured bytes — for
// EVERY content type, JSON included — and replayBody unwraps it uniformly. That
// uniformity is load-bearing: response_body is JSONB, which canonicalises a JSON
// *document* (dropping surrounding whitespace, discarding key order and
// renormalising numbers), so a JSON body stored as a document cannot round-trip
// byte-for-byte. Encoding the bytes as a JSON string keeps key order, whitespace
// and numeric formatting intact through the JSONB column. JSON's `json.Marshal`
// escapes HTML-significant bytes (<, >, &); replayBody's `json.Unmarshal`
// reverses that, so the original value survives.
//
// An empty capture is stored as the JSON string "" (two bytes), which satisfies
// the NOT NULL column and replays as zero bytes for every content type.
func replayableBody(captured []byte) []byte {
	encoded, _ := json.Marshal(string(captured))
	return encoded
}

// replayContentType is the header a replay is written under. A handler that
// wrote no explicit type was replayed as JSON before this fix, so that stays
// the fallback when the stored value is empty.
func replayContentType(ct string) string {
	if strings.TrimSpace(ct) == "" {
		return "application/json; charset=utf-8"
	}
	return ct
}

// replayBody returns the bytes a replay must write. replayableBody stores EVERY
// body as a canonical JSON string, so it is unwrapped here back to the exact
// original bytes for every content type, including JSON.
//
// Only that canonical JSON-string storage shape is accepted. A pre-change raw
// JSON document, the old `null` empty sentinel, an empty/NULL value or any other
// non-string JSON shape returns an error so legacy/corrupt rows never replay.
// (json.Unmarshal would silently decode `null` into the empty string, hence the
// explicit leading-quote check.)
func replayBody(body json.RawMessage) ([]byte, error) {
	trimmed := bytes.TrimSpace(body)
	if len(trimmed) == 0 {
		return nil, fmt.Errorf("stored response body is empty")
	}
	if trimmed[0] != '"' {
		return nil, fmt.Errorf("stored response body is not a JSON string")
	}
	var s string
	if err := json.Unmarshal(trimmed, &s); err != nil {
		return nil, fmt.Errorf("stored response body is not a valid JSON string: %w", err)
	}
	return []byte(s), nil
}
