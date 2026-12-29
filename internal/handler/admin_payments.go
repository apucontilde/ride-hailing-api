package handler

import (
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"ride-hailing-api/internal/authz"
	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
)

// AdminPaymentListResponse is the admin payment-obligation list envelope.
// PaymentPublicView strips provider references, failure details and idempotency
// keys; admin inspection uses the same public-safe projection plus the detail
// endpoint for attempts/ledger/refunds/disputes.
type AdminPaymentListResponse struct {
	Payments   []PaymentPublicView `json:"payments"`
	NextCursor string              `json:"next_cursor,omitempty"`
}

// AdminWebhookEventView is the ops-safe webhook log projection: signature,
// raw payload and raw provider error are never exposed.
type AdminWebhookEventView struct {
	ID              string     `json:"id"`
	Provider        string     `json:"provider"`
	ProviderEventID string     `json:"provider_event_id"`
	EventType       string     `json:"event_type"`
	PayloadHash     string     `json:"payload_hash"`
	Status          string     `json:"status"`
	Attempts        int        `json:"attempts"`
	ReceivedAt      time.Time  `json:"received_at"`
	ProcessedAt     *time.Time `json:"processed_at"`
}

type AdminWebhookListResponse struct {
	Events     []AdminWebhookEventView `json:"events"`
	NextCursor string                  `json:"next_cursor,omitempty"`
}

// AdminReconciliationView is the ops-safe settlement line projection: provider
// charge references and free-form internal detail are never exposed.
type AdminReconciliationView struct {
	ID                  string    `json:"id"`
	Provider            string    `json:"provider"`
	BatchID             string    `json:"batch_id"`
	LineID              string    `json:"line_id"`
	PaymentID           *string   `json:"payment_id"`
	AttemptID           *string   `json:"attempt_id"`
	AmountCents         int64     `json:"amount_cents"`
	Currency            string    `json:"currency"`
	ExpectedAmountCents int64     `json:"expected_amount_cents"`
	Outcome             string    `json:"outcome"`
	CreatedAt           time.Time `json:"created_at"`
}

type AdminReconciliationListResponse struct {
	Records    []AdminReconciliationView `json:"records"`
	NextCursor string                    `json:"next_cursor,omitempty"`
}

func isValidAdminPaymentStatus(status string) bool {
	switch status {
	case model.PaymentDomainStatusPending, model.PaymentDomainStatusProcessing,
		model.PaymentDomainStatusAuthorized, model.PaymentDomainStatusPaid,
		model.PaymentDomainStatusFailed, model.PaymentDomainStatusPartiallyRefunded,
		model.PaymentDomainStatusRefunded, model.PaymentDomainStatusDisputed,
		model.PaymentDomainStatusChargeback, model.PaymentDomainStatusCancelled:
		return true
	}
	return false
}

func isValidWebhookStatus(status string) bool {
	switch status {
	case model.WebhookStatusReceived, model.WebhookStatusProcessed,
		model.WebhookStatusFailed, model.WebhookStatusIgnored:
		return true
	}
	return false
}

func isValidReconciliationOutcome(outcome string) bool {
	switch outcome {
	case model.ReconciliationMatched, model.ReconciliationMismatched, model.ReconciliationUnmatched:
		return true
	}
	return false
}

// AdminListPayments godoc
//
//	@Summary		List payment obligations for admin/support operations
//	@Description	Scoped admin/support read (payments:read or payments:write) with bounded filters and cursor pagination newest-first. Returns the public-safe payment projection (no provider references, failure details or idempotency keys). Audited.
//	@Tags			admin-payments
//	@Produce		json
//	@Security		BearerAuth
//	@Param			status		query		string	false	"Filter by payment domain status"
//	@Param			kind		query		string	false	"Filter by obligation kind (ride_fare, cancellation_fee, tip)"
//	@Param			ride_id		query		string	false	"Filter by ride id (UUID)"
//	@Param			rider_id	query		string	false	"Filter by rider id (UUID)"
//	@Param			from		query		string	false	"Created-at lower bound (inclusive, RFC3339)"	format(date-time)
//	@Param			to			query		string	false	"Created-at upper bound (exclusive, RFC3339)"	format(date-time)
//	@Param			cursor		query		string	false	"Opaque keyset cursor from next_cursor"
//	@Param			limit		query		int		false	"Page size (default 50, max 200)"	default(50)
//	@Success		200			{object}	AdminPaymentListResponse
//	@Failure		401			{object}	ErrorResponse	"Authentication required"
//	@Failure		403			{object}	ErrorResponse	"Admin payment access required"
//	@Failure		422			{object}	ErrorResponse	"Validation error"
//	@Failure		500			{object}	ErrorResponse	"Failed to load payments"
//	@Router			/api/v1/admin/payments [get]
func (h *AdminHandler) AdminListPayments(c *gin.Context) {
	actor := actorFromContext(c)
	if failAuthz(c, authz.CanReadAdminPayments(actor), authzErrorMessages{
		forbidden:       "admin payment access required",
		unauthenticated: "authentication required",
	}, nil) {
		auditDenied(c, h.auditor, "payment.admin.list", "payment", "list", nil)
		return
	}
	lister, ok := h.paymentDomain.(repository.AdminPaymentLister)
	if !ok || lister == nil {
		err := errors.New("admin payment listing is not configured")
		auditFailure(c, h.auditor, "payment.admin.list", "payment", "list", err, nil)
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to load payments", err)
		return
	}
	var filter repository.AdminPaymentFilter
	filter.Status = strings.TrimSpace(c.Query("status"))
	if filter.Status != "" && !isValidAdminPaymentStatus(filter.Status) {
		err := fmt.Errorf("invalid status %q", filter.Status)
		auditFailure(c, h.auditor, "payment.admin.list", "payment", "list", err, nil)
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Invalid status", err)
		return
	}
	filter.Kind = strings.TrimSpace(c.Query("kind"))
	if filter.Kind != "" && !model.IsValidPaymentKind(filter.Kind) {
		err := fmt.Errorf("invalid kind %q", filter.Kind)
		auditFailure(c, h.auditor, "payment.admin.list", "payment", "list", err, nil)
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Invalid kind", err)
		return
	}
	filter.RideID = strings.TrimSpace(c.Query("ride_id"))
	filter.RiderID = strings.TrimSpace(c.Query("rider_id"))
	for name, id := range map[string]string{"ride_id": filter.RideID, "rider_id": filter.RiderID} {
		if id != "" && !uuidRE.MatchString(id) {
			err := fmt.Errorf("invalid %s %q", name, id)
			auditFailure(c, h.auditor, "payment.admin.list", "payment", "list", err, nil)
			fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Invalid "+strings.ReplaceAll(name, "_", " "), err)
			return
		}
	}
	from, err := parseAdminTimeQuery(c.Query("from"), "from")
	if err != nil {
		auditFailure(c, h.auditor, "payment.admin.list", "payment", "list", err, nil)
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", err.Error(), err)
		return
	}
	to, err := parseAdminTimeQuery(c.Query("to"), "to")
	if err != nil {
		auditFailure(c, h.auditor, "payment.admin.list", "payment", "list", err, nil)
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", err.Error(), err)
		return
	}
	if !from.IsZero() && !to.IsZero() && !to.After(from) {
		verr := errors.New("to must be after from")
		auditFailure(c, h.auditor, "payment.admin.list", "payment", "list", verr, nil)
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "to must be after from", verr)
		return
	}
	filter.From, filter.To = from, to
	limit, err := parseAdminLimit(c)
	if err != nil {
		auditFailure(c, h.auditor, "payment.admin.list", "payment", "list", err, nil)
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", err.Error(), err)
		return
	}
	filter.Limit = limit
	filter.Cursor = strings.TrimSpace(c.Query("cursor"))
	page, err := lister.ListPaymentsForAdmin(c.Request.Context(), filter)
	if err != nil {
		auditFailure(c, h.auditor, "payment.admin.list", "payment", "list", err, map[string]any{
			"status": filter.Status, "limit": filter.Limit,
		})
		writeAdminError(c, err, "payment not found", "", "failed to load payments")
		return
	}
	views := make([]PaymentPublicView, 0, len(page.Payments))
	for i := range page.Payments {
		views = append(views, paymentPublicView(&page.Payments[i]))
	}
	auditSuccess(c, h.auditor, "payment.admin.list", "payment", "list", map[string]any{
		"status": filter.Status, "kind": filter.Kind, "limit": filter.Limit,
		"has_cursor": filter.Cursor != "", "result_count": len(views),
	})
	c.JSON(http.StatusOK, AdminPaymentListResponse{Payments: views, NextCursor: page.NextCursor})
}

// AdminGetPayment godoc
//
//	@Summary		Inspect a payment for admin/support operations
//	@Description	Scoped admin/support payment detail (payments:read or payments:write) returning public-safe obligation, attempts, ledger, refunds, disputes and ledger-derived totals. Never exposes provider refs/failure detail/idempotency keys. Rider/driver tokens are forbidden even for their own payment. Audited.
//	@Tags			admin-payments
//	@Produce		json
//	@Security		BearerAuth
//	@Param			id	path		string	true	"Payment ID (UUID)"
//	@Success		200	{object}	PaymentDetailResponse
//	@Failure		401	{object}	ErrorResponse	"Authentication required"
//	@Failure		403	{object}	ErrorResponse	"Admin payment access required"
//	@Failure		404	{object}	ErrorResponse	"Payment not found"
//	@Failure		422	{object}	ErrorResponse	"Invalid payment id"
//	@Failure		500	{object}	ErrorResponse	"Failed to load payment"
//	@Router			/api/v1/admin/payments/{id} [get]
func (h *AdminHandler) AdminGetPayment(c *gin.Context) {
	actor := actorFromContext(c)
	if failAuthz(c, authz.CanReadAdminPayments(actor), authzErrorMessages{
		forbidden:       "admin payment access required",
		unauthenticated: "authentication required",
	}, nil) {
		auditDenied(c, h.auditor, "payment.admin.read", "payment", c.Param("id"), nil)
		return
	}
	id := strings.TrimSpace(c.Param("id"))
	if !uuidRE.MatchString(id) {
		err := fmt.Errorf("invalid payment id %q", id)
		auditFailure(c, h.auditor, "payment.admin.read", "payment", id, err, nil)
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "invalid payment id", err)
		return
	}
	if h.paymentDomain == nil {
		err := errors.New("payment domain repository is not configured")
		auditFailure(c, h.auditor, "payment.admin.read", "payment", id, err, nil)
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to load payment", err)
		return
	}
	payment, err := h.paymentDomain.FindPaymentByID(c.Request.Context(), id)
	if err != nil {
		auditFailure(c, h.auditor, "payment.admin.read", "payment", id, err, nil)
		respondRepo(c, err, "payment not found", "", "failed to load payment")
		return
	}
	helper := &PaymentHandler{domain: h.paymentDomain, attempts: h.paymentAttempts}
	detail, err := helper.buildDetail(c.Request.Context(), payment)
	if err != nil {
		auditFailure(c, h.auditor, "payment.admin.read", "payment", id, err, nil)
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to load payment", err)
		return
	}
	auditSuccess(c, h.auditor, "payment.admin.read", "payment", id, map[string]any{
		"ride_id": payment.RideID, "kind": payment.Kind, "status": payment.Status,
	})
	c.JSON(http.StatusOK, detail)
}

// AdminListPaymentWebhooks godoc
//
//	@Summary		List verified payment webhook events for ops
//	@Description	Scoped admin/support read (payments:read or payments:write) of the durable webhook log with bounded filters and cursor pagination. Signatures, raw payloads and raw provider errors are never returned. Audited.
//	@Tags			admin-payments
//	@Produce		json
//	@Security		BearerAuth
//	@Param			provider	query		string	false	"Provider name"
//	@Param			status		query		string	false	"Webhook status"								Enums(received, processed, failed, ignored)
//	@Param			from		query		string	false	"Received-at lower bound (inclusive, RFC3339)"	format(date-time)
//	@Param			to			query		string	false	"Received-at upper bound (exclusive, RFC3339)"	format(date-time)
//	@Param			cursor		query		string	false	"Opaque keyset cursor from next_cursor"
//	@Param			limit		query		int		false	"Page size (default 50, max 200)"	default(50)
//	@Success		200			{object}	AdminWebhookListResponse
//	@Failure		401			{object}	ErrorResponse	"Authentication required"
//	@Failure		403			{object}	ErrorResponse	"Admin payment access required"
//	@Failure		422			{object}	ErrorResponse	"Validation error"
//	@Failure		500			{object}	ErrorResponse	"Failed to load webhooks"
//	@Router			/api/v1/admin/payment-webhooks [get]
func (h *AdminHandler) AdminListPaymentWebhooks(c *gin.Context) {
	actor := actorFromContext(c)
	if failAuthz(c, authz.CanReadAdminPayments(actor), authzErrorMessages{
		forbidden:       "admin payment access required",
		unauthenticated: "authentication required",
	}, nil) {
		auditDenied(c, h.auditor, "payment.webhook.admin.list", "payment_webhook", "list", nil)
		return
	}
	lister, ok := h.paymentDomain.(repository.AdminWebhookLister)
	if !ok || lister == nil {
		err := errors.New("admin webhook listing is not configured")
		auditFailure(c, h.auditor, "payment.webhook.admin.list", "payment_webhook", "list", err, nil)
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to load webhooks", err)
		return
	}
	var filter repository.AdminWebhookFilter
	filter.Provider = strings.TrimSpace(c.Query("provider"))
	filter.Status = strings.TrimSpace(c.Query("status"))
	if filter.Status != "" && !isValidWebhookStatus(filter.Status) {
		err := fmt.Errorf("invalid status %q", filter.Status)
		auditFailure(c, h.auditor, "payment.webhook.admin.list", "payment_webhook", "list", err, nil)
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Invalid status", err)
		return
	}
	from, err := parseAdminTimeQuery(c.Query("from"), "from")
	if err != nil {
		auditFailure(c, h.auditor, "payment.webhook.admin.list", "payment_webhook", "list", err, nil)
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", err.Error(), err)
		return
	}
	to, err := parseAdminTimeQuery(c.Query("to"), "to")
	if err != nil {
		auditFailure(c, h.auditor, "payment.webhook.admin.list", "payment_webhook", "list", err, nil)
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", err.Error(), err)
		return
	}
	if !from.IsZero() && !to.IsZero() && !to.After(from) {
		verr := errors.New("to must be after from")
		auditFailure(c, h.auditor, "payment.webhook.admin.list", "payment_webhook", "list", verr, nil)
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "to must be after from", verr)
		return
	}
	filter.From, filter.To = from, to
	limit, err := parseAdminLimit(c)
	if err != nil {
		auditFailure(c, h.auditor, "payment.webhook.admin.list", "payment_webhook", "list", err, nil)
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", err.Error(), err)
		return
	}
	filter.Limit = limit
	filter.Cursor = strings.TrimSpace(c.Query("cursor"))
	page, err := lister.ListPaymentWebhooksForAdmin(c.Request.Context(), filter)
	if err != nil {
		auditFailure(c, h.auditor, "payment.webhook.admin.list", "payment_webhook", "list", err, nil)
		writeAdminError(c, err, "webhook not found", "", "failed to load webhooks")
		return
	}
	views := make([]AdminWebhookEventView, 0, len(page.Events))
	for _, ev := range page.Events {
		views = append(views, AdminWebhookEventView{
			ID: ev.ID, Provider: ev.Provider, ProviderEventID: ev.ProviderEventID,
			EventType: ev.EventType, PayloadHash: ev.PayloadHash, Status: ev.Status,
			Attempts: ev.Attempts, ReceivedAt: ev.ReceivedAt, ProcessedAt: ev.ProcessedAt,
		})
	}
	auditSuccess(c, h.auditor, "payment.webhook.admin.list", "payment_webhook", "list", map[string]any{
		"provider": filter.Provider, "status": filter.Status, "limit": filter.Limit,
		"has_cursor": filter.Cursor != "", "result_count": len(views),
	})
	c.JSON(http.StatusOK, AdminWebhookListResponse{Events: views, NextCursor: page.NextCursor})
}

// AdminListPaymentReconciliations godoc
//
//	@Summary		List settlement reconciliation records for ops
//	@Description	Scoped admin/support read (payments:read or payments:write) of settlement matching outcomes with bounded filters and cursor pagination. Provider charge references and free-form internal detail are never returned. Audited.
//	@Tags			admin-payments
//	@Produce		json
//	@Security		BearerAuth
//	@Param			provider	query		string	false	"Provider name"
//	@Param			batch_id	query		string	false	"Settlement batch id"
//	@Param			outcome		query		string	false	"Outcome filter"	Enums(matched, mismatched, unmatched)
//	@Param			cursor		query		string	false	"Opaque keyset cursor from next_cursor"
//	@Param			limit		query		int		false	"Page size (default 50, max 200)"	default(50)
//	@Success		200			{object}	AdminReconciliationListResponse
//	@Failure		401			{object}	ErrorResponse	"Authentication required"
//	@Failure		403			{object}	ErrorResponse	"Admin payment access required"
//	@Failure		422			{object}	ErrorResponse	"Validation error"
//	@Failure		500			{object}	ErrorResponse	"Failed to load reconciliation records"
//	@Router			/api/v1/admin/payment-reconciliations [get]
func (h *AdminHandler) AdminListPaymentReconciliations(c *gin.Context) {
	actor := actorFromContext(c)
	if failAuthz(c, authz.CanReadAdminPayments(actor), authzErrorMessages{
		forbidden:       "admin payment access required",
		unauthenticated: "authentication required",
	}, nil) {
		auditDenied(c, h.auditor, "payment.reconciliation.admin.list", "payment_reconciliation", "list", nil)
		return
	}
	lister, ok := h.paymentDomain.(repository.AdminReconciliationLister)
	if !ok || lister == nil {
		err := errors.New("admin reconciliation listing is not configured")
		auditFailure(c, h.auditor, "payment.reconciliation.admin.list", "payment_reconciliation", "list", err, nil)
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to load reconciliation records", err)
		return
	}
	var filter repository.AdminReconciliationFilter
	filter.Provider = strings.TrimSpace(c.Query("provider"))
	filter.BatchID = strings.TrimSpace(c.Query("batch_id"))
	filter.Outcome = strings.TrimSpace(c.Query("outcome"))
	if filter.Outcome != "" && !isValidReconciliationOutcome(filter.Outcome) {
		err := fmt.Errorf("invalid outcome %q", filter.Outcome)
		auditFailure(c, h.auditor, "payment.reconciliation.admin.list", "payment_reconciliation", "list", err, nil)
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Invalid outcome", err)
		return
	}
	limit, err := parseAdminLimit(c)
	if err != nil {
		auditFailure(c, h.auditor, "payment.reconciliation.admin.list", "payment_reconciliation", "list", err, nil)
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", err.Error(), err)
		return
	}
	filter.Limit = limit
	filter.Cursor = strings.TrimSpace(c.Query("cursor"))
	page, err := lister.ListReconciliationForAdmin(c.Request.Context(), filter)
	if err != nil {
		auditFailure(c, h.auditor, "payment.reconciliation.admin.list", "payment_reconciliation", "list", err, nil)
		writeAdminError(c, err, "reconciliation record not found", "", "failed to load reconciliation records")
		return
	}
	views := make([]AdminReconciliationView, 0, len(page.Records))
	for _, r := range page.Records {
		views = append(views, AdminReconciliationView{
			ID: r.ID, Provider: r.Provider, BatchID: r.BatchID, LineID: r.LineID,
			PaymentID: r.PaymentID, AttemptID: r.AttemptID, AmountCents: r.AmountCents,
			Currency: r.Currency, ExpectedAmountCents: r.ExpectedAmountCents,
			Outcome: r.Outcome, CreatedAt: r.CreatedAt,
		})
	}
	auditSuccess(c, h.auditor, "payment.reconciliation.admin.list", "payment_reconciliation", "list", map[string]any{
		"provider": filter.Provider, "batch_id": filter.BatchID, "outcome": filter.Outcome,
		"limit": filter.Limit, "has_cursor": filter.Cursor != "", "result_count": len(views),
	})
	c.JSON(http.StatusOK, AdminReconciliationListResponse{Records: views, NextCursor: page.NextCursor})
}
