package testutil

import (
	"fmt"
	"sync"
	"time"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
)

// MockFavoriteRepo is the in-memory rider saved-places store used by db-less
// harnesses. It mirrors production rider scoping, newest-first ordering and
// the partial unique (rider, provider, place_id) rule.
type MockFavoriteRepo struct {
	mu        sync.Mutex
	favorites map[string]*model.Favorite
	order     []string
	failNext  error
}

func NewMockFavoriteRepo() *MockFavoriteRepo {
	return &MockFavoriteRepo{favorites: make(map[string]*model.Favorite)}
}

func (m *MockFavoriteRepo) SetFailNext(err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.failNext = err
}

func (m *MockFavoriteRepo) takeFailLocked() error {
	err := m.failNext
	m.failNext = nil
	return err
}

func cloneFavorite(f *model.Favorite) *model.Favorite {
	if f == nil {
		return nil
	}
	cp := *f
	cp.PlaceID = cloneStringPtr(f.PlaceID)
	return &cp
}

func (m *MockFavoriteRepo) ListByRider(riderID string) ([]model.Favorite, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := m.takeFailLocked(); err != nil {
		return nil, err
	}
	out := make([]model.Favorite, 0)
	for i := len(m.order) - 1; i >= 0; i-- {
		f := m.favorites[m.order[i]]
		if f != nil && f.RiderID == riderID {
			out = append(out, *cloneFavorite(f))
		}
	}
	return out, nil
}

func (m *MockFavoriteRepo) CreateFavorite(riderID string, fav *model.Favorite) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := m.takeFailLocked(); err != nil {
		return err
	}
	if fav.PlaceID != nil && *fav.PlaceID != "" {
		for _, existing := range m.favorites {
			if existing.RiderID != riderID || existing.Provider != fav.Provider || existing.PlaceID == nil {
				continue
			}
			if *existing.PlaceID == *fav.PlaceID {
				return fmt.Errorf("create rider favorite: %w: duplicate place", repository.ErrConflict)
			}
		}
	}
	now := time.Now()
	stored := &model.Favorite{
		ID:        newID(),
		RiderID:   riderID,
		Name:      fav.Name,
		Lat:       fav.Lat,
		Lng:       fav.Lng,
		Address:   fav.Address,
		Provider:  fav.Provider,
		PlaceID:   cloneStringPtr(fav.PlaceID),
		CreatedAt: now,
		UpdatedAt: now,
	}
	m.favorites[stored.ID] = stored
	m.order = append(m.order, stored.ID)
	*fav = *cloneFavorite(stored)
	return nil
}

func (m *MockFavoriteRepo) DeleteFavorite(riderID, id string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := m.takeFailLocked(); err != nil {
		return err
	}
	fav, ok := m.favorites[id]
	if !ok || fav.RiderID != riderID {
		return fmt.Errorf("delete rider favorite: %w", repository.ErrNotFound)
	}
	delete(m.favorites, id)
	for i, existing := range m.order {
		if existing == id {
			m.order = append(m.order[:i], m.order[i+1:]...)
			break
		}
	}
	return nil
}
