package handler

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"

	"ride-hailing-api/internal/authz"
	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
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
				PaymentID:       payment.ID,
				Status:          payment.Status,
				AmountCents:     totals.AmountCents,
				CapturedCents:   totals.CapturedCents,
				RefundedCents:   totals.RefundedCents,
				ChargebackCents: totals.ChargebackCents,
				AdjustmentCents: totals.AdjustmentCents,
				NetCents:        totals.NetCents,
				Currency:        totals.Currency,
			}
		}
	}
	return out, nil
}
