package handler

import (
	"errors"
	"fmt"
	"math"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"

	"ride-hailing-api/internal/authz"
	"ride-hailing-api/internal/features"
	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
)

type tipRequest struct {
	Amount          *float64 `json:"amount"`
	PaymentMethodID *string  `json:"payment_method_id"`
}

// TipDriver godoc
//
//	@Summary		Record a tip for a completed ride
//	@Description	Records an accounting-only, idempotent tip on the caller's completed ride. Returns 201 on first creation and 200 on an idempotent replay. Tips are gated by the opt-in feature flag and return 404 when disabled.
//	@Tags			rides
//	@Accept			json
//	@Produce		json
//	@Security		BearerAuth
//	@Param			id		path		string		true	"Ride ID"
//	@Param			body	body		tipRequest	true	"Tip amount and optional payment method"
//	@Success		201		{object}	TipResponse		"Tip created"
//	@Success		200		{object}	TipResponse		"Stored tip replayed"
//	@Failure		400		{object}	ErrorResponse	"Malformed request body"
//	@Failure		401		{object}	ErrorResponse	"Authentication required"
//	@Failure		403		{object}	ErrorResponse	"Rider access required"
//	@Failure		404		{object}	ErrorResponse	"Ride or payment method not found, or tips are disabled"
//	@Failure		409		{object}	ErrorResponse	"Ride is not completed"
//	@Failure		422		{object}	ErrorResponse	"Validation error"
//	@Failure		500		{object}	ErrorResponse	"Failed to record tip"
//	@Router			/api/v1/rides/{id}/tip [post]
//
// It records an accounting-only tip on the caller's completed ride; no external
// provider is called.
func (h *RideHandler) TipDriver(c *gin.Context) {
	if h.tipRepo == nil {
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to record tip",
			errors.New("tip repository is not configured"))
		return
	}
	actor := actorFromContext(c)
	if !actor.HasRole(authz.RoleRider) {
		fail(c, http.StatusForbidden, "FORBIDDEN", "rider access required", nil)
		return
	}
	if actor.UserID == "" {
		failAuthz(c, authz.Deny(authz.ReasonUnauthenticated), authzErrorMessages{
			unauthenticated: "authentication required",
		}, nil)
		return
	}

	rideID := c.Param("id")
	if !uuidRE.MatchString(rideID) {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "invalid ride id",
			fmt.Errorf("[tips] invalid ride_id value=%q", rideID))
		return
	}

	if h.rideRepo == nil {
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to record tip",
			errors.New("ride repository is not configured"))
		return
	}
	ride, err := h.rideRepo.FindByID(rideID)
	if err != nil {
		respondRepo(c, err, "ride not found", "ride is not completed", "failed to record tip")
		return
	}
	// Shared opt-in gate (api_plans/STATUS.md [features]): when
	// tips are disabled for the ride's fare region (or globally), the endpoint
	// behaves as unavailable before any validation/write path runs.
	regionID := ""
	if ride.FareRegionID != nil {
		regionID = *ride.FareRegionID
	}
	if h.featureFlags == nil || !h.featureFlags.IsEnabled(features.FeatureTips, regionID) {
		fail(c, http.StatusNotFound, "NOT_FOUND", "tips are not available", nil)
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

	if failAuthz(c, authz.CanModifyRide(actor, *ride, authz.RideActionTip), authzErrorMessages{
		hidden:          "ride not found",
		forbidden:       "forbidden",
		invalidState:    "ride is not completed",
		unauthenticated: "authentication required",
	}, nil) {
		return
	}

	tip := &model.RideTip{
		RideID:          rideID,
		RiderID:         actor.UserID,
		PaymentMethodID: paymentMethodID,
		Amount:          *req.Amount,
	}
	storedTip, created, err := h.tipRepo.CreateTip(tip)
	if err != nil {
		if errors.Is(err, repository.ErrPaymentMethodNotFound) {
			fail(c, http.StatusNotFound, "NOT_FOUND", "payment method not found", err)
			return
		}
		respondRepo(c, err, "ride not found", "ride is not completed", "failed to record tip")
		return
	}
	status := http.StatusOK
	if created {
		status = http.StatusCreated
	}
	c.JSON(status, TipResponse{Tip: *storedTip})
}
