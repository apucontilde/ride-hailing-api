package model

import (
	"errors"
	"fmt"
	"math"
	"strings"
	"time"

	"github.com/lib/pq"
)

// Promotion discount types (api_plans/[promotions]_rider_promotions.md).
// All money is integer minor units (cents); percentage values are basis points
// (10000 bps == 100%). There is no float discount anywhere in the new schema.
const (
	PromotionDiscountFixedCents    = "fixed_cents"
	PromotionDiscountPercentageBps = "percentage_bps"
)

// Promotion redemption states. Only 'redeemed' consumes usage limits;
// 'cancelled' releases the use without deleting the audit row.
const (
	PromotionRedemptionStatusRedeemed  = "redeemed"
	PromotionRedemptionStatusCancelled = "cancelled"
)

// Promotion domain sentinel errors. Handlers map these to the standard error
// envelope (404/409/422) and attach the wrapped cause for server logs; the
// sentinel text is internal and must not be copied into the public message.
var (
	ErrPromotionNotFound            = errors.New("promotion not found")
	ErrPromotionInactive            = errors.New("promotion is not active")
	ErrPromotionExpired             = errors.New("promotion has expired")
	ErrPromotionNotStarted          = errors.New("promotion is not yet effective")
	ErrPromotionRegionMismatch      = errors.New("promotion is not valid in this region")
	ErrPromotionCurrencyMismatch    = errors.New("promotion currency does not match fare currency")
	ErrPromotionVehicleIneligible   = errors.New("promotion is not valid for this vehicle type")
	ErrPromotionMinFare             = errors.New("fare is below the promotion minimum")
	ErrPromotionNewRidersOnly       = errors.New("promotion is only available to new riders")
	ErrPromotionExhausted           = errors.New("promotion redemption limit reached")
	ErrPromotionRiderLimit          = errors.New("promotion per-rider redemption limit reached")
	ErrPromotionAlreadyApplied      = errors.New("a promotion is already applied to this ride")
	ErrPromotionRideNotFound        = errors.New("promotion ride not found")
	ErrPromotionRideClosed          = errors.New("promotion can no longer be applied to this ride")
	ErrPromotionIdempotencyConflict = errors.New("idempotency key was already used for a different promotion request")
	ErrPromotionInvalidConfig       = errors.New("invalid promotion configuration")
	ErrPromotionInvalidRequest      = errors.New("invalid promotion request")
)

// Promotion is one persisted promotion/promo code. RegionID and Currency are
// both mandatory for eligibility: a promotion never falls back to another
// region or converts currencies.
type Promotion struct {
	ID                   string         `db:"id" json:"id"`
	Code                 string         `db:"code" json:"code"`
	Slug                 string         `db:"slug" json:"slug"`
	Name                 string         `db:"name" json:"name"`
	Description          string         `db:"description" json:"description"`
	RegionID             string         `db:"region_id" json:"region_id"`
	Currency             string         `db:"currency" json:"currency"`
	DiscountType         string         `db:"discount_type" json:"discount_type"`
	DiscountCents        int64          `db:"discount_cents" json:"discount_cents"`
	DiscountBps          int            `db:"discount_bps" json:"discount_bps"`
	MaxDiscountCents     int64          `db:"max_discount_cents" json:"max_discount_cents"`
	MinFareCents         int64          `db:"min_fare_cents" json:"min_fare_cents"`
	EligibleVehicleTypes pq.StringArray `db:"eligible_vehicle_types" json:"eligible_vehicle_types"`
	NewRidersOnly        bool           `db:"new_riders_only" json:"new_riders_only"`
	EffectiveFrom        time.Time      `db:"effective_from" json:"effective_from"`
	EffectiveTo          *time.Time     `db:"effective_to" json:"effective_to"`
	Active               bool           `db:"active" json:"active"`
	ArchivedAt           *time.Time     `db:"archived_at" json:"archived_at,omitempty"`
	MaxRedemptions       int            `db:"max_redemptions" json:"max_redemptions"`
	PerRiderLimit        int            `db:"per_rider_limit" json:"per_rider_limit"`
	CurrentUses          int            `db:"current_uses" json:"-"`
	CreatedAt            time.Time      `db:"created_at" json:"created_at"`
	UpdatedAt            time.Time      `db:"updated_at" json:"updated_at"`
}

// PromotionRedemption is one append-only-style redemption record. RiderID,
// IdempotencyKey and internal audit values are not serialized; the public
// projection is built by the handler.
type PromotionRedemption struct {
	ID             string    `db:"id" json:"id"`
	PromotionID    string    `db:"promotion_id" json:"promotion_id"`
	RiderID        string    `db:"rider_id" json:"-"`
	RideID         *string   `db:"ride_id" json:"ride_id"`
	IdempotencyKey string    `db:"idempotency_key" json:"-"`
	DiscountCents  int64     `db:"discount_cents" json:"discount_cents"`
	FareCents      int64     `db:"fare_cents" json:"-"`
	Currency       string    `db:"currency" json:"currency"`
	Status         string    `db:"status" json:"status"`
	CreatedAt      time.Time `db:"created_at" json:"created_at"`
	UpdatedAt      time.Time `db:"updated_at" json:"updated_at"`
}

// PromotionEvaluationInput is the complete server-owned context used to
// evaluate a promotion. FareCents is integer minor units and is always derived
// from the priced quote or the locked ride row, never from a client float.
type PromotionEvaluationInput struct {
	RiderID             string
	RegionID            string
	Currency            string
	VehicleType         string
	FareCents           int64
	PriorCompletedRides int
	TotalRedemptions    int
	RiderRedemptions    int
	Now                 time.Time
}

// NormalizePromotionCode canonicalizes a promo code/slug for storage and
// lookup. Promo codes are case-insensitive on input and stored upper-case.
func NormalizePromotionCode(code string) string {
	return strings.ToUpper(strings.TrimSpace(code))
}

// NormalizePromotionSlug derives the lower-case slug from a promo code.
func NormalizePromotionSlug(code string) string {
	return strings.ToLower(strings.TrimSpace(code))
}

// NormalizePromotionCurrency canonicalizes an ISO-4217 code without inventing
// a default. Empty input stays empty so currency checks fail closed.
func NormalizePromotionCurrency(currency string) string {
	return strings.ToUpper(strings.TrimSpace(currency))
}

// RidePromotionApplicable reports whether a promotion may still be attached
// to a ride. Terminal/cancelled rides are closed; an open ride may receive at
// most one promotion (the unique ride_id redemption index is the final guard).
func RidePromotionApplicable(status string) bool {
	switch status {
	case "pending", "accepted", "driver_arrived", "in_progress":
		return true
	default:
		return false
	}
}

// EvaluatePromotionDiscount validates every eligibility rule and returns the
// integer-cent discount for one fare. The computation is pure and shared by
// the evaluation path and the locked redemption transaction so the two can
// never disagree.
func EvaluatePromotionDiscount(p *Promotion, in PromotionEvaluationInput) (int64, error) {
	if p == nil {
		return 0, ErrPromotionNotFound
	}
	if !p.Active || p.ArchivedAt != nil {
		return 0, ErrPromotionInactive
	}
	now := in.Now
	if now.IsZero() {
		now = time.Now().UTC()
	}
	if !p.EffectiveFrom.IsZero() && now.Before(p.EffectiveFrom) {
		return 0, ErrPromotionNotStarted
	}
	if p.EffectiveTo != nil && !now.Before(*p.EffectiveTo) {
		return 0, ErrPromotionExpired
	}
	if p.RegionID == "" || strings.TrimSpace(in.RegionID) != p.RegionID {
		return 0, ErrPromotionRegionMismatch
	}
	promotionCurrency := NormalizePromotionCurrency(p.Currency)
	quoteCurrency := NormalizePromotionCurrency(in.Currency)
	if promotionCurrency == "" || quoteCurrency == "" || promotionCurrency != quoteCurrency {
		return 0, ErrPromotionCurrencyMismatch
	}
	if err := ValidatePromotionConfig(p); err != nil {
		return 0, err
	}
	if len(p.EligibleVehicleTypes) > 0 {
		vehicle := strings.ToLower(strings.TrimSpace(in.VehicleType))
		eligible := false
		for _, allowed := range p.EligibleVehicleTypes {
			if strings.ToLower(strings.TrimSpace(allowed)) == vehicle && vehicle != "" {
				eligible = true
				break
			}
		}
		if !eligible {
			return 0, ErrPromotionVehicleIneligible
		}
	}
	if p.NewRidersOnly && in.PriorCompletedRides > 0 {
		return 0, ErrPromotionNewRidersOnly
	}
	if in.FareCents <= 0 {
		return 0, ErrPromotionInvalidRequest
	}
	if in.FareCents < p.MinFareCents {
		return 0, ErrPromotionMinFare
	}
	if p.MaxRedemptions > 0 && in.TotalRedemptions >= p.MaxRedemptions {
		return 0, ErrPromotionExhausted
	}
	if p.PerRiderLimit > 0 && in.RiderRedemptions >= p.PerRiderLimit {
		return 0, ErrPromotionRiderLimit
	}

	var discount int64
	switch p.DiscountType {
	case PromotionDiscountFixedCents:
		discount = p.DiscountCents
	case PromotionDiscountPercentageBps:
		if p.DiscountBps <= 0 || p.DiscountBps > 10000 {
			return 0, fmt.Errorf("%w: percentage_bps must be between 1 and 10000", ErrPromotionInvalidConfig)
		}
		if in.FareCents > (math.MaxInt64-5000)/int64(p.DiscountBps) {
			return 0, fmt.Errorf("%w: fare amount overflows percentage discount", ErrPromotionInvalidConfig)
		}
		// Half-up integer rounding: (fare * bps + 5000) / 10000.
		discount = (in.FareCents*int64(p.DiscountBps) + 5000) / 10000
	default:
		return 0, fmt.Errorf("%w: unsupported discount_type %q", ErrPromotionInvalidConfig, p.DiscountType)
	}
	if p.MaxDiscountCents > 0 && discount > p.MaxDiscountCents {
		discount = p.MaxDiscountCents
	}
	if discount > in.FareCents {
		discount = in.FareCents
	}
	if discount < 0 {
		discount = 0
	}
	return discount, nil
}

// ValidatePromotionConfig checks the database-independent invariants of a
// promotion record. Service/handler callers may surface ValidationError
// sentences for operator input; the stored row is always revalidated before
// use so a manually edited bad row fails closed rather than mispricing.
func ValidatePromotionConfig(p *Promotion) error {
	if p == nil {
		return fmt.Errorf("%w: promotion is nil", ErrPromotionInvalidConfig)
	}
	code := NormalizePromotionCode(p.Code)
	if code == "" || len(code) > 64 {
		return fmt.Errorf("%w: code must be 1..64 characters", ErrPromotionInvalidConfig)
	}
	if strings.TrimSpace(p.RegionID) == "" {
		return fmt.Errorf("%w: region_id is required", ErrPromotionInvalidConfig)
	}
	if NormalizePromotionCurrency(p.Currency) == "" || len(NormalizePromotionCurrency(p.Currency)) != 3 {
		return fmt.Errorf("%w: currency must be a 3-letter ISO-4217 code", ErrPromotionInvalidConfig)
	}
	switch p.DiscountType {
	case PromotionDiscountFixedCents:
		if p.DiscountCents <= 0 {
			return fmt.Errorf("%w: fixed_cents requires discount_cents > 0", ErrPromotionInvalidConfig)
		}
		if p.DiscountBps != 0 {
			return fmt.Errorf("%w: fixed_cents must not set discount_bps", ErrPromotionInvalidConfig)
		}
	case PromotionDiscountPercentageBps:
		if p.DiscountBps <= 0 || p.DiscountBps > 10000 {
			return fmt.Errorf("%w: percentage_bps requires discount_bps in 1..10000", ErrPromotionInvalidConfig)
		}
		if p.DiscountCents != 0 {
			return fmt.Errorf("%w: percentage_bps must not set discount_cents", ErrPromotionInvalidConfig)
		}
	default:
		return fmt.Errorf("%w: unsupported discount_type %q", ErrPromotionInvalidConfig, p.DiscountType)
	}
	if p.MaxDiscountCents < 0 || p.MinFareCents < 0 || p.DiscountCents < 0 {
		return fmt.Errorf("%w: money caps must be non-negative", ErrPromotionInvalidConfig)
	}
	if p.MaxRedemptions < 0 || p.PerRiderLimit < 0 {
		return fmt.Errorf("%w: redemption limits must be non-negative", ErrPromotionInvalidConfig)
	}
	if p.EffectiveFrom.IsZero() {
		return fmt.Errorf("%w: effective_from is required", ErrPromotionInvalidConfig)
	}
	if p.EffectiveTo != nil && !p.EffectiveTo.After(p.EffectiveFrom) {
		return fmt.Errorf("%w: effective_to must be after effective_from", ErrPromotionInvalidConfig)
	}
	for _, v := range p.EligibleVehicleTypes {
		normalized := strings.ToLower(strings.TrimSpace(v))
		if normalized != "sedan" && normalized != "suv" && normalized != "luxury" {
			return fmt.Errorf("%w: unsupported vehicle type %q", ErrPromotionInvalidConfig, v)
		}
	}
	return nil
}
