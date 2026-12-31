package testutil

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
)

// MockPaymentMethodRepo is the in-memory rider payment-method store used by
// db-less harnesses. It mirrors the production repository's rider scoping and
// newest-first ordering.
type MockPaymentMethodRepo struct {
	mu       sync.Mutex
	methods  map[string]*model.PaymentMethod
	order    []string
	failNext error
	inUse    func(id string) bool
}

func NewMockPaymentMethodRepo() *MockPaymentMethodRepo {
	return &MockPaymentMethodRepo{methods: make(map[string]*model.PaymentMethod)}
}

func (m *MockPaymentMethodRepo) SetFailNext(err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.failNext = err
}

// SetInUseChecker lets a harness mirror the production DELETE conflict when an
// active/failed ride still references a method.
func (m *MockPaymentMethodRepo) SetInUseChecker(fn func(id string) bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.inUse = fn
}

func (m *MockPaymentMethodRepo) takeFailLocked() error {
	err := m.failNext
	m.failNext = nil
	return err
}

func cloneIntPtr(p *int) *int {
	if p == nil {
		return nil
	}
	v := *p
	return &v
}

func cloneStringPtr(p *string) *string {
	if p == nil {
		return nil
	}
	v := *p
	return &v
}

func (m *MockPaymentMethodRepo) ListByRider(riderID string) ([]model.PaymentMethod, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := m.takeFailLocked(); err != nil {
		return nil, err
	}
	out := make([]model.PaymentMethod, 0)
	for i := len(m.order) - 1; i >= 0; i-- {
		pm := m.methods[m.order[i]]
		if pm != nil && pm.RiderID == riderID {
			out = append(out, *pm)
		}
	}
	return out, nil
}

func (m *MockPaymentMethodRepo) CreatePaymentMethod(riderID string, pm *model.PaymentMethod) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := m.takeFailLocked(); err != nil {
		return err
	}
	stored := &model.PaymentMethod{
		ID:         newID(),
		RiderID:    riderID,
		MethodType: pm.MethodType,
		Brand:      pm.Brand,
		Last4:      pm.Last4,
		ExpMonth:   cloneIntPtr(pm.ExpMonth),
		ExpYear:    cloneIntPtr(pm.ExpYear),
		CreatedAt:  time.Now(),
		IsDefault:  false,
	}
	m.methods[stored.ID] = stored
	m.order = append(m.order, stored.ID)
	pm.ID = stored.ID
	pm.RiderID = riderID
	pm.CreatedAt = stored.CreatedAt
	pm.IsDefault = false
	return nil
}

func (m *MockPaymentMethodRepo) DeletePaymentMethod(riderID, id string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := m.takeFailLocked(); err != nil {
		return err
	}
	pm, ok := m.methods[id]
	if !ok || pm.RiderID != riderID {
		return fmt.Errorf("delete payment method: %w", repository.ErrNotFound)
	}
	if m.inUse != nil && m.inUse(id) {
		return fmt.Errorf("delete payment method: %w: payment method is used by a ride", repository.ErrConflict)
	}
	delete(m.methods, id)
	for i, existing := range m.order {
		if existing == id {
			m.order = append(m.order[:i], m.order[i+1:]...)
			break
		}
	}
	return nil
}

func (m *MockPaymentMethodRepo) FindByRiderAndID(riderID, id string) (*model.PaymentMethod, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := m.takeFailLocked(); err != nil {
		return nil, err
	}
	pm, ok := m.methods[id]
	if !ok || pm.RiderID != riderID {
		return nil, fmt.Errorf("load payment method: %w", repository.ErrNotFound)
	}
	cp := *pm
	cp.ExpMonth = cloneIntPtr(pm.ExpMonth)
	cp.ExpYear = cloneIntPtr(pm.ExpYear)
	return &cp, nil
}

func (m *MockPaymentMethodRepo) SetDefaultPaymentMethod(riderID, id string) (*model.PaymentMethod, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := m.takeFailLocked(); err != nil {
		return nil, err
	}
	pm, ok := m.methods[id]
	if !ok || pm.RiderID != riderID {
		return nil, fmt.Errorf("set default payment method: %w", repository.ErrNotFound)
	}
	if !pm.IsDefault {
		for _, existing := range m.methods {
			if existing.RiderID == riderID && existing.IsDefault {
				existing.IsDefault = false
			}
		}
		pm.IsDefault = true
	}
	cp := *pm
	cp.ExpMonth = cloneIntPtr(pm.ExpMonth)
	cp.ExpYear = cloneIntPtr(pm.ExpYear)
	return &cp, nil
}

// MockPaymentAttemptRepo is the in-memory durable payment-attempt store. It
// mirrors the production CAS rules (one active attempt per ride, stale
// processing reclaim reuses the same key, terminal finalize updates the ride
// conditionally) and lets tests inject persistence failures.
type MockPaymentAttemptRepo struct {
	mu           sync.Mutex
	rideRepo     *MockRideRepo
	domain       *MockPaymentDomainRepo
	attempts     map[string]*model.PaymentAttempt
	kinds        map[string]string
	order        []string
	failNext     error
	failFinalize error
}

func NewMockPaymentAttemptRepo(rideRepo *MockRideRepo) *MockPaymentAttemptRepo {
	return &MockPaymentAttemptRepo{
		rideRepo: rideRepo,
		attempts: make(map[string]*model.PaymentAttempt),
		kinds:    make(map[string]string),
	}
}

// SetPaymentDomainRepository links an in-memory payment domain store so
// cancellation_fee attempts update their own obligation instead of the ride's
// fare payment_status projection.
func (m *MockPaymentAttemptRepo) SetPaymentDomainRepository(domain *MockPaymentDomainRepo) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.domain = domain
}

func (m *MockPaymentAttemptRepo) SetFailNext(err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.failNext = err
}

func (m *MockPaymentAttemptRepo) SetFailNextFinalize(err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.failFinalize = err
}

func cloneAttempt(a *model.PaymentAttempt) *model.PaymentAttempt {
	cp := *a
	cp.PaymentMethodID = cloneStringPtr(a.PaymentMethodID)
	cp.PaymentID = cloneStringPtr(a.PaymentID)
	if a.FinishedAt != nil {
		t := *a.FinishedAt
		cp.FinishedAt = &t
	}
	return &cp
}

func (m *MockPaymentAttemptRepo) ClaimAttempt(ctx context.Context, req repository.ClaimAttemptRequest) (*model.PaymentAttempt, error) {
	kind := strings.TrimSpace(req.Kind)
	if kind == "" {
		kind = model.PaymentKindRideFare
	}
	methodType := ""
	if kind == model.PaymentKindRideFare && m.rideRepo != nil {
		if ride, err := m.rideRepo.FindByID(req.RideID); err == nil {
			if ride.PaymentStatus == model.PaymentStatusPaid {
				return nil, repository.ErrPaymentAttemptConflict
			}
			if ride.PaymentMethodID != nil {
				req.PaymentMethodID = cloneStringPtr(ride.PaymentMethodID)
			}
			methodType = ride.PaymentMethodType
			if req.RiderID == "" {
				req.RiderID = ride.RiderID
			}
		}
	}
	m.mu.Lock()
	domain := m.domain
	m.mu.Unlock()
	var payment *model.Payment
	if domain != nil {
		var err error
		payment, err = domain.EnsureRideObligation(ctx, repository.EnsurePaymentRequest{
			RideID: req.RideID, RiderID: req.RiderID, PaymentMethodID: req.PaymentMethodID,
			MethodType: methodType, Kind: kind, AmountCents: req.AmountCents, Currency: req.Currency,
		})
		if err != nil {
			return nil, err
		}
		if payment != nil && payment.Status == model.PaymentDomainStatusPaid {
			return nil, repository.ErrPaymentAttemptConflict
		}
		if kind != model.PaymentKindRideFare && req.PaymentMethodID == nil && payment != nil {
			req.PaymentMethodID = cloneStringPtr(payment.PaymentMethodID)
		}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := m.takeFailLocked(); err != nil {
		return nil, err
	}
	now := time.Now()
	for i := len(m.order) - 1; i >= 0; i-- {
		a := m.attempts[m.order[i]]
		if a == nil || a.RideID != req.RideID || m.kinds[a.ID] != kind {
			continue
		}
		if a.Status != model.PaymentAttemptStatusPending && a.Status != model.PaymentAttemptStatusProcessing {
			continue
		}
		if a.Status == model.PaymentAttemptStatusPending {
			a.Status = model.PaymentAttemptStatusProcessing
			a.StartedAt = now
			return cloneAttempt(a), nil
		}
		if !req.StaleBefore.IsZero() && !a.StartedAt.After(req.StaleBefore) {
			a.StartedAt = now
			return cloneAttempt(a), nil
		}
		return nil, repository.ErrPaymentAttemptInProgress
	}
	id := newID()
	var paymentID *string
	if payment != nil {
		pid := payment.ID
		paymentID = &pid
	}
	a := &model.PaymentAttempt{
		ID:                     id,
		PaymentID:              paymentID,
		RideID:                 req.RideID,
		RiderID:                req.RiderID,
		PaymentMethodID:        cloneStringPtr(req.PaymentMethodID),
		Status:                 model.PaymentAttemptStatusProcessing,
		AmountCents:            req.AmountCents,
		Currency:               req.Currency,
		ProviderIdempotencyKey: "pay_" + id,
		CreatedAt:              now,
		StartedAt:              now,
	}
	m.attempts[id] = a
	m.kinds[id] = kind
	m.order = append(m.order, id)
	return cloneAttempt(a), nil
}

func (m *MockPaymentAttemptRepo) FinalizeAttempt(_ context.Context, req repository.FinalizeAttemptRequest) (*model.PaymentAttempt, error) {
	m.mu.Lock()
	if err := m.takeFailFinalizeLocked(); err != nil {
		m.mu.Unlock()
		return nil, err
	}
	a, ok := m.attempts[req.AttemptID]
	if !ok {
		m.mu.Unlock()
		return nil, fmt.Errorf("finalize payment attempt: %w: %w", repository.ErrNotFound, errors.New("missing attempt"))
	}
	if a.Status != model.PaymentAttemptStatusProcessing {
		m.mu.Unlock()
		return nil, fmt.Errorf("finalize payment attempt: %w", repository.ErrPaymentAttemptConflict)
	}
	at := req.FinishedAt
	if at.IsZero() {
		at = time.Now()
	}
	a.Status = req.Status
	a.ProviderChargeID = req.ProviderChargeID
	a.FailureCode = req.FailureCode
	if req.Status == model.PaymentAttemptStatusFailed {
		a.FailureCode = model.NormalizePaymentFailureCode(req.FailureCode)
	}
	a.FailureDetail = req.FailureDetail
	a.FinishedAt = &at
	out := cloneAttempt(a)
	rideRepo := m.rideRepo
	domain := m.domain
	kind := m.kinds[a.ID]
	if kind == "" {
		kind = model.PaymentKindRideFare
	}
	paymentID := cloneStringPtr(a.PaymentID)
	methodID := cloneStringPtr(a.PaymentMethodID)
	rideID := a.RideID
	status := a.Status
	m.mu.Unlock()

	reason := ""
	if status == model.PaymentAttemptStatusFailed {
		reason = model.NormalizePaymentFailureCode(req.FailureCode)
	}
	if domain != nil && paymentID != nil && *paymentID != "" && kind != model.PaymentKindRideFare {
		domain.ApplyAttemptOutcome(*paymentID, status, reason, at)
		return out, nil
	}
	if rideRepo != nil {
		if err := rideRepo.applyAttemptFinalization(rideID, methodID, ridePaymentStatus(status), reason, at); err != nil {
			return nil, err
		}
	}
	if domain != nil && paymentID != nil && *paymentID != "" {
		domain.ApplyAttemptOutcome(*paymentID, status, reason, at)
	}
	return out, nil
}

func ridePaymentStatus(attemptStatus string) string {
	if attemptStatus == model.PaymentAttemptStatusPaid {
		return model.PaymentStatusPaid
	}
	return model.PaymentStatusFailed
}

func (m *MockPaymentAttemptRepo) takeFailLocked() error {
	err := m.failNext
	m.failNext = nil
	return err
}

func (m *MockPaymentAttemptRepo) takeFailFinalizeLocked() error {
	err := m.failFinalize
	m.failFinalize = nil
	return err
}

func (m *MockPaymentAttemptRepo) FindAttemptsByRide(_ context.Context, rideID string) ([]model.PaymentAttempt, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]model.PaymentAttempt, 0)
	for i := len(m.order) - 1; i >= 0; i-- {
		a := m.attempts[m.order[i]]
		if a != nil && a.RideID == rideID {
			out = append(out, *cloneAttempt(a))
		}
	}
	return out, nil
}

func (m *MockPaymentAttemptRepo) LatestAttempt(_ context.Context, rideID string) (*model.PaymentAttempt, error) {
	attempts, err := m.FindAttemptsByRide(context.Background(), rideID)
	if err != nil {
		return nil, err
	}
	if len(attempts) == 0 {
		return nil, fmt.Errorf("load latest payment attempt: %w", repository.ErrNotFound)
	}
	cp := attempts[0]
	return &cp, nil
}

func (m *MockPaymentAttemptRepo) HasActiveAttempt(rideID string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, a := range m.attempts {
		if a.RideID == rideID && (a.Status == model.PaymentAttemptStatusPending || a.Status == model.PaymentAttemptStatusProcessing) {
			return true
		}
	}
	return false
}

func (m *MockPaymentAttemptRepo) HasActiveAttemptForMethod(methodID string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, a := range m.attempts {
		if a.PaymentMethodID != nil && *a.PaymentMethodID == methodID &&
			(a.Status == model.PaymentAttemptStatusPending || a.Status == model.PaymentAttemptStatusProcessing) {
			return true
		}
	}
	return false
}

// MockPreferencesRepo is the in-memory rider preferences store.
type MockPreferencesRepo struct {
	mu       sync.Mutex
	values   map[string]json.RawMessage
	versions map[string]int64
	failNext error
}

func NewMockPreferencesRepo() *MockPreferencesRepo {
	return &MockPreferencesRepo{
		values:   make(map[string]json.RawMessage),
		versions: make(map[string]int64),
	}
}

func (m *MockPreferencesRepo) SetFailNext(err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.failNext = err
}

func (m *MockPreferencesRepo) takeFailLocked() error {
	err := m.failNext
	m.failNext = nil
	return err
}

func normalizePreferences(raw json.RawMessage) (json.RawMessage, error) {
	var obj map[string]any
	if err := json.Unmarshal(raw, &obj); err != nil {
		return nil, err
	}
	if obj == nil {
		obj = map[string]any{}
	}
	out, err := json.Marshal(obj)
	if err != nil {
		return nil, err
	}
	return json.RawMessage(out), nil
}

func (m *MockPreferencesRepo) Get(userID string) (json.RawMessage, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := m.takeFailLocked(); err != nil {
		return nil, err
	}
	raw, ok := m.values[userID]
	if !ok || len(raw) == 0 {
		return json.RawMessage(`{}`), nil
	}
	return append(json.RawMessage(nil), raw...), nil
}

func (m *MockPreferencesRepo) Upsert(userID string, preferences json.RawMessage) (json.RawMessage, error) {
	raw, _, err := m.UpsertIfVersion(userID, preferences, nil)
	return raw, err
}

func (m *MockPreferencesRepo) GetWithVersion(userID string) (json.RawMessage, int64, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := m.takeFailLocked(); err != nil {
		return nil, 0, err
	}
	raw, ok := m.values[userID]
	if !ok || len(raw) == 0 {
		return json.RawMessage(`{}`), 0, nil
	}
	return append(json.RawMessage(nil), raw...), m.versions[userID], nil
}

func (m *MockPreferencesRepo) UpsertIfVersion(userID string, preferences json.RawMessage, expectedVersion *int64) (json.RawMessage, int64, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := m.takeFailLocked(); err != nil {
		return nil, 0, err
	}
	if expectedVersion != nil && m.versions[userID] != *expectedVersion {
		return nil, 0, fmt.Errorf("upsert rider preferences: %w: %w", repository.ErrStaleVersion, repository.ErrConflict)
	}
	normalized, err := normalizePreferences(preferences)
	if err != nil {
		return nil, 0, err
	}
	m.values[userID] = append(json.RawMessage(nil), normalized...)
	m.versions[userID]++
	return append(json.RawMessage(nil), normalized...), m.versions[userID], nil
}

// MockTipRepo is the in-memory idempotent ride-tip store. It validates the
// same ride/status/payment-method rules as the production transaction using
// the shared in-memory ride and payment-method repositories.
type MockTipRepo struct {
	mu          sync.Mutex
	rideRepo    repository.RideRepository
	paymentRepo repository.PaymentMethodRepository
	tips        map[string]*model.RideTip
	failNext    error
}

func NewMockTipRepo(rideRepo repository.RideRepository, paymentRepo repository.PaymentMethodRepository) *MockTipRepo {
	return &MockTipRepo{
		rideRepo:    rideRepo,
		paymentRepo: paymentRepo,
		tips:        make(map[string]*model.RideTip),
	}
}

func (m *MockTipRepo) SetFailNext(err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.failNext = err
}

func (m *MockTipRepo) takeFail() error {
	m.mu.Lock()
	defer m.mu.Unlock()
	err := m.failNext
	m.failNext = nil
	return err
}

func (m *MockTipRepo) CreateTip(tip *model.RideTip) (*model.RideTip, bool, error) {
	if err := m.takeFail(); err != nil {
		return nil, false, err
	}
	if m.rideRepo == nil {
		return nil, false, fmt.Errorf("load ride for tip: %w", repository.ErrNotFound)
	}
	ride, err := m.rideRepo.FindByID(tip.RideID)
	if err != nil {
		return nil, false, err
	}
	if ride.RiderID != tip.RiderID {
		return nil, false, fmt.Errorf("load ride for tip: %w", repository.ErrNotFound)
	}
	if ride.Status != "completed" {
		return nil, false, fmt.Errorf("tip ride status %q: %w", ride.Status, repository.ErrConflict)
	}
	if ride.PaymentMethodType == model.PaymentMethodTypeCash {
		return nil, false, fmt.Errorf("create ride tip: cash rides cannot accept tips: %w: %w",
			repository.ErrConflict, repository.ErrCashPaymentOperationDenied)
	}
	// Replay/duplicate FIRST (mirrors TipRepo.CreateTip): return the stored
	// tip before validating a newly supplied payment method.
	m.mu.Lock()
	if existing, ok := m.tips[tip.RideID]; ok {
		cp := *existing
		m.mu.Unlock()
		return &cp, false, nil
	}
	m.mu.Unlock()

	var paymentMethodID *string
	if tip.PaymentMethodID != nil && *tip.PaymentMethodID != "" {
		if m.paymentRepo == nil {
			return nil, false, fmt.Errorf("check tip payment method: %w", repository.ErrPaymentMethodNotFound)
		}
		methods, lerr := m.paymentRepo.ListByRider(tip.RiderID)
		if lerr != nil {
			return nil, false, lerr
		}
		found := false
		for _, pm := range methods {
			if pm.ID == *tip.PaymentMethodID {
				found = true
				break
			}
		}
		if !found {
			return nil, false, fmt.Errorf("check tip payment method: %w", repository.ErrPaymentMethodNotFound)
		}
		id := *tip.PaymentMethodID
		paymentMethodID = &id
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	if existing, ok := m.tips[tip.RideID]; ok {
		cp := *existing
		return &cp, false, nil
	}
	if ride.FareCurrency == nil || strings.TrimSpace(*ride.FareCurrency) == "" {
		return nil, false, fmt.Errorf("create ride tip: ride %s has no fare currency: %w",
			tip.RideID, model.ErrFareCurrencyMismatch)
	}
	currency, cerr := model.CanonicalCurrency(*ride.FareCurrency)
	if cerr != nil {
		return nil, false, fmt.Errorf("create ride tip: ride %s fare currency: %w", tip.RideID, cerr)
	}
	if tip.Currency != "" {
		tipCurrency, terr := model.CanonicalCurrency(tip.Currency)
		if terr != nil || tipCurrency != currency {
			return nil, false, fmt.Errorf("create ride tip: tip currency %q != ride currency %s: %w",
				tip.Currency, currency, model.ErrFareCurrencyMismatch)
		}
	}
	amountCents := tip.AmountCents
	if amountCents <= 0 {
		return nil, false, fmt.Errorf("create ride tip: invalid tip amount_cents: %w", repository.ErrConflict)
	}
	stored := &model.RideTip{
		ID:              newID(),
		RideID:          tip.RideID,
		RiderID:         tip.RiderID,
		PaymentMethodID: cloneStringPtr(paymentMethodID),
		AmountCents:     amountCents,
		Currency:        currency,
		CreatedAt:       time.Now(),
	}
	m.tips[tip.RideID] = stored
	cp := *stored
	return &cp, true, nil
}

func (m *MockTipRepo) FindTipByRideID(rideID string) (*model.RideTip, error) {
	if err := m.takeFail(); err != nil {
		return nil, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	tip, ok := m.tips[rideID]
	if !ok {
		return nil, fmt.Errorf("load ride tip: %w", repository.ErrNotFound)
	}
	cp := *tip
	return &cp, nil
}
