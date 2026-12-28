package handler

import (
	"errors"
	"fmt"
	"math"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
)

type tipRequest struct {
	Amount          *float64 `json:"amount"`
	PaymentMethodID *string  `json:"payment_method_id"`
}

// TipDriver serves POST /api/v1/rides/:id/tip. It records an accounting-only,
// idempotent tip on the caller's completed ride; no external provider is
// called.
func (h *RideHandler) TipDriver(c *gin.Context) {
	if h.tipRepo == nil {
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to record tip",
			errors.New("tip repository is not configured"))
		return
	}
	if role, ok := c.Get("role"); ok && role != "rider" {
		fail(c, http.StatusForbidden, "FORBIDDEN", "rider access required", nil)
		return
	}

	rideID := c.Param("id")
	if !uuidRE.MatchString(rideID) {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "invalid ride id",
			fmt.Errorf("[tips] invalid ride_id value=%q", rideID))
		return
	}

	var req tipRequest
	if !bindStrictJSON(c, &req, maxTipBodyBytes, "[tips]") {
		return
	}
	if req.Amount == nil || math.IsNaN(*req.Amount) || math.IsInf(*req.Amount, 0) || *req.Amount <= 0 {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Invalid amount",
			fmt.Errorf("[tips] amount must be a positive finite number"))
		return
	}
	if *req.Amount > maxTipAmount {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR",
			fmt.Sprintf("Amount must not exceed %.0f", maxTipAmount),
			fmt.Errorf("[tips] amount %.2f exceeds maximum %.2f", *req.Amount, maxTipAmount))
		return
	}

	var paymentMethodID *string
	if req.PaymentMethodID != nil {
		id := strings.TrimSpace(*req.PaymentMethodID)
		if id != "" {
			if !uuidRE.MatchString(id) {
				fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Invalid payment_method_id",
					fmt.Errorf("[tips] invalid payment_method_id value=%q", id))
				return
			}
			paymentMethodID = &id
		}
	}

	userID, _ := c.Get("user_id")
	tip := &model.RideTip{
		RideID:          rideID,
		RiderID:         userID.(string),
		PaymentMethodID: paymentMethodID,
		Amount:          *req.Amount,
	}
	created, err := h.tipRepo.CreateTip(tip)
	if err != nil {
		if errors.Is(err, repository.ErrPaymentMethodNotFound) {
			fail(c, http.StatusNotFound, "NOT_FOUND", "payment method not found", err)
			return
		}
		respondRepo(c, err, "ride not found", "ride is not completed", "failed to record tip")
		return
	}
	c.JSON(http.StatusOK, gin.H{"tip": created})
}
