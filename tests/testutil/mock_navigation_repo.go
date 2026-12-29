package testutil

import (
	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
)

// mockRegionID is the single mock region every mock pin resolves to. It is the
// same id the test fare repo seeds rates for ("cr-sj"), so routed estimates
// price against a real card without a live registry.
const mockRegionID = "cr-sj"

type MockNavigationRepo struct {
	pathFunc func(fLat, fLng, tLat, tLng float64) ([]repository.RouteResult, error)
}

func NewMockNavigationRepo() *MockNavigationRepo {
	return &MockNavigationRepo{
		pathFunc: func(fLat, fLng, tLat, tLng float64) ([]repository.RouteResult, error) {
			return []repository.RouteResult{
				{NodeID: 1, AggCost: 0, Lat: fLat, Lng: fLng},
				{NodeID: 2, AggCost: 5000, Lat: tLat, Lng: tLng},
			}, nil
		},
	}
}

// RegisteredRegions advertises one default region covering every pin so the
// service's region resolver always finds a region in db-less tests.
func (m *MockNavigationRepo) RegisteredRegions() ([]model.RegionRef, error) {
	return []model.RegionRef{{
		RegionID: mockRegionID,
		Level:    "state",
		Default:  true,
		BBox:     [4]float64{-180, -90, 180, 90},
	}}, nil
}

// Snap always reports the pin covered: the mock has no snap-radius gate, so the
// route fixture itself (pathFunc) decides success or failure.
func (m *MockNavigationRepo) Snap(lat, lng float64, _, _ string) (model.SnapResult, bool) {
	return model.SnapResult{VertexID: 1, DistanceM: 0, Lat: lat, Lng: lng}, true
}

// RouteInRegion routes through the configured fixture pathFunc for any region.
func (m *MockNavigationRepo) RouteInRegion(_, _ string, fLat, fLng, tLat, tLng float64) ([]repository.RouteResult, error) {
	return m.pathFunc(fLat, fLng, tLat, tLng)
}

// NewFailingNavigationRepo returns a region-aware repo whose RouteInRegion
// always fails. It makes the route-outage branch of the navigation/estimates
// handlers reachable without a live road network, so the "an outage must never
// answer 4xx" contract is enforceable by a test (api_plans/[errors]_route_outage_contract_test.md).
// Mirrors NewStrictMockGeoRepo for the geo side.
func NewFailingNavigationRepo(err error) *MockNavigationRepo {
	return &MockNavigationRepo{
		pathFunc: func(fLat, fLng, tLat, tLng float64) ([]repository.RouteResult, error) {
			return nil, err
		},
	}
}
