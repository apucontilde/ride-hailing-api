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
//	@Description	Admin/support (audit:read) cursor-paginated audit query, newest first. Supports actor_id, action, resource_type, resource_id, request_id, outcome, from/to (RFC3339), cursor and limit (max 200). The query itself is audited.
//	@Tags			admin-audit
//	@Produce		json
//	@Security		BearerAuth
//	@Success		200	{object}	AuditLogListResponse
//	@Failure		401	{object}	ErrorResponse	"Authentication required"
//	@Failure		403	{object}	ErrorResponse	"Admin/support audit access required"
//	@Failure		422	{object}	ErrorResponse	"Validation error"
//	@Failure		500	{object}	ErrorResponse	"Failed to load audit logs"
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
