package handler

import (
	"fmt"
	"strings"

	"github.com/gin-gonic/gin"

	"ride-hailing-api/internal/observability"
	"ride-hailing-api/internal/service"
)

// recordAudit is the single handler-side audit hook. It fills actor/role/scope
// from the authenticated gin context and the request correlation id, delegates
// validation/sanitization to service.AuditService, and makes write failures
// observable (attached c.Error cause + audit_write_failures_total metric)
// without altering the already-written primary action/response. Chosen
// semantics: audit rows are best-effort after the primary action commits;
// successful primary writes are never rolled back because an audit insert
// failed, and an audit failure is never silent. Correctness-critical callers
// can use service.AuditService.RecordTx inside their own transaction.
func recordAudit(c *gin.Context, auditor service.Auditor, entry service.AuditEntry) {
	if c == nil || auditor == nil {
		return
	}
	if entry.ActorID == "" {
		entry.ActorID = c.GetString("user_id")
	}
	if entry.ActorRole == "" {
		entry.ActorRole = c.GetString("role")
	}
	if entry.ActorScope == "" {
		actor := actorFromContext(c)
		if len(actor.Scopes) > 0 {
			parts := make([]string, 0, len(actor.Scopes))
			for _, scope := range actor.Scopes {
				parts = append(parts, string(scope))
			}
			entry.ActorScope = strings.Join(parts, ",")
		}
	}
	if entry.RequestID == "" {
		entry.RequestID = c.GetString("request_id")
	}
	ctx := c.Request.Context()
	if entry.RequestID != "" {
		ctx = service.WithRequestID(ctx, entry.RequestID)
	}
	if err := auditor.Record(ctx, entry); err != nil {
		// Never let an audit write failure fail or rewrite the primary action's
		// response, but attach the cause so ErrorLogger and metrics surface it.
		_ = c.Error(fmt.Errorf("audit write failed: %w", err))
		observability.RecordAuditWriteFailure(observability.RuntimeFromContext(ctx))
	}
}

func auditDenied(c *gin.Context, auditor service.Auditor, action, resourceType, resourceID string, metadata map[string]any) {
	recordAudit(c, auditor, service.AuditEntry{
		Action:       action,
		ResourceType: resourceType,
		ResourceID:   resourceID,
		Outcome:      "denied",
		Metadata:     metadata,
	})
}

func auditFailure(c *gin.Context, auditor service.Auditor, action, resourceType, resourceID string, err error, metadata map[string]any) {
	md := map[string]any{}
	for k, v := range metadata {
		md[k] = v
	}
	if err != nil {
		// Redact free-form error text before it enters audit metadata: the
		// audit model also sanitizes keys/PAN/bearer values, but the shared
		// observability policy also masks provider secrets/password=...
		md["error"] = observability.RedactString(err.Error())
	}
	recordAudit(c, auditor, service.AuditEntry{
		Action:       action,
		ResourceType: resourceType,
		ResourceID:   resourceID,
		Outcome:      "failure",
		Metadata:     md,
	})
}

func auditSuccess(c *gin.Context, auditor service.Auditor, action, resourceType, resourceID string, metadata map[string]any) {
	recordAudit(c, auditor, service.AuditEntry{
		Action:       action,
		ResourceType: resourceType,
		ResourceID:   resourceID,
		Outcome:      "success",
		Metadata:     metadata,
	})
}
