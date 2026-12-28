package testutil

import (
	"context"
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/jmoiron/sqlx"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
)

// MockAdminFeatureRepo is the in-memory region_features operator store used by
// db-less admin feature-flag tests.
type MockAdminFeatureRepo struct {
	mu      sync.Mutex
	rows    map[string]repository.AdminFeatureOverride
	regions map[string]bool
}

func NewMockAdminFeatureRepo() *MockAdminFeatureRepo {
	return &MockAdminFeatureRepo{rows: make(map[string]repository.AdminFeatureOverride)}
}

func (m *MockAdminFeatureRepo) SeedRegion(regionID string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.regions == nil {
		m.regions = make(map[string]bool)
	}
	m.regions[regionID] = true
}

func featureRowKey(featureKey, regionID string) string { return featureKey + "\x00" + regionID }

func (m *MockAdminFeatureRepo) ListRegionFeatures(_ context.Context) ([]repository.AdminFeatureOverride, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]repository.AdminFeatureOverride, 0, len(m.rows))
	for _, row := range m.rows {
		out = append(out, row)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].FeatureKey == out[j].FeatureKey {
			return out[i].RegionID < out[j].RegionID
		}
		return out[i].FeatureKey < out[j].FeatureKey
	})
	return out, nil
}

func (m *MockAdminFeatureRepo) FindRegionFeature(_ context.Context, featureKey, regionID string) (*repository.AdminFeatureOverride, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	row, ok := m.rows[featureRowKey(featureKey, regionID)]
	if !ok {
		return nil, fmt.Errorf("load region feature: %w", repository.ErrNotFound)
	}
	cp := row
	return &cp, nil
}

func (m *MockAdminFeatureRepo) SetRegionFeature(_ context.Context, featureKey, regionID string, enabled bool) (*repository.AdminFeatureOverride, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.regions != nil && !m.regions[regionID] {
		return nil, fmt.Errorf("set region feature: region %q: %w", regionID, repository.ErrNotFound)
	}
	row := repository.AdminFeatureOverride{
		FeatureKey: featureKey, RegionID: regionID, Enabled: enabled, UpdatedAt: time.Now().UTC(),
	}
	m.rows[featureRowKey(featureKey, regionID)] = row
	cp := row
	return &cp, nil
}

func (m *MockAdminFeatureRepo) DeleteRegionFeature(_ context.Context, featureKey, regionID string) (bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	key := featureRowKey(featureKey, regionID)
	if _, ok := m.rows[key]; !ok {
		return false, nil
	}
	delete(m.rows, key)
	return true, nil
}

// MockAuditRepo is a mutex-guarded in-memory append-only audit repository for
// handler/router tests that assert emitted audit rows and cursor pagination.
type MockAuditRepo struct {
	mu      sync.Mutex
	entries []*model.AuditLog
	fail    error
	seq     int
}

func NewMockAuditRepo() *MockAuditRepo {
	return &MockAuditRepo{entries: []*model.AuditLog{}}
}

func (m *MockAuditRepo) SetFail(err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.fail = err
}

func (m *MockAuditRepo) Entries() []model.AuditLog {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]model.AuditLog, 0, len(m.entries))
	for _, e := range m.entries {
		out = append(out, *e)
	}
	return out
}

func (m *MockAuditRepo) Record(_ context.Context, entry *model.AuditLog) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.fail != nil {
		return m.fail
	}
	if entry == nil {
		return fmt.Errorf("audit entry is nil")
	}
	cp := *entry
	if cp.ID == "" {
		m.seq++
		cp.ID = fmt.Sprintf("00000000-0000-0000-0000-%012d", m.seq)
	}
	if cp.CreatedAt.IsZero() {
		cp.CreatedAt = time.Now().UTC()
	}
	md, err := model.SanitizeAuditMetadataJSON(cp.Metadata)
	if err == nil {
		cp.Metadata = md
	}
	m.entries = append(m.entries, &cp)
	entry.ID = cp.ID
	entry.CreatedAt = cp.CreatedAt
	return nil
}

func (m *MockAuditRepo) Insert(ctx context.Context, entry *model.AuditLog) error {
	return m.Record(ctx, entry)
}

func (m *MockAuditRepo) RecordTx(ctx context.Context, _ *sqlx.Tx, entry *model.AuditLog) error {
	return m.Record(ctx, entry)
}
func (m *MockAuditRepo) List(ctx context.Context, filter repository.AuditLogFilter) ([]model.AuditLog, error) {
	page, err := m.ListPage(ctx, filter)
	if err != nil {
		return nil, err
	}
	return page.Entries, nil
}

func (m *MockAuditRepo) ListPage(_ context.Context, filter repository.AuditLogFilter) (repository.AuditLogPage, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	page := repository.AuditLogPage{Entries: []model.AuditLog{}}
	if m.fail != nil {
		return page, m.fail
	}
	limit := filter.Limit
	if limit <= 0 {
		limit = repository.DefaultAuditLogLimit
	}
	if limit > repository.MaxAuditLogLimit {
		limit = repository.MaxAuditLogLimit
	}
	matched := make([]model.AuditLog, 0, len(m.entries))
	for _, e := range m.entries {
		if filter.ActorID != "" && (e.ActorID == nil || *e.ActorID != filter.ActorID) {
			continue
		}
		if filter.Action != "" && e.Action != filter.Action {
			continue
		}
		if filter.ResourceType != "" && e.ResourceType != filter.ResourceType {
			continue
		}
		if filter.ResourceID != "" && e.ResourceID != filter.ResourceID {
			continue
		}
		if filter.RequestID != "" && e.RequestID != filter.RequestID {
			continue
		}
		if filter.Outcome != "" && e.Outcome != filter.Outcome {
			continue
		}
		if !filter.From.IsZero() && e.CreatedAt.Before(filter.From) {
			continue
		}
		if !filter.To.IsZero() && !e.CreatedAt.Before(filter.To) {
			continue
		}
		matched = append(matched, *e)
	}
	sort.Slice(matched, func(i, j int) bool {
		if matched[i].CreatedAt.Equal(matched[j].CreatedAt) {
			return matched[i].ID > matched[j].ID
		}
		return matched[i].CreatedAt.After(matched[j].CreatedAt)
	})
	if filter.Cursor != "" {
		createdAt, id, err := repository.DecodeAdminCursor(filter.Cursor)
		if err != nil {
			return page, repository.ErrInvalidAuditCursor
		}
		filtered := matched[:0]
		for _, e := range matched {
			if e.CreatedAt.After(createdAt) || (e.CreatedAt.Equal(createdAt) && e.ID >= id) {
				continue
			}
			filtered = append(filtered, e)
		}
		matched = filtered
	}
	if len(matched) > limit {
		matched = matched[:limit]
		last := matched[len(matched)-1]
		page.NextCursor = repository.EncodeAdminCursor(last.CreatedAt, last.ID)
	}
	page.Entries = matched
	return page, nil
}

// MockCancellationRepo is a compact in-memory CancellationRepository for
// db-less admin catalog tests.
type MockCancellationRepo struct {
	mu       sync.Mutex
	reasons  []*model.CancellationReason
	policies []*model.CancellationFeePolicy
	RideRepo *MockRideRepo
	seq      int
}

func NewMockCancellationRepo(rideRepo *MockRideRepo) *MockCancellationRepo {
	return &MockCancellationRepo{reasons: []*model.CancellationReason{}, policies: []*model.CancellationFeePolicy{}, RideRepo: rideRepo}
}

func (m *MockCancellationRepo) nextID() string {
	m.seq++
	return newID()
}

func (m *MockCancellationRepo) FindCancellationReason(_ context.Context, code, regionID string, at time.Time) (*model.CancellationReason, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	code = model.NormalizeCancellationReasonCode(code)
	if at.IsZero() {
		at = time.Now().UTC()
	}
	var fallback *model.CancellationReason
	for _, r := range m.reasons {
		if r.Code != code || !model.CancellationReasonEffectiveAt(*r, at) {
			continue
		}
		if r.RegionID == strings.TrimSpace(regionID) {
			cp := *r
			cp.AppliesToStatuses = append(cp.AppliesToStatuses[:0:0], r.AppliesToStatuses...)
			return &cp, nil
		}
		if r.RegionID == "" {
			fallback = r
		}
	}
	if fallback != nil {
		cp := *fallback
		cp.AppliesToStatuses = append(cp.AppliesToStatuses[:0:0], fallback.AppliesToStatuses...)
		return &cp, nil
	}
	if r, ok := model.DefaultCancellationReason(code); ok {
		return r, nil
	}
	return nil, fmt.Errorf("load cancellation reason %q: %w", code, repository.ErrNotFound)
}

func (m *MockCancellationRepo) ListCancellationReasons(_ context.Context, regionID string, at time.Time) ([]model.CancellationReason, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if at.IsZero() {
		at = time.Now().UTC()
	}
	if len(m.reasons) == 0 {
		return model.DefaultCancellationReasons(), nil
	}
	out := []model.CancellationReason{}
	for _, r := range m.reasons {
		if !model.CancellationReasonEffectiveAt(*r, at) {
			continue
		}
		if regionFilter := strings.TrimSpace(regionID); regionFilter != "" && r.RegionID != "" && r.RegionID != regionFilter {
			continue
		}
		out = append(out, *r)
	}
	return out, nil
}

func (m *MockCancellationRepo) ListCancellationFeePolicies(_ context.Context, regionID string, at time.Time) ([]model.CancellationFeePolicy, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if at.IsZero() {
		at = time.Now().UTC()
	}
	out := []model.CancellationFeePolicy{}
	for _, p := range m.policies {
		if strings.TrimSpace(regionID) != "" && p.RegionID != strings.TrimSpace(regionID) {
			continue
		}
		if !model.CancellationPolicyEffectiveAt(*p, at) {
			continue
		}
		out = append(out, *p)
	}
	return out, nil
}

func (m *MockCancellationRepo) CreateCancellationReason(_ context.Context, reason *model.CancellationReason) (*model.CancellationReason, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	r := *reason
	r.Code = model.NormalizeCancellationReasonCode(r.Code)
	r.RegionID = strings.TrimSpace(r.RegionID)
	if r.EffectiveFrom.IsZero() {
		r.EffectiveFrom = time.Now().UTC()
	}
	if err := model.ValidateCancellationReasonConfig(&r); err != nil {
		return nil, err
	}
	for _, existing := range m.reasons {
		if existing.Active && existing.EffectiveTo == nil &&
			existing.Code == r.Code && existing.RegionID == r.RegionID {
			return nil, fmt.Errorf("create cancellation reason: %w", repository.ErrConflict)
		}
	}
	now := time.Now().UTC()
	r.ID = m.nextID()
	r.CreatedAt, r.UpdatedAt = now, now
	m.reasons = append(m.reasons, &r)
	cp := r
	return &cp, nil
}

func (m *MockCancellationRepo) CreateCancellationReasonVersion(ctx context.Context, reason *model.CancellationReason, closeAt time.Time) (*model.CancellationReason, error) {
	m.mu.Lock()
	r := *reason
	r.RegionID = strings.TrimSpace(r.RegionID)
	r.Code = model.NormalizeCancellationReasonCode(r.Code)
	if r.EffectiveFrom.IsZero() {
		r.EffectiveFrom = closeAt
	}
	if r.EffectiveFrom.IsZero() {
		r.EffectiveFrom = time.Now().UTC()
	}
	if err := model.ValidateCancellationReasonConfig(&r); err != nil {
		m.mu.Unlock()
		return nil, err
	}
	for _, existing := range m.reasons {
		if existing.Code == r.Code && existing.RegionID == r.RegionID && existing.Active && existing.EffectiveTo == nil {
			until := closeAt
			if until.IsZero() {
				until = r.EffectiveFrom
			}
			existing.EffectiveTo = &until
		}
	}
	now := time.Now().UTC()
	r.ID = m.nextID()
	r.CreatedAt, r.UpdatedAt = now, now
	m.reasons = append(m.reasons, &r)
	cp := r
	m.mu.Unlock()
	return &cp, nil
}

func (m *MockCancellationRepo) ArchiveCancellationReason(_ context.Context, id string, at time.Time) (*model.CancellationReason, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, r := range m.reasons {
		if r.ID == id && r.Active && r.EffectiveTo == nil {
			if at.IsZero() {
				at = time.Now().UTC()
			}
			t := at.UTC()
			r.Active = false
			r.EffectiveTo = &t
			r.UpdatedAt = t
			cp := *r
			return &cp, nil
		}
	}
	return nil, fmt.Errorf("archive cancellation reason: %w", repository.ErrConflict)
}

func (m *MockCancellationRepo) CreateCancellationFeePolicy(_ context.Context, policy *model.CancellationFeePolicy, closeAt time.Time) (*model.CancellationFeePolicy, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	p := *policy
	if p.EffectiveFrom.IsZero() {
		p.EffectiveFrom = closeAt
	}
	if p.EffectiveFrom.IsZero() {
		p.EffectiveFrom = time.Now().UTC()
	}
	if err := model.ValidateCancellationFeePolicy(&p); err != nil {
		return nil, err
	}
	until := closeAt
	if until.IsZero() {
		until = p.EffectiveFrom
	}
	for _, existing := range m.policies {
		if existing.RegionID == p.RegionID && existing.Code == p.Code &&
			existing.ReasonCode == p.ReasonCode && existing.LiableParty == p.LiableParty &&
			existing.EffectiveTo == nil {
			t := until
			existing.EffectiveTo = &t
		}
	}
	now := time.Now().UTC()
	p.ID = m.nextID()
	p.CreatedAt, p.UpdatedAt = now, now
	m.policies = append(m.policies, &p)
	cp := p
	return &cp, nil
}

func (m *MockCancellationRepo) ArchiveCancellationFeePolicy(_ context.Context, id string, at time.Time) (*model.CancellationFeePolicy, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, p := range m.policies {
		if p.ID == id && p.EffectiveTo == nil {
			if at.IsZero() {
				at = time.Now().UTC()
			}
			t := at.UTC()
			p.EffectiveTo = &t
			p.UpdatedAt = t
			cp := *p
			return &cp, nil
		}
	}
	return nil, fmt.Errorf("archive cancellation fee policy: %w", repository.ErrConflict)
}

func (m *MockCancellationRepo) CancelRideAtomic(ctx context.Context, req repository.CancelRideRequest) (*repository.CancelRideResult, error) {
	if m.RideRepo == nil {
		return nil, fmt.Errorf("cancel ride atomic: ride repository is not configured")
	}
	ride, err := m.RideRepo.FindByID(req.RideID)
	if err != nil {
		return nil, err
	}
	if ride.Status == "cancelled" {
		return &repository.CancelRideResult{Ride: ride, AlreadyCancelled: true}, nil
	}
	reason, err := m.FindCancellationReason(ctx, req.ReasonCode, "", req.Now)
	if err != nil {
		return nil, err
	}
	if req.AdminOverride {
		if verr := model.ValidateCancellationReasonForCancel(reason, "", ride.Status, req.Now, false); verr != nil {
			return nil, verr
		}
	} else if verr := model.ValidateCancellationReasonForCancel(reason, req.Actor, ride.Status, req.Now, true); verr != nil {
		return nil, verr
	}
	now := req.Now
	if now.IsZero() {
		now = time.Now().UTC()
	}
	updated, err := m.RideRepo.UpdateRideStatusFrom(req.RideID, req.ExpectedFrom, "cancelled", &now)
	if err != nil {
		return nil, err
	}
	if !updated {
		return nil, fmt.Errorf("cancel ride atomic: %w", repository.ErrConflict)
	}
	ride, err = m.RideRepo.FindByID(req.RideID)
	if err != nil {
		return nil, err
	}
	ride.CancelledBy = req.Actor
	ride.CancellationReasonCode = reason.Code
	ride.CancellationReasonLabel = reason.Label
	ride.CancellationNote = strings.TrimSpace(req.Note)
	ride.CancellationFeeCents = 0
	ride.CancellationAssessedAt = &now
	return &repository.CancelRideResult{
		Ride: ride, Reason: reason, Free: true, WaiverReason: model.CancellationWaiverNoPolicy,
	}, nil
}

// Compile-time interface assertions.
var (
	_ repository.AdminFeatureRepository = (*MockAdminFeatureRepo)(nil)
	_ repository.AuditRepository        = (*MockAuditRepo)(nil)
	_ repository.CancellationRepository = (*MockCancellationRepo)(nil)
)

func cloneUserForAdmin(u *model.User) *model.User {
	cp := *u
	cp.PasswordHash = ""
	return &cp
}

func (m *MockUserRepo) ListUsersForAdmin(_ context.Context, filter repository.AdminUserFilter) (repository.AdminUserPage, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	page := repository.AdminUserPage{Users: []model.User{}}
	limit := filter.Limit
	if limit <= 0 {
		limit = repository.DefaultAdminPageLimit
	}
	if limit > repository.MaxAdminPageLimit {
		limit = repository.MaxAdminPageLimit
	}
	var cursorAt time.Time
	var cursorID string
	if filter.Cursor != "" {
		createdAt, id, err := repository.DecodeAdminCursor(filter.Cursor)
		if err != nil {
			return page, err
		}
		cursorAt, cursorID = createdAt, id
	}
	matched := make([]*model.User, 0, len(m.users))
	for _, u := range m.users {
		if filter.Role != "" && u.Role != filter.Role {
			continue
		}
		if filter.Status != "" && u.Status != filter.Status {
			continue
		}
		if filter.Email != "" && !strings.EqualFold(u.Email, filter.Email) {
			continue
		}
		if !cursorAt.IsZero() && (u.CreatedAt.After(cursorAt) || (u.CreatedAt.Equal(cursorAt) && u.ID >= cursorID)) {
			continue
		}
		matched = append(matched, u)
	}
	sort.Slice(matched, func(i, j int) bool {
		if matched[i].CreatedAt.Equal(matched[j].CreatedAt) {
			return matched[i].ID > matched[j].ID
		}
		return matched[i].CreatedAt.After(matched[j].CreatedAt)
	})
	if len(matched) > limit {
		matched = matched[:limit]
		last := matched[len(matched)-1]
		page.NextCursor = repository.EncodeAdminCursor(last.CreatedAt, last.ID)
	}
	for _, u := range matched {
		page.Users = append(page.Users, *cloneUserForAdmin(u))
	}
	return page, nil
}

func (m *MockUserRepo) FindAdminUserByID(_ context.Context, id string) (*model.User, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	u, ok := m.users[id]
	if !ok {
		return nil, fmt.Errorf("load user: %w", repository.ErrNotFound)
	}
	return cloneUserForAdmin(u), nil
}

func (m *MockUserRepo) UpdateAdminUserStatus(_ context.Context, id, status string, expectedVersion *int64) (*model.User, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	u, ok := m.users[id]
	if !ok {
		return nil, fmt.Errorf("load user: %w", repository.ErrNotFound)
	}
	if expectedVersion != nil && u.Version != *expectedVersion {
		return nil, fmt.Errorf("update admin user status: %w: %w", repository.ErrStaleVersion, repository.ErrConflict)
	}
	u.Status = status
	u.UpdatedAt = time.Now().UTC()
	u.Version++
	return cloneUserForAdmin(u), nil
}

func (m *MockUserRepo) UpdateAdminUserVerification(_ context.Context, id string, emailVerified, phoneVerified *bool, expectedVersion *int64) (*model.User, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	u, ok := m.users[id]
	if !ok {
		return nil, fmt.Errorf("load user: %w", repository.ErrNotFound)
	}
	if expectedVersion != nil && u.Version != *expectedVersion {
		return nil, fmt.Errorf("update admin user verification: %w: %w", repository.ErrStaleVersion, repository.ErrConflict)
	}
	if emailVerified != nil {
		u.EmailVerified = *emailVerified
	}
	if phoneVerified != nil {
		u.PhoneVerified = *phoneVerified
	}
	u.UpdatedAt = time.Now().UTC()
	u.Version++
	return cloneUserForAdmin(u), nil
}

func (m *MockRideRepo) ListRidesForAdmin(_ context.Context, filter repository.AdminRideFilter) (repository.AdminRidePage, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := failNext(&m.FailNext); err != nil {
		return repository.AdminRidePage{}, err
	}
	page := repository.AdminRidePage{Rides: []model.Ride{}}
	limit := filter.Limit
	if limit <= 0 {
		limit = repository.DefaultAdminPageLimit
	}
	if limit > repository.MaxAdminPageLimit {
		limit = repository.MaxAdminPageLimit
	}
	var cursorAt time.Time
	var cursorID string
	if filter.Cursor != "" {
		createdAt, id, err := repository.DecodeAdminCursor(filter.Cursor)
		if err != nil {
			return page, err
		}
		cursorAt, cursorID = createdAt, id
	}
	matched := make([]*model.Ride, 0, len(m.rides))
	for _, r := range m.rides {
		if filter.Status != "" && r.Status != filter.Status {
			continue
		}
		if filter.RegionID != "" && (r.FareRegionID == nil || *r.FareRegionID != filter.RegionID) {
			continue
		}
		if filter.RiderID != "" && r.RiderID != filter.RiderID {
			continue
		}
		if filter.DriverID != "" && (r.DriverID == nil || *r.DriverID != filter.DriverID) {
			continue
		}
		if !filter.From.IsZero() && r.CreatedAt.Before(filter.From) {
			continue
		}
		if !filter.To.IsZero() && !r.CreatedAt.Before(filter.To) {
			continue
		}
		if !cursorAt.IsZero() && (r.CreatedAt.After(cursorAt) || (r.CreatedAt.Equal(cursorAt) && r.ID >= cursorID)) {
			continue
		}
		matched = append(matched, r)
	}
	sort.Slice(matched, func(i, j int) bool {
		if matched[i].CreatedAt.Equal(matched[j].CreatedAt) {
			return matched[i].ID > matched[j].ID
		}
		return matched[i].CreatedAt.After(matched[j].CreatedAt)
	})
	if len(matched) > limit {
		matched = matched[:limit]
		last := matched[len(matched)-1]
		page.NextCursor = repository.EncodeAdminCursor(last.CreatedAt, last.ID)
	}
	for _, r := range matched {
		cp := *r
		page.Rides = append(page.Rides, cp)
	}
	return page, nil
}

func (m *MockPaymentDomainRepo) ListPaymentsForAdmin(_ context.Context, filter repository.AdminPaymentFilter) (repository.AdminPaymentPage, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	page := repository.AdminPaymentPage{Payments: []model.Payment{}}
	limit := filter.Limit
	if limit <= 0 {
		limit = repository.DefaultAdminPageLimit
	}
	if limit > repository.MaxAdminPageLimit {
		limit = repository.MaxAdminPageLimit
	}
	var cursorAt time.Time
	var cursorID string
	if filter.Cursor != "" {
		createdAt, id, err := repository.DecodeAdminCursor(filter.Cursor)
		if err != nil {
			return page, err
		}
		cursorAt, cursorID = createdAt, id
	}
	matched := make([]*model.Payment, 0, len(m.payments))
	for _, p := range m.payments {
		if filter.Status != "" && p.Status != filter.Status {
			continue
		}
		if filter.Kind != "" && p.Kind != filter.Kind {
			continue
		}
		if filter.RideID != "" && p.RideID != filter.RideID {
			continue
		}
		if filter.RiderID != "" && p.RiderID != filter.RiderID {
			continue
		}
		if !filter.From.IsZero() && p.CreatedAt.Before(filter.From) {
			continue
		}
		if !filter.To.IsZero() && !p.CreatedAt.Before(filter.To) {
			continue
		}
		if !cursorAt.IsZero() && (p.CreatedAt.After(cursorAt) || (p.CreatedAt.Equal(cursorAt) && p.ID >= cursorID)) {
			continue
		}
		matched = append(matched, p)
	}
	sort.Slice(matched, func(i, j int) bool {
		if matched[i].CreatedAt.Equal(matched[j].CreatedAt) {
			return matched[i].ID > matched[j].ID
		}
		return matched[i].CreatedAt.After(matched[j].CreatedAt)
	})
	if len(matched) > limit {
		matched = matched[:limit]
		last := matched[len(matched)-1]
		page.NextCursor = repository.EncodeAdminCursor(last.CreatedAt, last.ID)
	}
	for _, p := range matched {
		page.Payments = append(page.Payments, *clonePayment(p))
	}
	return page, nil
}

func (m *MockPaymentDomainRepo) ListPaymentWebhooksForAdmin(_ context.Context, filter repository.AdminWebhookFilter) (repository.AdminWebhookPage, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	page := repository.AdminWebhookPage{Events: []model.PaymentWebhookEvent{}}
	limit := filter.Limit
	if limit <= 0 {
		limit = repository.DefaultAdminPageLimit
	}
	if limit > repository.MaxAdminPageLimit {
		limit = repository.MaxAdminPageLimit
	}
	var cursorAt time.Time
	var cursorID string
	if filter.Cursor != "" {
		createdAt, id, err := repository.DecodeAdminCursor(filter.Cursor)
		if err != nil {
			return page, err
		}
		cursorAt, cursorID = createdAt, id
	}
	matched := make([]*model.PaymentWebhookEvent, 0, len(m.webhooks))
	for _, e := range m.webhooks {
		if filter.Provider != "" && e.Provider != filter.Provider {
			continue
		}
		if filter.Status != "" && e.Status != filter.Status {
			continue
		}
		if !filter.From.IsZero() && e.ReceivedAt.Before(filter.From) {
			continue
		}
		if !filter.To.IsZero() && !e.ReceivedAt.Before(filter.To) {
			continue
		}
		if !cursorAt.IsZero() && (e.ReceivedAt.After(cursorAt) || (e.ReceivedAt.Equal(cursorAt) && e.ID >= cursorID)) {
			continue
		}
		matched = append(matched, e)
	}
	sort.Slice(matched, func(i, j int) bool {
		if matched[i].ReceivedAt.Equal(matched[j].ReceivedAt) {
			return matched[i].ID > matched[j].ID
		}
		return matched[i].ReceivedAt.After(matched[j].ReceivedAt)
	})
	if len(matched) > limit {
		matched = matched[:limit]
		last := matched[len(matched)-1]
		page.NextCursor = repository.EncodeAdminCursor(last.ReceivedAt, last.ID)
	}
	for _, e := range matched {
		page.Events = append(page.Events, *cloneWebhook(e))
	}
	return page, nil
}

func (m *MockPaymentDomainRepo) ListReconciliationForAdmin(_ context.Context, filter repository.AdminReconciliationFilter) (repository.AdminReconciliationPage, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	page := repository.AdminReconciliationPage{Records: []model.PaymentReconciliationRecord{}}
	limit := filter.Limit
	if limit <= 0 {
		limit = repository.DefaultAdminPageLimit
	}
	if limit > repository.MaxAdminPageLimit {
		limit = repository.MaxAdminPageLimit
	}
	var cursorAt time.Time
	var cursorID string
	if filter.Cursor != "" {
		createdAt, id, err := repository.DecodeAdminCursor(filter.Cursor)
		if err != nil {
			return page, err
		}
		cursorAt, cursorID = createdAt, id
	}
	matched := make([]*model.PaymentReconciliationRecord, 0, len(m.recon))
	for _, r := range m.recon {
		if filter.Provider != "" && r.Provider != filter.Provider {
			continue
		}
		if filter.BatchID != "" && r.BatchID != filter.BatchID {
			continue
		}
		if filter.Outcome != "" && r.Outcome != filter.Outcome {
			continue
		}
		if !cursorAt.IsZero() && (r.CreatedAt.After(cursorAt) || (r.CreatedAt.Equal(cursorAt) && r.ID >= cursorID)) {
			continue
		}
		matched = append(matched, r)
	}
	sort.Slice(matched, func(i, j int) bool {
		if matched[i].CreatedAt.Equal(matched[j].CreatedAt) {
			return matched[i].ID > matched[j].ID
		}
		return matched[i].CreatedAt.After(matched[j].CreatedAt)
	})
	if len(matched) > limit {
		matched = matched[:limit]
		last := matched[len(matched)-1]
		page.NextCursor = repository.EncodeAdminCursor(last.CreatedAt, last.ID)
	}
	for _, r := range matched {
		page.Records = append(page.Records, *cloneRecon(r))
	}
	return page, nil
}

func (m *MockPromotionRepo) ListPromotionsForAdmin(_ context.Context, filter repository.AdminPromotionFilter) (repository.AdminPromotionPage, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	page := repository.AdminPromotionPage{Promotions: []model.Promotion{}}
	limit := filter.Limit
	if limit <= 0 {
		limit = repository.DefaultAdminPageLimit
	}
	if limit > repository.MaxAdminPageLimit {
		limit = repository.MaxAdminPageLimit
	}
	var cursorAt time.Time
	var cursorID string
	if filter.Cursor != "" {
		createdAt, id, err := repository.DecodeAdminCursor(filter.Cursor)
		if err != nil {
			return page, err
		}
		cursorAt, cursorID = createdAt, id
	}
	matched := make([]*model.Promotion, 0, len(m.promotions))
	for _, p := range m.promotions {
		if filter.RegionID != "" && p.RegionID != filter.RegionID {
			continue
		}
		if filter.Code != "" && !strings.EqualFold(p.Code, filter.Code) {
			continue
		}
		if filter.Active != nil && p.Active != *filter.Active {
			continue
		}
		if !cursorAt.IsZero() && (p.CreatedAt.After(cursorAt) || (p.CreatedAt.Equal(cursorAt) && p.ID >= cursorID)) {
			continue
		}
		matched = append(matched, p)
	}
	sort.Slice(matched, func(i, j int) bool {
		if matched[i].CreatedAt.Equal(matched[j].CreatedAt) {
			return matched[i].ID > matched[j].ID
		}
		return matched[i].CreatedAt.After(matched[j].CreatedAt)
	})
	if len(matched) > limit {
		matched = matched[:limit]
		last := matched[len(matched)-1]
		page.NextCursor = repository.EncodeAdminCursor(last.CreatedAt, last.ID)
	}
	for _, p := range matched {
		page.Promotions = append(page.Promotions, *clonePromotion(p))
	}
	return page, nil
}

var (
	_ repository.AdminUserRepository       = (*MockUserRepo)(nil)
	_ repository.AdminRideLister           = (*MockRideRepo)(nil)
	_ repository.AdminPaymentLister        = (*MockPaymentDomainRepo)(nil)
	_ repository.AdminWebhookLister        = (*MockPaymentDomainRepo)(nil)
	_ repository.AdminReconciliationLister = (*MockPaymentDomainRepo)(nil)
	_ repository.AdminPromotionRepository  = (*MockPromotionRepo)(nil)
)
