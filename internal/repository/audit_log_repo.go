package repository

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jmoiron/sqlx"

	"ride-hailing-api/internal/model"
)

const (
	// DefaultAuditLogLimit is the page size used when a caller does not specify
	// one. MaxAuditLogLimit bounds admin/audit queries so a request cannot ask
	// Postgres for an unbounded history scan.
	DefaultAuditLogLimit = 50
	MaxAuditLogLimit     = 200
)

// ErrInvalidAuditCursor marks a malformed/opaque cursor supplied to a cursor
// paginated audit query; handlers map it to 422 VALIDATION_ERROR.
var ErrInvalidAuditCursor = errors.New("invalid audit cursor")

// AuditRecorder is the minimal append-only write seam. Services/tests that
// only need to record entries can depend on this instead of the full query
// repository.
type AuditRecorder interface {
	Record(ctx context.Context, entry *model.AuditLog) error
}

// AuditTxRecorder appends an audit row inside a caller-owned transaction so
// the audit entry commits/rolls back atomically with the sensitive action.
type AuditTxRecorder interface {
	RecordTx(ctx context.Context, tx *sqlx.Tx, entry *model.AuditLog) error
}

// AuditLogFilter bounds audit-log listing. All fields are AND-combined; zero
// values mean "no filter". Cursor is the opaque value returned in
// AuditLogPage.NextCursor.
type AuditLogFilter struct {
	ActorID      string
	Action       string
	ResourceType string
	ResourceID   string
	RequestID    string
	Outcome      string
	From         time.Time
	To           time.Time
	Cursor       string
	Limit        int
}

// AuditLogPage is one cursor-paginated audit-log page, newest first.
type AuditLogPage struct {
	Entries    []model.AuditLog `json:"entries"`
	NextCursor string           `json:"next_cursor,omitempty"`
}

// AuditRepository is the append-only audit-log persistence boundary
// (migration 029, api_plans/[ops]_observability_and_audit.md). There is
// intentionally no Update/Delete method: rows are immutable history.
type AuditRepository interface {
	AuditRecorder
	// Insert is an explicit alias for Record, matching the append-only naming
	// used by other repositories in this codebase.
	Insert(ctx context.Context, entry *model.AuditLog) error
	AuditTxRecorder
	// List returns entries matching filter (bounded by filter.Limit), newest
	// first. Use ListPage when cursor pagination is needed.
	List(ctx context.Context, filter AuditLogFilter) ([]model.AuditLog, error)
	// ListPage returns one cursor-paginated page and the next cursor when
	// more rows exist.
	ListPage(ctx context.Context, filter AuditLogFilter) (AuditLogPage, error)
}

var _ AuditRepository = (*AuditRepo)(nil)

type AuditRepo struct {
	db *sqlx.DB
}

func NewAuditRepo(db *sqlx.DB) *AuditRepo {
	return &AuditRepo{db: db}
}

const auditLogColumns = `id, actor_id, actor_role, actor_scope, action,
	resource_type, resource_id, request_id, outcome, metadata, created_at`

type auditLogGetter interface {
	GetContext(ctx context.Context, dest any, query string, args ...any) error
}

// Record appends one sanitized audit row and fills in its generated ID,
// canonical metadata and server created_at.
func (r *AuditRepo) Record(ctx context.Context, entry *model.AuditLog) error {
	if r == nil || r.db == nil {
		return errors.New("record audit log: audit repository is not configured")
	}
	return r.record(ctx, r.db, entry)
}

// Insert is an alias for Record.
func (r *AuditRepo) Insert(ctx context.Context, entry *model.AuditLog) error {
	return r.Record(ctx, entry)
}

// RecordTx appends one sanitized audit row using the caller's transaction.
func (r *AuditRepo) RecordTx(ctx context.Context, tx *sqlx.Tx, entry *model.AuditLog) error {
	if tx == nil {
		return errors.New("record audit log: transaction is nil")
	}
	return r.record(ctx, tx, entry)
}

func (r *AuditRepo) record(ctx context.Context, q auditLogGetter, entry *model.AuditLog) error {
	if entry == nil {
		return errors.New("record audit log: entry is nil")
	}
	if err := prepareAuditLog(entry); err != nil {
		return fmt.Errorf("record audit log: %w", err)
	}

	var row struct {
		ID        string          `db:"id"`
		Metadata  json.RawMessage `db:"metadata"`
		CreatedAt time.Time       `db:"created_at"`
	}
	err := q.GetContext(ctx, &row, `
		INSERT INTO audit_logs
			(actor_id, actor_role, actor_scope, action, resource_type,
			 resource_id, request_id, outcome, metadata)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)
		RETURNING id, metadata, created_at`,
		entry.ActorID, entry.ActorRole, entry.ActorScope, entry.Action,
		entry.ResourceType, entry.ResourceID, entry.RequestID, entry.Outcome,
		string(entry.Metadata))
	if err != nil {
		return wrapDB("record audit log", err)
	}
	entry.ID = row.ID
	entry.Metadata = row.Metadata
	entry.CreatedAt = row.CreatedAt
	return nil
}

// prepareAuditLog trims and validates the entry, and makes sure metadata is a
// sanitized JSON object even when a caller bypasses the service layer.
func prepareAuditLog(entry *model.AuditLog) error {
	entry.ActorRole = strings.TrimSpace(entry.ActorRole)
	entry.ActorScope = strings.TrimSpace(entry.ActorScope)
	entry.Action = strings.TrimSpace(entry.Action)
	entry.ResourceType = strings.TrimSpace(entry.ResourceType)
	entry.ResourceID = strings.TrimSpace(entry.ResourceID)
	entry.RequestID = strings.TrimSpace(entry.RequestID)
	entry.Outcome = strings.ToLower(strings.TrimSpace(entry.Outcome))
	if entry.ActorID != nil {
		actorID := strings.TrimSpace(*entry.ActorID)
		if actorID == "" {
			entry.ActorID = nil
		} else {
			entry.ActorID = &actorID
		}
	}

	safeMetadata, err := model.SanitizeAuditMetadataJSON(entry.Metadata)
	if err != nil {
		return err
	}
	entry.Metadata = safeMetadata
	return entry.Validate()
}

// List returns entries matching filter, newest first.
func (r *AuditRepo) List(ctx context.Context, filter AuditLogFilter) ([]model.AuditLog, error) {
	page, err := r.ListPage(ctx, filter)
	if err != nil {
		return nil, err
	}
	return page.Entries, nil
}

// ListPage returns one cursor-paginated page of audit entries, newest first.
// The cursor is keyset-based on (created_at, id), so entries inserted during
// pagination do not shift later pages.
func (r *AuditRepo) ListPage(ctx context.Context, filter AuditLogFilter) (AuditLogPage, error) {
	page := AuditLogPage{Entries: []model.AuditLog{}}
	if r == nil || r.db == nil {
		return page, errors.New("list audit logs: audit repository is not configured")
	}
	if filter.Outcome != "" && !model.IsValidAuditOutcome(filter.Outcome) {
		return page, fmt.Errorf("list audit logs: invalid outcome %q", filter.Outcome)
	}

	limit := filter.Limit
	if limit <= 0 {
		limit = DefaultAuditLogLimit
	}
	if limit > MaxAuditLogLimit {
		limit = MaxAuditLogLimit
	}

	conditions := make([]string, 0, 9)
	args := make([]any, 0, 10)
	addEq := func(column, value string) {
		args = append(args, value)
		conditions = append(conditions, fmt.Sprintf("%s = $%d", column, len(args)))
	}
	if filter.ActorID != "" {
		addEq("actor_id", filter.ActorID)
	}
	if filter.Action != "" {
		addEq("action", filter.Action)
	}
	if filter.ResourceType != "" {
		addEq("resource_type", filter.ResourceType)
	}
	if filter.ResourceID != "" {
		addEq("resource_id", filter.ResourceID)
	}
	if filter.RequestID != "" {
		addEq("request_id", filter.RequestID)
	}
	if filter.Outcome != "" {
		addEq("outcome", filter.Outcome)
	}
	if !filter.From.IsZero() {
		args = append(args, filter.From)
		conditions = append(conditions, fmt.Sprintf("created_at >= $%d", len(args)))
	}
	if !filter.To.IsZero() {
		args = append(args, filter.To)
		conditions = append(conditions, fmt.Sprintf("created_at < $%d", len(args)))
	}
	if filter.Cursor != "" {
		createdAt, id, err := decodeAuditCursor(filter.Cursor)
		if err != nil {
			return page, fmt.Errorf("list audit logs: %w", err)
		}
		args = append(args, createdAt, id)
		conditions = append(conditions, fmt.Sprintf("(created_at, id) < ($%d, $%d::uuid)", len(args)-1, len(args)))
	}

	args = append(args, limit+1)
	query := `SELECT ` + auditLogColumns + ` FROM audit_logs`
	if len(conditions) > 0 {
		query += ` WHERE ` + strings.Join(conditions, " AND ")
	}
	query += fmt.Sprintf(` ORDER BY created_at DESC, id DESC LIMIT $%d`, len(args))

	entries := []model.AuditLog{}
	if err := r.db.SelectContext(ctx, &entries, query, args...); err != nil {
		return page, wrapDB("list audit logs", err)
	}
	if len(entries) > limit {
		entries = entries[:limit]
		last := entries[len(entries)-1]
		page.NextCursor = encodeAuditCursor(last.CreatedAt, last.ID)
	}
	page.Entries = entries
	return page, nil
}

func encodeAuditCursor(createdAt time.Time, id string) string {
	raw := createdAt.UTC().Format(time.RFC3339Nano) + "|" + id
	return base64.RawURLEncoding.EncodeToString([]byte(raw))
}

func decodeAuditCursor(cursor string) (time.Time, string, error) {
	raw, err := base64.RawURLEncoding.DecodeString(cursor)
	if err != nil {
		return time.Time{}, "", ErrInvalidAuditCursor
	}
	parts := strings.SplitN(string(raw), "|", 2)
	if len(parts) != 2 || parts[1] == "" {
		return time.Time{}, "", ErrInvalidAuditCursor
	}
	createdAt, err := time.Parse(time.RFC3339Nano, parts[0])
	if err != nil {
		return time.Time{}, "", ErrInvalidAuditCursor
	}
	return createdAt, parts[1], nil
}
