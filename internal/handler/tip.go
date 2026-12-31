package handler

import (
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"

	"ride-hailing-api/internal/authz"
	"ride-hailing-api/internal/features"
	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
)

type tipRequest struct {
	AmountCents     *int64  `json:"amount_cents"`
	PaymentMethodID *string `json:"payment_method_id"`
}

// msgCashTipNotAllowed is the fixed public 409 reason for tip attempts on Cash
// rides (tips are card/platform-only; no Cash tip obligation is created).
const msgCashTipNotAllowed = "Cash rides are paid directly to the driver; tips are only available for card or wallet rides."

// TipDriver godoc
//
//	@Summary		Record a tip for a completed ride
//	@Description	Records an accounting-only, idempotent tip on the caller's completed ride. amount_cents is a positive integer in the ride fare currency's minor units (no float amount field). Returns 201 on first creation and 200 on an idempotent replay. Tips are gated by the opt-in feature flag and return 404 when disabled. A completed Cash ride cannot accept a tip: the request answers 409 CONFLICT with the fixed message "Cash rides are paid directly to the driver; tips are only available for card or wallet rides." and creates no tip obligation or ledger row.
//	@Tags			rides
//	@Accept			json
//	@Produce		json
//	@Security		BearerAuth
//	@Param			id		path		string			true	"Ride ID"
//	@Param			body	body		tipRequest		true	"Tip amount_cents (integer minor units) and optional payment method"
//	@Success		201		{object}	TipResponse		"Tip created"
//	@Success		200		{object}	TipResponse		"Stored tip replayed"
//	@Failure		400		{object}	ErrorResponse	"Malformed request body"
//	@Failure		401		{object}	ErrorResponse	"Authentication required"
//	@Failure		403		{object}	ErrorResponse	"Rider access required"
//	@Failure		404		{object}	ErrorResponse	"Ride or payment method not found, or tips are disabled"
//	@Failure		409		{object}	ErrorResponse	"CONFLICT: ride is not completed, or the ride is Cash (tips are card/wallet-only; message: \"Cash rides are paid directly to the driver; tips are only available for card or wallet rides.\")"
//	@Failure		422		{object}	ErrorResponse	"Validation error"
//	@Failure		500		{object}	ErrorResponse	"Failed to record tip"
//	@Router			/api/v1/rides/{id}/tip [post]
func (h *RideHandler) TipDriver(c *gin.Context) {
	if h.tipRepo == nil {
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to record tip",
			errors.New("tip repository is not configured"))
		return
	}
	actor := actorFromContext(c)
	if failAuthz(c, authz.CanAccessRiderSelf(actor), authzErrorMessages{
		forbidden:       "rider access required",
		unauthenticated: "authentication required",
	}, nil) {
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
	// Shared global opt-in gate (api_plans/STATUS.md [features]): when tips are
	// disabled, the endpoint behaves as unavailable before any validation/write.
	if h.featureFlags == nil || !h.featureFlags.IsEnabled(features.FeatureTips) {
		fail(c, http.StatusNotFound, "NOT_FOUND", "tips are not available", nil)
		return
	}

	var req tipRequest
	if !bindStrictJSON(c, &req, maxTipBodyBytes, "[tips]") {
		return
	}
	if req.AmountCents == nil || *req.AmountCents <= 0 {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Invalid amount_cents",
			fmt.Errorf("[tips] amount_cents must be a positive integer"))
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

	// Tips are card/platform-only: a Cash ride never creates a tip obligation
	// (or any Cash retry path), even if a saved method id is supplied.
	if ride.PaymentMethodType == model.PaymentMethodTypeCash {
		fail(c, http.StatusConflict, "CONFLICT", msgCashTipNotAllowed,
			fmt.Errorf("[tips] cash ride %s cannot accept tips", rideID))
		return
	}

	// The tip is accounted in the ride's fare currency; a ride without a
	// declared supported currency fails closed rather than defaulting to USD.
	currency := ""
	if ride.FareCurrency != nil {
		currency = strings.TrimSpace(*ride.FareCurrency)
	}
	canonicalCurrency, cerr := model.CanonicalCurrency(currency)
	if cerr != nil {
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to record tip", cerr)
		return
	}
	scale, serr := model.CurrencyMinorUnitScale(canonicalCurrency)
	if serr != nil {
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to record tip", serr)
		return
	}
	maxTipMinor := maxTipAmountMajor * scale
	if *req.AmountCents > maxTipMinor {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR",
			fmt.Sprintf("Amount must not exceed %d", maxTipMinor),
			fmt.Errorf("[tips] amount_cents %d exceeds maximum %d (%s minor units)",
				*req.AmountCents, maxTipMinor, canonicalCurrency))
		return
	}

	tip := &model.RideTip{
		RideID:          rideID,
		RiderID:         actor.UserID,
		PaymentMethodID: paymentMethodID,
		AmountCents:     *req.AmountCents,
		Currency:        canonicalCurrency,
	}
	storedTip, created, err := h.tipRepo.CreateTip(tip)
	if err != nil {
		if errors.Is(err, repository.ErrPaymentMethodNotFound) {
			fail(c, http.StatusNotFound, "NOT_FOUND", "payment method not found", err)
			return
		}
		if errors.Is(err, repository.ErrCashPaymentOperationDenied) {
			fail(c, http.StatusConflict, "CONFLICT", msgCashTipNotAllowed, err)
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
