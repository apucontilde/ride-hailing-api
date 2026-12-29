package handler

import (
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"ride-hailing-api/internal/authz"
	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
	"ride-hailing-api/internal/service"
)

// AuditLogListResponse is the admin/audit query response envelope (newest
// first; next_cursor is opaque and absent on the last page).
type AuditLogListResponse struct {
	Entries    []model.AuditLog `json:"entries"`
	NextCursor string           `json:"next_cursor,omitempty"`
}

// AuditLogEntry is the documented JSON wire shape of one audit row. It mirrors
// model.AuditLog (the runtime serialization) so the generated contract can
// type the sanitized metadata JSON object instead of json.RawMessage bytes.
type AuditLogEntry struct {
	ID           string         `json:"id"`
	ActorID      *string        `json:"actor_id"`
	ActorRole    string         `json:"actor_role"`
	ActorScope   string         `json:"actor_scope"`
	Action       string         `json:"action"`
	ResourceType string         `json:"resource_type"`
	ResourceID   string         `json:"resource_id"`
	RequestID    string         `json:"request_id"`
	Outcome      string         `json:"outcome" enums:"success,denied,failure,system"`
	Metadata     map[string]any `json:"metadata"`
	CreatedAt    time.Time      `json:"created_at"`
} //	@name	HandlerAuditLogEntry

// AuditLogListResponseDoc is the documentation mirror of AuditLogListResponse
// (same wire fields) used only to generate the Swagger definition with typed
// entries; handlers return AuditLogListResponse.
type AuditLogListResponseDoc struct {
	Entries    []AuditLogEntry `json:"entries"`
	NextCursor string          `json:"next_cursor,omitempty"`
} //	@name	HandlerAuditLogListResponse

// AuditHandler exposes the authorized append-only audit log query API.
// Routes: GET /api/v1/admin/audit-logs (cursor paginated, newest first).
type AuditHandler struct {
	repo    repository.AuditRepository
	auditor service.Auditor
}

func NewAuditHandler(repo repository.AuditRepository, auditor service.Auditor) *AuditHandler {
	return &AuditHandler{repo: repo, auditor: auditor}
}

func (h *AuditHandler) SetAuditor(auditor service.Auditor) {
	if auditor != nil {
		h.auditor = auditor
	}
}

func parseAuditLimit(raw string) (int, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return 0, nil
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n <= 0 {
		return 0, fmt.Errorf("invalid limit")
	}
	if n > repository.MaxAuditLogLimit {
		n = repository.MaxAuditLogLimit
	}
	return n, nil
}

func parseAuditTime(raw string) (time.Time, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return time.Time{}, nil
	}
	t, err := time.Parse(time.RFC3339, raw)
	if err != nil {
		return time.Time{}, err
	}
	return t, nil
}

func auditFilterFromQuery(c *gin.Context) (repository.AuditLogFilter, error) {
	var filter repository.AuditLogFilter
	filter.ActorID = strings.TrimSpace(c.Query("actor_id"))
	filter.Action = strings.TrimSpace(c.Query("action"))
	filter.ResourceType = strings.TrimSpace(c.Query("resource_type"))
	filter.ResourceID = strings.TrimSpace(c.Query("resource_id"))
	filter.RequestID = strings.TrimSpace(c.Query("request_id"))
	filter.Outcome = strings.ToLower(strings.TrimSpace(c.Query("outcome")))
	filter.Cursor = strings.TrimSpace(c.Query("cursor"))
	if filter.Outcome != "" && !model.IsValidAuditOutcome(filter.Outcome) {
		return filter, fmt.Errorf("outcome must be one of success, denied, failure, system")
	}
	limit, err := parseAuditLimit(c.Query("limit"))
	if err != nil {
		return filter, fmt.Errorf("limit must be a positive integer")
	}
	filter.Limit = limit
	from, err := parseAuditTime(c.Query("from"))
	if err != nil {
		return filter, fmt.Errorf("from must be an RFC3339 timestamp")
	}
	to, err := parseAuditTime(c.Query("to"))
	if err != nil {
		return filter, fmt.Errorf("to must be an RFC3339 timestamp")
	}
	if !from.IsZero() && !to.IsZero() && !to.After(from) {
		return filter, fmt.Errorf("to must be after from")
	}
	filter.From = from
	filter.To = to
	return filter, nil
}

// ListAuditLogs godoc
//
//	@Summary		Query the append-only audit log stream
//	@Description	Admin/support (explicit audit:read scope) cursor-paginated audit query, newest first. All filters are exact-match and AND-combined; from/to are RFC3339 bounds (from inclusive, to exclusive, to must be after from); cursor is the opaque keyset next_cursor from the previous page; limit defaults to 50 and is clamped to 200. The query itself is audited (audit_log.read).
//	@Tags			admin-audit
//	@Produce		json
//	@Security		BearerAuth
//	@Param			actor_id		query		string	false	"Filter by actor id (system rows have actor_id null)"
//	@Param			action			query		string	false	"Filter by action (exact match, e.g. payment.refund.create)"
//	@Param			resource_type	query		string	false	"Filter by resource type (exact match, e.g. payment)"
//	@Param			resource_id		query		string	false	"Filter by resource id (exact match)"
//	@Param			request_id		query		string	false	"Filter by request id (exact match)"
//	@Param			outcome			query		string	false	"Filter by outcome (success, denied, failure, system)"					Enums(success, denied, failure, system)
//	@Param			from			query		string	false	"Lower bound on created_at (inclusive, RFC3339)"						format(date-time)
//	@Param			to				query		string	false	"Upper bound on created_at (exclusive, RFC3339); must be after from"	format(date-time)
//	@Param			cursor			query		string	false	"Opaque keyset cursor returned as next_cursor by the previous page"
//	@Param			limit			query		int		false	"Page size (default 50, max 200; values above 200 are clamped)"	default(50)
//	@Success		200				{object}	AuditLogListResponseDoc
//	@Failure		401				{object}	ErrorResponse	"Authentication required"
//	@Failure		403				{object}	ErrorResponse	"Admin/support audit access required"
//	@Failure		422				{object}	ErrorResponse	"Validation error (malformed filter, limit, timestamp or cursor)"
//	@Failure		500				{object}	ErrorResponse	"Failed to load audit logs"
//	@Router			/api/v1/admin/audit-logs [get]
func (h *AuditHandler) ListAuditLogs(c *gin.Context) {
	actor := actorFromContext(c)
	if failAuthz(c, authz.CanReadAuditLogs(actor), authzErrorMessages{
		forbidden:       "admin/support audit access required",
		unauthenticated: "authentication required",
	}, nil) {
		auditDenied(c, h.auditor, "audit_log.read", "audit_log", "query", nil)
		return
	}
	if h.repo == nil {
		err := errors.New("audit repository is not configured")
		auditFailure(c, h.auditor, "audit_log.read", "audit_log", "query", err, nil)
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to load audit logs", err)
		return
	}
	filter, err := auditFilterFromQuery(c)
	if err != nil {
		auditFailure(c, h.auditor, "audit_log.read", "audit_log", "query", err, nil)
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", err.Error(), err)
		return
	}
	page, err := h.repo.ListPage(c.Request.Context(), filter)
	if err != nil {
		if errors.Is(err, repository.ErrInvalidAuditCursor) {
			auditFailure(c, h.auditor, "audit_log.read", "audit_log", "query", err, nil)
			fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "invalid cursor", err)
			return
		}
		auditFailure(c, h.auditor, "audit_log.read", "audit_log", "query", err, nil)
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to load audit logs", err)
		return
	}
	if page.Entries == nil {
		page.Entries = []model.AuditLog{}
	}
	auditSuccess(c, h.auditor, "audit_log.read", "audit_log", "query", map[string]any{
		"action":        filter.Action,
		"resource_type": filter.ResourceType,
		"outcome":       filter.Outcome,
		"limit":         filter.Limit,
		"has_cursor":    filter.Cursor != "",
		"result_count":  len(page.Entries),
	})
	c.JSON(http.StatusOK, AuditLogListResponse{Entries: page.Entries, NextCursor: page.NextCursor})
}
