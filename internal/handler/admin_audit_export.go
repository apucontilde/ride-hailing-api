package handler

import (
	"bytes"
	"encoding/csv"
	"errors"
	"net/http"

	"github.com/gin-gonic/gin"

	"ride-hailing-api/internal/authz"
	"ride-hailing-api/internal/repository"
)

// ExportAuditLogs godoc
//
//	@Summary		Export the filtered audit log page as CSV
//	@Description	Admin/support (explicit audit:read scope) bounded CSV export of the same filtered, cursor-paginated audit query. Returns at most one bounded page (limit max 200); when more rows exist the opaque next cursor is returned in X-Next-Cursor and can be supplied back as cursor. The export itself is audited (audit_log.export).
//	@Tags			admin-audit
//	@Produce		text/csv
//	@Security		BearerAuth
//	@Param			actor_id		query		string			false	"Filter by actor id"
//	@Param			action			query		string			false	"Filter by action (exact match)"
//	@Param			resource_type	query		string			false	"Filter by resource type"
//	@Param			resource_id		query		string			false	"Filter by resource id"
//	@Param			request_id		query		string			false	"Filter by request id"
//	@Param			outcome			query		string			false	"Filter by outcome"									Enums(success, denied, failure, system)
//	@Param			from			query		string			false	"Lower bound on created_at (inclusive, RFC3339)"	format(date-time)
//	@Param			to				query		string			false	"Upper bound on created_at (exclusive, RFC3339)"	format(date-time)
//	@Param			cursor			query		string			false	"Opaque keyset cursor from next_cursor"
//	@Param			limit			query		int				false	"Page size (default 50, max 200)"	default(50)
//	@Success		200				{file}		file			"CSV audit log page"
//	@Failure		401				{object}	ErrorResponse	"Authentication required"
//	@Failure		403				{object}	ErrorResponse	"Admin/support audit access required"
//	@Failure		422				{object}	ErrorResponse	"Validation error"
//	@Failure		500				{object}	ErrorResponse	"Failed to export audit logs"
//	@Router			/api/v1/admin/audit-logs/export [get]
func (h *AuditHandler) ExportAuditLogs(c *gin.Context) {
	actor := actorFromContext(c)
	if failAuthz(c, authz.CanReadAuditLogs(actor), authzErrorMessages{
		forbidden:       "admin/support audit access required",
		unauthenticated: "authentication required",
	}, nil) {
		auditDenied(c, h.auditor, "audit_log.export", "audit_log", "export", nil)
		return
	}
	if h.repo == nil {
		err := errors.New("audit repository is not configured")
		auditFailure(c, h.auditor, "audit_log.export", "audit_log", "export", err, nil)
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to export audit logs", err)
		return
	}
	filter, err := auditFilterFromQuery(c)
	if err != nil {
		auditFailure(c, h.auditor, "audit_log.export", "audit_log", "export", err, nil)
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", err.Error(), err)
		return
	}
	if filter.Limit == 0 {
		filter.Limit = repository.DefaultAuditLogLimit
	}
	page, err := h.repo.ListPage(c.Request.Context(), filter)
	if err != nil {
		auditFailure(c, h.auditor, "audit_log.export", "audit_log", "export", err, nil)
		if errors.Is(err, repository.ErrInvalidAuditCursor) {
			fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "invalid cursor", err)
			return
		}
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to export audit logs", err)
		return
	}
	var buf bytes.Buffer
	w := csv.NewWriter(&buf)
	header := []string{"id", "created_at", "actor_id", "actor_role", "actor_scope",
		"action", "resource_type", "resource_id", "request_id", "outcome", "metadata"}
	if werr := w.Write(header); werr != nil {
		auditFailure(c, h.auditor, "audit_log.export", "audit_log", "export", werr, nil)
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to export audit logs", werr)
		return
	}
	for _, e := range page.Entries {
		actorID := ""
		if e.ActorID != nil {
			actorID = *e.ActorID
		}
		row := []string{
			e.ID, e.CreatedAt.UTC().Format("2006-01-02T15:04:05.999999999Z"),
			actorID, e.ActorRole, e.ActorScope, e.Action, e.ResourceType,
			e.ResourceID, e.RequestID, e.Outcome, string(e.Metadata),
		}
		if werr := w.Write(row); werr != nil {
			auditFailure(c, h.auditor, "audit_log.export", "audit_log", "export", werr, nil)
			fail(c, http.StatusInternalServerError, "INTERNAL", "failed to export audit logs", werr)
			return
		}
	}
	w.Flush()
	if werr := w.Error(); werr != nil {
		auditFailure(c, h.auditor, "audit_log.export", "audit_log", "export", werr, nil)
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to export audit logs", werr)
		return
	}
	auditSuccess(c, h.auditor, "audit_log.export", "audit_log", "export", map[string]any{
		"action": filter.Action, "resource_type": filter.ResourceType, "outcome": filter.Outcome,
		"limit": filter.Limit, "has_cursor": filter.Cursor != "", "result_count": len(page.Entries),
	})
	if page.NextCursor != "" {
		c.Header("X-Next-Cursor", page.NextCursor)
	}
	c.Header("Content-Type", "text/csv; charset=utf-8")
	c.Header("Content-Disposition", `attachment; filename="audit-logs.csv"`)
	// Write through the gin writer directly (no render.Data / explicit
	// Content-Length): gin-contrib/gzip's min-length early return writes the
	// body before its deferred header cleanup when Content-Length is already
	// present, which would leave a bogus Content-Encoding: gzip on a small CSV.
	if _, werr := c.Writer.Write(buf.Bytes()); werr != nil {
		auditFailure(c, h.auditor, "audit_log.export", "audit_log", "export", werr, nil)
		return
	}
}
