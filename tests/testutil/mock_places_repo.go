package testutil

import (
	"fmt"
	"sync"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
)

type MockPlacesRepo struct {
	mu       sync.Mutex
	places   []model.PlaceSeed
	failNext error
}

func NewMockPlacesRepo() *MockPlacesRepo {
	return &MockPlacesRepo{places: make([]model.PlaceSeed, 0)}
}

// SetFailNext arms a one-shot repository error so the 500 branches are
// reachable without a database.
func (m *MockPlacesRepo) SetFailNext(err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.failNext = err
}

func (m *MockPlacesRepo) takeFailLocked() error {
	err := m.failNext
	m.failNext = nil
	return err
}

// Seed lets tests preload places without going through BulkInsert. A seed with
// an empty ID receives a generated one so FindPlaceByID can address it.
func (m *MockPlacesRepo) Seed(places ...model.PlaceSeed) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, p := range places {
		if p.ID == "" {
			p.ID = newID()
		}
		m.places = append(m.places, p)
	}
}

func (m *MockPlacesRepo) FindNearbyPlaces(lat, lng, radiusM float64, query string, limit int) ([]model.NearbyPlaceResult, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := m.takeFailLocked(); err != nil {
		return nil, err
	}

	var results []model.NearbyPlaceResult
	for _, p := range m.places {
		dist := haversine(lat, lng, p.Lat, p.Lng) * 1000
		if dist > radiusM {
			continue
		}
		if query != "" && !containsFold(p.Name, query) {
			continue
		}
		results = append(results, model.NearbyPlaceResult{
			Place: model.Place{
				ID:       p.ID,
				Name:     p.Name,
				Category: p.Category,
				Address:  p.Address,
				Lat:      p.Lat,
				Lng:      p.Lng,
			},
			DistanceM: dist,
		})
		if len(results) >= limit {
			break
		}
	}
	return results, nil
}

func (m *MockPlacesRepo) ReverseGeocode(lat, lng, radiusM float64) (*model.NearbyPlaceResult, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := m.takeFailLocked(); err != nil {
		return nil, err
	}

	var nearest *model.NearbyPlaceResult
	var nearestDist float64
	for _, p := range m.places {
		dist := haversine(lat, lng, p.Lat, p.Lng) * 1000
		if dist > radiusM {
			continue
		}
		if nearest == nil || dist < nearestDist {
			result := &model.NearbyPlaceResult{
				Place: model.Place{
					ID:       p.ID,
					Name:     p.Name,
					Category: p.Category,
					Address:  p.Address,
					Lat:      p.Lat,
					Lng:      p.Lng,
				},
				DistanceM: dist,
			}
			nearest = result
			nearestDist = dist
		}
	}
	return nearest, nil
}

func (m *MockPlacesRepo) FindPlaceByID(id string) (*model.Place, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := m.takeFailLocked(); err != nil {
		return nil, err
	}
	for _, p := range m.places {
		if p.ID == id {
			return &model.Place{
				ID:       p.ID,
				Name:     p.Name,
				Category: p.Category,
				Address:  p.Address,
				Lat:      p.Lat,
				Lng:      p.Lng,
			}, nil
		}
	}
	return nil, fmt.Errorf("find place by id: %w", repository.ErrNotFound)
}

func (m *MockPlacesRepo) CountPlaces() (int, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := m.takeFailLocked(); err != nil {
		return 0, err
	}
	return len(m.places), nil
}

func (m *MockPlacesRepo) BulkInsert(places []model.PlaceSeed) (int, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := m.takeFailLocked(); err != nil {
		return 0, err
	}
	for _, p := range places {
		if p.ID == "" {
			p.ID = newID()
		}
		m.places = append(m.places, p)
	}
	return len(places), nil
}

func containsFold(haystack, needle string) bool {
	h := []rune(toLower(haystack))
	n := []rune(toLower(needle))
	if len(n) == 0 {
		return true
	}
	for i := 0; i+len(n) <= len(h); i++ {
		match := true
		for j := 0; j < len(n); j++ {
			if h[i+j] != n[j] {
				match = false
				break
			}
		}
		if match {
			return true
		}
	}
	return false
}

func toLower(s string) string {
	b := []rune(s)
	for i, r := range b {
		if r >= 'A' && r <= 'Z' {
			b[i] = r + 32
		}
	}
	return string(b)
}
