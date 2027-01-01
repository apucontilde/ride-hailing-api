package testutil

import (
	"context"
	crand "crypto/rand"
	"database/sql"
	"fmt"
	"math"
	"sort"
	"strings"
	"sync"
	"time"

	"ride-hailing-api/internal/cursor"
	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
)

func newID() string {
	b := make([]byte, 16)
	if _, err := crand.Read(b); err != nil {
		panic(fmt.Sprintf("testutil: cannot read random bytes: %v", err))
	}
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:])
}

// failNext consumes a repo's one-shot injected failure, if any. It lets the
// write-failure branches (which the real repositories can hit through a dead
// driver) be exercised under test.
func failNext(fail *error) error {
	if fail == nil || *fail == nil {
		return nil
	}
	err := *fail
	*fail = nil
	return err
}

// --- MockUserRepo ---

type MockUserRepo struct {
	mu                  sync.Mutex
	users               map[string]*model.User
	riders              map[string]*model.Rider
	drivers             map[string]*model.Driver
	byEmail             map[string]string
	refreshTokens       map[string]*model.RefreshToken
	passwordResetTokens map[string]*model.PasswordResetToken
	verificationCodes   []*model.VerificationCode
	socialIdentities    map[string]*model.SocialIdentity

	// FailNext, when non-nil, is returned by the next operation that checks it
	// (FindByEmail read path, and the fail-closed write branches: token
	// revocation, write failures) and then cleared. It makes the failure
	// branches reachable under test: the real repositories return a driver
	// error from Exec/Query, and the mock must be able to too.
	FailNext error

	// Targeted one-shot failures for the verification flow's writes, so tests
	// can reach the consume, attempt-counter and update branches independently.
	FailNextConsumeVerificationCode   error
	FailNextRecordVerificationAttempt error
	FailNextUpdateUser                error
}

func NewMockUserRepo() *MockUserRepo {
	return &MockUserRepo{
		users:               make(map[string]*model.User),
		riders:              make(map[string]*model.Rider),
		drivers:             make(map[string]*model.Driver),
		byEmail:             make(map[string]string),
		refreshTokens:       make(map[string]*model.RefreshToken),
		passwordResetTokens: make(map[string]*model.PasswordResetToken),
		socialIdentities:    make(map[string]*model.SocialIdentity),
	}
}

// SetFailNext arms a one-shot error for the next failing operation. It writes
// under m.mu because the field is read by handler goroutines under the same
// lock; a bare field assignment from the test goroutine is a data race.
func (m *MockUserRepo) SetFailNext(err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.FailNext = err
}

func (m *MockUserRepo) CreateUser(u *model.User) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := failNext(&m.FailNext); err != nil {
		return err
	}
	if _, exists := m.byEmail[u.Email]; exists {
		return fmt.Errorf("create user: %w", repository.ErrConflict)
	}
	id := newID()
	now := time.Now()
	u.ID = id
	u.CreatedAt = now
	u.UpdatedAt = now
	u.Version = 1
	if u.Status == "" {
		u.Status = "active"
	}
	if u.Role == "" {
		u.Role = "rider"
	}
	m.users[id] = u
	m.byEmail[u.Email] = id
	return nil
}

func (m *MockUserRepo) FindByEmail(email string) (*model.User, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := failNext(&m.FailNext); err != nil {
		return nil, err
	}
	id, ok := m.byEmail[email]
	if !ok {
		return nil, fmt.Errorf("load user: %w", repository.ErrNotFound)
	}
	u, ok := m.users[id]
	if !ok {
		return nil, fmt.Errorf("load user: %w", repository.ErrNotFound)
	}
	cp := *u
	return &cp, nil
}

func (m *MockUserRepo) FindByID(id string) (*model.User, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	u, ok := m.users[id]
	if !ok {
		return nil, fmt.Errorf("load user: %w", repository.ErrNotFound)
	}
	cp := *u
	return &cp, nil
}

func (m *MockUserRepo) UpdateUser(u *model.User) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := failNext(&m.FailNextUpdateUser); err != nil {
		return err
	}
	if err := failNext(&m.FailNext); err != nil {
		return err
	}
	existing, ok := m.users[u.ID]
	if !ok {
		return fmt.Errorf("load user: %w", repository.ErrNotFound)
	}
	u.CreatedAt = existing.CreatedAt
	u.UpdatedAt = time.Now()
	u.Version = existing.Version + 1
	if u.Email != existing.Email {
		delete(m.byEmail, existing.Email)
		m.byEmail[u.Email] = u.ID
	}
	m.users[u.ID] = u
	return nil
}

func (m *MockUserRepo) UpdateUserVersioned(u *model.User, expectedVersion *int64) (*model.User, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := failNext(&m.FailNextUpdateUser); err != nil {
		return nil, err
	}
	if err := failNext(&m.FailNext); err != nil {
		return nil, err
	}
	existing, ok := m.users[u.ID]
	if !ok {
		return nil, fmt.Errorf("load user: %w", repository.ErrNotFound)
	}
	expected := expectedVersion
	if expected == nil && u.Version > 0 {
		v := u.Version
		expected = &v
	}
	if expected != nil && existing.Version != *expected {
		return nil, fmt.Errorf("update user: %w: %w", repository.ErrStaleVersion, repository.ErrConflict)
	}
	u.CreatedAt = existing.CreatedAt
	u.UpdatedAt = time.Now()
	u.Version = existing.Version + 1
	if u.Email != existing.Email {
		delete(m.byEmail, existing.Email)
		m.byEmail[u.Email] = u.ID
	}
	cp := *u
	m.users[u.ID] = &cp
	return &cp, nil
}

func (m *MockUserRepo) CreateRider(rider *model.Rider) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	now := time.Now()
	rider.CreatedAt = now
	rider.UpdatedAt = now
	if rider.Version == 0 {
		rider.Version = 1
	}
	if rider.Status == "" {
		rider.Status = "idle"
	}
	m.riders[rider.UserID] = rider
	return nil
}

func (m *MockUserRepo) FindRiderByID(userID string) (*model.Rider, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	r, ok := m.riders[userID]
	if !ok {
		return nil, fmt.Errorf("load rider: %w", repository.ErrNotFound)
	}
	cp := *r
	return &cp, nil
}

func (m *MockUserRepo) UpdateRider(rider *model.Rider) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	existing, ok := m.riders[rider.UserID]
	if !ok {
		return fmt.Errorf("load rider: %w", repository.ErrNotFound)
	}
	rider.CreatedAt = existing.CreatedAt
	rider.UpdatedAt = time.Now()
	rider.Version = existing.Version + 1
	m.riders[rider.UserID] = rider
	return nil
}

func (m *MockUserRepo) UpdateRiderVersioned(rider *model.Rider, expectedVersion *int64) (*model.Rider, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	existing, ok := m.riders[rider.UserID]
	if !ok {
		return nil, fmt.Errorf("load rider: %w", repository.ErrNotFound)
	}
	expected := expectedVersion
	if expected == nil && rider.Version > 0 {
		v := rider.Version
		expected = &v
	}
	if expected != nil && existing.Version != *expected {
		return nil, fmt.Errorf("update rider: %w: %w", repository.ErrStaleVersion, repository.ErrConflict)
	}
	rider.CreatedAt = existing.CreatedAt
	rider.UpdatedAt = time.Now()
	rider.Version = existing.Version + 1
	cp := *rider
	m.riders[rider.UserID] = &cp
	return &cp, nil
}

func (m *MockUserRepo) CreateDriver(driver *model.Driver) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	now := time.Now()
	driver.CreatedAt = now
	driver.UpdatedAt = now
	if driver.Version == 0 {
		driver.Version = 1
	}
	if driver.Status == "" {
		driver.Status = "available"
	}
	if driver.OnboardingStatus == "" {
		driver.OnboardingStatus = "completed"
	}
	m.drivers[driver.UserID] = driver
	return nil
}

func (m *MockUserRepo) FindDriverByID(userID string) (*model.Driver, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	d, ok := m.drivers[userID]
	if !ok {
		return nil, fmt.Errorf("load driver: %w", repository.ErrNotFound)
	}
	cp := *d
	return &cp, nil
}

func (m *MockUserRepo) UpdateDriver(driver *model.Driver) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	existing, ok := m.drivers[driver.UserID]
	if !ok {
		return fmt.Errorf("load driver: %w", repository.ErrNotFound)
	}
	driver.CreatedAt = existing.CreatedAt
	driver.UpdatedAt = time.Now()
	driver.Version = existing.Version + 1
	m.drivers[driver.UserID] = driver
	return nil
}

func (m *MockUserRepo) UpdateDriverVersioned(driver *model.Driver, expectedVersion *int64) (*model.Driver, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	existing, ok := m.drivers[driver.UserID]
	if !ok {
		return nil, fmt.Errorf("load driver: %w", repository.ErrNotFound)
	}
	expected := expectedVersion
	if expected == nil && driver.Version > 0 {
		v := driver.Version
		expected = &v
	}
	if expected != nil && existing.Version != *expected {
		return nil, fmt.Errorf("update driver: %w: %w", repository.ErrStaleVersion, repository.ErrConflict)
	}
	driver.CreatedAt = existing.CreatedAt
	driver.UpdatedAt = time.Now()
	driver.Version = existing.Version + 1
	cp := *driver
	m.drivers[driver.UserID] = &cp
	return &cp, nil
}

func (m *MockUserRepo) SoftDeleteUser(userID string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	u, ok := m.users[userID]
	if !ok {
		return fmt.Errorf("load user: %w", repository.ErrNotFound)
	}
	u.Status = "deleted"
	u.UpdatedAt = time.Now()
	return nil
}

func (m *MockUserRepo) CreateRefreshToken(token *model.RefreshToken) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	id := newID()
	token.ID = id
	token.CreatedAt = time.Now()
	m.refreshTokens[token.TokenHash] = token
	return nil
}

func (m *MockUserRepo) FindRefreshTokenByHash(hash string) (*model.RefreshToken, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	t, ok := m.refreshTokens[hash]
	if !ok || t.Revoked {
		return nil, fmt.Errorf("load refresh token: %w", repository.ErrNotFound)
	}
	cp := *t
	return &cp, nil
}

func (m *MockUserRepo) RevokeRefreshToken(id string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := failNext(&m.FailNext); err != nil {
		return err
	}
	for _, t := range m.refreshTokens {
		if t.ID == id {
			t.Revoked = true
			return nil
		}
	}
	return nil
}

func (m *MockUserRepo) CreatePasswordResetToken(token *model.PasswordResetToken) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	id := newID()
	token.ID = id
	token.CreatedAt = time.Now()
	m.passwordResetTokens[token.TokenHash] = token
	return nil
}

func (m *MockUserRepo) FindPasswordResetTokenByHash(hash string) (*model.PasswordResetToken, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	t, ok := m.passwordResetTokens[hash]
	if !ok || t.Used {
		return nil, fmt.Errorf("load password reset token: %w", repository.ErrNotFound)
	}
	cp := *t
	return &cp, nil
}

func (m *MockUserRepo) RevokePasswordResetToken(id string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := failNext(&m.FailNext); err != nil {
		return err
	}
	for _, t := range m.passwordResetTokens {
		if t.ID == id {
			t.Used = true
			return nil
		}
	}
	return nil
}

func (m *MockUserRepo) RevokeUserPasswordResetTokens(userID string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := failNext(&m.FailNext); err != nil {
		return err
	}
	for _, t := range m.passwordResetTokens {
		if t.UserID == userID && !t.Used {
			t.Used = true
		}
	}
	return nil
}

// SetFailNextUpdateUser arms a one-shot failure for UpdateUser only.
func (m *MockUserRepo) SetFailNextUpdateUser(err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.FailNextUpdateUser = err
}

// SetFailNextConsumeVerificationCode arms a one-shot failure for
// ConsumeVerificationCode only.
func (m *MockUserRepo) SetFailNextConsumeVerificationCode(err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.FailNextConsumeVerificationCode = err
}

// SetFailNextRecordVerificationAttempt arms a one-shot failure for
// RecordFailedVerificationAttempt only.
func (m *MockUserRepo) SetFailNextRecordVerificationAttempt(err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.FailNextRecordVerificationAttempt = err
}

func (m *MockUserRepo) CreateVerificationCode(code *model.VerificationCode) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := failNext(&m.FailNext); err != nil {
		return err
	}
	now := time.Now()
	code.ID = newID()
	code.CreatedAt = now
	code.FailedAttempts = 0
	cp := *code
	m.verificationCodes = append(m.verificationCodes, &cp)
	return nil
}

func (m *MockUserRepo) InvalidateUserVerificationCodes(userID, channel string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := failNext(&m.FailNext); err != nil {
		return err
	}
	now := time.Now()
	for _, vc := range m.verificationCodes {
		if vc.UserID == userID && vc.Channel == channel && vc.ConsumedAt == nil {
			t := now
			vc.ConsumedAt = &t
		}
	}
	return nil
}

// FindLatestVerificationCode mirrors the production query: the newest row for
// (user_id, channel) that has not been consumed. Expiry is evaluated by the
// service, not hidden here.
func (m *MockUserRepo) FindLatestVerificationCode(userID, channel string) (*model.VerificationCode, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := failNext(&m.FailNext); err != nil {
		return nil, err
	}
	now := time.Now()
	var latest *model.VerificationCode
	for _, vc := range m.verificationCodes {
		if vc.UserID != userID || vc.Channel != channel || vc.ConsumedAt != nil {
			continue
		}
		if !now.Before(vc.ExpiresAt) {
			continue
		}
		if latest == nil || !vc.CreatedAt.Before(latest.CreatedAt) {
			latest = vc
		}
	}
	if latest == nil {
		return nil, fmt.Errorf("load verification code: %w", repository.ErrNotFound)
	}
	cp := *latest
	return &cp, nil
}

func (m *MockUserRepo) ConsumeVerificationCode(id string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := failNext(&m.FailNextConsumeVerificationCode); err != nil {
		return err
	}
	if err := failNext(&m.FailNext); err != nil {
		return err
	}
	for _, vc := range m.verificationCodes {
		if vc.ID == id && vc.ConsumedAt == nil {
			now := time.Now()
			vc.ConsumedAt = &now
			return nil
		}
	}
	return fmt.Errorf("consume verification code: %w", repository.ErrNotFound)
}

func (m *MockUserRepo) RecordFailedVerificationAttempt(id string, maxAttempts int) (int, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := failNext(&m.FailNextRecordVerificationAttempt); err != nil {
		return 0, err
	}
	if err := failNext(&m.FailNext); err != nil {
		return 0, err
	}
	if maxAttempts <= 0 {
		maxAttempts = 1
	}
	for _, vc := range m.verificationCodes {
		if vc.ID == id && vc.ConsumedAt == nil {
			vc.FailedAttempts++
			if vc.FailedAttempts >= maxAttempts {
				now := time.Now()
				vc.ConsumedAt = &now
			}
			return vc.FailedAttempts, nil
		}
	}
	return 0, fmt.Errorf("record verification attempt: %w", repository.ErrNotFound)
}

func socialIdentityKey(provider, subject string) string {
	return provider + "\x00" + subject
}

func (m *MockUserRepo) FindSocialIdentity(provider, subject string) (*model.SocialIdentity, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := failNext(&m.FailNext); err != nil {
		return nil, err
	}
	identity, ok := m.socialIdentities[socialIdentityKey(provider, subject)]
	if !ok {
		return nil, fmt.Errorf("load social identity: %w", repository.ErrNotFound)
	}
	cp := *identity
	return &cp, nil
}

func (m *MockUserRepo) CreateSocialIdentity(identity *model.SocialIdentity) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := failNext(&m.FailNext); err != nil {
		return err
	}
	key := socialIdentityKey(identity.Provider, identity.Subject)
	if _, exists := m.socialIdentities[key]; exists {
		return fmt.Errorf("create social identity: %w", repository.ErrConflict)
	}
	now := time.Now()
	identity.ID = newID()
	identity.CreatedAt = now
	identity.UpdatedAt = now
	cp := *identity
	m.socialIdentities[key] = &cp
	return nil
}

// --- MockRideRepo ---

type MockRideRepo struct {
	mu       sync.Mutex
	rides    map[string]*model.Ride
	events   []*model.RideEvent
	ratings  []*model.Rating
	vehicles map[string]*model.DriverVehicle
	// stops is the per-ride itinerary, mirroring ride_stops: one entry per
	// (ride_id, sequence), replaced wholesale by ReplaceDestination.
	stops map[string][]model.RideStop
	// trackPoints is the per-ride location trace (migration 021), appended to
	// by InsertRideTrackPoint while a ride is in_progress.
	trackPoints map[string][]model.RideTrackPoint

	// paymentMethods validates method ownership in the locked payment-method
	// update mock; activeAttemptCheck mirrors the production active-attempt
	// guard (nil means no active attempt).
	paymentMethods     repository.PaymentMethodRepository
	activeAttemptCheck func(rideID string) bool
	// paymentDomain, when linked, mirrors the production repo's same-tx sync
	// of the ride_fare obligation's method snapshot on a ride method change.
	paymentDomain *MockPaymentDomainRepo

	// FailNext, when non-nil, is returned by the next operation that checks it
	// (CreateEvent/CreateRating write branches, and the FindRatingsByRater read
	// used by the GET .../ratings error-contract test) and then cleared. It
	// makes those branches reachable: the real repositories return a driver
	// error from Exec/Query.
	FailNext error
}

func NewMockRideRepo() *MockRideRepo {
	return &MockRideRepo{
		rides:    make(map[string]*model.Ride),
		events:   make([]*model.RideEvent, 0),
		ratings:  make([]*model.Rating, 0),
		vehicles: make(map[string]*model.DriverVehicle),
		stops:    make(map[string][]model.RideStop),

		trackPoints: make(map[string][]model.RideTrackPoint),
	}
}

// SetFailNext arms a one-shot error for the next failing operation (see
// MockUserRepo.SetFailNext for the race rationale).
func (m *MockRideRepo) SetFailNext(err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.FailNext = err
}

func (m *MockRideRepo) SetPaymentMethodRepository(repo repository.PaymentMethodRepository) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.paymentMethods = repo
}

func (m *MockRideRepo) SetActiveAttemptChecker(fn func(rideID string) bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.activeAttemptCheck = fn
}

func (m *MockRideRepo) SetPaymentDomainRepository(domain *MockPaymentDomainRepo) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.paymentDomain = domain
}

// CreateRide mirrors the real repository's single-transaction write: the ride
// and its itinerary land together or not at all.
func (m *MockRideRepo) CreateRide(ride *model.Ride) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	id := newID()
	now := time.Now()
	// Windows clock resolution can return the same instant for quickly seeded
	// rides; keep test timestamps strictly monotonic so history ordering is
	// deterministic instead of map-iteration dependent.
	for _, existing := range m.rides {
		if !now.After(existing.CreatedAt) {
			now = existing.CreatedAt.Add(time.Nanosecond)
		}
	}
	ride.ID = id
	ride.Status = "pending"
	if ride.PaymentStatus == "" {
		ride.PaymentStatus = model.PaymentStatusPending
	}
	// Mirror migration 051's NOT NULL method snapshot. Production create
	// always sets the explicit cash/card/wallet type; test seeds that omit it
	// get the DB default (cash) or card for a saved method id.
	if ride.PaymentMethodType == "" {
		if ride.PaymentMethodID != nil {
			ride.PaymentMethodType = model.PaymentMethodTypeCard
		} else {
			ride.PaymentMethodType = model.PaymentMethodTypeCash
		}
	}
	if ride.PaymentMethodType == model.PaymentMethodTypeCash {
		ride.PaymentMethodID = nil
	}
	ride.RequestedAt = &now
	ride.CreatedAt = now
	ride.UpdatedAt = now
	if ride.Version == 0 {
		ride.Version = 1
	}
	for i := range ride.Stops {
		ride.Stops[i].ID = newID()
		ride.Stops[i].RideID = id
		ride.Stops[i].Status = model.RideStopStatusPending
		ride.Stops[i].PassedAt = nil
		ride.Stops[i].CreatedAt = now
		ride.Stops[i].UpdatedAt = now
	}
	// Store a private copy rather than aliasing the caller's pointer. The
	// handler marshals its created ride while the dispatch goroutine can write
	// status through UpdateRideStatus, so sharing one struct is a data race
	// (go test -race ./tests/).
	stored := *ride
	stored.Stops = append([]model.RideStop(nil), ride.Stops...)
	m.rides[id] = &stored
	if len(ride.Stops) > 0 {
		m.stops[id] = append([]model.RideStop(nil), ride.Stops...)
	}
	return nil
}

func (m *MockRideRepo) FindByID(id string) (*model.Ride, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	r, ok := m.rides[id]
	if !ok {
		return nil, fmt.Errorf("load ride: %w", repository.ErrNotFound)
	}
	cp := *r
	return &cp, nil
}

// FindStopsByRideID returns the itinerary in visit order, never nil, so callers
// can range over it and the JSON encodes [] rather than null.
func (m *MockRideRepo) FindStopsByRideID(rideID string) ([]model.RideStop, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := failNext(&m.FailNext); err != nil {
		return nil, err
	}
	stops := append([]model.RideStop(nil), m.stops[rideID]...)
	sort.Slice(stops, func(i, j int) bool { return stops[i].Sequence < stops[j].Sequence })
	if stops == nil {
		return []model.RideStop{}, nil
	}
	return stops, nil
}

// FindStopsByRideIDs is the batched form used by GET /rides/history. Every
// requested ride gets an entry, empty slice included, mirroring the real
// repository's contract so a caller cannot accidentally rely on a missing key.
func (m *MockRideRepo) FindStopsByRideIDs(rideIDs []string) (map[string][]model.RideStop, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := failNext(&m.FailNext); err != nil {
		return nil, err
	}
	byRide := make(map[string][]model.RideStop, len(rideIDs))
	for _, id := range rideIDs {
		byRide[id] = []model.RideStop{}
	}
	for _, id := range rideIDs {
		stops := append([]model.RideStop(nil), m.stops[id]...)
		sort.Slice(stops, func(i, j int) bool { return stops[i].Sequence < stops[j].Sequence })
		if stops != nil {
			byRide[id] = stops
		}
	}
	return byRide, nil
}

// ReplaceDestination mirrors the real transaction: dropoff_* scalars and the
// kind='destination' row move together, and a ride with no destination row yet
// gets one appended after the current last stop. It carries no snap outcome,
// so all snapped columns are cleared.
func (m *MockRideRepo) ReplaceDestination(rideID string, dest model.RideStop) error {
	_, err := m.ReplaceDestinationWithSnaps(context.Background(), rideID, nil,
		repository.DestinationChange{Destination: dest})
	return err
}

func (m *MockRideRepo) ReplaceDestinationIfVersion(ctx context.Context, rideID string, expectedVersion *int64, dest model.RideStop) (*model.Ride, error) {
	return m.ReplaceDestinationWithSnaps(ctx, rideID, expectedVersion, repository.DestinationChange{Destination: dest})
}

// ReplaceDestinationWithSnaps mirrors the production transaction including the
// all-or-nothing whole-itinerary snapped coordinate write (migration 052).
func (m *MockRideRepo) ReplaceDestinationWithSnaps(_ context.Context, rideID string, expectedVersion *int64, change repository.DestinationChange) (*model.Ride, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	// A real destination write can fail (dead database, lock timeout), so this
	// one consumes FailNext too. Without it a handler that wrongly swallows
	// write errors would look healthy against the mock.
	if err := failNext(&m.FailNext); err != nil {
		return nil, err
	}
	r, ok := m.rides[rideID]
	if !ok {
		return nil, fmt.Errorf("update ride destination: %w: %w", repository.ErrNotFound, sql.ErrNoRows)
	}
	if r.Status != "pending" && r.Status != "accepted" && r.Status != "driver_arrived" && r.Status != "in_progress" {
		return nil, fmt.Errorf("update ride destination: %w: status=%s", repository.ErrConflict, r.Status)
	}
	if expectedVersion != nil && r.Version != *expectedVersion {
		return nil, fmt.Errorf("update ride destination: %w: %w", repository.ErrStaleVersion, repository.ErrConflict)
	}
	stops := m.stops[rideID]
	allValid := model.ValidSnappedPair(change.PickupSnappedLat, change.PickupSnappedLng) &&
		model.ValidSnappedPair(change.DropoffSnappedLat, change.DropoffSnappedLng)
	if allValid {
		for _, snap := range change.StopSnaps {
			if !model.ValidSnappedPair(snap.SnappedLat, snap.SnappedLng) {
				allValid = false
				break
			}
		}
	}
	if allValid {
		stopSeqs := make([]int, 0)
		for _, stop := range stops {
			if stop.Kind == model.StopKind {
				stopSeqs = append(stopSeqs, stop.Sequence)
			}
		}
		if !stopSnapMappingMatchesForMock(stopSeqs, change.StopSnaps) {
			allValid = false
		}
	}
	if !allValid {
		change.PickupSnappedLat, change.PickupSnappedLng = nil, nil
		change.DropoffSnappedLat, change.DropoffSnappedLng = nil, nil
		change.StopSnaps = nil
	}

	dest := change.Destination
	r.DropoffLat = dest.Lat
	r.DropoffLng = dest.Lng
	r.DropoffAddress = dest.Address
	r.PickupSnappedLat = cloneFloatPtrForMock(change.PickupSnappedLat)
	r.PickupSnappedLng = cloneFloatPtrForMock(change.PickupSnappedLng)
	r.DropoffSnappedLat = cloneFloatPtrForMock(change.DropoffSnappedLat)
	r.DropoffSnappedLng = cloneFloatPtrForMock(change.DropoffSnappedLng)
	r.UpdatedAt = time.Now()
	r.Version++

	now := time.Now()
	stopSnaps := make(map[int]repository.RideStopSnap, len(change.StopSnaps))
	for _, s := range change.StopSnaps {
		stopSnaps[s.Sequence] = s
	}
	found := false
	for i := range stops {
		switch stops[i].Kind {
		case model.DestinationKind:
			stops[i].Lat = dest.Lat
			stops[i].Lng = dest.Lng
			stops[i].Address = dest.Address
			stops[i].SnappedLat = cloneFloatPtrForMock(change.DropoffSnappedLat)
			stops[i].SnappedLng = cloneFloatPtrForMock(change.DropoffSnappedLng)
			stops[i].UpdatedAt = now
			// Destination stays pending and intermediate stop statuses are
			// preserved; only coordinates/address/snaps move.
			found = true
		default:
			if snap, ok := stopSnaps[stops[i].Sequence]; ok && allValid {
				stops[i].SnappedLat = cloneFloatPtrForMock(snap.SnappedLat)
				stops[i].SnappedLng = cloneFloatPtrForMock(snap.SnappedLng)
			} else {
				stops[i].SnappedLat = nil
				stops[i].SnappedLng = nil
			}
			stops[i].UpdatedAt = now
		}
	}
	if !found {
		next := 1
		if len(stops) > 0 {
			next = stops[len(stops)-1].Sequence + 1
		}
		stops = append(stops, model.RideStop{
			ID:         newID(),
			RideID:     rideID,
			Sequence:   next,
			Kind:       model.DestinationKind,
			Lat:        dest.Lat,
			Lng:        dest.Lng,
			SnappedLat: cloneFloatPtrForMock(change.DropoffSnappedLat),
			SnappedLng: cloneFloatPtrForMock(change.DropoffSnappedLng),
			Address:    dest.Address,
			Status:     model.RideStopStatusPending,
			CreatedAt:  now,
			UpdatedAt:  now,
		})
	}
	m.stops[rideID] = stops
	return cloneRideForMock(r), nil
}

// stopSnapMappingMatchesForMock mirrors repository.stopSnapMappingMatches: the
// stop-snap mapping must cover every intermediate kind='stop' row exactly once
// (no missing, unknown, or duplicate sequence).
func stopSnapMappingMatchesForMock(stopSeqs []int, snaps []repository.RideStopSnap) bool {
	if len(stopSeqs) != len(snaps) {
		return false
	}
	expected := make(map[int]bool, len(stopSeqs))
	for _, seq := range stopSeqs {
		expected[seq] = true
	}
	seen := make(map[int]bool, len(snaps))
	for _, snap := range snaps {
		if !expected[snap.Sequence] || seen[snap.Sequence] {
			return false
		}
		seen[snap.Sequence] = true
	}
	return len(seen) == len(expected)
}

func cloneFloatPtrForMock(v *float64) *float64 {
	if v == nil {
		return nil
	}
	cp := *v
	return &cp
}

// PassRideStop mirrors the real repository's locked/CAS stop progression: only
// the next pending intermediate stop of an in_progress ride may pass, repeat on
// an already-passed stop is idempotent (changed=false), and rides.version is
// untouched.
func (m *MockRideRepo) PassRideStop(rideID string, sequence int) (*model.RideStop, bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := failNext(&m.FailNext); err != nil {
		return nil, false, err
	}
	r, ok := m.rides[rideID]
	if !ok {
		return nil, false, fmt.Errorf("pass ride stop: %w: %w", repository.ErrNotFound, sql.ErrNoRows)
	}
	if r.Status != "in_progress" {
		return nil, false, fmt.Errorf("pass ride stop: %w: status=%s", repository.ErrConflict, r.Status)
	}
	stops := m.stops[rideID]
	target := -1
	for i := range stops {
		if stops[i].Sequence == sequence {
			target = i
			break
		}
	}
	if target < 0 {
		return nil, false, fmt.Errorf("pass ride stop: %w: sequence=%d", repository.ErrConflict, sequence)
	}
	if stops[target].Kind != model.StopKind {
		return nil, false, fmt.Errorf("pass ride stop: %w: destination sentinel", repository.ErrConflict)
	}
	if stops[target].Status == model.RideStopStatusPassed {
		cp := cloneRideStopForMock(stops[target])
		return &cp, false, nil
	}
	for _, s := range stops {
		if s.Kind == model.StopKind && s.Status != model.RideStopStatusPassed && s.Sequence < sequence {
			return nil, false, fmt.Errorf("pass ride stop: %w: sequence=%d is out of order", repository.ErrConflict, sequence)
		}
	}
	now := time.Now()
	stops[target].Status = model.RideStopStatusPassed
	stops[target].PassedAt = &now
	stops[target].UpdatedAt = now
	m.stops[rideID] = stops
	cp := cloneRideStopForMock(stops[target])
	return &cp, true, nil
}

func cloneRideStopForMock(stop model.RideStop) model.RideStop {
	cp := stop
	if stop.PassedAt != nil {
		t := *stop.PassedAt
		cp.PassedAt = &t
	}
	cp.SnappedLat = cloneFloatPtrForMock(stop.SnappedLat)
	cp.SnappedLng = cloneFloatPtrForMock(stop.SnappedLng)
	return cp
}

func (m *MockRideRepo) FindCurrentRideByRider(riderID string) (*model.Ride, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	// A real load can fail for reasons other than "no active ride" (dead
	// database, timeout). Consume FailNext so the handler's outage path is
	// testable; with no injection the behaviour below is unchanged.
	if err := failNext(&m.FailNext); err != nil {
		return nil, err
	}
	var latest *model.Ride
	for _, r := range m.rides {
		if r.RiderID == riderID && (r.Status == "pending" || r.Status == "accepted" || r.Status == "driver_arrived" || r.Status == "in_progress") {
			if latest == nil || r.CreatedAt.After(latest.CreatedAt) {
				cp := *r
				latest = &cp
			}
		}
	}
	if latest == nil {
		return nil, fmt.Errorf("load active ride: %w", repository.ErrNotFound)
	}
	return latest, nil
}

func (m *MockRideRepo) FindCurrentRideByDriver(driverID string) (*model.Ride, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	// See FindCurrentRideByRider: let an outage be injected so the handler's
	// 5xx branch is testable.
	if err := failNext(&m.FailNext); err != nil {
		return nil, err
	}
	var latest *model.Ride
	for _, r := range m.rides {
		if r.DriverID != nil && *r.DriverID == driverID && (r.Status == "accepted" || r.Status == "driver_arrived" || r.Status == "in_progress") {
			if latest == nil || r.CreatedAt.After(latest.CreatedAt) {
				cp := *r
				latest = &cp
			}
		}
	}
	if latest == nil {
		return nil, fmt.Errorf("load active ride: %w", repository.ErrNotFound)
	}
	return latest, nil
}

// normalizeMockLimit mirrors the repository's defensive default/clamp.
func normalizeMockLimit(limit int) int {
	if limit <= 0 {
		return cursor.DefaultLimit
	}
	if limit > cursor.MaxLimit {
		return cursor.MaxLimit
	}
	return limit
}

// keysetAfter reports whether (createdAt, id) sorts after key in the
// (created_at DESC, id DESC) order, i.e. belongs to a later page.
func keysetAfter(createdAt time.Time, id string, key *cursor.Key) bool {
	if key == nil {
		return true
	}
	if !createdAt.Equal(key.CreatedAt) {
		return createdAt.Before(key.CreatedAt)
	}
	return id < strings.TrimSpace(key.ID)
}

// sortRidesNewestFirst sorts by (created_at DESC, id DESC) so equal
// timestamps have a deterministic id tiebreaker matching Postgres.
func sortRidesNewestFirst(rides []model.Ride) {
	sort.Slice(rides, func(i, j int) bool {
		if rides[i].CreatedAt.Equal(rides[j].CreatedAt) {
			return rides[i].ID > rides[j].ID
		}
		return rides[i].CreatedAt.After(rides[j].CreatedAt)
	})
}

func sortRatingsNewestFirst(ratings []model.Rating) {
	sort.Slice(ratings, func(i, j int) bool {
		if ratings[i].CreatedAt.Equal(ratings[j].CreatedAt) {
			return ratings[i].ID > ratings[j].ID
		}
		return ratings[i].CreatedAt.After(ratings[j].CreatedAt)
	})
}

func (m *MockRideRepo) FindRidesByRider(riderID string, limit int, key *cursor.Key) ([]model.Ride, bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if key != nil {
		if err := cursor.ValidateUUIDID(key.ID); err != nil {
			return nil, false, err
		}
	}
	matched := []model.Ride{}
	for _, r := range m.rides {
		if r.RiderID == riderID {
			matched = append(matched, *r)
		}
	}
	sortRidesNewestFirst(matched)
	page := make([]model.Ride, 0, len(matched))
	for _, r := range matched {
		if keysetAfter(r.CreatedAt, r.ID, key) {
			page = append(page, r)
		}
	}
	limit = normalizeMockLimit(limit)
	hasMore := len(page) > limit
	if hasMore {
		page = page[:limit]
	}
	return page, hasMore, nil
}

func (m *MockRideRepo) FindRidesByDriver(driverID string, limit int, key *cursor.Key) ([]model.Ride, bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if key != nil {
		if err := cursor.ValidateUUIDID(key.ID); err != nil {
			return nil, false, err
		}
	}
	matched := []model.Ride{}
	for _, r := range m.rides {
		if r.DriverID != nil && *r.DriverID == driverID {
			matched = append(matched, *r)
		}
	}
	sortRidesNewestFirst(matched)
	page := make([]model.Ride, 0, len(matched))
	for _, r := range matched {
		if keysetAfter(r.CreatedAt, r.ID, key) {
			page = append(page, r)
		}
	}
	limit = normalizeMockLimit(limit)
	hasMore := len(page) > limit
	if hasMore {
		page = page[:limit]
	}
	return page, hasMore, nil
}

func (m *MockRideRepo) FindRatingsByRater(raterID, raterRole, rideID string, limit int, key *cursor.Key) ([]model.Rating, bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := failNext(&m.FailNext); err != nil {
		return nil, false, err
	}
	if key != nil {
		if err := cursor.ValidateUUIDID(key.ID); err != nil {
			return nil, false, err
		}
	}
	matched := []model.Rating{}
	for _, r := range m.ratings {
		if r.RaterID == raterID && r.RaterRole == raterRole && (rideID == "" || r.RideID == rideID) {
			matched = append(matched, *r)
		}
	}
	sortRatingsNewestFirst(matched)
	page := make([]model.Rating, 0, len(matched))
	for _, r := range matched {
		if keysetAfter(r.CreatedAt, r.ID, key) {
			page = append(page, r)
		}
	}
	limit = normalizeMockLimit(limit)
	hasMore := len(page) > limit
	if hasMore {
		page = page[:limit]
	}
	return page, hasMore, nil
}

func (m *MockRideRepo) UpdateRideStatus(rideID, status string, timestamp *time.Time) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.updateRideStatusLocked(rideID, status, timestamp)
}

func (m *MockRideRepo) updateRideStatusLocked(rideID, status string, timestamp *time.Time) error {
	r, ok := m.rides[rideID]
	if !ok {
		return fmt.Errorf("load ride: %w", repository.ErrNotFound)
	}
	r.Status = status
	now := time.Now()
	if !now.After(r.UpdatedAt) {
		now = r.UpdatedAt.Add(time.Nanosecond)
	}
	r.UpdatedAt = now
	r.Version++
	ts := timestamp
	if ts == nil {
		t := now
		ts = &t
	}
	switch status {
	case "accepted":
		r.AcceptedAt = ts
	case "driver_arrived":
		r.DriverArrivedAt = ts
	case "in_progress":
		r.StartedAt = ts
	case "completed":
		r.CompletedAt = ts
	case "cancelled":
		r.CancelledAt = ts
	}
	return nil
}

func (m *MockRideRepo) UpdateRideStatusFrom(rideID string, expectedFrom []string, toStatus string, timestamp *time.Time) (bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := failNext(&m.FailNext); err != nil {
		return false, err
	}
	if len(expectedFrom) == 0 {
		return false, fmt.Errorf("update ride status from: expectedFrom must not be empty")
	}
	r, ok := m.rides[rideID]
	if !ok {
		return false, fmt.Errorf("update ride status from: %w", repository.ErrNotFound)
	}
	matched := false
	for _, from := range expectedFrom {
		if r.Status == from {
			matched = true
			break
		}
	}
	if !matched {
		return false, nil
	}
	if err := m.updateRideStatusLocked(rideID, toStatus, timestamp); err != nil {
		return false, err
	}
	return true, nil
}

// EventsForRide returns a copy of the recorded ride_events rows for rideID, so
// contract tests can assert idempotent cancellation writes no duplicate event.
func (m *MockRideRepo) EventsForRide(rideID string) []*model.RideEvent {
	m.mu.Lock()
	defer m.mu.Unlock()
	var out []*model.RideEvent
	for _, e := range m.events {
		if e.RideID == rideID {
			cp := *e
			out = append(out, &cp)
		}
	}
	return out
}

func cloneStringPtrForMock(p *string) *string {
	if p == nil {
		return nil
	}
	v := *p
	return &v
}

func cloneRideForMock(r *model.Ride) *model.Ride {
	if r == nil {
		return nil
	}
	cp := *r
	cp.PaymentMethodID = cloneStringPtrForMock(r.PaymentMethodID)
	cp.PickupSnappedLat = cloneFloatPtrForMock(r.PickupSnappedLat)
	cp.PickupSnappedLng = cloneFloatPtrForMock(r.PickupSnappedLng)
	cp.DropoffSnappedLat = cloneFloatPtrForMock(r.DropoffSnappedLat)
	cp.DropoffSnappedLng = cloneFloatPtrForMock(r.DropoffSnappedLng)
	cp.PaymentPaidAt = nil
	if r.PaymentPaidAt != nil {
		t := *r.PaymentPaidAt
		cp.PaymentPaidAt = &t
	}
	cp.PaymentFailedAt = nil
	if r.PaymentFailedAt != nil {
		t := *r.PaymentFailedAt
		cp.PaymentFailedAt = &t
	}
	return &cp
}

func (m *MockRideRepo) applyPaymentMethodChangeLocked(r *model.Ride, paymentMethodID *string, paymentMethodType string) {
	if paymentMethodType == model.PaymentMethodTypeCash {
		r.PaymentMethodID = nil
		r.PaymentMethodType = model.PaymentMethodTypeCash
	} else {
		if paymentMethodID == nil {
			r.PaymentMethodID = nil
			r.PaymentMethodType = ""
		} else {
			id := *paymentMethodID
			r.PaymentMethodID = &id
			r.PaymentMethodType = paymentMethodType
			if r.PaymentMethodType == "" {
				r.PaymentMethodType = model.PaymentMethodTypeCard
			}
		}
	}
	r.PaymentStatus = model.PaymentStatusPending
	r.PaymentPaidAt = nil
	r.PaymentFailedAt = nil
	r.PaymentFailureReason = ""
	r.UpdatedAt = time.Now()
}

func (m *MockRideRepo) UpdateRidePaymentMethodForRider(_ context.Context, req repository.UpdateRidePaymentMethodRequest) (*model.Ride, error) {
	selectedType := ""
	var paymentMethodID *string
	switch {
	case req.PaymentMethodType == model.PaymentMethodTypeCash:
		selectedType = model.PaymentMethodTypeCash
		paymentMethodID = nil
	case req.PaymentMethodID != nil:
		trimmed := strings.TrimSpace(*req.PaymentMethodID)
		if trimmed == "" {
			return nil, fmt.Errorf("update ride payment method: invalid payment_method_id")
		}
		paymentMethodID = &trimmed
		// Read + validate the method before taking the ride lock so the mock's
		// lock order stays ride -> attempt and never inverts with delete.
		m.mu.Lock()
		methods := m.paymentMethods
		m.mu.Unlock()
		if methods != nil {
			method, err := methods.FindByRiderAndID(req.RiderID, trimmed)
			if err != nil {
				return nil, err
			}
			if method == nil {
				return nil, fmt.Errorf("load payment method: %w", repository.ErrNotFound)
			}
			selectedType = method.MethodType
		} else {
			selectedType = model.PaymentMethodTypeCard
		}
	default:
		return nil, fmt.Errorf("update ride payment method: payment_method_id or payment_method_type is required: %w", repository.ErrConflict)
	}
	m.mu.Lock()
	if err := failNext(&m.FailNext); err != nil {
		m.mu.Unlock()
		return nil, err
	}
	r, ok := m.rides[req.RideID]
	if !ok {
		m.mu.Unlock()
		return nil, fmt.Errorf("lock ride for payment method update: %w: %w", repository.ErrNotFound, sql.ErrNoRows)
	}
	if r.RiderID != req.RiderID {
		m.mu.Unlock()
		return nil, fmt.Errorf("lock ride for payment method update: %w: %w", repository.ErrNotFound, sql.ErrNoRows)
	}
	if !model.RidePaymentMethodChangeAllowed(r.Status) {
		m.mu.Unlock()
		return nil, fmt.Errorf("update ride payment method: %w", repository.ErrPaymentMethodLocked)
	}
	if m.activeAttemptCheck != nil && m.activeAttemptCheck(req.RideID) {
		m.mu.Unlock()
		return nil, repository.ErrPaymentAttemptInProgress
	}
	if req.ExpectedVersion != nil && r.Version != *req.ExpectedVersion {
		m.mu.Unlock()
		return nil, fmt.Errorf("update ride payment method: %w: %w", repository.ErrStaleVersion, repository.ErrConflict)
	}
	m.applyPaymentMethodChangeLocked(r, paymentMethodID, selectedType)
	if req.ExpectedVersion != nil {
		r.Version++
	}
	out := cloneRideForMock(r)
	domain := m.paymentDomain
	m.mu.Unlock()
	if domain != nil {
		domain.syncRideFareMethodSnapshot(req.RideID, paymentMethodID, selectedType)
	}
	return out, nil
}

func (m *MockRideRepo) UpdateRidePaymentStatus(rideID, status, reason string, at time.Time) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := failNext(&m.FailNext); err != nil {
		return err
	}
	return m.applyRidePaymentStatusLocked(rideID, status, reason, at, nil)
}

// MarkRideCashPaid mirrors the confirmation transaction's ride update: set
// payment_status='paid' + payment_paid_at, clear failure fields, bump
// rides.version (guarded by expectedVersion when supplied) and return the
// committed row.
func (m *MockRideRepo) MarkRideCashPaid(rideID string, expectedVersion *int64, at time.Time) (*model.Ride, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := failNext(&m.FailNext); err != nil {
		return nil, err
	}
	r, ok := m.rides[rideID]
	if !ok {
		return nil, fmt.Errorf("mark ride cash paid: %w: %w", repository.ErrNotFound, sql.ErrNoRows)
	}
	if expectedVersion != nil && r.Version != *expectedVersion {
		return nil, fmt.Errorf("mark ride cash paid: %w: %w", repository.ErrStaleVersion, repository.ErrConflict)
	}
	r.PaymentStatus = model.PaymentStatusPaid
	r.PaymentPaidAt = &at
	r.PaymentFailedAt = nil
	r.PaymentFailureReason = ""
	r.UpdatedAt = at
	r.Version++
	return cloneRideForMock(r), nil
}

// applyAttemptFinalization mirrors FinalizeAttempt's conditional ride update:
// the attempt outcome only lands while the ride still points at the attempt's
// method and was not already paid.
func (m *MockRideRepo) applyAttemptFinalization(rideID string, attemptMethodID *string, status, reason string, at time.Time) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	r, ok := m.rides[rideID]
	if !ok {
		return fmt.Errorf("finalize payment attempt ride: %w", repository.ErrNotFound)
	}
	if (r.PaymentMethodID == nil) != (attemptMethodID == nil) {
		return nil
	}
	if r.PaymentMethodID != nil && attemptMethodID != nil && *r.PaymentMethodID != *attemptMethodID {
		return nil
	}
	if r.PaymentStatus == model.PaymentStatusPaid {
		return nil
	}
	return m.applyRidePaymentStatusLocked(rideID, status, reason, at, nil)
}

func (m *MockRideRepo) applyRidePaymentStatusLocked(rideID, status, reason string, at time.Time, _ *string) error {
	r, ok := m.rides[rideID]
	if !ok {
		return fmt.Errorf("update ride payment status: %w: %w", repository.ErrNotFound, sql.ErrNoRows)
	}
	switch status {
	case model.PaymentStatusPaid:
		r.PaymentStatus = model.PaymentStatusPaid
		r.PaymentPaidAt = &at
		r.PaymentFailedAt = nil
		r.PaymentFailureReason = ""
	case model.PaymentStatusFailed:
		r.PaymentStatus = model.PaymentStatusFailed
		r.PaymentPaidAt = nil
		r.PaymentFailedAt = &at
		r.PaymentFailureReason = model.NormalizePaymentFailureCode(reason)
	case model.PaymentStatusPending:
		r.PaymentStatus = model.PaymentStatusPending
		r.PaymentPaidAt = nil
		r.PaymentFailedAt = nil
		r.PaymentFailureReason = ""
	default:
		return fmt.Errorf("update ride payment status: unsupported status %q", status)
	}
	r.UpdatedAt = time.Now()
	return nil
}

// PaymentMethodInUse mirrors the production DELETE conflict predicate: a
// method referenced by an active ride, an unresolved pending/failed payment is
// in use.
func (m *MockRideRepo) PaymentMethodInUse(paymentMethodID string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, r := range m.rides {
		if r.PaymentMethodID == nil || *r.PaymentMethodID != paymentMethodID {
			continue
		}
		if r.Status == "pending" || r.Status == "accepted" ||
			r.Status == "driver_arrived" || r.Status == "in_progress" ||
			r.PaymentStatus == model.PaymentStatusFailed ||
			r.PaymentStatus == model.PaymentStatusPending {
			return true
		}
	}
	return false
}

// InsertRideTrackPoint appends a fix to the ride's in-memory trace.
func (m *MockRideRepo) InsertRideTrackPoint(rideID string, lat, lng float64, at time.Time) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.trackPoints[rideID] = append(m.trackPoints[rideID], model.RideTrackPoint{
		ID:         newID(),
		RideID:     rideID,
		Lat:        lat,
		Lng:        lng,
		RecordedAt: at,
	})
	return nil
}

// FindRideTrackPoints returns the ride's fixes in time order, never nil.
func (m *MockRideRepo) FindRideTrackPoints(rideID string) ([]model.RideTrackPoint, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	points := append([]model.RideTrackPoint(nil), m.trackPoints[rideID]...)
	sort.Slice(points, func(i, j int) bool {
		if points[i].RecordedAt.Equal(points[j].RecordedAt) {
			return points[i].ID < points[j].ID
		}
		return points[i].RecordedAt.Before(points[j].RecordedAt)
	})
	if points == nil {
		return []model.RideTrackPoint{}, nil
	}
	return points, nil
}

// SetRideActuals mirrors the real UPDATE, including NULL-on-nil.
func (m *MockRideRepo) SetRideActuals(rideID string, durationS *int, distanceM *float64) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	r, ok := m.rides[rideID]
	if !ok {
		return fmt.Errorf("set ride actuals: %w", repository.ErrNotFound)
	}
	r.ActualDurationS = durationS
	r.ActualDistanceM = distanceM
	return nil
}

// FinalizeRideFare mirrors migrations 022/023's guarded, once-only update: on
// the first call it snapshots the current money columns AND the booked climb
// uplift into quoted_* and writes the final charge (and applied uplift); a
// second call is a no-op. The guard is keyed on QuotedTotalFare, exactly like
// the real `quoted_total_fare IS NULL`.
func (m *MockRideRepo) FinalizeRideFare(rideID string, baseFare, distanceFare, timeFare, totalFare float64, gradeUpliftPct *float64) (bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	r, ok := m.rides[rideID]
	if !ok {
		return false, fmt.Errorf("finalize ride fare: %w", repository.ErrNotFound)
	}
	if r.QuotedTotalFare != nil {
		return false, nil
	}
	quotedBase, quotedDistance, quotedTime := r.BaseFare, r.DistanceFare, r.TimeFare
	quotedSurge, quotedTotal := r.SurgeMultiplier, r.TotalFare
	quotedUplift := r.GradeUpliftPct
	r.QuotedBaseFare = &quotedBase
	r.QuotedDistanceFare = &quotedDistance
	r.QuotedTimeFare = &quotedTime
	r.QuotedSurgeMultiplier = &quotedSurge
	r.QuotedTotalFare = &quotedTotal
	r.QuotedGradeUpliftPct = quotedUplift
	r.BaseFare, r.DistanceFare, r.TimeFare, r.TotalFare = baseFare, distanceFare, timeFare, totalFare
	r.GradeUpliftPct = gradeUpliftPct
	r.UpdatedAt = time.Now()
	return true, nil
}

func (m *MockRideRepo) AssignDriver(rideID, driverID string) error {
	_, err := m.AssignDriverWithOutbox(context.Background(), rideID, driverID, nil)
	return err
}

func (m *MockRideRepo) AssignDriverWithOutbox(_ context.Context, rideID, driverID string, _ []model.OutboxEvent) (*model.Ride, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := failNext(&m.FailNext); err != nil {
		return nil, err
	}
	r, ok := m.rides[rideID]
	if !ok {
		return nil, fmt.Errorf("load ride: %w", repository.ErrNotFound)
	}
	if r.Status != "pending" {
		return nil, fmt.Errorf("accept ride: %w: %w", repository.ErrConflict, sql.ErrNoRows)
	}
	now := time.Now()
	r.DriverID = &driverID
	r.Status = "accepted"
	r.AcceptedAt = &now
	r.UpdatedAt = now
	r.Version++
	return cloneRideForMock(r), nil
}

// SeedCancellationSnapshot directly sets a cancelled ride's fee/reason snapshot
// for db-less handler/contract tests that exercise retry/receipt paths without
// a policy-backed CancellationRepo transaction.
func (m *MockRideRepo) SeedCancellationSnapshot(rideID, actor, code, label, note string, feeCents int64, currency, waiver string) (*model.Ride, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	r, ok := m.rides[rideID]
	if !ok {
		return nil, fmt.Errorf("load ride: %w", repository.ErrNotFound)
	}
	now := time.Now()
	r.Status = "cancelled"
	r.CancelledAt = &now
	r.CancelledBy = actor
	r.CancellationReasonCode = code
	r.CancellationReasonLabel = label
	r.CancellationNote = note
	r.CancellationFeeCents = feeCents
	r.CancellationCurrency = currency
	r.CancellationFeeWaiverReason = waiver
	assessed := now
	r.CancellationAssessedAt = &assessed
	r.UpdatedAt = now
	return cloneRideForMock(r), nil
}

// persistCancellationSnapshot records the cancellation snapshot produced by
// MockCancellationRepo.CancelRideAtomic so later history/receipt reads in
// db-less tests reflect the same atomic write the DB-backed path commits.
func (m *MockRideRepo) persistCancellationSnapshot(rideID, actor, code, label, note, currency string, at time.Time) (*model.Ride, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	r, ok := m.rides[rideID]
	if !ok {
		return nil, fmt.Errorf("load ride: %w", repository.ErrNotFound)
	}
	r.CancelledBy = actor
	r.CancellationReasonCode = code
	r.CancellationReasonLabel = label
	r.CancellationNote = note
	r.CancellationFeeCents = 0
	r.CancellationCurrency = currency
	r.CancellationFeeWaiverReason = model.CancellationWaiverNoPolicy
	assessed := at
	r.CancellationAssessedAt = &assessed
	return cloneRideForMock(r), nil
}

// TransitionRideStatus mirrors the production expected-state transition
// primitive (including the typed conflict on a lost race) for router tests.
func (m *MockRideRepo) TransitionRideStatus(_ context.Context, req repository.RideTransitionRequest) (*model.Ride, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := failNext(&m.FailNext); err != nil {
		return nil, err
	}
	if len(req.ExpectedFrom) == 0 {
		return nil, fmt.Errorf("transition ride status: expectedFrom must not be empty")
	}
	r, ok := m.rides[req.RideID]
	if !ok {
		return nil, fmt.Errorf("transition ride status: %w: %w", repository.ErrNotFound, sql.ErrNoRows)
	}
	matched := false
	for _, from := range req.ExpectedFrom {
		if r.Status == from {
			matched = true
			break
		}
	}
	if !matched {
		return nil, fmt.Errorf("transition ride status: %w: current status=%s", repository.ErrConflict, r.Status)
	}
	if req.ExpectedVersion != nil && r.Version != *req.ExpectedVersion {
		return nil, fmt.Errorf("transition ride status: %w: %w", repository.ErrStaleVersion, repository.ErrConflict)
	}
	if err := m.updateRideStatusLocked(req.RideID, req.ToStatus, req.Timestamp); err != nil {
		return nil, err
	}
	return cloneRideForMock(r), nil
}

func (m *MockRideRepo) CreateEvent(event *model.RideEvent) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := failNext(&m.FailNext); err != nil {
		return err
	}
	event.ID = newID()
	event.CreatedAt = time.Now()
	m.events = append(m.events, event)
	return nil
}

func (m *MockRideRepo) CreateRating(rating *model.Rating) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := failNext(&m.FailNext); err != nil {
		return err
	}
	if rating.ID == "" {
		rating.ID = newID()
	}
	if rating.CreatedAt.IsZero() {
		rating.CreatedAt = time.Now()
	}
	cp := *rating
	m.ratings = append(m.ratings, &cp)
	return nil
}

func (m *MockRideRepo) FindVehicleByDriverID(driverID string) (*model.DriverVehicle, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	v, ok := m.vehicles[driverID]
	if !ok {
		m.vehicles[driverID] = &model.DriverVehicle{
			ID:          newID(),
			DriverID:    driverID,
			Make:        "Toyota",
			Model:       "Camry",
			Color:       "White",
			PlateNumber: "ABC-1234",
			IsActive:    true,
			CreatedAt:   time.Now(),
			UpdatedAt:   time.Now(),
			Version:     1,
		}
		cp := *m.vehicles[driverID]
		return &cp, nil
	}
	cp := *v
	return &cp, nil
}

// --- MockDriverVehicleRepo ---

// MockDriverVehicleRepo is the in-memory DriverVehicleRepository for db-less
// handler tests. It mirrors the real repository's active-row upsert and CAS
// semantics closely enough to exercise first-create/update/stale flows.
type MockDriverVehicleRepo struct {
	mu       sync.Mutex
	vehicles map[string]*model.DriverVehicle
	FailNext error
}

var _ repository.DriverVehicleRepository = (*MockDriverVehicleRepo)(nil)

func NewMockDriverVehicleRepo() *MockDriverVehicleRepo {
	return &MockDriverVehicleRepo{vehicles: make(map[string]*model.DriverVehicle)}
}

func (m *MockDriverVehicleRepo) SetFailNext(err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.FailNext = err
}

func (m *MockDriverVehicleRepo) FindActiveByDriverID(driverID string) (*model.DriverVehicle, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := failNext(&m.FailNext); err != nil {
		return nil, err
	}
	v, ok := m.vehicles[driverID]
	if !ok || !v.IsActive {
		return nil, fmt.Errorf("load active driver vehicle: %w", repository.ErrNotFound)
	}
	cp := *v
	return &cp, nil
}

func (m *MockDriverVehicleRepo) UpsertActive(driverID string, input model.DriverVehicle, expectedVersion *int64) (*model.DriverVehicle, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := failNext(&m.FailNext); err != nil {
		return nil, err
	}
	now := time.Now()
	if existing, ok := m.vehicles[driverID]; ok && existing.IsActive {
		if expectedVersion != nil && *expectedVersion != existing.Version {
			return nil, fmt.Errorf("update driver vehicle: %w: %w", repository.ErrStaleVersion, repository.ErrConflict)
		}
		existing.Make = input.Make
		existing.Model = input.Model
		existing.Color = input.Color
		existing.Year = input.Year
		existing.PlateNumber = input.PlateNumber
		existing.VehicleType = input.VehicleType
		existing.UpdatedAt = now
		existing.Version++
		cp := *existing
		return &cp, nil
	}
	created := &model.DriverVehicle{
		ID:          newID(),
		DriverID:    driverID,
		Make:        input.Make,
		Model:       input.Model,
		Color:       input.Color,
		Year:        input.Year,
		PlateNumber: input.PlateNumber,
		VehicleType: input.VehicleType,
		IsActive:    true,
		CreatedAt:   now,
		UpdatedAt:   now,
		Version:     1,
	}
	m.vehicles[driverID] = created
	cp := *created
	return &cp, nil
}

// --- MockGeoRepo ---

type driverPosEntry struct {
	lat, lng, heading, speed float64
	status                   string
	updatedAt                time.Time
}

type riderPosEntry struct {
	lat, lng  float64
	updatedAt time.Time
}

type MockGeoRepo struct {
	mu      sync.Mutex
	drivers map[string]*driverPosEntry
	riders  map[string]*riderPosEntry

	// FabricateNearbyDriver makes FindNearbyDrivers invent a driver when no
	// real one is online, so the dispatch goroutine does not flip the ride to
	// no_driver_available mid-test. That hides every real way a driver can
	// become unfindable (never pushed a fix, push went stale, not WS-connected),
	// which is exactly the "rider requests a ride, driver never sees the offer"
	// bug class. Keep it on for legacy tests; use NewStrictMockGeoRepo (and the
	// dispatch_offer_test.go suite) to assert the real chain.
	//
	// It mirrors the production query, which has no such fallback
	// (internal/repository/geo_repo.go:61-87).
	FabricateNearbyDriver bool

	// FailNext, when non-nil, is returned by the next write operation and then
	// cleared. It makes the Upsert{Driver,Rider}Position write-failure branches
	// reachable: the real repositories return a driver error from Exec.
	FailNext error
}

func NewMockGeoRepo() *MockGeoRepo {
	return &MockGeoRepo{
		drivers:               make(map[string]*driverPosEntry),
		riders:                make(map[string]*riderPosEntry),
		FabricateNearbyDriver: true,
	}
}

// SetFailNext arms a one-shot error for the next failing write (see
// MockUserRepo.SetFailNext for the race rationale).
func (m *MockGeoRepo) SetFailNext(err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.FailNext = err
}

// NewStrictMockGeoRepo returns a repo that never fabricates a driver: a ride
// is only dispatched to a driver that actually went online, pushed a location
// inside the repository.DriverLivenessWindow, and is within the search radius.
func NewStrictMockGeoRepo() *MockGeoRepo {
	m := NewMockGeoRepo()
	m.FabricateNearbyDriver = false
	return m
}

// AgeDriverPosition backdates a driver's last fix so the liveness staleness
// filter (the same INTERVAL the real query uses) excludes them. Used to pin the
// rule that a driver who stops moving stops being dispatchable.
func (m *MockGeoRepo) AgeDriverPosition(driverID string, age time.Duration) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if d, ok := m.drivers[driverID]; ok {
		d.updatedAt = time.Now().Add(-age)
	}
}

// DriverIDs returns the ids of every driver with a recorded position, in no
// particular order.
func (m *MockGeoRepo) DriverIDs() []string {
	m.mu.Lock()
	defer m.mu.Unlock()
	ids := make([]string, 0, len(m.drivers))
	for id := range m.drivers {
		ids = append(ids, id)
	}
	return ids
}

func (m *MockGeoRepo) UpsertDriverPosition(driverID string, lat, lng, heading, speed float64, status string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := failNext(&m.FailNext); err != nil {
		return err
	}
	m.drivers[driverID] = &driverPosEntry{
		lat: lat, lng: lng, heading: heading, speed: speed,
		status: status, updatedAt: time.Now(),
	}
	return nil
}

func (m *MockGeoRepo) UpsertRiderPosition(riderID string, lat, lng float64) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := failNext(&m.FailNext); err != nil {
		return err
	}
	m.riders[riderID] = &riderPosEntry{
		lat: lat, lng: lng, updatedAt: time.Now(),
	}
	return nil
}

func (m *MockGeoRepo) FindNearbyDrivers(lat, lng float64, radiusM float64, limit int) ([]model.NearbyDriverResult, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var results []model.NearbyDriverResult
	for id, d := range m.drivers {
		if d.status != "online" {
			continue
		}
		if time.Since(d.updatedAt) > repository.DriverLivenessWindow {
			continue
		}
		dist := haversine(lat, lng, d.lat, d.lng) * 1000
		if dist > radiusM {
			continue
		}
		results = append(results, model.NearbyDriverResult{
			DriverID:  id,
			Lat:       d.lat,
			Lng:       d.lng,
			Heading:   d.heading,
			Speed:     d.speed,
			DistanceM: dist,
		})
	}
	// If no known online drivers exist, simulate one nearby so that
	// the dispatch goroutine does not set the ride to no_driver_available
	// before the test can accept it (avoids a mock-speed race that does
	// not happen with a real database).
	if len(results) == 0 && m.FabricateNearbyDriver {
		results = append(results, model.NearbyDriverResult{
			DriverID:  "simulated-driver",
			Lat:       lat + 0.001,
			Lng:       lng + 0.001,
			Heading:   90,
			Speed:     0,
			DistanceM: 150,
		})
	}
	if len(results) > limit {
		results = results[:limit]
	}
	return results, nil
}

func (m *MockGeoRepo) GetDriverLocation(driverID string) (*model.NearbyDriverResult, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	d, ok := m.drivers[driverID]
	if !ok {
		return nil, fmt.Errorf("load driver location: %w", repository.ErrNotFound)
	}
	// Mirror the production SQL-side age (EXTRACT(EPOCH FROM NOW() - updated_at)).
	ageS := time.Since(d.updatedAt).Seconds()
	if d.updatedAt.IsZero() {
		ageS = 0
	}
	return &model.NearbyDriverResult{
		DriverID:  driverID,
		Lat:       d.lat,
		Lng:       d.lng,
		Heading:   d.heading,
		Speed:     d.speed,
		UpdatedAt: d.updatedAt,
		AgeS:      ageS,
	}, nil
}

// RemoveDriverPosition deletes a driver's stored fix, modelling "no position
// row" for accept-time arrival freshness tests.
func (m *MockGeoRepo) RemoveDriverPosition(driverID string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, ok := m.drivers[driverID]; !ok {
		return false
	}
	delete(m.drivers, driverID)
	return true
}

func (m *MockGeoRepo) CountNearbyDrivers(lat, lng float64, radiusM float64) (int, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	count := 0
	for _, d := range m.drivers {
		if d.status != "online" {
			continue
		}
		if time.Since(d.updatedAt) > repository.DriverLivenessWindow {
			continue
		}
		dist := haversine(lat, lng, d.lat, d.lng) * 1000
		if dist <= radiusM {
			count++
		}
	}
	return count, nil
}

func (m *MockGeoRepo) MarkStaleDriversOffline() error {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, d := range m.drivers {
		if d.status == "online" && time.Since(d.updatedAt) > repository.DriverLivenessWindow {
			d.status = "offline"
		}
	}
	return nil
}

// TouchDriverPresence mirrors the real repo: it re-arms the liveness window on
// an EXISTING row and never invents a position. A driver with no row at all is
// ErrNotFound, exactly as the production UPDATE ... WHERE driver_id = $1 does
// when it affects zero rows.
func (m *MockGeoRepo) TouchDriverPresence(driverID, status string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := failNext(&m.FailNext); err != nil {
		return err
	}
	d, ok := m.drivers[driverID]
	if !ok {
		return fmt.Errorf("driver %s has no recorded position: %w", driverID, repository.ErrNotFound)
	}
	d.status = status
	d.updatedAt = time.Now()
	return nil
}

// AgeDriverPresence backdates a driver's position row by age, simulating a
// driver who published a fix once and then went quiet for longer than the
// liveness window — the exact state in which a stationary driver silently
// vanishes from dispatch (api_plans [dispatch]).
//
// It fails the test-free way: a missing driver returns false, since there is no
// row to age.
func (m *MockGeoRepo) AgeDriverPresence(driverID string, age time.Duration) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	d, ok := m.drivers[driverID]
	if !ok {
		return false
	}
	d.updatedAt = time.Now().Add(-age)
	return true
}

// DriverPresenceAge reports how long ago a driver's position row was refreshed,
// and whether the driver has a row at all. A test can assert that a presence
// refresh actually moved updated_at forward.
func (m *MockGeoRepo) DriverPresenceAge(driverID string) (time.Duration, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	d, ok := m.drivers[driverID]
	if !ok {
		return 0, false
	}
	return time.Since(d.updatedAt), true
}

func haversine(lat1, lng1, lat2, lng2 float64) float64 {
	const R = 6371
	dLat := (lat2 - lat1) * math.Pi / 180
	dLng := (lng2 - lng1) * math.Pi / 180
	a := math.Sin(dLat/2)*math.Sin(dLat/2) +
		math.Cos(lat1*math.Pi/180)*math.Cos(lat2*math.Pi/180)*
			math.Sin(dLng/2)*math.Sin(dLng/2)
	c := 2 * math.Atan2(math.Sqrt(a), math.Sqrt(1-a))
	return R * c
}

// --- MockDeviceTokenRepo ---

// MockDeviceTokenRepo mirrors the production repository's defining property:
// `token` is globally unique, so Register MOVES a token to its new user. That
// is what makes "a token registered for A stops delivering to A once B
// registers it" testable without a database.
type MockDeviceTokenRepo struct {
	mu     sync.Mutex
	tokens map[string]*model.DeviceToken // keyed by token
	// FailNext makes a read/unregister failure reachable. FailNextRegister is
	// separate so a background push lookup cannot consume the injected failure
	// meant for a register call (the push fan-out is async).
	FailNext         error
	FailNextRegister error
}

func NewMockDeviceTokenRepo() *MockDeviceTokenRepo {
	return &MockDeviceTokenRepo{tokens: make(map[string]*model.DeviceToken)}
}

// SetFailNext arms a one-shot error for the next device-token operation (see
// MockUserRepo.SetFailNext for the race rationale).
func (m *MockDeviceTokenRepo) SetFailNext(err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.FailNext = err
}

// SetFailNextRegister arms a one-shot error specifically for Register, kept
// separate from SetFailNext so a background push lookup cannot consume the
// injected register failure.
func (m *MockDeviceTokenRepo) SetFailNextRegister(err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.FailNextRegister = err
}

func (m *MockDeviceTokenRepo) Register(userID, token, platform string) (*model.DeviceToken, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := failNext(&m.FailNextRegister); err != nil {
		return nil, err
	}
	now := time.Now()
	dt, ok := m.tokens[token]
	if !ok {
		dt = &model.DeviceToken{ID: newID(), Token: token, CreatedAt: now}
		m.tokens[token] = dt
	}
	dt.UserID = userID
	dt.Platform = platform
	dt.IsActive = true
	dt.UpdatedAt = now
	cp := *dt
	return &cp, nil
}

func (m *MockDeviceTokenRepo) Unregister(userID, token string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := failNext(&m.FailNext); err != nil {
		return err
	}
	if dt, ok := m.tokens[token]; ok && dt.UserID == userID {
		dt.IsActive = false
		dt.UpdatedAt = time.Now()
	}
	return nil
}

func (m *MockDeviceTokenRepo) ListActiveTokens(userID string) ([]model.DeviceToken, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := failNext(&m.FailNext); err != nil {
		return nil, err
	}
	out := []model.DeviceToken{}
	for _, dt := range m.tokens {
		if dt.UserID == userID && dt.IsActive {
			out = append(out, *dt)
		}
	}
	return out, nil
}

// --- MockFeedbackRepo ---

// MockFeedbackRepo records persisted feedback so the type round-trip is
// observable in tests. CreateFeedback fills the generated id/created_at the
// way the real INSERT ... RETURNING does.
type MockFeedbackRepo struct {
	mu       sync.Mutex
	items    []*model.Feedback
	FailNext error
}

func NewMockFeedbackRepo() *MockFeedbackRepo {
	return &MockFeedbackRepo{items: make([]*model.Feedback, 0)}
}

// SetFailNext arms a one-shot error for the next feedback write (see
// MockUserRepo.SetFailNext for the race rationale).
func (m *MockFeedbackRepo) SetFailNext(err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.FailNext = err
}

func (m *MockFeedbackRepo) CreateFeedback(feedback *model.Feedback) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := failNext(&m.FailNext); err != nil {
		return err
	}
	feedback.ID = newID()
	feedback.CreatedAt = time.Now()
	m.items = append(m.items, feedback)
	return nil
}

// Last returns the most recently persisted feedback, or nil.
func (m *MockFeedbackRepo) Last() *model.Feedback {
	m.mu.Lock()
	defer m.mu.Unlock()
	if len(m.items) == 0 {
		return nil
	}
	cp := *m.items[len(m.items)-1]
	return &cp
}
