package testutil

import (
	"encoding/json"
	"fmt"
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
	}
	m.methods[stored.ID] = stored
	m.order = append(m.order, stored.ID)
	pm.ID = stored.ID
	pm.RiderID = riderID
	pm.CreatedAt = stored.CreatedAt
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

// MockPreferencesRepo is the in-memory rider preferences store.
type MockPreferencesRepo struct {
	mu       sync.Mutex
	values   map[string]json.RawMessage
	failNext error
}

func NewMockPreferencesRepo() *MockPreferencesRepo {
	return &MockPreferencesRepo{values: make(map[string]json.RawMessage)}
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
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := m.takeFailLocked(); err != nil {
		return nil, err
	}
	normalized, err := normalizePreferences(preferences)
	if err != nil {
		return nil, err
	}
	m.values[userID] = append(json.RawMessage(nil), normalized...)
	return append(json.RawMessage(nil), normalized...), nil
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

func (m *MockTipRepo) CreateTip(tip *model.RideTip) (*model.RideTip, error) {
	if err := m.takeFail(); err != nil {
		return nil, err
	}
	if m.rideRepo == nil {
		return nil, fmt.Errorf("load ride for tip: %w", repository.ErrNotFound)
	}
	ride, err := m.rideRepo.FindByID(tip.RideID)
	if err != nil {
		return nil, err
	}
	if ride.RiderID != tip.RiderID {
		return nil, fmt.Errorf("load ride for tip: %w", repository.ErrNotFound)
	}
	if ride.Status != "completed" {
		return nil, fmt.Errorf("tip ride status %q: %w", ride.Status, repository.ErrConflict)
	}
	var paymentMethodID *string
	if tip.PaymentMethodID != nil && *tip.PaymentMethodID != "" {
		if m.paymentRepo == nil {
			return nil, fmt.Errorf("check tip payment method: %w", repository.ErrPaymentMethodNotFound)
		}
		methods, lerr := m.paymentRepo.ListByRider(tip.RiderID)
		if lerr != nil {
			return nil, lerr
		}
		found := false
		for _, pm := range methods {
			if pm.ID == *tip.PaymentMethodID {
				found = true
				break
			}
		}
		if !found {
			return nil, fmt.Errorf("check tip payment method: %w", repository.ErrPaymentMethodNotFound)
		}
		id := *tip.PaymentMethodID
		paymentMethodID = &id
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	if existing, ok := m.tips[tip.RideID]; ok {
		cp := *existing
		return &cp, nil
	}
	currency := "USD"
	if ride.FareCurrency != nil && *ride.FareCurrency != "" {
		currency = *ride.FareCurrency
	}
	stored := &model.RideTip{
		ID:              newID(),
		RideID:          tip.RideID,
		RiderID:         tip.RiderID,
		PaymentMethodID: cloneStringPtr(paymentMethodID),
		Amount:          tip.Amount,
		Currency:        currency,
		CreatedAt:       time.Now(),
	}
	m.tips[tip.RideID] = stored
	cp := *stored
	return &cp, nil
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
