package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jmoiron/sqlx"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/observability"
	"ride-hailing-api/internal/repository"
	"ride-hailing-api/internal/service"
)

func TestAuditHandlerAuthorizationQueryAndAuditOfQuery(t *testing.T) {
	gin.SetMode(gin.TestMode)

	actorID := "admin-1"
	repo := &auditLogFake{page: repository.AuditLogPage{
		Entries: []model.AuditLog{{
			ID:           "log-1",
			ActorID:      &actorID,
			ActorRole:    "admin",
			Action:       "payment.refund.create",
			ResourceType: "payment",
			ResourceID:   "pay-1",
			RequestID:    "req-1",
			Outcome:      model.AuditOutcomeSuccess,
			Metadata:     json.RawMessage(`{"amount_cents":100}`),
			CreatedAt:    time.Now().UTC(),
		}},
		NextCursor: "next-cursor",
	}}
	auditor := &recordingAuditor{}
	h := NewAuditHandler(repo, auditor)

	r := gin.New()
	r.GET("/api/v1/admin/audit-logs", func(c *gin.Context) {
		// Simulate auth middleware claims + request id.
		c.Set("request_id", "req-query")
		if user := c.GetHeader("X-Test-User"); user != "" {
			c.Set("user_id", user)
			role := c.GetHeader("X-Test-Role")
			if role != "" {
				c.Set("role", role)
			}
		}
		h.ListAuditLogs(c)
	})

	// Unauthenticated (no user id) -> 401 and denied audit.
	req := httptest.NewRequest(http.MethodGet, "/api/v1/admin/audit-logs", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated status = %d, want 401", w.Code)
	}

	// Rider -> 403 forbidden.
	req = httptest.NewRequest(http.MethodGet, "/api/v1/admin/audit-logs", nil)
	req.Header.Set("X-Test-User", "rider-1")
	req.Header.Set("X-Test-Role", "rider")
	w = httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusForbidden {
		t.Fatalf("rider status = %d, want 403", w.Code)
	}
	if len(auditor.entries) != 2 || auditor.entries[1].Outcome != model.AuditOutcomeDenied {
		t.Fatalf("denied audit entries = %+v", auditor.entries)
	}

	// Support/admin with audit:read -> 200 with filters/cursor forwarded and
	// query itself audited with actor/request id.
	req = httptest.NewRequest(http.MethodGet, "/api/v1/admin/audit-logs?action=payment.refund.create&outcome=success&limit=25&cursor=abc", nil)
	req.Header.Set("X-Test-User", "support-1")
	req.Header.Set("X-Test-Role", "support")
	w = httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("support status = %d body=%s", w.Code, w.Body.String())
	}
	if repo.filter.Action != "payment.refund.create" || repo.filter.Outcome != "success" || repo.filter.Limit != 25 || repo.filter.Cursor != "abc" {
		t.Errorf("filter forwarded = %+v", repo.filter)
	}
	var resp AuditLogListResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("response JSON: %v", err)
	}
	if len(resp.Entries) != 1 || resp.NextCursor != "next-cursor" {
		t.Errorf("response = %+v", resp)
	}
	last := auditor.entries[len(auditor.entries)-1]
	if last.Action != "audit_log.read" || last.ResourceType != "audit_log" ||
		last.ActorID != "support-1" || last.ActorRole != "support" ||
		last.RequestID != "req-query" || last.Outcome != model.AuditOutcomeSuccess {
		t.Errorf("query audit entry = %+v", last)
	}
}

func TestAuditHandlerValidationAndRepositoryFailure(t *testing.T) {
	gin.SetMode(gin.TestMode)
	repo := &auditLogFake{}
	h := NewAuditHandler(repo, service.NoopAuditor{})
	r := gin.New()
	r.GET("/api/v1/admin/audit-logs", func(c *gin.Context) {
		c.Set("user_id", "admin-1")
		c.Set("role", "admin")
		c.Set("request_id", "req-1")
		h.ListAuditLogs(c)
	})

	for _, query := range []string{
		"?outcome=bogus",
		"?limit=zero",
		"?from=not-a-time",
		"?from=2026-01-02T00:00:00Z&to=2026-01-01T00:00:00Z",
	} {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/admin/audit-logs"+query, nil)
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		if w.Code != http.StatusUnprocessableEntity {
			t.Errorf("query %q status = %d, want 422", query, w.Code)
		}
	}

	repo.err = repository.ErrInvalidAuditCursor
	req := httptest.NewRequest(http.MethodGet, "/api/v1/admin/audit-logs?cursor=bad", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusUnprocessableEntity {
		t.Errorf("invalid cursor status = %d, want 422", w.Code)
	}

	repo.err = errors.New("db down")
	req = httptest.NewRequest(http.MethodGet, "/api/v1/admin/audit-logs", nil)
	w = httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusInternalServerError {
		t.Errorf("repo failure status = %d, want 500", w.Code)
	}
	if strings.Contains(w.Body.String(), "db down") {
		t.Fatalf("repository cause leaked publicly: %s", w.Body.String())
	}
}

func TestRecordAuditWriteFailureIsObservableButDoesNotRewriteResponse(t *testing.T) {
	gin.SetMode(gin.TestMode)
	var buf bytes.Buffer
	logger := observability.NewLogger(observability.LogFormatJSON)
	logger.SetOutput(&buf)
	rt := observability.NewRuntime(observability.Options{
		Logger:  logger,
		Tracer:  observability.NewTracer("test", 0),
		Metrics: observability.NewRegistry(),
	})

	rec := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(rec)
	c.Request = httptest.NewRequest(http.MethodPost, "/api/v1/test", nil)
	c.Request = c.Request.WithContext(observability.WithRuntime(context.Background(), rt))
	c.Set("user_id", "admin-1")
	c.Set("role", "admin")
	c.Set("request_id", "req-fail")

	recordAudit(c, failingAuditor{}, service.AuditEntry{
		Action:       "payment.refund.create",
		ResourceType: "payment",
		ResourceID:   "pay-1",
		Outcome:      model.AuditOutcomeSuccess,
	})

	if rec.Code != http.StatusOK || rec.Body.Len() != 0 {
		t.Fatalf("audit failure rewrote response: code=%d body=%q", rec.Code, rec.Body.String())
	}
	if len(c.Errors) != 1 || !strings.Contains(c.Errors[0].Error(), "audit write failed") {
		t.Fatalf("audit failure was silent: errors=%v", c.Errors)
	}
	if v, ok := rt.Metrics().SnapshotValue("audit_write_failures_total", nil); !ok || v != 1 {
		t.Errorf("audit_write_failures_total = %v ok=%v", v, ok)
	}
}

type failingAuditor struct{}

func (failingAuditor) Record(context.Context, service.AuditEntry) error {
	return errors.New("audit store unavailable")
}

type recordingAuditor struct {
	entries []service.AuditEntry
}

func (r *recordingAuditor) Record(_ context.Context, entry service.AuditEntry) error {
	r.entries = append(r.entries, entry)
	return nil
}

// auditLogFake implements repository.AuditRepository using the real sqlx
// signature via a local helper type alias.
type auditLogFake struct {
	page   repository.AuditLogPage
	err    error
	filter repository.AuditLogFilter
}

func (f *auditLogFake) Record(context.Context, *model.AuditLog) error { return nil }
func (f *auditLogFake) Insert(context.Context, *model.AuditLog) error { return nil }
func (f *auditLogFake) RecordTx(context.Context, *sqlx.Tx, *model.AuditLog) error {
	return nil
}
func (f *auditLogFake) List(ctx context.Context, filter repository.AuditLogFilter) ([]model.AuditLog, error) {
	page, err := f.ListPage(ctx, filter)
	return page.Entries, err
}
func (f *auditLogFake) ListPage(_ context.Context, filter repository.AuditLogFilter) (repository.AuditLogPage, error) {
	f.filter = filter
	if f.err != nil {
		return repository.AuditLogPage{}, f.err
	}
	return f.page, nil
}
