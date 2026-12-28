package handler

import (
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"ride-hailing-api/internal/authz"
	"ride-hailing-api/internal/cursor"
	"ride-hailing-api/internal/features"
	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
	"ride-hailing-api/internal/service"
)

// PromotionView is the public projection of one region-aware promotion.
// Money is integer minor units (cents) and percentage discounts are basis
// points (10000 = 100%). Internal counters/idempotency fields are omitted.
type PromotionView struct {
	ID                   string     `json:"id"`
	Code                 string     `json:"code"`
	Slug                 string     `json:"slug"`
	Name                 string     `json:"name"`
	Description          string     `json:"description"`
	RegionID             string     `json:"region_id"`
	Currency             string     `json:"currency"`
	DiscountType         string     `json:"discount_type" enums:"fixed_cents,percentage_bps"`
	DiscountCents        int64      `json:"discount_cents"`
	DiscountBps          int        `json:"discount_bps"`
	MaxDiscountCents     int64      `json:"max_discount_cents"`
	MinFareCents         int64      `json:"min_fare_cents"`
	EligibleVehicleTypes []string   `json:"eligible_vehicle_types"`
	NewRidersOnly        bool       `json:"new_riders_only"`
	EffectiveFrom        time.Time  `json:"effective_from"`
	EffectiveTo          *time.Time `json:"effective_to"`
	Active               bool       `json:"active"`
	MaxRedemptions       int        `json:"max_redemptions"`
	PerRiderLimit        int        `json:"per_rider_limit"`
}

// PromotionRedemptionView is the public redemption record linked to a ride.
// Idempotency keys and rider identity stay server-side.
type PromotionRedemptionView struct {
	ID            string    `json:"id"`
	PromotionID   string    `json:"promotion_id"`
	RideID        *string   `json:"ride_id"`
	DiscountCents int64     `json:"discount_cents"`
	Currency      string    `json:"currency"`
	Status        string    `json:"status"`
	CreatedAt     time.Time `json:"created_at"`
}

// ApplyPromotionResponse is returned by POST /api/v1/promotions/apply. It is
// an explicit discount breakdown separate from the final-charge-only ride fare
// wire contract: total == base_fare_cents - discount_cents.
type ApplyPromotionResponse struct {
	Message        string                   `json:"message"`
	Redeemed       bool                     `json:"redeemed"`
	Promotion      PromotionView            `json:"promotion"`
	BaseFareCents  int64                    `json:"base_fare_cents"`
	DiscountCents  int64                    `json:"discount_cents"`
	FinalFareCents int64                    `json:"final_fare_cents"`
	Currency       string                   `json:"currency"`
	Redemption     *PromotionRedemptionView `json:"redemption,omitempty"`
}

type applyPromotionRequest struct {
	Code        string  `json:"code" binding:"required"`
	RegionID    string  `json:"region_id"`
	Currency    string  `json:"currency"`
	VehicleType string  `json:"vehicle_type"`
	FareCents   *int64  `json:"fare_cents"`
	RideID      *string `json:"ride_id"`
}

// SetPromotionService wires the promotions domain service.
func (h *PlatformHandler) SetPromotionService(svc *service.PromotionService) {
	h.promotions = svc
}

func promotionView(p *model.Promotion) PromotionView {
	vehicles := []string(p.EligibleVehicleTypes)
	if vehicles == nil {
		vehicles = []string{}
	}
	return PromotionView{
		ID:                   p.ID,
		Code:                 p.Code,
		Slug:                 p.Slug,
		Name:                 p.Name,
		Description:          p.Description,
		RegionID:             p.RegionID,
		Currency:             p.Currency,
		DiscountType:         p.DiscountType,
		DiscountCents:        p.DiscountCents,
		DiscountBps:          p.DiscountBps,
		MaxDiscountCents:     p.MaxDiscountCents,
		MinFareCents:         p.MinFareCents,
		EligibleVehicleTypes: vehicles,
		NewRidersOnly:        p.NewRidersOnly,
		EffectiveFrom:        p.EffectiveFrom,
		EffectiveTo:          p.EffectiveTo,
		Active:               p.Active,
		MaxRedemptions:       p.MaxRedemptions,
		PerRiderLimit:        p.PerRiderLimit,
	}
}

func promotionRedemptionView(r *model.PromotionRedemption) *PromotionRedemptionView {
	if r == nil {
		return nil
	}
	return &PromotionRedemptionView{
		ID:            r.ID,
		PromotionID:   r.PromotionID,
		RideID:        r.RideID,
		DiscountCents: r.DiscountCents,
		Currency:      r.Currency,
		Status:        r.Status,
		CreatedAt:     r.CreatedAt,
	}
}

// writePromotionError maps promotion-domain errors to the standard error
// envelope with stable public messages and the real cause attached to logs.
func writePromotionError(c *gin.Context, err error, internalMsg string) {
	var verr *service.ValidationError
	if errors.As(err, &verr) {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", verr.Message, err)
		return
	}
	switch {
	case errors.Is(err, model.ErrPromotionNotFound), errors.Is(err, repository.ErrNotFound):
		fail(c, http.StatusNotFound, "NOT_FOUND", "promotion not found", err)
	case errors.Is(err, model.ErrPromotionRideNotFound):
		fail(c, http.StatusNotFound, "NOT_FOUND", "ride not found", err)
	case errors.Is(err, model.ErrPromotionInactive):
		fail(c, http.StatusConflict, "CONFLICT", "promotion is not active", err)
	case errors.Is(err, model.ErrPromotionExpired):
		fail(c, http.StatusConflict, "CONFLICT", "promotion has expired", err)
	case errors.Is(err, model.ErrPromotionNotStarted):
		fail(c, http.StatusConflict, "CONFLICT", "promotion is not yet active", err)
	case errors.Is(err, model.ErrPromotionRegionMismatch):
		fail(c, http.StatusConflict, "CONFLICT", "promotion is not available in this region", err)
	case errors.Is(err, model.ErrPromotionCurrencyMismatch):
		fail(c, http.StatusConflict, "CONFLICT", "promotion currency does not match fare currency", err)
	case errors.Is(err, model.ErrPromotionVehicleIneligible):
		fail(c, http.StatusConflict, "CONFLICT", "promotion is not available for this vehicle type", err)
	case errors.Is(err, model.ErrPromotionMinFare):
		fail(c, http.StatusConflict, "CONFLICT", "fare is below the promotion minimum", err)
	case errors.Is(err, model.ErrPromotionNewRidersOnly):
		fail(c, http.StatusConflict, "CONFLICT", "promotion is only available to new riders", err)
	case errors.Is(err, model.ErrPromotionExhausted):
		fail(c, http.StatusConflict, "CONFLICT", "promotion has reached its redemption limit", err)
	case errors.Is(err, model.ErrPromotionRiderLimit):
		fail(c, http.StatusConflict, "CONFLICT", "promotion redemption limit reached", err)
	case errors.Is(err, model.ErrPromotionAlreadyApplied):
		fail(c, http.StatusConflict, "CONFLICT", "a promotion is already applied to this ride", err)
	case errors.Is(err, model.ErrPromotionRideClosed):
		fail(c, http.StatusConflict, "CONFLICT", "promotion can no longer be applied to this ride", err)
	case errors.Is(err, model.ErrPromotionIdempotencyConflict):
		fail(c, http.StatusConflict, "CONFLICT", "idempotency key was already used for a different promotion request", err)
	case errors.Is(err, model.ErrPromotionInvalidRequest):
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Invalid promotion request", err)
	case errors.Is(err, model.ErrPromotionInvalidConfig):
		fail(c, http.StatusInternalServerError, "INTERNAL", "promotion configuration is invalid", err)
	case errors.Is(err, repository.ErrConflict):
		fail(c, http.StatusConflict, "CONFLICT", "promotion could not be applied", err)
	default:
		fail(c, http.StatusInternalServerError, "INTERNAL", internalMsg, err)
	}
}

// PromotionsList godoc
//
//	@Summary		List available promotions
//	@Description	Returns active, effective promotions available to the authenticated rider for the optional region_id and vehicle_type, cursor-paginated newest first. All money fields are integer cents; percentage discounts use basis points (10000 = 100%).
//	@Tags			promotions
//	@Produce		json
//	@Security		BearerAuth
//	@Param			region_id		query		string	false	"Region scope (exact match, no cross-region fallback)"
//	@Param			vehicle_type	query		string	false	"Vehicle type filter (sedan, suv, luxury)"
//	@Param			cursor			query		string	false	"Opaque cursor returned as next_cursor by the previous page"
//	@Param			limit			query		int		false	"Page size (default 20, max 50)"	default(20)
//	@Success		200				{object}	PromotionsResponse
//	@Failure		401				{object}	ErrorResponse	"Authentication required"
//	@Failure		403				{object}	ErrorResponse	"Rider access required"
//	@Failure		422				{object}	ErrorResponse	"Invalid query parameters or cursor"
//	@Failure		500				{object}	ErrorResponse	"Failed to load promotions"
//	@Router			/api/v1/promotions [get]
func (h *PlatformHandler) PromotionsList(c *gin.Context) {
	actor := actorFromContext(c)
	if failAuthz(c, authz.CanAccessRiderSelf(actor), authzErrorMessages{
		forbidden:       "rider access required",
		unauthenticated: "authentication required",
	}, nil) {
		return
	}
	if !globalFeatureEnabled(h.featureFlags, features.FeaturePromotions) {
		fail(c, http.StatusNotFound, "NOT_FOUND", "promotions are not available", nil)
		return
	}
	if h.promotions == nil {
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to load promotions",
			errors.New("promotion service is not configured"))
		return
	}
	limit, err := cursor.ParseLimit(c.Query("limit"), 20, 50)
	if err != nil {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Invalid limit",
			fmt.Errorf("[promotions] invalid limit value=%q: %w", strings.TrimSpace(c.Query("limit")), err))
		return
	}
	result, err := h.promotions.ListAvailable(c.Request.Context(), actor.UserID,
		c.Query("region_id"), c.Query("vehicle_type"), c.Query("cursor"), limit)
	if err != nil {
		writePromotionError(c, err, "failed to load promotions")
		return
	}
	views := make([]PromotionView, 0, len(result.Promotions))
	for i := range result.Promotions {
		views = append(views, promotionView(&result.Promotions[i]))
	}
	c.JSON(http.StatusOK, PromotionsResponse{
		Promotions: views,
		NextCursor: result.NextCursor,
	})
}

// ApplyPromotion godoc
//
//	@Summary		Apply or evaluate a promotion
//	@Description	Validates a promo code for the authenticated rider and returns the integer-cent discount breakdown. When ride_id names one of the rider's open rides, the promotion is redeemed atomically against that ride with a unique redemption per ride and an optional Idempotency-Key header; otherwise fare_cents + region_id + currency evaluate a quote without consuming a use. No cross-region or cross-currency fallback.
//	@Tags			promotions
//	@Accept			json
//	@Produce		json
//	@Security		BearerAuth
//	@Param			Idempotency-Key	header		string					false	"Idempotency key for ride redemption"
//	@Param			body			body		applyPromotionRequest	true	"Promotion code and optional ride or quote context"
//	@Success		200				{object}	ApplyPromotionResponse
//	@Failure		400				{object}	ErrorResponse	"Malformed request body"
//	@Failure		401				{object}	ErrorResponse	"Authentication required"
//	@Failure		403				{object}	ErrorResponse	"Rider access required"
//	@Failure		404				{object}	ErrorResponse	"Promotion or ride not found"
//	@Failure		409				{object}	ErrorResponse	"Promotion is unavailable, exhausted, ineligible, already applied, or conflicts with the idempotency key"
//	@Failure		422				{object}	ErrorResponse	"Validation error"
//	@Failure		500				{object}	ErrorResponse	"Failed to apply promotion"
//	@Router			/api/v1/promotions/apply [post]
func (h *PlatformHandler) ApplyPromotion(c *gin.Context) {
	actor := actorFromContext(c)
	if failAuthz(c, authz.CanAccessRiderSelf(actor), authzErrorMessages{
		forbidden:       "rider access required",
		unauthenticated: "authentication required",
	}, nil) {
		return
	}
	if !globalFeatureEnabled(h.featureFlags, features.FeaturePromotions) {
		fail(c, http.StatusNotFound, "NOT_FOUND", "promotions are not available", nil)
		return
	}
	if h.promotions == nil {
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to apply promotion",
			errors.New("promotion service is not configured"))
		return
	}

	var req applyPromotionRequest
	if !bindJSON(c, &req, fmt.Sprintf("[promotions] apply validation error (user=%v)", actor.UserID)) {
		return
	}
	code := strings.TrimSpace(req.Code)
	if code == "" {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Code is required",
			errors.New("[promotions] apply: empty code"))
		return
	}

	idempotencyKey := strings.TrimSpace(c.GetHeader("Idempotency-Key"))
	if raw, ok := c.Get("idempotency_key"); ok {
		if v, ok := raw.(string); ok && strings.TrimSpace(v) != "" {
			idempotencyKey = strings.TrimSpace(v)
		}
	}
	if len(idempotencyKey) > 255 {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Invalid Idempotency-Key",
			fmt.Errorf("[promotions] apply: idempotency key length=%d exceeds 255", len(idempotencyKey)))
		return
	}

	input := service.ApplyPromotionInput{
		RiderID:        actor.UserID,
		Code:           code,
		RegionID:       strings.TrimSpace(req.RegionID),
		Currency:       strings.TrimSpace(req.Currency),
		VehicleType:    strings.ToLower(strings.TrimSpace(req.VehicleType)),
		FareCents:      req.FareCents,
		IdempotencyKey: idempotencyKey,
	}

	if req.RideID != nil {
		rideID := strings.TrimSpace(*req.RideID)
		if rideID != "" {
			if !uuidRE.MatchString(rideID) {
				fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Invalid ride_id",
					fmt.Errorf("[promotions] apply: invalid ride_id value=%q", rideID))
				return
			}
			if h.rideRepo == nil {
				fail(c, http.StatusInternalServerError, "INTERNAL", "failed to load ride",
					errors.New("ride repository is not configured"))
				return
			}
			ride, err := h.rideRepo.FindByID(rideID)
			if err != nil {
				if errors.Is(err, repository.ErrNotFound) {
					fail(c, http.StatusNotFound, "NOT_FOUND", "ride not found", err)
					return
				}
				fail(c, http.StatusInternalServerError, "INTERNAL", "failed to load ride", err)
				return
			}
			if ride.RiderID != actor.UserID {
				fail(c, http.StatusNotFound, "NOT_FOUND", "ride not found",
					fmt.Errorf("[promotions] apply: ride %s does not belong to rider %s", rideID, actor.UserID))
				return
			}
			input.RideID = rideID
			input.Ride = ride
		}
	}

	app, err := h.promotions.Apply(c.Request.Context(), input)
	if err != nil {
		writePromotionError(c, err, "failed to apply promotion")
		return
	}
	c.JSON(http.StatusOK, ApplyPromotionResponse{
		Message:        "promotion applied",
		Redeemed:       app.Redeemed,
		Promotion:      promotionView(app.Promotion),
		BaseFareCents:  app.BaseFareCents,
		DiscountCents:  app.DiscountCents,
		FinalFareCents: app.FinalFareCents,
		Currency:       app.Currency,
		Redemption:     promotionRedemptionView(app.Redemption),
	})
}
