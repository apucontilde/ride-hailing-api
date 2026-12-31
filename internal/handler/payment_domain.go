package handler

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"ride-hailing-api/internal/authz"
	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
	"ride-hailing-api/internal/service"
)

const maxPaymentWebhookBodyBytes = 1 << 20

// PaymentHandler owns the first-class payment domain read APIs, provider
// webhooks and admin/ops hooks (api_plans/STATUS.md [payments]).
type PaymentHandler struct {
	domain   repository.PaymentDomainRepository
	attempts repository.PaymentAttemptRepository
	verifier service.PaymentWebhookVerifier
	observer service.PaymentObserver
	auditor  service.Auditor
}

func NewPaymentHandler(domain repository.PaymentDomainRepository,
	attempts repository.PaymentAttemptRepository,
	verifier service.PaymentWebhookVerifier) *PaymentHandler {
	return &PaymentHandler{
		domain:   domain,
		attempts: attempts,
		verifier: verifier,
		observer: service.LogPaymentObserver{},
	}
}

func (h *PaymentHandler) SetPaymentObserver(observer service.PaymentObserver) {
	if observer != nil {
		h.observer = observer
	}
}

// SetAuditor wires the sensitive-action audit sink (webhooks, admin payment
// reads/writes, refunds, disputes and reconciliation).
func (h *PaymentHandler) SetAuditor(auditor service.Auditor) {
	if auditor != nil {
		h.auditor = auditor
	}
}

func (h *PaymentHandler) observe(ctx context.Context, event service.PaymentMetricEvent) {
	if h.observer != nil {
		h.observer.ObservePayment(ctx, event)
	}
}

// PaymentMethodSnapshotView is the non-sensitive display snapshot of the method
// used for an obligation/attempt (preserved after method deletion). Cash
// obligations carry method_type "cash" with no brand/last4 (omitted).
type PaymentMethodSnapshotView struct {
	MethodType string `json:"method_type" enums:"cash,card,wallet"`
	Brand      string `json:"brand,omitempty"`
	Last4      string `json:"last4,omitempty"`
}

// PaymentPublicView is the rider-safe payment projection: public outcomes only,
// no provider references, raw failure detail or idempotency keys.
type PaymentPublicView struct {
	ID            string                     `json:"id"`
	RideID        string                     `json:"ride_id"`
	Kind          string                     `json:"kind"`
	Status        string                     `json:"status"`
	AmountCents   int64                      `json:"amount_cents"`
	Currency      string                     `json:"currency"`
	FailureReason string                     `json:"failure_reason"`
	Method        *PaymentMethodSnapshotView `json:"method"`
	PaidAt        *time.Time                 `json:"paid_at"`
	FailedAt      *time.Time                 `json:"failed_at"`
	CreatedAt     time.Time                  `json:"created_at"`
	UpdatedAt     time.Time                  `json:"updated_at"`
}

// PaymentAttemptPublicView is one rider-safe attempt row.
type PaymentAttemptPublicView struct {
	ID          string                     `json:"id"`
	Status      string                     `json:"status"`
	AmountCents int64                      `json:"amount_cents"`
	Currency    string                     `json:"currency"`
	FailureCode string                     `json:"failure_code"`
	Method      *PaymentMethodSnapshotView `json:"method"`
	CreatedAt   time.Time                  `json:"created_at"`
	StartedAt   time.Time                  `json:"started_at"`
	FinishedAt  *time.Time                 `json:"finished_at"`
}

// PaymentLedgerPublicView is one append-only ledger row with provider internals
// omitted.
type PaymentLedgerPublicView struct {
	ID          string    `json:"id"`
	EntryType   string    `json:"entry_type"`
	AmountCents int64     `json:"amount_cents"`
	Currency    string    `json:"currency"`
	CreatedAt   time.Time `json:"created_at"`
}

// PaymentRefundPublicView is the rider-safe refund outcome.
type PaymentRefundPublicView struct {
	ID          string    `json:"id"`
	AmountCents int64     `json:"amount_cents"`
	Currency    string    `json:"currency"`
	Status      string    `json:"status"`
	Reason      string    `json:"reason"`
	CreatedAt   time.Time `json:"created_at"`
	UpdatedAt   time.Time `json:"updated_at"`
}

// PaymentDisputePublicView is the rider-safe dispute/chargeback outcome.
type PaymentDisputePublicView struct {
	ID          string     `json:"id"`
	Kind        string     `json:"kind"`
	AmountCents int64      `json:"amount_cents"`
	Currency    string     `json:"currency"`
	Status      string     `json:"status"`
	Reason      string     `json:"reason"`
	CreatedAt   time.Time  `json:"created_at"`
	UpdatedAt   time.Time  `json:"updated_at"`
	ResolvedAt  *time.Time `json:"resolved_at"`
}

// PaymentDetailResponse is returned by GET /api/v1/payments/:id and the
// additive ride payment summary GET /api/v1/rides/:id/payment.
type PaymentDetailResponse struct {
	Payment  PaymentPublicView          `json:"payment"`
	Attempts []PaymentAttemptPublicView `json:"attempts"`
	Ledger   []PaymentLedgerPublicView  `json:"ledger"`
	Refunds  []PaymentRefundPublicView  `json:"refunds"`
	Disputes []PaymentDisputePublicView `json:"disputes"`
	Totals   model.PaymentTotals        `json:"totals"`
}

// PaymentRefundRequest is the admin partial/full refund body.
type PaymentRefundRequest struct {
	AmountCents      *int64 `json:"amount_cents"`
	Reason           string `json:"reason"`
	ProviderRefundID string `json:"provider_refund_id"`
	IdempotencyKey   string `json:"idempotency_key"`
}

// PaymentRefundResponse is returned by POST /api/v1/admin/payments/:id/refunds.
type PaymentRefundResponse struct {
	Refund model.PaymentRefund `json:"refund"`
}

// PaymentDisputeRequest is the admin dispute/chargeback body.
type PaymentDisputeRequest struct {
	Kind              string `json:"kind"`
	AmountCents       *int64 `json:"amount_cents"`
	Reason            string `json:"reason"`
	ProviderDisputeID string `json:"provider_dispute_id"`
	ProviderEventID   string `json:"provider_event_id"`
	IdempotencyKey    string `json:"idempotency_key"`
}

// PaymentDisputeResponse is returned by dispute create/resolve endpoints.
type PaymentDisputeResponse struct {
	Dispute model.PaymentDispute `json:"dispute"`
}

// ResolvePaymentDisputeRequest is the admin resolve body (won/lost/accepted).
type ResolvePaymentDisputeRequest struct {
	Status string `json:"status"`
}

// PaymentWebhookResponse is the provider-facing acknowledgement. It contains
// no tenant or payment data.
type PaymentWebhookResponse struct {
	Status string `json:"status"`
}

// PaymentReconcileLineRequest is one settlement line in a batch.
type PaymentReconcileLineRequest struct {
	LineID           string `json:"line_id"`
	ProviderChargeID string `json:"provider_charge_id"`
	AmountCents      int64  `json:"amount_cents"`
	Currency         string `json:"currency"`
}

// PaymentReconcileRequest is the admin settlement batch reconciliation body.
type PaymentReconcileRequest struct {
	Provider string                        `json:"provider"`
	BatchID  string                        `json:"batch_id"`
	Lines    []PaymentReconcileLineRequest `json:"lines"`
}

// PaymentReconcileResponse reports matched/mismatched/unmatched settlement
// lines; unmatched/mismatched outcomes stay actionable.
type PaymentReconcileResponse struct {
	Provider   string                              `json:"provider"`
	BatchID    string                              `json:"batch_id"`
	Matched    int                                 `json:"matched"`
	Mismatched int                                 `json:"mismatched"`
	Unmatched  int                                 `json:"unmatched"`
	Records    []model.PaymentReconciliationRecord `json:"records"`
}

// PaymentOpsReportResponse wraps the actionable payment operational counters.
type PaymentOpsReportResponse struct {
	Report model.PaymentOpsReport `json:"report"`
}

func paymentPublicView(p *model.Payment) PaymentPublicView {
	view := PaymentPublicView{
		ID:            p.ID,
		RideID:        p.RideID,
		Kind:          p.Kind,
		Status:        p.Status,
		AmountCents:   p.AmountCents,
		Currency:      p.Currency,
		FailureReason: p.FailureReason,
		PaidAt:        p.PaidAt,
		FailedAt:      p.FailedAt,
		CreatedAt:     p.CreatedAt,
		UpdatedAt:     p.UpdatedAt,
	}
	if p.MethodType != "" || p.MethodBrand != "" || p.MethodLast4 != "" {
		// Cash shape is {"method_type":"cash"}: method_type is non-empty so the
		// object is present, and empty brand/last4 are omitted (never an empty
		// brand/last4 object or a dropped method summary).
		view.Method = &PaymentMethodSnapshotView{
			MethodType: p.MethodType,
			Brand:      p.MethodBrand,
			Last4:      p.MethodLast4,
		}
	}
	return view
}

func (h *PaymentHandler) buildDetail(ctx context.Context, payment *model.Payment) (*PaymentDetailResponse, error) {
	resp := &PaymentDetailResponse{
		Payment:  paymentPublicView(payment),
		Attempts: []PaymentAttemptPublicView{},
		Ledger:   []PaymentLedgerPublicView{},
		Refunds:  []PaymentRefundPublicView{},
		Disputes: []PaymentDisputePublicView{},
	}
	if h.attempts != nil {
		attempts, err := h.attempts.FindAttemptsByRide(ctx, payment.RideID)
		if err != nil {
			return nil, err
		}
		for _, a := range attempts {
			if a.PaymentID != nil && *a.PaymentID != payment.ID {
				continue
			}
			if a.PaymentID == nil && payment.Kind != model.PaymentKindRideFare {
				continue
			}
			view := PaymentAttemptPublicView{
				ID:          a.ID,
				Status:      a.Status,
				AmountCents: a.AmountCents,
				Currency:    a.Currency,
				FailureCode: a.FailureCode,
				CreatedAt:   a.CreatedAt,
				StartedAt:   a.StartedAt,
				FinishedAt:  a.FinishedAt,
			}
			if a.MethodType != "" || a.MethodBrand != "" || a.MethodLast4 != "" {
				view.Method = &PaymentMethodSnapshotView{
					MethodType: a.MethodType,
					Brand:      a.MethodBrand,
					Last4:      a.MethodLast4,
				}
			}
			resp.Attempts = append(resp.Attempts, view)
		}
	}
	entries, err := h.domain.ListLedgerEntries(ctx, payment.ID)
	if err != nil {
		return nil, err
	}
	for _, e := range entries {
		resp.Ledger = append(resp.Ledger, PaymentLedgerPublicView{
			ID:          e.ID,
			EntryType:   e.EntryType,
			AmountCents: e.AmountCents,
			Currency:    e.Currency,
			CreatedAt:   e.CreatedAt,
		})
	}
	refunds, err := h.domain.ListRefunds(ctx, payment.ID)
	if err != nil {
		return nil, err
	}
	for _, r := range refunds {
		resp.Refunds = append(resp.Refunds, PaymentRefundPublicView{
			ID:          r.ID,
			AmountCents: r.AmountCents,
			Currency:    r.Currency,
			Status:      r.Status,
			Reason:      r.Reason,
			CreatedAt:   r.CreatedAt,
			UpdatedAt:   r.UpdatedAt,
		})
	}
	disputes, err := h.domain.ListDisputes(ctx, payment.ID)
	if err != nil {
		return nil, err
	}
	for _, d := range disputes {
		resp.Disputes = append(resp.Disputes, PaymentDisputePublicView{
			ID:          d.ID,
			Kind:        d.Kind,
			AmountCents: d.AmountCents,
			Currency:    d.Currency,
			Status:      d.Status,
			Reason:      d.Reason,
			CreatedAt:   d.CreatedAt,
			UpdatedAt:   d.UpdatedAt,
			ResolvedAt:  d.ResolvedAt,
		})
	}
	totals, err := h.domain.GetPaymentTotals(ctx, payment.ID)
	if err != nil {
		return nil, err
	}
	resp.Totals = *totals
	return resp, nil
}

// GetPayment godoc
//
//	@Summary		Get a payment's rider-safe status, attempts and ledger totals
//	@Description	Returns one payment obligation with its public attempts, ledger entries, refunds, disputes and ledger-derived integer-cent totals. Provider references, failure details and idempotency keys are never exposed.
//	@Tags			payments
//	@Produce		json
//	@Security		BearerAuth
//	@Param			id	path		string	true	"Payment ID (UUID)"
//	@Success		200	{object}	PaymentDetailResponse
//	@Failure		401	{object}	ErrorResponse	"Authentication required"
//	@Failure		403	{object}	ErrorResponse	"Forbidden"
//	@Failure		404	{object}	ErrorResponse	"Payment not found"
//	@Failure		422	{object}	ErrorResponse	"Invalid payment id"
//	@Failure		500	{object}	ErrorResponse	"Failed to load payment"
//	@Router			/api/v1/payments/{id} [get]
func (h *PaymentHandler) GetPayment(c *gin.Context) {
	if h.domain == nil {
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to load payment",
			errors.New("payment domain repository is not configured"))
		return
	}
	id := c.Param("id")
	if !uuidRE.MatchString(id) {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "invalid payment id",
			fmt.Errorf("[payments] invalid payment id=%q", id))
		return
	}
	payment, err := h.domain.FindPaymentByID(c.Request.Context(), id)
	if err != nil {
		respondRepo(c, err, "payment not found", "", "failed to load payment")
		return
	}
	actor := actorFromContext(c)
	if failAuthz(c, authz.CanReadPayment(actor, authz.Payment{
		ID:      payment.ID,
		RideID:  payment.RideID,
		RiderID: payment.RiderID,
		DriverID: func() string {
			if payment.DriverID != nil {
				return *payment.DriverID
			}
			return ""
		}(),
		Status: payment.Status,
	}), authzErrorMessages{
		hidden:          "payment not found",
		forbidden:       "forbidden",
		unauthenticated: "authentication required",
	}, nil) {
		return
	}
	detail, err := h.buildDetail(c.Request.Context(), payment)
	if err != nil {
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to load payment", err)
		return
	}
	if actor.HasRole(authz.RoleAdmin) || actor.HasRole(authz.RoleSupport) {
		auditSuccess(c, h.auditor, "payment.read", "payment", payment.ID, map[string]any{"ride_id": payment.RideID})
	}
	c.JSON(http.StatusOK, detail)
}

// GetRidePayment godoc
//
//	@Summary		Get a ride's additive payment summary
//	@Description	Rider-owned additive payment summary for a ride's fare obligation, built from the payment domain and immutable ledger. Foreign callers get hidden 404; assigned drivers get 403 (drivers see only the settled ride payment_status projection).
//	@Tags			rides
//	@Produce		json
//	@Security		BearerAuth
//	@Param			id	path		string	true	"Ride ID (UUID)"
//	@Success		200	{object}	PaymentDetailResponse
//	@Failure		401	{object}	ErrorResponse	"Authentication required"
//	@Failure		403	{object}	ErrorResponse	"Forbidden"
//	@Failure		404	{object}	ErrorResponse	"Payment not found"
//	@Failure		422	{object}	ErrorResponse	"Invalid ride id"
//	@Failure		500	{object}	ErrorResponse	"Failed to load payment"
//	@Router			/api/v1/rides/{id}/payment [get]
func (h *PaymentHandler) GetRidePayment(c *gin.Context) {
	if h.domain == nil {
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to load payment",
			errors.New("payment domain repository is not configured"))
		return
	}
	rideID := c.Param("id")
	if !uuidRE.MatchString(rideID) {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "invalid ride id",
			fmt.Errorf("[payments] invalid ride id=%q", rideID))
		return
	}
	payment, err := h.domain.FindPaymentByRide(c.Request.Context(), rideID, model.PaymentKindRideFare)
	if err != nil {
		respondRepo(c, err, "payment not found", "", "failed to load payment")
		return
	}
	actor := actorFromContext(c)
	driverID := ""
	if payment.DriverID != nil {
		driverID = *payment.DriverID
	}
	if failAuthz(c, authz.CanReadPayment(actor, authz.Payment{
		ID:       payment.ID,
		RideID:   payment.RideID,
		RiderID:  payment.RiderID,
		DriverID: driverID,
		Status:   payment.Status,
	}), authzErrorMessages{
		hidden:          "payment not found",
		forbidden:       "forbidden",
		unauthenticated: "authentication required",
	}, nil) {
		return
	}
	detail, err := h.buildDetail(c.Request.Context(), payment)
	if err != nil {
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to load payment", err)
		return
	}
	if actor.HasRole(authz.RoleAdmin) || actor.HasRole(authz.RoleSupport) {
		auditSuccess(c, h.auditor, "payment.read", "payment", payment.ID, map[string]any{"ride_id": payment.RideID})
	}
	c.JSON(http.StatusOK, detail)
}

// PaymentWebhook godoc
//
//	@Summary		Receive a signed payment provider webhook
//	@Description	Public provider callback endpoint. Requires a valid HMAC signature and fresh timestamp over the exact raw body (X-Payment-Signature, X-Payment-Timestamp); duplicate provider event ids are acknowledged without re-applying ledger entries. The response carries no tenant data.
//	@Tags			payments
//	@Accept			json
//	@Produce		json
//	@Param			provider			path		string	true	"Provider name"
//	@Param			X-Payment-Signature	header		string	true	"HMAC-SHA256 hex signature"
//	@Param			X-Payment-Timestamp	header		string	true	"Unix timestamp used in the signature"
//	@Success		200					{object}	PaymentWebhookResponse
//	@Failure		400					{object}	ErrorResponse	"Malformed webhook body"
//	@Failure		401					{object}	ErrorResponse	"Invalid webhook signature or timestamp"
//	@Failure		500					{object}	ErrorResponse	"Webhook processing failed"
//	@Failure		503					{object}	ErrorResponse	"Webhook verification unavailable"
//	@Router			/api/v1/payments/webhooks/{provider} [post]
func (h *PaymentHandler) PaymentWebhook(c *gin.Context) {
	if h.verifier == nil {
		fail(c, http.StatusServiceUnavailable, "PAYMENT_UNAVAILABLE", "payment webhook verification is unavailable",
			errors.New("payment webhook verifier is not configured"))
		return
	}
	if h.domain == nil {
		fail(c, http.StatusInternalServerError, "INTERNAL", "payment webhook processing failed",
			errors.New("payment domain repository is not configured"))
		return
	}
	provider := strings.TrimSpace(c.Param("provider"))
	if provider == "" {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "provider is required", nil)
		return
	}
	body, err := io.ReadAll(io.LimitReader(c.Request.Body, maxPaymentWebhookBodyBytes+1))
	if err != nil {
		fail(c, http.StatusBadRequest, "BAD_REQUEST", "Malformed webhook body", err)
		return
	}
	if len(body) > maxPaymentWebhookBodyBytes {
		fail(c, http.StatusBadRequest, "BAD_REQUEST", "Malformed webhook body",
			fmt.Errorf("[payments] webhook body exceeds %d bytes", maxPaymentWebhookBodyBytes))
		return
	}
	now := time.Now().UTC()
	signature := c.GetHeader("X-Payment-Signature")
	timestamp := c.GetHeader("X-Payment-Timestamp")
	if verr := h.verifier.Verify(provider, body, signature, timestamp, now); verr != nil {
		h.observe(c.Request.Context(), service.PaymentMetricEvent{
			Kind: "webhook_rejected", Provider: provider, Outcome: "rejected", Error: verr.Error(),
		})
		auditFailure(c, h.auditor, "payment.webhook.receive", "payment_webhook", provider, verr, map[string]any{
			"provider": provider,
		})
		if errors.Is(verr, service.ErrWebhookSecretUnavailable) {
			fail(c, http.StatusServiceUnavailable, "PAYMENT_UNAVAILABLE", "payment webhook verification is unavailable", verr)
			return
		}
		fail(c, http.StatusUnauthorized, "UNAUTHORIZED", "invalid webhook signature", verr)
		return
	}
	var rawObj map[string]json.RawMessage
	if unmarshalErr := json.Unmarshal(body, &rawObj); unmarshalErr != nil || rawObj == nil {
		fail(c, http.StatusBadRequest, "BAD_REQUEST", "Malformed webhook body",
			fmt.Errorf("[payments] webhook body is not a JSON object: %v", unmarshalErr))
		return
	}
	var envelope struct {
		ID   string `json:"id"`
		Type string `json:"type"`
		Data struct {
			PaymentID         string `json:"payment_id"`
			AttemptID         string `json:"attempt_id"`
			ProviderChargeID  string `json:"provider_charge_id"`
			ProviderDisputeID string `json:"provider_dispute_id"`
			ProviderRefundID  string `json:"provider_refund_id"`
			FailureCode       string `json:"failure_code"`
			Reason            string `json:"reason"`
			AmountCents       int64  `json:"amount_cents"`
			Currency          string `json:"currency"`
		} `json:"data"`
	}
	if unmarshalErr := json.Unmarshal(body, &envelope); unmarshalErr != nil {
		fail(c, http.StatusBadRequest, "BAD_REQUEST", "Malformed webhook body", unmarshalErr)
		return
	}
	eventID := strings.TrimSpace(envelope.ID)
	if eventID == "" {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "webhook event id is required", nil)
		return
	}
	hash := sha256.Sum256(body)
	tsUnix := int64(0)
	if parsed, perr := parseWebhookTimestamp(timestamp); perr == nil {
		tsUnix = parsed
	}
	result, err := h.domain.ProcessWebhookEvent(c.Request.Context(), repository.ProcessWebhookEventRequest{
		Provider:           provider,
		ProviderEventID:    eventID,
		EventType:          strings.TrimSpace(envelope.Type),
		PayloadHash:        hex.EncodeToString(hash[:]),
		Signature:          signature,
		SignatureTimestamp: tsUnix,
		Payload:            json.RawMessage(body),
		Now:                now,
		PaymentID:          strings.TrimSpace(envelope.Data.PaymentID),
		AttemptID:          strings.TrimSpace(envelope.Data.AttemptID),
		ProviderChargeID:   strings.TrimSpace(envelope.Data.ProviderChargeID),
		ProviderDisputeID:  strings.TrimSpace(envelope.Data.ProviderDisputeID),
		ProviderRefundID:   strings.TrimSpace(envelope.Data.ProviderRefundID),
		FailureCode:        strings.TrimSpace(envelope.Data.FailureCode),
		Reason:             strings.TrimSpace(envelope.Data.Reason),
		AmountCents:        envelope.Data.AmountCents,
		Currency:           strings.TrimSpace(envelope.Data.Currency),
	})
	if err != nil {
		h.observe(c.Request.Context(), service.PaymentMetricEvent{
			Kind: "webhook_failed", Provider: provider, EventID: eventID,
			Outcome: "failed", Error: err.Error(),
		})
		auditFailure(c, h.auditor, "payment.webhook.receive", "payment_webhook", eventID, err, map[string]any{
			"provider": provider,
			"event_id": eventID,
		})
		fail(c, http.StatusInternalServerError, "INTERNAL", "payment webhook processing failed", err)
		return
	}
	status := "processed"
	if result != nil {
		if result.Duplicate {
			status = "duplicate"
		} else if result.Ignored {
			status = "ignored"
		}
	}
	auditSuccess(c, h.auditor, "payment.webhook.receive", "payment_webhook", eventID, map[string]any{
		"provider": provider,
		"event_id": eventID,
		"status":   status,
	})
	c.JSON(http.StatusOK, PaymentWebhookResponse{Status: status})
}

func parseWebhookTimestamp(raw string) (int64, error) {
	var ts int64
	if _, err := fmt.Sscanf(strings.TrimSpace(raw), "%d", &ts); err != nil {
		return 0, err
	}
	return ts, nil
}

func requireAdminPaymentWrite(c *gin.Context) bool {
	actor := actorFromContext(c)
	return !failAuthz(c, authz.CanManageAdminPayments(actor), authzErrorMessages{
		forbidden:       "admin payment access required",
		unauthenticated: "authentication required",
	}, nil)
}

func requireAdminPaymentRead(c *gin.Context) bool {
	actor := actorFromContext(c)
	return !failAuthz(c, authz.CanReadAdminPayments(actor), authzErrorMessages{
		forbidden:       "admin payment access required",
		unauthenticated: "authentication required",
	}, nil)
}

func paymentIdempotencyKey(c *gin.Context, bodyKey string) string {
	if key, ok := c.Get("idempotency_key"); ok {
		if s, ok := key.(string); ok && strings.TrimSpace(s) != "" {
			return strings.TrimSpace(s)
		}
	}
	if header := strings.TrimSpace(c.GetHeader("Idempotency-Key")); header != "" {
		return header
	}
	return strings.TrimSpace(bodyKey)
}

// AdminCreateRefund godoc
//
//	@Summary		Record an idempotent partial or full payment refund
//	@Description	Admin-only (payments:write) ledger-backed refund. Requires an Idempotency-Key header or body idempotency_key; repeated keys return the original refund without a second ledger entry. Amounts are integer cents and cannot exceed the captured ledger balance.
//	@Tags			admin-payments
//	@Accept			json
//	@Produce		json
//	@Security		BearerAuth
//	@Param			id		path		string					true	"Payment ID (UUID)"
//	@Param			body	body		PaymentRefundRequest	true	"Refund amount/reason"
//	@Success		201		{object}	PaymentRefundResponse
//	@Success		200		{object}	PaymentRefundResponse	"Idempotent replay"
//	@Failure		400		{object}	ErrorResponse			"Malformed request body"
//	@Failure		401		{object}	ErrorResponse			"Authentication required"
//	@Failure		403		{object}	ErrorResponse			"Admin payment access required"
//	@Failure		404		{object}	ErrorResponse			"Payment not found"
//	@Failure		409		{object}	ErrorResponse			"Refund exceeds captured balance or conflicts"
//	@Failure		422		{object}	ErrorResponse			"Validation error"
//	@Failure		500		{object}	ErrorResponse			"Failed to record refund"
//	@Router			/api/v1/admin/payments/{id}/refunds [post]
func (h *PaymentHandler) AdminCreateRefund(c *gin.Context) {
	if !requireAdminPaymentWrite(c) {
		return
	}
	if h.domain == nil {
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to record refund",
			errors.New("payment domain repository is not configured"))
		return
	}
	paymentID := c.Param("id")
	if !uuidRE.MatchString(paymentID) {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "invalid payment id",
			fmt.Errorf("[payments] invalid payment id=%q", paymentID))
		return
	}
	var req PaymentRefundRequest
	if !bindStrictJSON(c, &req, maxPaymentMethodBodyBytes, "[payments-refund]") {
		return
	}
	if req.AmountCents == nil || *req.AmountCents <= 0 {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "amount_cents must be a positive integer", nil)
		return
	}
	idemKey := paymentIdempotencyKey(c, req.IdempotencyKey)
	if idemKey == "" {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "idempotency_key is required", nil)
		return
	}
	actor := actorFromContext(c)
	refund, created, err := h.domain.CreateRefund(c.Request.Context(), repository.CreateRefundRequest{
		PaymentID:        paymentID,
		AmountCents:      *req.AmountCents,
		Reason:           req.Reason,
		ProviderRefundID: req.ProviderRefundID,
		IdempotencyKey:   idemKey,
		Actor:            actor.UserID,
	})
	if err != nil {
		auditFailure(c, h.auditor, "payment.refund.create", "payment", paymentID, err, map[string]any{
			"amount_cents": *req.AmountCents,
		})
		switch {
		case errors.Is(err, repository.ErrNotFound):
			fail(c, http.StatusNotFound, "NOT_FOUND", "payment not found", err)
		case errors.Is(err, repository.ErrCashPaymentOperationDenied):
			fail(c, http.StatusConflict, "CONFLICT", "cash payments cannot be refunded", err)
		case errors.Is(err, repository.ErrConflict):
			fail(c, http.StatusConflict, "CONFLICT", "refund cannot be recorded", err)
		default:
			fail(c, http.StatusInternalServerError, "INTERNAL", "failed to record refund", err)
		}
		return
	}
	status := http.StatusOK
	if created {
		status = http.StatusCreated
	}
	auditSuccess(c, h.auditor, "payment.refund.create", "payment", paymentID, map[string]any{
		"refund_id":    refund.ID,
		"amount_cents": refund.AmountCents,
		"currency":     refund.Currency,
		"created":      created,
	})
	c.JSON(status, PaymentRefundResponse{Refund: *refund})
}

// AdminCreateDispute godoc
//
//	@Summary		Record an idempotent dispute or chargeback
//	@Description	Admin-only (payments:write) recorded dispute/chargeback. Inserts a compensating negative chargeback ledger entry without mutating history; repeated idempotency keys return the original dispute.
//	@Tags			admin-payments
//	@Accept			json
//	@Produce		json
//	@Security		BearerAuth
//	@Param			id		path		string					true	"Payment ID (UUID)"
//	@Param			body	body		PaymentDisputeRequest	true	"Dispute kind/amount/reason"
//	@Success		201		{object}	PaymentDisputeResponse
//	@Success		200		{object}	PaymentDisputeResponse	"Idempotent replay"
//	@Failure		400		{object}	ErrorResponse			"Malformed request body"
//	@Failure		401		{object}	ErrorResponse			"Authentication required"
//	@Failure		403		{object}	ErrorResponse			"Admin payment access required"
//	@Failure		404		{object}	ErrorResponse			"Payment not found"
//	@Failure		409		{object}	ErrorResponse			"Dispute exceeds captured balance or conflicts"
//	@Failure		422		{object}	ErrorResponse			"Validation error"
//	@Failure		500		{object}	ErrorResponse			"Failed to record dispute"
//	@Router			/api/v1/admin/payments/{id}/disputes [post]
func (h *PaymentHandler) AdminCreateDispute(c *gin.Context) {
	if !requireAdminPaymentWrite(c) {
		return
	}
	if h.domain == nil {
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to record dispute",
			errors.New("payment domain repository is not configured"))
		return
	}
	paymentID := c.Param("id")
	if !uuidRE.MatchString(paymentID) {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "invalid payment id",
			fmt.Errorf("[payments] invalid payment id=%q", paymentID))
		return
	}
	var req PaymentDisputeRequest
	if !bindStrictJSON(c, &req, maxPaymentMethodBodyBytes, "[payments-dispute]") {
		return
	}
	if !model.IsValidPaymentDisputeKind(req.Kind) {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "kind must be dispute or chargeback", nil)
		return
	}
	if req.AmountCents == nil || *req.AmountCents <= 0 {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "amount_cents must be a positive integer", nil)
		return
	}
	idemKey := paymentIdempotencyKey(c, req.IdempotencyKey)
	if idemKey == "" {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "idempotency_key is required", nil)
		return
	}
	actor := actorFromContext(c)
	dispute, created, err := h.domain.CreateDispute(c.Request.Context(), repository.CreateDisputeRequest{
		PaymentID:         paymentID,
		Kind:              req.Kind,
		AmountCents:       *req.AmountCents,
		Reason:            req.Reason,
		ProviderDisputeID: req.ProviderDisputeID,
		ProviderEventID:   req.ProviderEventID,
		IdempotencyKey:    idemKey,
		Actor:             actor.UserID,
	})
	if err != nil {
		auditFailure(c, h.auditor, "payment.dispute.create", "payment", paymentID, err, map[string]any{
			"kind":         req.Kind,
			"amount_cents": *req.AmountCents,
		})
		switch {
		case errors.Is(err, repository.ErrNotFound):
			fail(c, http.StatusNotFound, "NOT_FOUND", "payment not found", err)
		case errors.Is(err, repository.ErrCashPaymentOperationDenied):
			fail(c, http.StatusConflict, "CONFLICT", "cash payments cannot be disputed", err)
		case errors.Is(err, repository.ErrConflict):
			fail(c, http.StatusConflict, "CONFLICT", "dispute cannot be recorded", err)
		default:
			fail(c, http.StatusInternalServerError, "INTERNAL", "failed to record dispute", err)
		}
		return
	}
	status := http.StatusOK
	if created {
		status = http.StatusCreated
	}
	auditSuccess(c, h.auditor, "payment.dispute.create", "payment", paymentID, map[string]any{
		"dispute_id":   dispute.ID,
		"kind":         dispute.Kind,
		"amount_cents": dispute.AmountCents,
		"currency":     dispute.Currency,
		"created":      created,
	})
	c.JSON(status, PaymentDisputeResponse{Dispute: *dispute})
}

// AdminResolveDispute godoc
//
//	@Summary		Resolve a dispute or chargeback
//	@Description	Admin-only (payments:write) resolution. A won dispute posts a compensating positive adjustment ledger entry; lost/accepted keep the chargeback history intact. Repeating the same resolution is idempotent.
//	@Tags			admin-payments
//	@Accept			json
//	@Produce		json
//	@Security		BearerAuth
//	@Param			id			path		string							true	"Payment ID (UUID)"
//	@Param			disputeId	path		string							true	"Dispute ID (UUID)"
//	@Param			body		body		ResolvePaymentDisputeRequest	true	"Resolution status"
//	@Success		200			{object}	PaymentDisputeResponse
//	@Failure		400			{object}	ErrorResponse	"Malformed request body"
//	@Failure		401			{object}	ErrorResponse	"Authentication required"
//	@Failure		403			{object}	ErrorResponse	"Admin payment access required"
//	@Failure		404			{object}	ErrorResponse	"Dispute not found"
//	@Failure		409			{object}	ErrorResponse	"Dispute is already resolved"
//	@Failure		422			{object}	ErrorResponse	"Validation error"
//	@Failure		500			{object}	ErrorResponse	"Failed to resolve dispute"
//	@Router			/api/v1/admin/payments/{id}/disputes/{disputeId} [patch]
func (h *PaymentHandler) AdminResolveDispute(c *gin.Context) {
	if !requireAdminPaymentWrite(c) {
		return
	}
	if h.domain == nil {
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to resolve dispute",
			errors.New("payment domain repository is not configured"))
		return
	}
	paymentID := c.Param("id")
	disputeID := c.Param("disputeId")
	if !uuidRE.MatchString(paymentID) || !uuidRE.MatchString(disputeID) {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "invalid payment or dispute id", nil)
		return
	}
	var req ResolvePaymentDisputeRequest
	if !bindStrictJSON(c, &req, maxPaymentMethodBodyBytes, "[payments-dispute-resolve]") {
		return
	}
	if !model.IsValidPaymentDisputeStatus(req.Status) || req.Status == model.PaymentDisputeStatusOpen {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR",
			"status must be won, lost, accepted or closed", nil)
		return
	}
	actor := actorFromContext(c)
	dispute, err := h.domain.ResolveDispute(c.Request.Context(), repository.ResolveDisputeRequest{
		PaymentID: paymentID,
		DisputeID: disputeID,
		Status:    req.Status,
		Actor:     actor.UserID,
		Now:       time.Now().UTC(),
	})
	if err != nil {
		auditFailure(c, h.auditor, "payment.dispute.resolve", "payment", paymentID, err, map[string]any{
			"dispute_id": disputeID,
			"status":     req.Status,
		})
		switch {
		case errors.Is(err, repository.ErrNotFound):
			fail(c, http.StatusNotFound, "NOT_FOUND", "dispute not found", err)
		case errors.Is(err, repository.ErrCashPaymentOperationDenied):
			fail(c, http.StatusConflict, "CONFLICT", "cash payments cannot be disputed", err)
		case errors.Is(err, repository.ErrConflict):
			fail(c, http.StatusConflict, "CONFLICT", "dispute is already resolved", err)
		default:
			fail(c, http.StatusInternalServerError, "INTERNAL", "failed to resolve dispute", err)
		}
		return
	}
	auditSuccess(c, h.auditor, "payment.dispute.resolve", "payment", paymentID, map[string]any{
		"dispute_id": dispute.ID,
		"status":     dispute.Status,
	})
	c.JSON(http.StatusOK, PaymentDisputeResponse{Dispute: *dispute})
}

// AdminReconcile godoc
//
//	@Summary		Reconcile a provider settlement batch
//	@Description	Admin-only (payments:write) settlement report ingestion. Matches each line to a paid attempt/capture by provider charge id; amount/currency mismatches and unknown charges are recorded as actionable mismatched/unmatched outcomes. Duplicate (provider,batch,line) lines are idempotent.
//	@Tags			admin-payments
//	@Accept			json
//	@Produce		json
//	@Security		BearerAuth
//	@Param			body	body		PaymentReconcileRequest	true	"Settlement batch lines"
//	@Success		200		{object}	PaymentReconcileResponse
//	@Failure		400		{object}	ErrorResponse	"Malformed request body"
//	@Failure		401		{object}	ErrorResponse	"Authentication required"
//	@Failure		403		{object}	ErrorResponse	"Admin payment access required"
//	@Failure		422		{object}	ErrorResponse	"Validation error"
//	@Failure		500		{object}	ErrorResponse	"Failed to reconcile batch"
//	@Router			/api/v1/admin/payments/reconciliation [post]
func (h *PaymentHandler) AdminReconcile(c *gin.Context) {
	if !requireAdminPaymentWrite(c) {
		return
	}
	if h.domain == nil {
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to reconcile batch",
			errors.New("payment domain repository is not configured"))
		return
	}
	var req PaymentReconcileRequest
	if !bindStrictJSON(c, &req, maxPaymentWebhookBodyBytes, "[payments-reconcile]") {
		return
	}
	if strings.TrimSpace(req.Provider) == "" || strings.TrimSpace(req.BatchID) == "" {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "provider and batch_id are required", nil)
		return
	}
	if len(req.Lines) == 0 {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "lines must not be empty", nil)
		return
	}
	lines := make([]repository.ReconciliationLine, 0, len(req.Lines))
	for i, line := range req.Lines {
		if strings.TrimSpace(line.LineID) == "" {
			fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR",
				fmt.Sprintf("lines[%d].line_id is required", i), nil)
			return
		}
		if line.AmountCents == 0 {
			fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR",
				fmt.Sprintf("lines[%d].amount_cents must not be zero", i), nil)
			return
		}
		lines = append(lines, repository.ReconciliationLine{
			LineID:           strings.TrimSpace(line.LineID),
			ProviderChargeID: strings.TrimSpace(line.ProviderChargeID),
			AmountCents:      line.AmountCents,
			Currency:         strings.TrimSpace(line.Currency),
		})
	}
	result, err := h.domain.ReconcileBatch(c.Request.Context(), repository.ReconcileBatchRequest{
		Provider: strings.TrimSpace(req.Provider),
		BatchID:  strings.TrimSpace(req.BatchID),
		Lines:    lines,
	})
	if err != nil {
		auditFailure(c, h.auditor, "payment.reconciliation.run", "payment_reconciliation", strings.TrimSpace(req.BatchID), err, map[string]any{
			"provider": strings.TrimSpace(req.Provider),
			"lines":    len(lines),
		})
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to reconcile batch", err)
		return
	}
	if result.Unmatched > 0 || result.Mismatched > 0 {
		h.observe(c.Request.Context(), service.PaymentMetricEvent{
			Kind: "settlement_reconciliation", Provider: result.Provider,
			Outcome: "unmatched_or_mismatched",
			Count:   int64(result.Unmatched + result.Mismatched),
		})
	}
	auditSuccess(c, h.auditor, "payment.reconciliation.run", "payment_reconciliation", result.BatchID, map[string]any{
		"provider":   result.Provider,
		"matched":    result.Matched,
		"mismatched": result.Mismatched,
		"unmatched":  result.Unmatched,
	})
	c.JSON(http.StatusOK, PaymentReconcileResponse{
		Provider:   result.Provider,
		BatchID:    result.BatchID,
		Matched:    result.Matched,
		Mismatched: result.Mismatched,
		Unmatched:  result.Unmatched,
		Records:    result.Records,
	})
}

// AdminPaymentOpsReport godoc
//
//	@Summary		Payment operational metrics/alerts report
//	@Description	Admin/support read (payments:read or payments:write) report of failed/received webhooks, unmatched/mismatched settlements, unresolved processing attempts, failed/pending payments and open disputes.
//	@Tags			admin-payments
//	@Produce		json
//	@Security		BearerAuth
//	@Success		200	{object}	PaymentOpsReportResponse
//	@Failure		401	{object}	ErrorResponse	"Authentication required"
//	@Failure		403	{object}	ErrorResponse	"Admin payment access required"
//	@Failure		500	{object}	ErrorResponse	"Failed to load payment ops report"
//	@Router			/api/v1/admin/payments/ops-report [get]
func (h *PaymentHandler) AdminPaymentOpsReport(c *gin.Context) {
	if !requireAdminPaymentRead(c) {
		return
	}
	if h.domain == nil {
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to load payment ops report",
			errors.New("payment domain repository is not configured"))
		return
	}
	report, err := h.domain.PaymentOpsReport(c.Request.Context(), repository.PaymentOpsReportRequest{
		ProcessingStaleBefore: time.Now().UTC().Add(-30 * time.Second),
	})
	if err != nil {
		auditFailure(c, h.auditor, "payment.ops_report.read", "payment_ops_report", "summary", err, nil)
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to load payment ops report", err)
		return
	}
	if report.FailedWebhooks > 0 || report.UnmatchedSettlements > 0 ||
		report.MismatchedSettlements > 0 || report.UnresolvedProcessingAttempts > 0 {
		h.observe(c.Request.Context(), service.PaymentMetricEvent{
			Kind: "ops_report_alert", Outcome: "actionable",
			Count: report.FailedWebhooks + report.UnmatchedSettlements +
				report.MismatchedSettlements + report.UnresolvedProcessingAttempts,
		})
	}
	auditSuccess(c, h.auditor, "payment.ops_report.read", "payment_ops_report", "summary", map[string]any{
		"failed_webhooks":                report.FailedWebhooks,
		"unmatched_settlements":          report.UnmatchedSettlements,
		"mismatched_settlements":         report.MismatchedSettlements,
		"unresolved_processing_attempts": report.UnresolvedProcessingAttempts,
	})
	c.JSON(http.StatusOK, PaymentOpsReportResponse{Report: *report})
}

// loadRideReceiptPayment builds the additive ledger-derived payment totals for
// GET /rides/:id/receipt. Returns (nil, nil) when no payment obligation exists.
func loadRideReceiptPayment(ctx context.Context, repo repository.PaymentDomainRepository, rideID string) (*RideReceiptPayment, error) {
	if repo == nil {
		return nil, nil
	}
	payment, err := repo.FindPaymentByRide(ctx, rideID, model.PaymentKindRideFare)
	if errors.Is(err, repository.ErrNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	totals, err := repo.GetPaymentTotals(ctx, payment.ID)
	if err != nil {
		return nil, err
	}
	return &RideReceiptPayment{
		PaymentID:         payment.ID,
		Status:            payment.Status,
		PaymentMethodType: payment.MethodType,
		AmountCents:       totals.AmountCents,
		CapturedCents:     totals.CapturedCents,
		RefundedCents:     totals.RefundedCents,
		ChargebackCents:   totals.ChargebackCents,
		AdjustmentCents:   totals.AdjustmentCents,
		NetCents:          totals.NetCents,
		Currency:          totals.Currency,
	}, nil
}
