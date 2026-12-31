package handler

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"ride-hailing-api/internal/authz"
	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/observability"
	"ride-hailing-api/internal/repository"
	"ride-hailing-api/internal/service"
)

// cancelRideRequest is the body of POST /rides/:id/cancel and the driver cancel
// route. reason_code is required and validated against the persisted catalog;
// only {reason_code, note} are accepted (unknown fields such as the removed
// detail alias are rejected by strict decoding).
type cancelRideRequest struct {
	ReasonCode string `json:"reason_code" binding:"required"`
	Note       string `json:"note"`
}

const maxCancelRequestBytes = 64 * 1024

func requestContextOrBackground(c *gin.Context) context.Context {
	if c != nil && c.Request != nil {
		return c.Request.Context()
	}
	return context.Background()
}

// bindCancelRequest strictly decodes a supplied JSON cancellation body. An
// absent or empty body binds to the zero value so the service rejects the
// missing reason_code with the standard 422 validation envelope before any
// write; malformed JSON/unknown fields follow the standard 400/422 envelope.
func bindCancelRequest(c *gin.Context) (cancelRideRequest, bool) {
	var req cancelRideRequest
	if c.Request == nil || c.Request.Body == nil {
		return req, true
	}
	body, err := io.ReadAll(io.LimitReader(c.Request.Body, maxCancelRequestBytes+1))
	if err != nil {
		fail(c, http.StatusBadRequest, "BAD_REQUEST", "Malformed request body", err)
		return req, false
	}
	if len(bytes.TrimSpace(body)) == 0 {
		return req, true
	}
	if len(body) > maxCancelRequestBytes {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Request body too large",
			errors.New("[rides] cancel: request body exceeds limit"))
		return req, false
	}
	c.Request.Body = io.NopCloser(bytes.NewReader(body))
	if !bindStrictJSON(c, &req, maxCancelRequestBytes, "[rides] cancel") {
		return req, false
	}
	return req, true
}

// CancellationOptionView is one server-evaluated reason/fee preview option.
// Money is integer minor units in Currency; deadlines are server-clock
// informational boundaries, never client-computed fees.
type CancellationOptionView struct {
	ReasonCode         string     `json:"reason_code"`
	Label              string     `json:"label"`
	FaultParty         string     `json:"fault_party"`
	Chargeable         bool       `json:"chargeable"`
	FeeCents           int64      `json:"fee_cents"`
	Currency           string     `json:"currency"`
	WaiverReason       string     `json:"waiver_reason"`
	FreeCancelUntil    *time.Time `json:"free_cancel_until,omitempty"`
	WaitThresholdUntil *time.Time `json:"wait_threshold_until,omitempty"`
	PolicyCode         string     `json:"policy_code"`
}

// CancellationOptionsResponse is returned by the read-only rider/driver
// cancellation-options preview endpoints. Non-cancellable states return
// cancellable=false with an empty options array.
type CancellationOptionsResponse struct {
	RideID      string                   `json:"ride_id"`
	Status      string                   `json:"status"`
	Actor       string                   `json:"actor"`
	AsOf        time.Time                `json:"as_of"`
	Currency    string                   `json:"currency"`
	Cancellable bool                     `json:"cancellable"`
	Options     []CancellationOptionView `json:"options"`
}

// CancellationFeeReceipt wraps the updated owner-rider cancellation summary
// after an explicit cancellation-fee attempt.
type CancellationFeeReceipt struct {
	Cancellation *RideReceiptCancellation `json:"cancellation"`
}

// CancellationFeeAttemptResponse is returned by POST
// /api/v1/rides/:id/cancellation-fee/attempts; it carries the same
// receipt.cancellation projection as GET /rides/:id/receipt.
type CancellationFeeAttemptResponse struct {
	Receipt CancellationFeeReceipt `json:"receipt"`
}

// GetCancellationOptions godoc
//
//	@Summary		Preview cancellation reasons and fees
//	@Description	Read-only, role-aware cancellation preview. Returns only active/effective reasons applicable to the caller actor and ride status, each evaluated against the effective region fee policy with server-authoritative integer minor-unit fee/free/waiver data and server-clock deadline hints. Non-cancellable states return 200 with cancellable=false and an empty options array. Cache-Control: no-store; foreign/unknown/role-mismatched rides are hidden as 404.
//	@Tags			rides
//	@Produce		json
//	@Security		BearerAuth
//	@Param			id	path		string	true	"Ride ID (UUID)"
//	@Success		200	{object}	CancellationOptionsResponse
//	@Failure		401	{object}	ErrorResponse	"Authentication required"
//	@Failure		404	{object}	ErrorResponse	"Ride not found"
//	@Failure		422	{object}	ErrorResponse	"Invalid ride id"
//	@Failure		500	{object}	ErrorResponse	"Failed to load cancellation options"
//	@Router			/api/v1/rides/{id}/cancellation-options [get]
//	@Router			/api/v1/driver/rides/{id}/cancellation-options [get]
func (h *RideHandler) GetCancellationOptions(c *gin.Context) {
	rideID := c.Param("id")
	if !uuidRE.MatchString(rideID) {
		observability.Counter(c.Request.Context(), "cancellation_options_requests_total",
			"Cancellation options preview outcomes", "actor", "unknown", "outcome").Inc(map[string]string{
			"actor": "unknown", "outcome": "invalid",
		})
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "invalid ride id",
			fmt.Errorf("[rides] cancellation options: invalid ride_id value=%q", rideID))
		return
	}
	c.Header("Cache-Control", "no-store")
	roleValue, _ := c.Get("role")
	role, _ := roleValue.(string)
	actor := actorFromContext(c)
	ride, err := h.rideRepo.FindByID(rideID)
	if err != nil {
		observability.Counter(c.Request.Context(), "cancellation_options_requests_total",
			"Cancellation options preview outcomes", "actor", role, "outcome").Inc(map[string]string{
			"actor": role, "outcome": "error",
		})
		respondRepo(c, err, "ride not found", "", "failed to load cancellation options")
		return
	}
	if failAuthz(c, authz.CanPreviewCancellation(actor, *ride, role), authzErrorMessages{
		hidden:          "ride not found",
		forbidden:       "ride not found",
		unauthenticated: "authentication required",
	}, nil) {
		observability.Counter(c.Request.Context(), "cancellation_options_requests_total",
			"Cancellation options preview outcomes", "actor", role, "outcome").Inc(map[string]string{
			"actor": role, "outcome": "hidden",
		})
		return
	}
	result, err := h.rideService.GetCancellationOptions(c.Request.Context(), rideID, role, actor.UserID)
	if err != nil {
		outcome := "error"
		switch {
		case errors.Is(err, service.ErrNotRideRider), errors.Is(err, service.ErrNotRideDriver),
			errors.Is(err, repository.ErrNotFound):
			outcome = "not_found"
			fail(c, http.StatusNotFound, "NOT_FOUND", "ride not found", err)
		default:
			fail(c, http.StatusInternalServerError, "INTERNAL", "failed to load cancellation options", err)
		}
		observability.Counter(c.Request.Context(), "cancellation_options_requests_total",
			"Cancellation options preview outcomes", "actor", role, "outcome").Inc(map[string]string{
			"actor": role, "outcome": outcome,
		})
		return
	}
	observability.Counter(c.Request.Context(), "cancellation_options_requests_total",
		"Cancellation options preview outcomes", "actor", role, "outcome").Inc(map[string]string{
		"actor": role, "outcome": "success",
	})
	options := make([]CancellationOptionView, 0, len(result.Options))
	for _, option := range result.Options {
		options = append(options, CancellationOptionView{
			ReasonCode:         option.ReasonCode,
			Label:              option.Label,
			FaultParty:         option.FaultParty,
			Chargeable:         option.Chargeable,
			FeeCents:           option.FeeCents,
			Currency:           option.Currency,
			WaiverReason:       option.WaiverReason,
			FreeCancelUntil:    option.FreeCancelUntil,
			WaitThresholdUntil: option.WaitThresholdUntil,
			PolicyCode:         option.PolicyCode,
		})
	}
	c.JSON(http.StatusOK, CancellationOptionsResponse{
		RideID:      result.RideID,
		Status:      result.Status,
		Actor:       result.Actor,
		AsOf:        result.AsOf,
		Currency:    result.Currency,
		Cancellable: result.Cancellable,
		Options:     options,
	})
}

// CreateCancellationFeeAttempt godoc
//
//	@Summary		Retry a cancellation fee charge
//	@Description	Explicit owner-rider retry for a pending/failed cancellation_fee obligation. Requires Idempotency-Key and a retryable nonzero fee obligation with a payment method. Uses the same durable attempt/CAS/provider-idempotency machinery as ride-fare attempts, returns the updated receipt.cancellation summary, and answers 503 PAYMENT_UNAVAILABLE (non-retryable) when no processor is configured.
//	@Tags			rides
//	@Produce		json
//	@Security		BearerAuth
//	@Param			Idempotency-Key	header		string	true	"Idempotency key"
//	@Param			id				path		string	true	"Ride ID (UUID)"
//	@Success		200				{object}	CancellationFeeAttemptResponse
//	@Failure		400				{object}	ErrorResponse	"Malformed request body"
//	@Failure		401				{object}	ErrorResponse	"Authentication required"
//	@Failure		403				{object}	ErrorResponse	"Rider access required"
//	@Failure		404				{object}	ErrorResponse	"Ride not found"
//	@Failure		409				{object}	ErrorResponse	"Cancellation fee cannot be retried"
//	@Failure		422				{object}	ErrorResponse	"Invalid ride id"
//	@Failure		500				{object}	ErrorResponse	"Failed to retry cancellation fee"
//	@Failure		503				{object}	ErrorResponse	"Payment processing is unavailable"
//	@Router			/api/v1/rides/{id}/cancellation-fee/attempts [post]
func (h *RideHandler) CreateCancellationFeeAttempt(c *gin.Context) {
	rideID := c.Param("id")
	if !uuidRE.MatchString(rideID) {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "invalid ride id",
			fmt.Errorf("[rides] retry cancellation fee: invalid ride_id value=%q", rideID))
		return
	}
	current, err := h.rideRepo.FindByID(rideID)
	if err != nil {
		respondRepo(c, err, "ride not found", "", "failed to retry cancellation fee")
		return
	}
	actor := actorFromContext(c)
	if failAuthz(c, authz.CanModifyRide(actor, *current, authz.RideActionRetryCancellationFee), authzErrorMessages{
		hidden:          "ride not found",
		forbidden:       "forbidden",
		invalidState:    "cancellation fee cannot be retried",
		unauthenticated: "authentication required",
	}, nil) {
		return
	}
	ride, err := h.rideService.RetryCancellationFee(rideID, actor.UserID)
	if err != nil {
		auditFailure(c, h.auditor, "cancellation_fee_attempt.create", "ride", rideID, err, nil)
		outcome := "error"
		switch {
		case errors.Is(err, service.ErrNotRideRider), errors.Is(err, service.ErrNotRideDriver),
			errors.Is(err, repository.ErrNotFound):
			outcome = "not_found"
			fail(c, http.StatusNotFound, "NOT_FOUND", "ride not found", err)
		case errors.Is(err, service.ErrCancellationFeeRetryNotAllowed),
			errors.Is(err, repository.ErrPaymentAttemptInProgress),
			errors.Is(err, repository.ErrPaymentAttemptConflict),
			errors.Is(err, repository.ErrConflict):
			outcome = "conflict"
			fail(c, http.StatusConflict, "CONFLICT", "cancellation fee cannot be retried", err)
		case errors.Is(err, service.ErrPaymentProviderUnavailable):
			outcome = "unavailable"
			fail(c, http.StatusServiceUnavailable, "PAYMENT_UNAVAILABLE", "payment processing is unavailable", err)
		default:
			fail(c, http.StatusInternalServerError, "INTERNAL", "failed to retry cancellation fee", err)
		}
		observability.Counter(c.Request.Context(), "cancellation_fee_attempts_total",
			"Cancellation fee retry/attempt outcomes", "outcome", "error").Inc(map[string]string{"outcome": outcome})
		return
	}
	summary, err := h.buildRideReceiptCancellation(requestContextOrBackground(c), ride, actor, "")
	if err != nil {
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to load cancellation fee summary", err)
		return
	}
	auditSuccess(c, h.auditor, "cancellation_fee_attempt.create", "ride", rideID, map[string]any{
		"fee_cents": ride.CancellationFeeCents,
		"currency":  ride.CancellationCurrency,
	})
	attemptOutcome := "pending"
	if summary != nil && summary.Payment != nil && summary.Payment.Status != "" {
		attemptOutcome = summary.Payment.Status
	}
	observability.Counter(c.Request.Context(), "cancellation_fee_attempts_total",
		"Cancellation fee retry/attempt outcomes", "outcome", "pending").Inc(map[string]string{"outcome": attemptOutcome})
	c.JSON(http.StatusOK, CancellationFeeAttemptResponse{
		Receipt: CancellationFeeReceipt{Cancellation: summary},
	})
}

// RideReceiptCancellation is the additive cancellation section of the ride
// receipt. FeeCents/Currency come from the booked snapshot; Payment is the
// ledger-derived cancellation_fee obligation summary and is owner-rider only.
type RideReceiptCancellation struct {
	CancelledBy  string              `json:"cancelled_by,omitempty"`
	ReasonCode   string              `json:"reason_code,omitempty"`
	ReasonLabel  string              `json:"reason_label,omitempty"`
	Note         string              `json:"note,omitempty"`
	FeeCents     int64               `json:"fee_cents"`
	Currency     string              `json:"currency"`
	WaiverReason string              `json:"waiver_reason,omitempty"`
	Payment      *RideReceiptPayment `json:"payment,omitempty"`
}

func (h *RideHandler) buildRideReceiptCancellation(ctx context.Context, ride *model.Ride, actor authz.Actor, receiptCurrency string) (*RideReceiptCancellation, error) {
	if ride == nil {
		return nil, nil
	}
	if ride.Status != "cancelled" && ride.CancellationReasonCode == "" &&
		ride.CancellationFeeCents == 0 {
		return nil, nil
	}
	currency := strings.TrimSpace(ride.CancellationCurrency)
	if currency == "" && ride.FareCurrency != nil {
		currency = strings.TrimSpace(*ride.FareCurrency)
	}
	if currency == "" {
		currency = receiptCurrency
	}
	feeCents := ride.CancellationFeeCents
	out := &RideReceiptCancellation{
		CancelledBy:  ride.CancelledBy,
		ReasonCode:   ride.CancellationReasonCode,
		ReasonLabel:  ride.CancellationReasonLabel,
		Note:         ride.CancellationNote,
		FeeCents:     feeCents,
		Currency:     currency,
		WaiverReason: ride.CancellationFeeWaiverReason,
	}
	riderVisible := !actor.HasRole(authz.RoleDriver) || actor.HasRole(authz.RoleRider)
	if feeCents > 0 && riderVisible && h.paymentRepo != nil {
		payment, err := h.paymentRepo.FindPaymentByRide(ctx, ride.ID, model.PaymentKindCancellationFee)
		if err != nil && !errors.Is(err, repository.ErrNotFound) {
			return nil, err
		}
		if err == nil && payment != nil {
			totals, terr := h.paymentRepo.GetPaymentTotals(ctx, payment.ID)
			if terr != nil {
				return nil, terr
			}
			out.Payment = &RideReceiptPayment{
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
			}
		}
	}
	return out, nil
}
