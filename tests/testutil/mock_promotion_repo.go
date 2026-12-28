package testutil

import (
	"context"
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
)

// MockPromotionRepo is the in-memory promotions store for db-less handlers
// (tests/testutil, cmd/e2eserver). It mirrors the SQL repository's eligibility,
// cursor ordering, idempotency and cap checks so handler/contract tests exercise
// the same rules without a database; DB locking/constraint proofs live in
// internal/repository/promotion_integration_test.go.
type MockPromotionRepo struct {
	mu             sync.Mutex
	promotions     map[string]*model.Promotion
	redemptions    map[string]*model.PromotionRedemption
	byRide         map[string]string
	byIdempotency  map[string]string
	completedRides map[string]int
	FailNext       error
}

func NewMockPromotionRepo() *MockPromotionRepo {
	return &MockPromotionRepo{
		promotions:     make(map[string]*model.Promotion),
		redemptions:    make(map[string]*model.PromotionRedemption),
		byRide:         make(map[string]string),
		byIdempotency:  make(map[string]string),
		completedRides: make(map[string]int),
	}
}

func (m *MockPromotionRepo) SetFailNext(err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.FailNext = err
}

// AddPromotion seeds a promotion for tests, filling persistence defaults the
// real repository would assign.
func (m *MockPromotionRepo) AddPromotion(p *model.Promotion) *model.Promotion {
	m.mu.Lock()
	defer m.mu.Unlock()
	cp := *p
	if cp.ID == "" {
		cp.ID = newID()
	}
	cp.Code = model.NormalizePromotionCode(cp.Code)
	if cp.Slug == "" {
		cp.Slug = model.NormalizePromotionSlug(cp.Code)
	}
	if cp.Currency == "" {
		cp.Currency = "USD"
	}
	if cp.EffectiveFrom.IsZero() {
		cp.EffectiveFrom = time.Now().UTC().Add(-time.Hour)
	}
	if cp.PerRiderLimit == 0 {
		cp.PerRiderLimit = 1
	}
	now := time.Now().UTC()
	if cp.CreatedAt.IsZero() {
		cp.CreatedAt = now
	}
	if cp.UpdatedAt.IsZero() {
		cp.UpdatedAt = cp.CreatedAt
	}
	m.promotions[cp.ID] = &cp
	return &cp
}

func (m *MockPromotionRepo) SetCompletedRides(riderID string, n int) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.completedRides[riderID] = n
}

func clonePromotion(in *model.Promotion) *model.Promotion {
	if in == nil {
		return nil
	}
	cp := *in
	cp.EligibleVehicleTypes = append(cp.EligibleVehicleTypes[:0:0], in.EligibleVehicleTypes...)
	if in.EffectiveTo != nil {
		t := *in.EffectiveTo
		cp.EffectiveTo = &t
	}
	if in.ArchivedAt != nil {
		t := *in.ArchivedAt
		cp.ArchivedAt = &t
	}
	return &cp
}

func cloneRedemption(in *model.PromotionRedemption) *model.PromotionRedemption {
	if in == nil {
		return nil
	}
	cp := *in
	if in.RideID != nil {
		t := *in.RideID
		cp.RideID = &t
	}
	return &cp
}

func (m *MockPromotionRepo) FindPromotionByCode(_ context.Context, code string) (*model.Promotion, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := failNext(&m.FailNext); err != nil {
		return nil, err
	}
	normalized := model.NormalizePromotionCode(code)
	slug := model.NormalizePromotionSlug(code)
	for _, p := range m.promotions {
		if model.NormalizePromotionCode(p.Code) == normalized || p.Slug == slug {
			return clonePromotion(p), nil
		}
	}
	return nil, fmt.Errorf("load promotion by code: %w", repository.ErrNotFound)
}

func (m *MockPromotionRepo) FindPromotionByID(_ context.Context, id string) (*model.Promotion, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := failNext(&m.FailNext); err != nil {
		return nil, err
	}
	p, ok := m.promotions[id]
	if !ok {
		return nil, fmt.Errorf("load promotion by id: %w", repository.ErrNotFound)
	}
	return clonePromotion(p), nil
}

func (m *MockPromotionRepo) ListAvailablePromotions(_ context.Context, filter repository.PromotionListFilter) ([]model.Promotion, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := failNext(&m.FailNext); err != nil {
		return nil, err
	}
	now := filter.Now
	if now.IsZero() {
		now = time.Now().UTC()
	}
	limit := filter.Limit
	if limit <= 0 {
		limit = 20
	}
	if limit > 50 {
		limit = 50
	}
	out := make([]model.Promotion, 0)
	for _, p := range m.promotions {
		if !p.Active || p.ArchivedAt != nil {
			continue
		}
		if !p.EffectiveFrom.IsZero() && now.Before(p.EffectiveFrom) {
			continue
		}
		if p.EffectiveTo != nil && !now.Before(*p.EffectiveTo) {
			continue
		}
		if !filter.NewRiderEligible && p.NewRidersOnly {
			continue
		}
		if region := strings.TrimSpace(filter.RegionID); region != "" && p.RegionID != region {
			continue
		}
		if vehicle := strings.ToLower(strings.TrimSpace(filter.VehicleType)); vehicle != "" && len(p.EligibleVehicleTypes) > 0 {
			matched := false
			for _, allowed := range p.EligibleVehicleTypes {
				if strings.ToLower(strings.TrimSpace(allowed)) == vehicle {
					matched = true
					break
				}
			}
			if !matched {
				continue
			}
		}
		total := 0
		riderCount := 0
		for _, r := range m.redemptions {
			if r.PromotionID == p.ID && r.Status == model.PromotionRedemptionStatusRedeemed {
				total++
				if r.RiderID == filter.RiderID {
					riderCount++
				}
			}
		}
		if p.MaxRedemptions > 0 && total >= p.MaxRedemptions {
			continue
		}
		if p.PerRiderLimit > 0 && riderCount >= p.PerRiderLimit {
			continue
		}
		if filter.CursorCreatedAt != nil && filter.CursorID != "" {
			if p.CreatedAt.After(*filter.CursorCreatedAt) ||
				(p.CreatedAt.Equal(*filter.CursorCreatedAt) && p.ID >= filter.CursorID) {
				continue
			}
		}
		out = append(out, *clonePromotion(p))
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].CreatedAt.Equal(out[j].CreatedAt) {
			return out[i].ID > out[j].ID
		}
		return out[i].CreatedAt.After(out[j].CreatedAt)
	})
	if len(out) > limit+1 {
		out = out[:limit+1]
	}
	return out, nil
}

func (m *MockPromotionRepo) CountCompletedRidesByRider(_ context.Context, riderID string) (int, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := failNext(&m.FailNext); err != nil {
		return 0, err
	}
	return m.completedRides[riderID], nil
}

func (m *MockPromotionRepo) CountActiveRedemptions(_ context.Context, promotionID string) (int, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := failNext(&m.FailNext); err != nil {
		return 0, err
	}
	count := 0
	for _, r := range m.redemptions {
		if r.PromotionID == promotionID && r.Status == model.PromotionRedemptionStatusRedeemed {
			count++
		}
	}
	return count, nil
}

func (m *MockPromotionRepo) CountRiderActiveRedemptions(_ context.Context, promotionID, riderID string) (int, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := failNext(&m.FailNext); err != nil {
		return 0, err
	}
	count := 0
	for _, r := range m.redemptions {
		if r.PromotionID == promotionID && r.RiderID == riderID && r.Status == model.PromotionRedemptionStatusRedeemed {
			count++
		}
	}
	return count, nil
}

func (m *MockPromotionRepo) FindRedemptionByRide(_ context.Context, rideID string) (*model.PromotionRedemption, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := failNext(&m.FailNext); err != nil {
		return nil, err
	}
	if id, ok := m.byRide[rideID]; ok {
		return cloneRedemption(m.redemptions[id]), nil
	}
	return nil, fmt.Errorf("load promotion redemption by ride: %w", repository.ErrNotFound)
}

func (m *MockPromotionRepo) RedeemPromotion(_ context.Context, req repository.RedeemPromotionRequest) (*repository.RedeemPromotionResult, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := failNext(&m.FailNext); err != nil {
		return nil, err
	}
	now := req.Now
	if now.IsZero() {
		now = time.Now().UTC()
	}
	code := model.NormalizePromotionCode(req.Code)
	if req.IdempotencyKey != "" {
		if redemptionID, ok := m.byIdempotency[req.RiderID+"\x00"+req.IdempotencyKey]; ok {
			existing := m.redemptions[redemptionID]
			p := m.promotions[existing.PromotionID]
			if p == nil || model.NormalizePromotionCode(p.Code) != code {
				return nil, fmt.Errorf("%w: idempotency key belongs to another promotion", model.ErrPromotionIdempotencyConflict)
			}
			if existing.RideID == nil || (req.RideID != "" && *existing.RideID != req.RideID) {
				return nil, fmt.Errorf("%w: idempotency key belongs to another ride", model.ErrPromotionIdempotencyConflict)
			}
			return &repository.RedeemPromotionResult{
				Promotion:     clonePromotion(p),
				Redemption:    cloneRedemption(existing),
				BaseFareCents: existing.FareCents,
				DiscountCents: existing.DiscountCents,
				Replayed:      true,
			}, nil
		}
	}
	var promotion *model.Promotion
	for _, p := range m.promotions {
		if model.NormalizePromotionCode(p.Code) == code || p.Slug == model.NormalizePromotionSlug(req.Code) {
			promotion = p
			break
		}
	}
	if promotion == nil {
		return nil, fmt.Errorf("%w: %w", model.ErrPromotionNotFound, repository.ErrNotFound)
	}
	if redemptionID, ok := m.byRide[req.RideID]; ok {
		existing := m.redemptions[redemptionID]
		if existing.PromotionID != promotion.ID {
			return nil, fmt.Errorf("%w: ride already has another promotion", model.ErrPromotionAlreadyApplied)
		}
		return &repository.RedeemPromotionResult{
			Promotion:     clonePromotion(promotion),
			Redemption:    cloneRedemption(existing),
			BaseFareCents: existing.FareCents,
			DiscountCents: existing.DiscountCents,
			Replayed:      true,
		}, nil
	}
	prior := 0
	if promotion.NewRidersOnly {
		prior = m.completedRides[req.RiderID]
	}
	total, riderCount := 0, 0
	for _, r := range m.redemptions {
		if r.PromotionID == promotion.ID && r.Status == model.PromotionRedemptionStatusRedeemed {
			total++
			if r.RiderID == req.RiderID {
				riderCount++
			}
		}
	}
	fare := req.FareCents
	if fare <= 0 {
		fare = 1000
	}
	discount, err := model.EvaluatePromotionDiscount(promotion, model.PromotionEvaluationInput{
		RiderID:             req.RiderID,
		RegionID:            req.RegionID,
		Currency:            req.Currency,
		VehicleType:         req.VehicleType,
		FareCents:           fare,
		PriorCompletedRides: prior,
		TotalRedemptions:    total,
		RiderRedemptions:    riderCount,
		Now:                 now,
	})
	if err != nil {
		return nil, err
	}
	rideID := req.RideID
	redemption := &model.PromotionRedemption{
		ID:             newID(),
		PromotionID:    promotion.ID,
		RiderID:        req.RiderID,
		RideID:         &rideID,
		IdempotencyKey: req.IdempotencyKey,
		DiscountCents:  discount,
		FareCents:      fare,
		Currency:       model.NormalizePromotionCurrency(promotion.Currency),
		Status:         model.PromotionRedemptionStatusRedeemed,
		CreatedAt:      now,
		UpdatedAt:      now,
	}
	m.redemptions[redemption.ID] = redemption
	m.byRide[req.RideID] = redemption.ID
	if req.IdempotencyKey != "" {
		m.byIdempotency[req.RiderID+"\x00"+req.IdempotencyKey] = redemption.ID
	}
	promotion.CurrentUses++
	return &repository.RedeemPromotionResult{
		Promotion:     clonePromotion(promotion),
		Redemption:    cloneRedemption(redemption),
		BaseFareCents: fare,
		DiscountCents: discount,
	}, nil
}

func (m *MockPromotionRepo) CreatePromotion(_ context.Context, p *model.Promotion) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := failNext(&m.FailNext); err != nil {
		return err
	}
	if p == nil {
		return fmt.Errorf("%w: promotion is nil", model.ErrPromotionInvalidConfig)
	}
	for _, existing := range m.promotions {
		if model.NormalizePromotionCode(existing.Code) == model.NormalizePromotionCode(p.Code) {
			return fmt.Errorf("create promotion: %w", repository.ErrConflict)
		}
	}
	if p.ID == "" {
		p.ID = newID()
	}
	now := time.Now().UTC()
	if p.CreatedAt.IsZero() {
		p.CreatedAt = now
	}
	p.UpdatedAt = now
	cp := clonePromotion(p)
	m.promotions[p.ID] = cp
	return nil
}

func (m *MockPromotionRepo) UpdatePromotion(_ context.Context, p *model.Promotion) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := failNext(&m.FailNext); err != nil {
		return err
	}
	existing, ok := m.promotions[p.ID]
	if !ok {
		return fmt.Errorf("update promotion: %w", repository.ErrNotFound)
	}
	cp := clonePromotion(p)
	cp.CreatedAt = existing.CreatedAt
	cp.CurrentUses = existing.CurrentUses
	cp.UpdatedAt = time.Now().UTC()
	m.promotions[p.ID] = cp
	*p = *clonePromotion(cp)
	return nil
}

func (m *MockPromotionRepo) ArchivePromotion(_ context.Context, id string, at time.Time) (*model.Promotion, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := failNext(&m.FailNext); err != nil {
		return nil, err
	}
	p, ok := m.promotions[id]
	if !ok {
		return nil, fmt.Errorf("archive promotion: %w", repository.ErrNotFound)
	}
	if at.IsZero() {
		at = time.Now().UTC()
	}
	p.Active = false
	if p.ArchivedAt == nil {
		t := at.UTC()
		p.ArchivedAt = &t
	}
	p.UpdatedAt = at.UTC()
	return clonePromotion(p), nil
}
