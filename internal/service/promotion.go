package service

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"

	"ride-hailing-api/internal/cursor"
	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
)

// PromotionService implements region-aware promotion listing, quote
// evaluation and idempotent ride redemption (api_plans/
// [promotions]_rider_promotions.md). Money is integer cents throughout; the
// service never trusts a client-supplied fare for a real redemption (the
// repository re-reads the locked ride row) and never falls back across
// regions or currencies.
type PromotionService struct {
	repo     repository.PromotionRepository
	fareRepo repository.FareRepository
	now      func() time.Time
}

func NewPromotionService(repo repository.PromotionRepository, fareRepo repository.FareRepository) *PromotionService {
	return &PromotionService{
		repo:     repo,
		fareRepo: fareRepo,
		now:      func() time.Time { return time.Now().UTC() },
	}
}

// PromotionListResult is a cursor-paginated page of available promotions.
type PromotionListResult struct {
	Promotions []model.Promotion
	NextCursor string
}

// ApplyPromotionInput is the server-validated apply request. For a ride
// redemption the handler supplies the loaded ride (ownership already hidden as
// 404); the repository re-locks and re-reads the authoritative ride row before
// consuming a redemption.
type ApplyPromotionInput struct {
	RiderID        string
	Code           string
	RegionID       string
	Currency       string
	VehicleType    string
	FareCents      *int64
	RideID         string
	Ride           *model.Ride
	IdempotencyKey string
}

// PromotionApplication is the evaluated discount plus (when applied to a
// ride) the durable redemption record.
type PromotionApplication struct {
	Promotion      *model.Promotion
	Currency       string
	BaseFareCents  int64
	DiscountCents  int64
	FinalFareCents int64
	Redemption     *model.PromotionRedemption
	// Breakdown is the explicit integer-minor breakdown after applying the
	// discount for a ride redemption (nil for a quote-only evaluation or when
	// no breakdown store is wired). Its total_minor equals FinalFareCents.
	Breakdown *model.FareBreakdown
	Redeemed  bool
	Replayed  bool
}

var promotionCursorIDRE = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)

func encodePromotionCursor(p *model.Promotion) string {
	return cursor.Encode(p.CreatedAt, p.ID)
}

func decodePromotionCursor(raw string) (*time.Time, string, error) {
	key, err := cursor.Decode(raw)
	if err != nil {
		return nil, "", &ValidationError{Message: "Invalid cursor", cause: err}
	}
	if key == nil {
		return nil, "", nil
	}
	if !promotionCursorIDRE.MatchString(key.ID) {
		return nil, "", &ValidationError{Message: "Invalid cursor"}
	}
	createdAt := key.CreatedAt
	return &createdAt, key.ID, nil
}

// ListAvailable returns promotions available to riderID for the optional
// region_id/vehicle_type at the current time, cursor-paginated newest-first.
func (s *PromotionService) ListAvailable(ctx context.Context, riderID, regionID, vehicleType, cursor string, limit int) (*PromotionListResult, error) {
	if s == nil || s.repo == nil {
		return nil, errors.New("promotion repository is not configured")
	}
	if limit <= 0 {
		limit = 20
	}
	if limit > 50 {
		limit = 50
	}
	cursorCreatedAt, cursorID, err := decodePromotionCursor(cursor)
	if err != nil {
		return nil, err
	}
	priorCompleted, err := s.repo.CountCompletedRidesByRider(ctx, riderID)
	if err != nil {
		return nil, fmt.Errorf("list promotions: %w", err)
	}
	rows, err := s.repo.ListAvailablePromotions(ctx, repository.PromotionListFilter{
		RiderID:          riderID,
		RegionID:         strings.TrimSpace(regionID),
		VehicleType:      strings.ToLower(strings.TrimSpace(vehicleType)),
		NewRiderEligible: priorCompleted == 0,
		Limit:            limit,
		CursorCreatedAt:  cursorCreatedAt,
		CursorID:         cursorID,
		Now:              s.now().UTC(),
	})
	if err != nil {
		return nil, err
	}
	hasMore := len(rows) > limit
	if hasMore {
		rows = rows[:limit]
	}
	nextCursor := ""
	if hasMore && len(rows) > 0 {
		nextCursor = encodePromotionCursor(&rows[len(rows)-1])
	}
	if rows == nil {
		rows = []model.Promotion{}
	}
	return &PromotionListResult{Promotions: rows, NextCursor: nextCursor}, nil
}

// Apply evaluates a promotion for a quote (RideID empty) or redeems it
// atomically against an existing open ride (RideID/Ride supplied). A quote
// evaluation never consumes a use; only a ride redemption is persisted with
// the promotion_redemptions unique ride/idempotency constraints.
func (s *PromotionService) Apply(ctx context.Context, in ApplyPromotionInput) (*PromotionApplication, error) {
	if s == nil || s.repo == nil {
		return nil, errors.New("promotion repository is not configured")
	}
	code := model.NormalizePromotionCode(in.Code)
	if code == "" {
		return nil, &ValidationError{Message: "Code is required"}
	}
	now := s.now().UTC()

	rideID := strings.TrimSpace(in.RideID)
	if rideID != "" {
		if in.Ride == nil {
			return nil, model.ErrPromotionRideNotFound
		}
		if in.Ride.RiderID != in.RiderID {
			return nil, model.ErrPromotionRideNotFound
		}
		if !model.RidePromotionApplicable(in.Ride.Status) {
			return nil, fmt.Errorf("%w: ride status %s", model.ErrPromotionRideClosed, in.Ride.Status)
		}
	}

	regionID := strings.TrimSpace(in.RegionID)
	currency := model.NormalizePromotionCurrency(in.Currency)
	vehicleType := strings.ToLower(strings.TrimSpace(in.VehicleType))
	var fareCents int64

	var rideBreakdown *model.RideFareBreakdown
	if rideID != "" {
		if in.Ride.FareRegionID != nil {
			regionID = strings.TrimSpace(*in.Ride.FareRegionID)
		} else {
			regionID = ""
		}
		if in.Ride.FareCurrency != nil {
			currency = model.NormalizePromotionCurrency(*in.Ride.FareCurrency)
		} else {
			currency = ""
		}
		vehicleType = strings.ToLower(strings.TrimSpace(in.Ride.VehicleType))
		if currency == "" {
			return nil, fmt.Errorf("apply promotion: ride %s has no fare currency: %w",
				in.Ride.ID, model.ErrFareCurrencyMismatch)
		}
		if s.fareRepo == nil {
			return nil, fmt.Errorf("apply promotion: ride %s fare breakdown repository is unavailable: %w",
				in.Ride.ID, model.ErrFareBreakdownMismatch)
		}
		existing, berr := s.fareRepo.GetRideFareBreakdown(rideID)
		if berr != nil {
			// Missing/unreadable breakdown is an internal fail-closed state,
			// not a missing promotion/ride (404).
			return nil, fmt.Errorf("apply promotion: ride %s has no stored fare breakdown (%v): %w",
				in.Ride.ID, berr, model.ErrFareBreakdownMismatch)
		}
		if existing == nil {
			return nil, fmt.Errorf("apply promotion: ride %s has no stored fare breakdown: %w",
				in.Ride.ID, model.ErrFareBreakdownMismatch)
		}
		rideBreakdown = existing
		if canonical, cerr := model.CanonicalCurrency(currency); cerr != nil {
			return nil, fmt.Errorf("apply promotion: ride %s fare currency: %w", in.Ride.ID, cerr)
		} else {
			currency = canonical
		}
		if breakdownCurrency, cerr := model.CanonicalCurrency(existing.Breakdown.Currency); cerr != nil {
			return nil, fmt.Errorf("apply promotion: ride %s breakdown currency: %w", in.Ride.ID, cerr)
		} else if breakdownCurrency != currency {
			return nil, fmt.Errorf("apply promotion: ride %s fare currency %s != breakdown currency %s: %w",
				in.Ride.ID, currency, breakdownCurrency, model.ErrFareCurrencyMismatch)
		}
	} else {
		if in.FareCents == nil || *in.FareCents <= 0 {
			return nil, &ValidationError{Message: "Fare amount must be a positive integer in cents"}
		}
		fareCents = *in.FareCents
		if regionID == "" {
			return nil, &ValidationError{Message: "Region is required"}
		}
	}

	// Resolve/validate the region currency from the authoritative pricing
	// registry when available; no cross-region/cross-currency fallback.
	if s.fareRepo != nil {
		fareRegion, err := s.fareRepo.GetFareRegion(regionID)
		if err != nil {
			if errors.Is(err, repository.ErrNotFound) {
				return nil, fmt.Errorf("%w: region %q has no pricing configuration", model.ErrPromotionRegionMismatch, regionID)
			}
			return nil, fmt.Errorf("load fare region for promotion: %w", err)
		}
		if currency == "" {
			currency = model.NormalizePromotionCurrency(fareRegion.Currency)
		}
		if currency != model.NormalizePromotionCurrency(fareRegion.Currency) {
			return nil, fmt.Errorf("%w: quote currency %s != region currency %s",
				model.ErrPromotionCurrencyMismatch, currency, fareRegion.Currency)
		}
	} else if currency == "" {
		return nil, &ValidationError{Message: "Currency is required"}
	}
	if currency == "" {
		return nil, model.ErrPromotionCurrencyMismatch
	}
	if rideID != "" {
		if rideBreakdown == nil {
			return nil, fmt.Errorf("apply promotion: ride %s has no stored fare breakdown: %w",
				in.Ride.ID, model.ErrFareBreakdownMismatch)
		}
		if rideBreakdown.Breakdown.TotalMinor <= 0 {
			return nil, fmt.Errorf("apply promotion: ride %s stored fare total must be positive: %w",
				in.Ride.ID, model.ErrFareBreakdownMismatch)
		}
		fareCents = rideBreakdown.Breakdown.TotalMinor
	}

	promotion, err := s.repo.FindPromotionByCode(ctx, code)
	if err != nil {
		if errors.Is(err, repository.ErrNotFound) {
			return nil, fmt.Errorf("%w: %w", model.ErrPromotionNotFound, err)
		}
		return nil, err
	}
	if model.NormalizePromotionCode(promotion.Code) != code && strings.ToLower(strings.TrimSpace(in.Code)) != promotion.Slug {
		// Defensive: lookup matched a slug, normalize to the stored code.
		code = model.NormalizePromotionCode(promotion.Code)
	}
	if s.fareRepo != nil {
		fareRegion, regionErr := s.fareRepo.GetFareRegion(regionID)
		if regionErr == nil && model.NormalizePromotionCurrency(promotion.Currency) != model.NormalizePromotionCurrency(fareRegion.Currency) {
			return nil, fmt.Errorf("%w: promotion currency %s != region currency %s",
				model.ErrPromotionCurrencyMismatch, promotion.Currency, fareRegion.Currency)
		}
	}

	if rideID != "" {
		result, redeemErr := s.repo.RedeemPromotion(ctx, repository.RedeemPromotionRequest{
			Code:           code,
			RiderID:        in.RiderID,
			RideID:         rideID,
			IdempotencyKey: strings.TrimSpace(in.IdempotencyKey),
			Now:            now,
			RegionID:       regionID,
			Currency:       currency,
			VehicleType:    vehicleType,
			FareCents:      fareCents,
		})
		if redeemErr != nil {
			return nil, mapPromotionRepoError(redeemErr)
		}
		finalCents := result.BaseFareCents - result.DiscountCents
		if finalCents < 0 {
			finalCents = 0
		}
		var breakdown *model.FareBreakdown
		switch {
		case result.Breakdown != nil:
			// The SQL repository applied the discount to the ride's breakdown
			// snapshot and total inside the redemption transaction.
			cp := *result.Breakdown
			if cp.Lines != nil {
				cp.Lines = append([]model.FareChargeLine(nil), cp.Lines...)
			}
			breakdown = &cp
			finalCents = cp.TotalMinor
		case !result.Replayed:
			// Repository implementations without a transactional ride-breakdown
			// seam (the in-memory test harness) still get an explicit reconciling
			// breakdown persisted through the fare repository, so receipts never
			// see an unlinked redemption.
			applied, linkErr := s.persistFallbackRideDiscount(ctx, in.Ride, currency, result.DiscountCents)
			if linkErr != nil {
				return nil, fmt.Errorf("link promotion discount to ride: %w", linkErr)
			}
			if applied != nil {
				breakdown = applied
				finalCents = applied.TotalMinor
			}
		case s.fareRepo != nil:
			// Idempotent replay: do not re-apply the discount. If the linked
			// breakdown is available, report its authoritative total instead of
			// recomputing it.
			if existing, loadErr := s.fareRepo.GetRideFareBreakdown(rideID); loadErr == nil && existing != nil {
				cp := existing.Breakdown
				if cp.Lines != nil {
					cp.Lines = append([]model.FareChargeLine(nil), cp.Lines...)
				}
				breakdown = &cp
				finalCents = cp.TotalMinor
			}
		}
		return &PromotionApplication{
			Promotion:      result.Promotion,
			Currency:       currency,
			BaseFareCents:  result.BaseFareCents,
			DiscountCents:  result.DiscountCents,
			FinalFareCents: finalCents,
			Redemption:     result.Redemption,
			Breakdown:      breakdown,
			Redeemed:       true,
			Replayed:       result.Replayed,
		}, nil
	}

	priorCompleted := 0
	if promotion.NewRidersOnly {
		priorCompleted, err = s.repo.CountCompletedRidesByRider(ctx, in.RiderID)
		if err != nil {
			return nil, fmt.Errorf("apply promotion: %w", err)
		}
	}
	totalRedemptions, err := s.repo.CountActiveRedemptions(ctx, promotion.ID)
	if err != nil {
		return nil, fmt.Errorf("apply promotion: %w", err)
	}
	riderRedemptions, err := s.repo.CountRiderActiveRedemptions(ctx, promotion.ID, in.RiderID)
	if err != nil {
		return nil, fmt.Errorf("apply promotion: %w", err)
	}
	discountCents, err := model.EvaluatePromotionDiscount(promotion, model.PromotionEvaluationInput{
		RiderID:             in.RiderID,
		RegionID:            regionID,
		Currency:            currency,
		VehicleType:         vehicleType,
		FareCents:           fareCents,
		PriorCompletedRides: priorCompleted,
		TotalRedemptions:    totalRedemptions,
		RiderRedemptions:    riderRedemptions,
		Now:                 now,
	})
	if err != nil {
		return nil, err
	}
	finalCents := fareCents - discountCents
	if finalCents < 0 {
		finalCents = 0
	}
	return &PromotionApplication{
		Promotion:      promotion,
		Currency:       model.NormalizePromotionCurrency(promotion.Currency),
		BaseFareCents:  fareCents,
		DiscountCents:  discountCents,
		FinalFareCents: finalCents,
		Redeemed:       false,
	}, nil
}

// persistFallbackRideDiscount applies a redeemed discount to the ride's
// persisted integer-minor breakdown for repositories that do not link the
// discount transactionally themselves (the db-less test harness). The SQL
// promotion repository links the discount inside RedeemPromotion, so this path
// is only reached when the result carries no linked breakdown.
func (s *PromotionService) persistFallbackRideDiscount(ctx context.Context, ride *model.Ride, currency string, discountCents int64) (*model.FareBreakdown, error) {
	if s == nil || s.fareRepo == nil || ride == nil {
		return nil, nil
	}
	canonical, cerr := model.CanonicalCurrency(currency)
	if cerr != nil {
		return nil, cerr
	}
	var breakdown model.FareBreakdown
	var rules []model.FareTaxFeeRule
	existing, err := s.fareRepo.GetRideFareBreakdown(ride.ID)
	switch {
	case err == nil && existing != nil:
		breakdown = existing.Breakdown
		rules = append([]model.FareTaxFeeRule(nil), existing.Rules...)
	case errors.Is(err, repository.ErrNotFound):
		// Pre-043 rides must be backfilled before they can receive a
		// promotion discount; never synthesize a zero-tax/fee breakdown. Use
		// ErrFareBreakdownMismatch (not ErrNotFound) so handlers answer 500,
		// not a misleading 404 promotion-not-found.
		return nil, fmt.Errorf("ride %s has no stored fare breakdown: %w", ride.ID, model.ErrFareBreakdownMismatch)
	default:
		return nil, err
	}
	if breakdown.Currency != "" {
		existingCurrency, eerr := model.CanonicalCurrency(breakdown.Currency)
		if eerr != nil {
			return nil, eerr
		}
		if existingCurrency != canonical {
			return nil, fmt.Errorf("ride breakdown currency %s != promotion currency %s: %w",
				existingCurrency, canonical, model.ErrFareCurrencyMismatch)
		}
	}
	applied, aerr := applyFareDiscount(breakdown, discountCents)
	if aerr != nil {
		return nil, aerr
	}
	if serr := s.fareRepo.SaveRideFareBreakdown(&model.RideFareBreakdown{
		RideID:    ride.ID,
		Breakdown: applied,
		Rules:     rules,
	}); serr != nil {
		return nil, serr
	}
	return &applied, nil
}

func mapPromotionRepoError(err error) error {
	if err == nil {
		return nil
	}
	switch {
	case errors.Is(err, model.ErrPromotionNotFound),
		errors.Is(err, model.ErrPromotionInactive),
		errors.Is(err, model.ErrPromotionExpired),
		errors.Is(err, model.ErrPromotionNotStarted),
		errors.Is(err, model.ErrPromotionRegionMismatch),
		errors.Is(err, model.ErrPromotionCurrencyMismatch),
		errors.Is(err, model.ErrPromotionVehicleIneligible),
		errors.Is(err, model.ErrPromotionMinFare),
		errors.Is(err, model.ErrPromotionNewRidersOnly),
		errors.Is(err, model.ErrPromotionExhausted),
		errors.Is(err, model.ErrPromotionRiderLimit),
		errors.Is(err, model.ErrPromotionAlreadyApplied),
		errors.Is(err, model.ErrPromotionRideNotFound),
		errors.Is(err, model.ErrPromotionRideClosed),
		errors.Is(err, model.ErrPromotionIdempotencyConflict),
		errors.Is(err, model.ErrPromotionInvalidConfig),
		errors.Is(err, model.ErrPromotionInvalidRequest):
		return err
	case errors.Is(err, repository.ErrNotFound):
		return fmt.Errorf("%w: %w", model.ErrPromotionNotFound, err)
	case errors.Is(err, repository.ErrConflict):
		return fmt.Errorf("%w: %w", model.ErrPromotionAlreadyApplied, err)
	default:
		return err
	}
}

// CreatePromotion is the admin-management hook. It validates and normalizes
// operator input and enforces the promotion currency == region currency
// invariant when fare pricing is wired. Transport/authz/audit enforcement for
// admin promotion management belongs to api_plans/01_[admin]_admin_ops_apis.md;
// this method must only be called from that policy-guarded admin layer.
func (s *PromotionService) CreatePromotion(ctx context.Context, p *model.Promotion) (*model.Promotion, error) {
	if s == nil || s.repo == nil {
		return nil, errors.New("promotion repository is not configured")
	}
	if err := s.validateAdminPromotion(ctx, p); err != nil {
		return nil, err
	}
	if err := s.repo.CreatePromotion(ctx, p); err != nil {
		return nil, err
	}
	return p, nil
}

// UpdatePromotion is the admin-management hook for editing an authored
// promotion. Redemption history is never mutated; eligibility changes only
// affect future evaluations because existing redemptions store their discount.
func (s *PromotionService) UpdatePromotion(ctx context.Context, p *model.Promotion) (*model.Promotion, error) {
	if s == nil || s.repo == nil {
		return nil, errors.New("promotion repository is not configured")
	}
	if p == nil || strings.TrimSpace(p.ID) == "" {
		return nil, &ValidationError{Message: "Promotion id is required"}
	}
	if err := s.validateAdminPromotion(ctx, p); err != nil {
		return nil, err
	}
	if err := s.repo.UpdatePromotion(ctx, p); err != nil {
		return nil, err
	}
	return p, nil
}

// ArchivePromotion is the admin-management hook that soft-archives a
// promotion. Archived promotions fail closed on every list/apply path.
func (s *PromotionService) ArchivePromotion(ctx context.Context, id string) (*model.Promotion, error) {
	if s == nil || s.repo == nil {
		return nil, errors.New("promotion repository is not configured")
	}
	id = strings.TrimSpace(id)
	if id == "" {
		return nil, &ValidationError{Message: "Promotion id is required"}
	}
	return s.repo.ArchivePromotion(ctx, id, s.now().UTC())
}

func (s *PromotionService) validateAdminPromotion(ctx context.Context, p *model.Promotion) error {
	if p == nil {
		return &ValidationError{Message: "Promotion is required"}
	}
	p.Code = model.NormalizePromotionCode(p.Code)
	if p.Slug == "" {
		p.Slug = model.NormalizePromotionSlug(p.Code)
	} else {
		p.Slug = strings.ToLower(strings.TrimSpace(p.Slug))
	}
	p.RegionID = strings.TrimSpace(p.RegionID)
	p.Currency = model.NormalizePromotionCurrency(p.Currency)
	if p.DiscountType != "" {
		p.DiscountType = strings.ToLower(strings.TrimSpace(p.DiscountType))
	}
	p.Name = strings.TrimSpace(p.Name)
	p.Description = strings.TrimSpace(p.Description)
	if len(p.EligibleVehicleTypes) > 0 {
		normalized := make([]string, 0, len(p.EligibleVehicleTypes))
		seen := map[string]bool{}
		for _, v := range p.EligibleVehicleTypes {
			t := strings.ToLower(strings.TrimSpace(v))
			if t == "" || seen[t] {
				continue
			}
			seen[t] = true
			normalized = append(normalized, t)
		}
		p.EligibleVehicleTypes = append(p.EligibleVehicleTypes[:0:0], normalized...)
	}
	if err := model.ValidatePromotionConfig(p); err != nil {
		return &ValidationError{Message: promotionConfigMessage(err), cause: err}
	}
	if s.fareRepo != nil {
		fareRegion, err := s.fareRepo.GetFareRegion(p.RegionID)
		if err != nil {
			if errors.Is(err, repository.ErrNotFound) {
				return &ValidationError{Message: "Region has no pricing configuration", cause: err}
			}
			return fmt.Errorf("load fare region for promotion: %w", err)
		}
		if p.Currency != model.NormalizePromotionCurrency(fareRegion.Currency) {
			return &ValidationError{
				Message: "Promotion currency must match the region currency",
				cause:   fmt.Errorf("promotion currency %s != region %s currency %s", p.Currency, p.RegionID, fareRegion.Currency),
			}
		}
	}
	return nil
}

func promotionConfigMessage(err error) string {
	if err == nil {
		return ""
	}
	msg := err.Error()
	if idx := strings.Index(msg, ": "); idx >= 0 {
		msg = msg[idx+2:]
	}
	if msg == "" {
		return "Invalid promotion configuration"
	}
	return strings.ToUpper(msg[:1]) + msg[1:]
}
