package service

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/jmoiron/sqlx"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
)

const (
	maxAuditActionLen       = 128
	maxAuditActorIDLen      = 128
	maxAuditActorRoleLen    = 64
	maxAuditActorScopeLen   = 256
	maxAuditResourceTypeLen = 128
	maxAuditResourceIDLen   = 128
	maxAuditRequestIDLen    = 128
)

// ErrInvalidAuditEntry marks a caller-supplied audit entry that failed
// validation; handlers should treat it as a 422-class validation error, not a
// persistence failure. Repository errors are returned unchanged so callers can
// choose whether an audit failure is fatal or logged.
var ErrInvalidAuditEntry = errors.New("invalid audit entry")

// Auditor is the seam call sites depend on. A nil *AuditService, an
// AuditService with no repository, or NoopAuditor all safely discard entries
// until the audit wiring is enabled.
type Auditor interface {
	Record(ctx context.Context, entry AuditEntry) error
}

// AuditEntry is the safe DTO supplied by handlers/services when recording a
// sensitive action. ActorID is empty for system actions and is stored as SQL
// NULL. Metadata is sanitized before it reaches the repository.
type AuditEntry struct {
	ActorID      string
	ActorRole    string
	ActorScope   string
	Action       string
	ResourceType string
	ResourceID   string
	RequestID    string
	Outcome      string
	Metadata     map[string]any
}

// AuditService records sanitized audit entries through an AuditRecorder.
type AuditService struct {
	repo repository.AuditRecorder
}

var _ Auditor = (*AuditService)(nil)

// NewAuditService constructs a service around the append-only audit
// repository. Passing nil leaves the service in nil-safe no-op mode.
func NewAuditService(repo repository.AuditRecorder) *AuditService {
	return &AuditService{repo: repo}
}

// SetRepository wires/replaces the underlying recorder (useful for optional
// wiring in router/bootstrap code where payment/audit features may be off).
func (s *AuditService) SetRepository(repo repository.AuditRecorder) {
	if s != nil {
		s.repo = repo
	}
}

// Record validates, sanitizes and appends one audit entry. It is nil-safe: an
// unconfigured service is a no-op so call sites can be wired before the audit
// table/repository is enabled.
func (s *AuditService) Record(ctx context.Context, entry AuditEntry) error {
	if s == nil || s.repo == nil {
		return nil
	}
	logEntry, err := buildAuditLog(ctx, entry)
	if err != nil {
		return err
	}
	return s.repo.Record(ctx, logEntry)
}

// RecordTx appends one audit entry inside a caller-owned transaction, so it
// commits or rolls back atomically with the sensitive action. Like Record, an
// unconfigured service is a no-op.
func (s *AuditService) RecordTx(ctx context.Context, tx *sqlx.Tx, entry AuditEntry) error {
	if s == nil || s.repo == nil {
		return nil
	}
	if tx == nil {
		return errors.New("record audit entry: transaction is nil")
	}
	writer, ok := s.repo.(repository.AuditTxRecorder)
	if !ok {
		return errors.New("record audit entry: audit repository does not support transactions")
	}
	logEntry, err := buildAuditLog(ctx, entry)
	if err != nil {
		return err
	}
	return writer.RecordTx(ctx, tx, logEntry)
}

// NoopAuditor discards entries; use it for call sites/tests where auditing is
// not wired yet.
type NoopAuditor struct{}

var _ Auditor = NoopAuditor{}

func (NoopAuditor) Record(context.Context, AuditEntry) error { return nil }

func buildAuditLog(ctx context.Context, entry AuditEntry) (*model.AuditLog, error) {
	if ctx == nil {
		ctx = context.Background()
	}

	action := strings.TrimSpace(entry.Action)
	if action == "" {
		return nil, invalidAuditf("action is required")
	}
	if err := validateAuditField("action", action, maxAuditActionLen, false); err != nil {
		return nil, err
	}

	outcome := strings.ToLower(strings.TrimSpace(entry.Outcome))
	if !model.IsValidAuditOutcome(outcome) {
		return nil, invalidAuditf("outcome must be one of success, denied, failure, system")
	}

	resourceType := strings.TrimSpace(entry.ResourceType)
	if resourceType == "" {
		return nil, invalidAuditf("resource type is required")
	}
	if err := validateAuditField("resource type", resourceType, maxAuditResourceTypeLen, true); err != nil {
		return nil, err
	}

	resourceID := strings.TrimSpace(entry.ResourceID)
	if resourceID == "" {
		return nil, invalidAuditf("resource id is required")
	}
	if err := validateAuditField("resource id", resourceID, maxAuditResourceIDLen, true); err != nil {
		return nil, err
	}

	actorID := strings.TrimSpace(entry.ActorID)
	if actorID != "" {
		if err := validateAuditField("actor id", actorID, maxAuditActorIDLen, true); err != nil {
			return nil, err
		}
	}
	actorRole := strings.TrimSpace(entry.ActorRole)
	if actorRole != "" {
		if err := validateAuditField("actor role", actorRole, maxAuditActorRoleLen, true); err != nil {
			return nil, err
		}
	}
	actorScope := strings.TrimSpace(entry.ActorScope)
	if actorScope != "" {
		if err := validateAuditField("actor scope", actorScope, maxAuditActorScopeLen, true); err != nil {
			return nil, err
		}
	}

	requestID := strings.TrimSpace(entry.RequestID)
	if requestID == "" {
		requestID = RequestIDFromContext(ctx)
	}
	if len(requestID) > 0 {
		if err := validateAuditField("request id", requestID, maxAuditRequestIDLen, true); err != nil {
			return nil, err
		}
	}

	safeMetadata, err := model.SanitizeAuditMetadata(entry.Metadata)
	if err != nil {
		return nil, &ValidationError{
			Message: "metadata is invalid",
			cause:   fmt.Errorf("%w: %v", ErrInvalidAuditEntry, err),
		}
	}

	var actor *string
	if actorID != "" {
		id := actorID
		actor = &id
	}
	logEntry := &model.AuditLog{
		ActorID:      actor,
		ActorRole:    actorRole,
		ActorScope:   actorScope,
		Action:       action,
		ResourceType: resourceType,
		ResourceID:   resourceID,
		RequestID:    requestID,
		Outcome:      outcome,
		Metadata:     safeMetadata,
	}
	if err := logEntry.Validate(); err != nil {
		return nil, invalidAuditf("%s", err.Error())
	}
	return logEntry, nil
}

func invalidAuditf(format string, args ...any) error {
	return &ValidationError{
		Message: fmt.Sprintf(format, args...),
		cause:   ErrInvalidAuditEntry,
	}
}

func validateAuditField(name, value string, maxLen int, allowWhitespace bool) error {
	if utf8.RuneCountInString(value) > maxLen {
		return invalidAuditf("%s is too long", name)
	}
	for _, r := range value {
		if unicode.IsControl(r) {
			return invalidAuditf("%s contains invalid characters", name)
		}
		if !allowWhitespace && unicode.IsSpace(r) {
			return invalidAuditf("%s must not contain whitespace", name)
		}
	}
	return nil
}

type auditRequestIDContextKey struct{}

// WithRequestID attaches a request correlation id to ctx so audit entries
// created deep in a call stack inherit it. Existing HTTP middleware stores its
// request id on the gin context; a handler/wiring layer can bridge it with
// WithRequestID(ctx, c.GetString("request_id")).
func WithRequestID(ctx context.Context, requestID string) context.Context {
	if ctx == nil {
		ctx = context.Background()
	}
	return context.WithValue(ctx, auditRequestIDContextKey{}, strings.TrimSpace(requestID))
}

// RequestIDFromContext returns the request id attached by WithRequestID, or "".
func RequestIDFromContext(ctx context.Context) string {
	if ctx == nil {
		return ""
	}
	id, _ := ctx.Value(auditRequestIDContextKey{}).(string)
	return id
}
