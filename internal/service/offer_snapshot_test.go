package service

import (
	"encoding/json"
	"errors"
	"math"
	"strings"
	"sync"
	"testing"
	"time"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
	"ride-hailing-api/internal/routing"
)

// --- test seams -----------------------------------------------------------

type areaLabelerFunc func(lat, lng float64) (string, error)

func (f areaLabelerFunc) LabelArea(lat, lng float64) (string, error) { return f(lat, lng) }

type navRouteCall struct {
	fromLat, fromLng float64
	toLat, toLng     float64
}

// snapshotNavRepo is a region-scoped NavigationRepository whose RouteInRegion
// behavior is scripted per test, and which records every leg call.
type snapshotNavRepo struct {
	mu      sync.Mutex
	calls   []navRouteCall
	routeFn func(fromLat, fromLng, toLat, toLng float64) ([]repository.RouteResult, error)
}

func (r *snapshotNavRepo) RegisteredRegions() ([]model.RegionRef, error) {
	return []model.RegionRef{{
		RegionID: "cr-sj",
		Level:    "state",
		Default:  true,
		BBox:     [4]float64{-180, -90, 180, 90},
	}}, nil
}

func (r *snapshotNavRepo) Snap(lat, lng float64, _, _ string) (model.SnapResult, bool) {
	return model.SnapResult{
		VertexID: 1, DistanceM: 0, Lat: lat, Lng: lng,
		Edge: routing.EdgeSnapResult{
			Valid: true, Lat: lat, Lng: lng, EdgeID: 1, Source: 1, Target: 2,
			SourceLat: lat, SourceLng: lng, TargetLat: lat, TargetLng: lng,
		},
	}, true
}

func (r *snapshotNavRepo) SnapEdgeWithError(lat, lng float64, datasource, regionID string) (model.SnapResult, bool, error) {
	snap, ok := r.Snap(lat, lng, datasource, regionID)
	return snap, ok, nil
}

func (r *snapshotNavRepo) RouteInRegion(_, _ string, fromLat, fromLng, toLat, toLng float64) ([]repository.RouteResult, error) {
	return r.routeInRegion(fromLat, fromLng, toLat, toLng)
}

func (r *snapshotNavRepo) RouteInRegionEdges(_, _ string, from, to routing.EdgeSnapResult) ([]repository.RouteResult, error) {
	return r.routeInRegion(from.Lat, from.Lng, to.Lat, to.Lng)
}

func (r *snapshotNavRepo) routeInRegion(fromLat, fromLng, toLat, toLng float64) ([]repository.RouteResult, error) {
	r.mu.Lock()
	r.calls = append(r.calls, navRouteCall{fromLat: fromLat, fromLng: fromLng, toLat: toLat, toLng: toLng})
	fn := r.routeFn
	r.mu.Unlock()
	if fn == nil {
		return routeNodes(5000, fromLat, fromLng, toLat, toLng), nil
	}
	return fn(fromLat, fromLng, toLat, toLng)
}

func (r *snapshotNavRepo) recordedCalls() []navRouteCall {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]navRouteCall(nil), r.calls...)
}

func routeNodes(distance float64, fromLat, fromLng, toLat, toLng float64) []repository.RouteResult {
	return []repository.RouteResult{
		{NodeID: 1, AggCost: 0, Lat: fromLat, Lng: fromLng},
		{NodeID: 2, AggCost: distance, Lat: toLat, Lng: toLng},
	}
}

func approxCoord(a, b float64) bool { return math.Abs(a-b) < 1e-9 }

type stubPlacesRepo struct {
	place     *model.NearbyPlaceResult
	err       error
	gotRadius float64
}

func (r *stubPlacesRepo) FindNearbyPlaces(float64, float64, float64, string, int) ([]model.NearbyPlaceResult, error) {
	return nil, nil
}
func (r *stubPlacesRepo) ReverseGeocode(_, _ float64, radiusM float64) (*model.NearbyPlaceResult, error) {
	r.gotRadius = radiusM
	if r.err != nil {
		return nil, r.err
	}
	return r.place, nil
}
func (r *stubPlacesRepo) FindPlaceByID(string) (*model.Place, error) { return nil, nil }
func (r *stubPlacesRepo) CountPlaces() (int, error)                  { return 0, nil }
func (r *stubPlacesRepo) BulkInsert([]model.PlaceSeed) (int, error)  { return 0, nil }

// --- builder unit tests ---------------------------------------------------

func snapshotTestRide() *model.Ride {
	currency := "USD"
	return &model.Ride{
		ID:             "ride-offer-1",
		RiderID:        "rider-1",
		Status:         "pending",
		PickupLat:      9.93,
		PickupLng:      -84.08,
		DropoffLat:     9.95,
		DropoffLng:     -84.05,
		PickupAddress:  "Exact Pickup Ave 123",
		DropoffAddress: "Exact Dropoff St 456",
		TotalFare:      12.40,
		FareCurrency:   &currency,
	}
}

func snapshotTestStops() []model.RideStop {
	return []model.RideStop{
		{Sequence: 2, Kind: model.StopKind, Lat: 9.94, Lng: -84.07, Address: "Secret Stop 2"},
		{Sequence: 1, Kind: model.StopKind, Lat: 9.935, Lng: -84.075, Address: "Secret Stop 1"},
		{Sequence: 3, Kind: model.DestinationKind, Lat: 9.95, Lng: -84.05, Address: "Exact Dropoff St 456"},
	}
}

func assertSnapshotPrivacy(t *testing.T, snap OfferSnapshot, secrets ...string) {
	t.Helper()
	encoded, err := json.Marshal(snap)
	if err != nil {
		t.Fatalf("marshal offer snapshot: %v", err)
	}
	var payload map[string]interface{}
	if err := json.Unmarshal(encoded, &payload); err != nil {
		t.Fatalf("unmarshal offer snapshot: %v", err)
	}
	banned := []string{
		"pickup_address", "dropoff_address",
		"pickup_lat", "pickup_lng", "dropoff_lat", "dropoff_lng",
		"pickup", "dropoff", "fare", "estimate",
		"eta_seconds", "expires_in_seconds", "countdown_seconds",
		"total_fare", "fare_currency", "route", "polyline",
	}
	for _, key := range banned {
		if _, exists := payload[key]; exists {
			t.Errorf("offer snapshot must not contain %q (payload=%s)", key, string(encoded))
		}
	}
	for _, secret := range secrets {
		if secret == "" {
			continue
		}
		if strings.Contains(string(encoded), secret) {
			t.Errorf("offer snapshot leaked private text %q: %s", secret, string(encoded))
		}
	}
}

func TestOfferSnapshotBuilderFieldValuesAndExpiry(t *testing.T) {
	navRepo := &snapshotNavRepo{
		routeFn: func(fromLat, fromLng, toLat, toLng float64) ([]repository.RouteResult, error) {
			switch {
			case approxCoord(fromLat, 9.931) && approxCoord(fromLng, -84.081):
				return routeNodes(825, fromLat, fromLng, toLat, toLng), nil
			case approxCoord(toLat, 9.935):
				return routeNodes(1540, fromLat, fromLng, toLat, toLng), nil
			case approxCoord(toLat, 9.94):
				return routeNodes(2530, fromLat, fromLng, toLat, toLng), nil
			case approxCoord(toLat, 9.95):
				return routeNodes(1430, fromLat, fromLng, toLat, toLng), nil
			default:
				return nil, errors.New("unexpected route leg")
			}
		},
	}
	labeler := areaLabelerFunc(func(lat, lng float64) (string, error) {
		if approxCoord(lat, 9.93) && approxCoord(lng, -84.08) {
			return "  Escazú ", nil
		}
		return "San José centro", nil
	})
	builder := NewOfferSnapshotBuilder(NewNavigationService(navRepo), labeler)
	ride := snapshotTestRide()

	base := builder.BuildBase(ride, snapshotTestStops(), true, 0.15)
	if base.StopsCount == nil || *base.StopsCount != 2 {
		t.Fatalf("StopsCount = %v, want 2 (destination excluded)", base.StopsCount)
	}
	if base.TripDistanceM == nil || *base.TripDistanceM != 5500 {
		t.Errorf("TripDistanceM = %v, want 5500 (ordered pickup → stop1 → stop2 → dropoff)", base.TripDistanceM)
	}
	if base.TripETASeconds == nil || *base.TripETASeconds != 500 {
		t.Errorf("TripETASeconds = %v, want 500", base.TripETASeconds)
	}
	if base.PickupAreaLabel != "Escazú" || base.DropoffAreaLabel != "San José centro" {
		t.Errorf("area labels = %q/%q, want trimmed Escazú / San José centro", base.PickupAreaLabel, base.DropoffAreaLabel)
	}
	if base.PayoutAmountMinor == nil || *base.PayoutAmountMinor != 1054 {
		t.Errorf("PayoutAmountMinor = %v, want 1054 (round(12.40*0.85*100))", base.PayoutAmountMinor)
	}
	if base.Currency != "USD" || base.MinorUnitExponent == nil || *base.MinorUnitExponent != 2 {
		t.Errorf("payout currency/exponent = %q/%v, want USD/2", base.Currency, base.MinorUnitExponent)
	}

	// The itinerary legs are ordered by stop Sequence even when the repo slice
	// arrives out of order.
	calls := navRepo.recordedCalls()
	if len(calls) != 3 {
		t.Fatalf("trip route leg calls = %d, want 3", len(calls))
	}
	if !approxCoord(calls[0].toLat, 9.935) || !approxCoord(calls[1].toLat, 9.94) || !approxCoord(calls[2].toLat, 9.95) {
		t.Errorf("trip leg order = %+v, want stop1 → stop2 → dropoff", calls)
	}

	candidate := &model.NearbyDriverResult{DriverID: "driver-a", Lat: 9.931, Lng: -84.081}
	expiresAt := time.Date(2026, 12, 29, 18, 0, 30, 0, time.UTC)
	snap := builder.Build(base, candidate, expiresAt, 30*time.Second)
	if snap.RideID != ride.ID {
		t.Errorf("RideID = %q, want %q", snap.RideID, ride.ID)
	}
	if snap.ExpiresAt != "2026-12-29T18:00:30Z" {
		t.Errorf("ExpiresAt = %q, want 2026-12-29T18:00:30Z", snap.ExpiresAt)
	}
	if snap.OfferTimeoutSeconds != 30 {
		t.Errorf("OfferTimeoutSeconds = %d, want 30", snap.OfferTimeoutSeconds)
	}
	if snap.PickupDistanceM == nil || *snap.PickupDistanceM != 825 {
		t.Errorf("PickupDistanceM = %v, want 825", snap.PickupDistanceM)
	}
	if snap.PickupETASeconds == nil || *snap.PickupETASeconds != 75 {
		t.Errorf("PickupETASeconds = %v, want 75", snap.PickupETASeconds)
	}
	if snap.TripDistanceM == nil || *snap.TripDistanceM != 5500 || snap.TripETASeconds == nil || *snap.TripETASeconds != 500 {
		t.Errorf("trip metrics = %v/%v, want 5500/500", snap.TripDistanceM, snap.TripETASeconds)
	}
	if snap.StopsCount == nil || *snap.StopsCount != 2 {
		t.Errorf("StopsCount = %v, want 2", snap.StopsCount)
	}
	if snap.PayoutAmountMinor == nil || *snap.PayoutAmountMinor != 1054 ||
		snap.Currency != "USD" || snap.MinorUnitExponent == nil || *snap.MinorUnitExponent != 2 {
		t.Errorf("payout = %v/%q/%v, want 1054/USD/2", snap.PayoutAmountMinor, snap.Currency, snap.MinorUnitExponent)
	}
	assertSnapshotPrivacy(t, snap, ride.PickupAddress, ride.DropoffAddress, "Secret Stop 1", "Secret Stop 2")

	// Fractional deadlines round-trip exactly (RFC3339 UTC, no fabrication).
	precise := time.Date(2026, 12, 29, 18, 0, 30, 123456789, time.UTC)
	if got := builder.Build(base, candidate, precise, 30*time.Second).ExpiresAt; got != "2026-12-29T18:00:30.123456789Z" {
		t.Errorf("precise ExpiresAt = %q", got)
	}
	if got := builder.Build(base, candidate, precise, 1500*time.Millisecond).OfferTimeoutSeconds; got != 2 {
		t.Errorf("timeout_seconds for 1.5s = %d, want positive integer ceiling 2", got)
	}
}

func TestOfferSnapshotPayoutRoundingAndCommissionEdges(t *testing.T) {
	currency := func(s string) *string { return &s }
	tests := []struct {
		name       string
		total      float64
		currency   *string
		commission float64
		wantNil    bool
		wantMinor  int64
		wantCur    string
		wantExp    int
	}{
		{"15 percent commission", 12.40, currency("USD"), 0.15, false, 1054, "USD", 2},
		{"zero commission", 12.40, currency("USD"), 0, false, 1240, "USD", 2},
		{"full commission", 12.40, currency("USD"), 1, false, 0, "USD", 2},
		{"half-up rounding", 10.01, currency("USD"), 0.10, false, 901, "USD", 2},
		{"exact half rounds away from zero", 0.005, currency("USD"), 0, false, 1, "USD", 2},
		{"lowercase currency canonicalized", 12.40, currency(" usd "), 0.15, false, 1054, "USD", 2},
		{"JPY exponent", 1000, currency("JPY"), 0.10, false, 900, "JPY", 0},
		{"KWD exponent", 12.345, currency("KWD"), 0.15, false, 10493, "KWD", 3},
		{"missing currency", 12.40, nil, 0.15, true, 0, "", 0},
		{"blank currency", 12.40, currency("   "), 0.15, true, 0, "", 0},
		{"unsupported currency", 12.40, currency("XYZ"), 0.15, true, 0, "", 0},
		{"negative total", -1, currency("USD"), 0.15, true, 0, "", 0},
		{"NaN total", math.NaN(), currency("USD"), 0.15, true, 0, "", 0},
		{"negative commission", 12.40, currency("USD"), -0.1, true, 0, "", 0},
		{"commission above one", 12.40, currency("USD"), 1.1, true, 0, "", 0},
		{"NaN commission", 12.40, currency("USD"), math.NaN(), true, 0, "", 0},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			ride := &model.Ride{ID: "ride-payout", TotalFare: tc.total, FareCurrency: tc.currency}
			amount, cur, exp := offerPayout(ride, tc.commission)
			if tc.wantNil {
				if amount != nil || cur != "" || exp != nil {
					t.Fatalf("payout = %v/%q/%v, want all omitted", amount, cur, exp)
				}
				return
			}
			if amount == nil || *amount != tc.wantMinor {
				t.Errorf("amount = %v, want %d", amount, tc.wantMinor)
			}
			if cur != tc.wantCur {
				t.Errorf("currency = %q, want %q", cur, tc.wantCur)
			}
			if exp == nil || *exp != tc.wantExp {
				t.Errorf("exponent = %v, want %d", exp, tc.wantExp)
			}
		})
	}
}

func TestOfferSnapshotStopsCountAndRouteOmission(t *testing.T) {
	ride := snapshotTestRide()
	ride.DropoffLat = 9.95
	ride.DropoffLng = -84.05

	t.Run("direct ride sends stops_count 0 and one pickup-to-dropoff leg", func(t *testing.T) {
		navRepo := &snapshotNavRepo{}
		builder := NewOfferSnapshotBuilder(NewNavigationService(navRepo), nil)
		stops := []model.RideStop{
			{Sequence: 1, Kind: model.DestinationKind, Lat: ride.DropoffLat, Lng: ride.DropoffLng},
		}
		base := builder.BuildBase(ride, stops, true, 0)
		if base.StopsCount == nil || *base.StopsCount != 0 {
			t.Fatalf("StopsCount = %v, want 0", base.StopsCount)
		}
		if base.TripDistanceM == nil || *base.TripDistanceM != 5000 {
			t.Errorf("TripDistanceM = %v, want 5000", base.TripDistanceM)
		}
		if calls := navRepo.recordedCalls(); len(calls) != 1 {
			t.Errorf("trip leg calls = %d, want 1 direct leg", len(calls))
		}
		// Consumer side: stops_count=0 is still present in the JSON payload.
		encoded, err := json.Marshal(builder.Build(base, &model.NearbyDriverResult{DriverID: "d", Lat: 9.93, Lng: -84.08}, time.Now(), 30*time.Second))
		if err != nil {
			t.Fatalf("marshal: %v", err)
		}
		if !strings.Contains(string(encoded), `"stops_count":0`) {
			t.Errorf("direct ride payload missing stops_count:0: %s", encoded)
		}
	})

	t.Run("stops load failure omits stops_count and trip metrics", func(t *testing.T) {
		navRepo := &snapshotNavRepo{}
		builder := NewOfferSnapshotBuilder(NewNavigationService(navRepo), nil)
		base := builder.BuildBase(ride, snapshotTestStops(), false, 0)
		if base.StopsCount != nil {
			t.Errorf("StopsCount = %v, want nil when stops are unknown", *base.StopsCount)
		}
		if base.TripDistanceM != nil || base.TripETASeconds != nil {
			t.Errorf("trip metrics = %v/%v, want omitted when stops are unknown", base.TripDistanceM, base.TripETASeconds)
		}
		if calls := navRepo.recordedCalls(); len(calls) != 0 {
			t.Errorf("trip route calls = %d, want 0 when stops are unknown", len(calls))
		}
	})

	t.Run("route failure omits numerics instead of 300/0 placeholders", func(t *testing.T) {
		navRepo := &snapshotNavRepo{
			routeFn: func(_, _, _, _ float64) ([]repository.RouteResult, error) {
				return nil, errors.New("no route in graph")
			},
		}
		builder := NewOfferSnapshotBuilder(NewNavigationService(navRepo), nil)
		base := builder.BuildBase(ride, nil, true, 0)
		if base.TripDistanceM != nil || base.TripETASeconds != nil {
			t.Fatalf("trip metrics = %v/%v, want omitted on route error", base.TripDistanceM, base.TripETASeconds)
		}
		snap := builder.Build(base, &model.NearbyDriverResult{DriverID: "d", Lat: 9.931, Lng: -84.081}, time.Now(), 30*time.Second)
		if snap.PickupDistanceM != nil || snap.PickupETASeconds != nil {
			t.Errorf("pickup metrics = %v/%v, want omitted on route error", snap.PickupDistanceM, snap.PickupETASeconds)
		}
		if snap.StopsCount == nil || *snap.StopsCount != 0 {
			t.Errorf("StopsCount = %v, want 0 (stop list loaded)", snap.StopsCount)
		}
		encoded, err := json.Marshal(snap)
		if err != nil {
			t.Fatalf("marshal: %v", err)
		}
		for _, key := range []string{"pickup_distance_m", "pickup_eta_seconds", "trip_distance_m", "trip_eta_seconds"} {
			if strings.Contains(string(encoded), `"`+key+`"`) {
				t.Errorf("unavailable %s must be omitted, got %s", key, encoded)
			}
		}
	})

	t.Run("pickup route failure keeps trip metrics", func(t *testing.T) {
		navRepo := &snapshotNavRepo{
			routeFn: func(fromLat, fromLng, toLat, toLng float64) ([]repository.RouteResult, error) {
				if approxCoord(fromLat, 9.931) && approxCoord(fromLng, -84.081) {
					return nil, errors.New("pickup leg unavailable")
				}
				return routeNodes(5500, fromLat, fromLng, toLat, toLng), nil
			},
		}
		builder := NewOfferSnapshotBuilder(NewNavigationService(navRepo), nil)
		base := builder.BuildBase(ride, nil, true, 0)
		snap := builder.Build(base, &model.NearbyDriverResult{DriverID: "d", Lat: 9.931, Lng: -84.081}, time.Now(), 30*time.Second)
		if snap.PickupDistanceM != nil || snap.PickupETASeconds != nil {
			t.Errorf("pickup metrics = %v/%v, want omitted", snap.PickupDistanceM, snap.PickupETASeconds)
		}
		if snap.TripDistanceM == nil || *snap.TripDistanceM != 5500 || snap.TripETASeconds == nil || *snap.TripETASeconds != 500 {
			t.Errorf("trip metrics = %v/%v, want 5500/500", snap.TripDistanceM, snap.TripETASeconds)
		}
	})

	t.Run("nil routing service omits all route metrics", func(t *testing.T) {
		builder := NewOfferSnapshotBuilder(nil, nil)
		base := builder.BuildBase(ride, nil, true, 0)
		snap := builder.Build(base, &model.NearbyDriverResult{DriverID: "d", Lat: 9.931, Lng: -84.081}, time.Now(), 30*time.Second)
		if snap.TripDistanceM != nil || snap.TripETASeconds != nil || snap.PickupDistanceM != nil || snap.PickupETASeconds != nil {
			t.Errorf("route metrics = %v/%v/%v/%v, want all omitted",
				snap.TripDistanceM, snap.TripETASeconds, snap.PickupDistanceM, snap.PickupETASeconds)
		}
	})
}

func TestOfferSnapshotAreaLabelFallbackAndPlacesLabeler(t *testing.T) {
	ride := snapshotTestRide()
	builderNoLabel := NewOfferSnapshotBuilder(nil, nil)
	base := builderNoLabel.BuildBase(ride, nil, true, 0)
	if base.PickupAreaLabel != "" || base.DropoffAreaLabel != "" {
		t.Errorf("labels with nil labeler = %q/%q, want omitted", base.PickupAreaLabel, base.DropoffAreaLabel)
	}

	empty := NewOfferSnapshotBuilder(nil, areaLabelerFunc(func(float64, float64) (string, error) {
		return "", nil
	})).BuildBase(ride, nil, true, 0)
	if empty.PickupAreaLabel != "" || empty.DropoffAreaLabel != "" {
		t.Errorf("labels with empty result = %q/%q, want omitted", empty.PickupAreaLabel, empty.DropoffAreaLabel)
	}

	failing := NewOfferSnapshotBuilder(nil, areaLabelerFunc(func(float64, float64) (string, error) {
		return "", errors.New("places db down")
	})).BuildBase(ride, nil, true, 0)
	if failing.PickupAreaLabel != "" || failing.DropoffAreaLabel != "" {
		t.Errorf("labels on labeler error = %q/%q, want omitted", failing.PickupAreaLabel, failing.DropoffAreaLabel)
	}
	if failing.StopsCount == nil || *failing.StopsCount != 0 {
		t.Errorf("stops_count should still be built when labels fail: %v", failing.StopsCount)
	}

	address := "Calle Exacta 123"
	repo := &stubPlacesRepo{place: &model.NearbyPlaceResult{
		Place: model.Place{ID: "p1", Name: "  Escazú  ", Address: &address},
	}}
	labeler := NewPlacesAreaLabeler(repo)
	label, err := labeler.LabelArea(9.93, -84.08)
	if err != nil {
		t.Fatalf("LabelArea: %v", err)
	}
	if label != "Escazú" {
		t.Errorf("label = %q, want Escazú (name only, never address)", label)
	}
	if repo.gotRadius != 1500 {
		t.Errorf("label search radius = %v, want locked 1500 m", repo.gotRadius)
	}

	unnamed := &stubPlacesRepo{place: &model.NearbyPlaceResult{Place: model.Place{ID: "p2", Name: "   ", Address: &address}}}
	if label, err := NewPlacesAreaLabeler(unnamed).LabelArea(9.93, -84.08); err != nil || label != "" {
		t.Errorf("unnamed place label = %q/%v, want empty/nil (no address fallback)", label, err)
	}
	if label, err := NewPlacesAreaLabeler(&stubPlacesRepo{}).LabelArea(9.93, -84.08); err != nil || label != "" {
		t.Errorf("no nearby place label = %q/%v, want empty/nil", label, err)
	}
	if label, err := NewPlacesAreaLabeler(&stubPlacesRepo{err: errors.New("db down")}).LabelArea(9.93, -84.08); err == nil || label != "" {
		t.Errorf("places error label = %q/%v, want empty + error", label, err)
	}
	if label, err := NewPlacesAreaLabeler(nil).LabelArea(9.93, -84.08); err != nil || label != "" {
		t.Errorf("nil repo label = %q/%v, want empty/nil", label, err)
	}
}

// --- dispatch tests -------------------------------------------------------

func newSnapshotDispatch(navRepo *snapshotNavRepo, rideRepo *fakeRideRepo, geo *fakeGeoRepo, hub *fakeHub, labeler AreaLabeler, commission float64) *DispatchService {
	var navSvc *NavigationService
	if navRepo != nil {
		navSvc = NewNavigationService(navRepo)
	}
	svc := NewDispatchService(rideRepo, geo, fakeUserRepo{}, hub, navSvc)
	svc.SetAreaLabeler(labeler)
	svc.SetPayoutCommissionRate(commission)
	return svc
}

func snapshotDispatchRouteFn(candidateLat, candidateLng float64) func(float64, float64, float64, float64) ([]repository.RouteResult, error) {
	return func(fromLat, fromLng, toLat, toLng float64) ([]repository.RouteResult, error) {
		switch {
		case approxCoord(fromLat, candidateLat) && approxCoord(fromLng, candidateLng):
			return routeNodes(825, fromLat, fromLng, toLat, toLng), nil
		case approxCoord(toLat, 9.935):
			return routeNodes(1540, fromLat, fromLng, toLat, toLng), nil
		case approxCoord(toLat, 9.94):
			return routeNodes(2530, fromLat, fromLng, toLat, toLng), nil
		case approxCoord(toLat, 9.95):
			return routeNodes(1430, fromLat, fromLng, toLat, toLng), nil
		default:
			return nil, errors.New("unexpected route leg")
		}
	}
}

func TestDispatchOfferSnapshotPayloadShapeAndPrivacy(t *testing.T) {
	const rideID = "ride-offer-snapshot"
	template := snapshotTestRide()
	template.ID = rideID
	geo := &fakeGeoRepo{drivers: []model.NearbyDriverResult{{DriverID: "driver-a", Lat: 9.931, Lng: -84.081}}}
	rideRepo := &fakeRideRepo{ride: template, stops: snapshotTestStops()}
	hub := newFakeHub("driver-a")
	navRepo := &snapshotNavRepo{routeFn: snapshotDispatchRouteFn(9.931, -84.081)}
	labeler := areaLabelerFunc(func(lat, lng float64) (string, error) {
		if approxCoord(lat, template.PickupLat) && approxCoord(lng, template.PickupLng) {
			return "Escazú", nil
		}
		return "San José centro", nil
	})
	svc := newSnapshotDispatch(navRepo, rideRepo, geo, hub, labeler, 0.15)
	traces := collectTraces(svc, 1)

	start := time.Now()
	if err := svc.Dispatch(pendingRide(rideID)); err != nil {
		t.Fatalf("Dispatch: %v", err)
	}
	awaitParkedOffer(t, svc, rideID)
	end := time.Now()

	snapshots := hub.offerSnapshots()
	if len(snapshots) != 1 {
		t.Fatalf("ride.offer snapshots sent = %d, want 1", len(snapshots))
	}
	snap := snapshots[0]
	if snap.RideID != rideID {
		t.Errorf("ride_id = %q, want %q", snap.RideID, rideID)
	}
	expiresAt, err := time.Parse(time.RFC3339Nano, snap.ExpiresAt)
	if err != nil {
		t.Fatalf("expires_at %q is not RFC3339: %v", snap.ExpiresAt, err)
	}
	if expiresAt.Before(start.Add(offerTimeout-time.Second)) || expiresAt.After(end.Add(offerTimeout+time.Second)) {
		t.Errorf("expires_at = %s, want ~start+%s (start=%s end=%s)", expiresAt, offerTimeout, start, end)
	}
	if snap.OfferTimeoutSeconds != 30 {
		t.Errorf("offer_timeout_seconds = %d, want 30", snap.OfferTimeoutSeconds)
	}
	if snap.PickupAreaLabel != "Escazú" || snap.DropoffAreaLabel != "San José centro" {
		t.Errorf("area labels = %q/%q", snap.PickupAreaLabel, snap.DropoffAreaLabel)
	}
	if snap.PickupDistanceM == nil || *snap.PickupDistanceM != 825 || snap.PickupETASeconds == nil || *snap.PickupETASeconds != 75 {
		t.Errorf("pickup metrics = %v/%v, want 825/75", snap.PickupDistanceM, snap.PickupETASeconds)
	}
	if snap.TripDistanceM == nil || *snap.TripDistanceM != 5500 || snap.TripETASeconds == nil || *snap.TripETASeconds != 500 {
		t.Errorf("trip metrics = %v/%v, want 5500/500", snap.TripDistanceM, snap.TripETASeconds)
	}
	if snap.StopsCount == nil || *snap.StopsCount != 2 {
		t.Errorf("stops_count = %v, want 2", snap.StopsCount)
	}
	if snap.PayoutAmountMinor == nil || *snap.PayoutAmountMinor != 1054 ||
		snap.Currency != "USD" || snap.MinorUnitExponent == nil || *snap.MinorUnitExponent != 2 {
		t.Errorf("payout = %v/%q/%v, want 1054/USD/2", snap.PayoutAmountMinor, snap.Currency, snap.MinorUnitExponent)
	}
	assertSnapshotPrivacy(t, snap, template.PickupAddress, template.DropoffAddress, "Secret Stop 1", "Secret Stop 2")

	if err := svc.DeclineOffer("driver-a", rideID); err != nil {
		t.Fatalf("DeclineOffer: %v", err)
	}
	tr := awaitTrace(t, traces)
	if tr.ReasonCounts()[skipDriverDeclined] != 1 {
		t.Errorf("trace reasons = %v, want one driver_declined", tr.ReasonCounts())
	}
}

func TestDispatchOfferSnapshotExpiryMatchesTimer(t *testing.T) {
	oldTimeout := offerTimeout
	offerTimeout = 180 * time.Millisecond
	defer func() { offerTimeout = oldTimeout }()

	const rideID = "ride-offer-timer"
	template := snapshotTestRide()
	template.ID = rideID
	geo := &fakeGeoRepo{drivers: []model.NearbyDriverResult{{DriverID: "driver-a", Lat: 9.931, Lng: -84.081}}}
	rideRepo := &fakeRideRepo{ride: template}
	hub := newFakeHub("driver-a")
	svc := newSnapshotDispatch(nil, rideRepo, geo, hub, nil, 0)
	traces := collectTraces(svc, 1)

	start := time.Now()
	if err := svc.Dispatch(pendingRide(rideID)); err != nil {
		t.Fatalf("Dispatch: %v", err)
	}
	awaitParkedOffer(t, svc, rideID)
	snapshots := hub.offerSnapshots()
	if len(snapshots) != 1 {
		t.Fatalf("ride.offer snapshots = %d, want 1", len(snapshots))
	}
	snap := snapshots[0]
	if snap.OfferTimeoutSeconds < 1 {
		t.Errorf("offer_timeout_seconds = %d, want positive integer", snap.OfferTimeoutSeconds)
	}
	expiresAt, err := time.Parse(time.RFC3339Nano, snap.ExpiresAt)
	if err != nil {
		t.Fatalf("expires_at %q: %v", snap.ExpiresAt, err)
	}
	want := start.Add(offerTimeout)
	if diff := expiresAt.Sub(want); diff < -100*time.Millisecond || diff > 200*time.Millisecond {
		t.Errorf("expires_at = %s, want ~%s (diff %s)", expiresAt, want, diff)
	}

	tr := awaitTrace(t, traces)
	elapsed := time.Since(start)
	if tr.ReasonCounts()[skipOfferTimeout] != 1 {
		t.Errorf("trace reasons = %v, want one offer_timeout", tr.ReasonCounts())
	}
	if elapsed < 120*time.Millisecond {
		t.Errorf("offer expired after %s, want to wait until the server timer deadline (~180ms)", elapsed)
	}
	if got := hub.offerClosedReasonsTo("driver-a"); len(got) != 1 || got[0] != "expired" {
		t.Errorf("offer_closed reasons = %v, want [expired]", got)
	}
}

func TestDispatchOfferSnapshotTripComputedOnceAndWithdrawalKeepsPrivacy(t *testing.T) {
	const rideID = "ride-offer-multi"
	template := snapshotTestRide()
	template.ID = rideID
	geo := &fakeGeoRepo{drivers: []model.NearbyDriverResult{
		{DriverID: "driver-a", Lat: 9.931, Lng: -84.081},
		{DriverID: "driver-b", Lat: 9.932, Lng: -84.082},
	}}
	rideRepo := &fakeRideRepo{ride: template}
	hub := newFakeHub("driver-a", "driver-b")
	navRepo := &snapshotNavRepo{
		routeFn: func(fromLat, fromLng, toLat, toLng float64) ([]repository.RouteResult, error) {
			// Candidate pickup legs are ~825 m; the trip leg is 5500 m.
			if approxCoord(fromLat, 9.931) || approxCoord(fromLat, 9.932) {
				return routeNodes(825, fromLat, fromLng, toLat, toLng), nil
			}
			return routeNodes(5500, fromLat, fromLng, toLat, toLng), nil
		},
	}
	svc := newSnapshotDispatch(navRepo, rideRepo, geo, hub, nil, 0.15)
	traces := collectTraces(svc, 1)

	if err := svc.Dispatch(pendingRide(rideID)); err != nil {
		t.Fatalf("Dispatch: %v", err)
	}
	first := awaitParkedOffer(t, svc, rideID)
	if first.driverID != "driver-a" {
		t.Fatalf("first offered driver = %q, want driver-a", first.driverID)
	}
	if err := svc.DeclineOffer("driver-a", rideID); err != nil {
		t.Fatalf("DeclineOffer(first): %v", err)
	}
	deadline := time.Now().Add(5 * time.Second)
	var second activeOffer
	for time.Now().Before(deadline) {
		svc.offerChannelsMu.Lock()
		cur, ok := svc.offerChannels[rideID]
		svc.offerChannelsMu.Unlock()
		if ok && cur.driverID == "driver-b" {
			second = cur
			break
		}
		time.Sleep(2 * time.Millisecond)
	}
	if second.driverID != "driver-b" {
		t.Fatal("no offer registered for driver-b")
	}

	snapshots := hub.offerSnapshots()
	if len(snapshots) != 2 {
		t.Fatalf("ride.offer snapshots = %d, want 2", len(snapshots))
	}
	tripLegs := 0
	pickupLegs := 0
	for _, call := range navRepo.recordedCalls() {
		if approxCoord(call.toLat, template.PickupLat) && approxCoord(call.toLng, template.PickupLng) {
			pickupLegs++
		} else {
			tripLegs++
		}
	}
	if tripLegs != 1 {
		t.Errorf("trip route leg calls = %d, want 1 computed once per dispatch attempt", tripLegs)
	}
	if pickupLegs != 2 {
		t.Errorf("pickup route calls = %d, want 2 (one per candidate)", pickupLegs)
	}
	for i, snap := range snapshots {
		if snap.RideID != rideID {
			t.Errorf("snapshot[%d].ride_id = %q, want %q", i, snap.RideID, rideID)
		}
		if snap.TripDistanceM == nil || *snap.TripDistanceM != 5500 || snap.TripETASeconds == nil || *snap.TripETASeconds != 500 {
			t.Errorf("snapshot[%d] trip metrics = %v/%v, want 5500/500", i, snap.TripDistanceM, snap.TripETASeconds)
		}
		if snap.PickupDistanceM == nil || *snap.PickupDistanceM != 825 || snap.PickupETASeconds == nil || *snap.PickupETASeconds != 75 {
			t.Errorf("snapshot[%d] pickup metrics = %v/%v, want 825/75", i, snap.PickupDistanceM, snap.PickupETASeconds)
		}
		assertSnapshotPrivacy(t, snap, template.PickupAddress, template.DropoffAddress)
	}

	// Withdrawal path: the offered driver gets the closed frame and no extra
	// offer is ever emitted; the already-sent snapshot stayed privacy-safe.
	rideRepo.setStatus("cancelled")
	if offered := svc.WithdrawOffer(rideID, "cancelled"); offered != "driver-b" {
		t.Fatalf("WithdrawOffer = %q, want driver-b", offered)
	}
	tr := awaitTrace(t, traces)
	if tr.Outcome() != "not_pending" {
		t.Errorf("trace outcome = %q, want not_pending", tr.Outcome())
	}
	if got := hub.offerClosedReasonsTo("driver-b"); len(got) != 1 || got[0] != "cancelled" {
		t.Errorf("offer_closed reasons = %v, want [cancelled]", got)
	}
	if got := hub.offerSnapshots(); len(got) != 2 {
		t.Errorf("ride.offer snapshots after withdrawal = %d, want 2 (no new offer)", len(got))
	}
}

func TestDispatchOfferSnapshotOnAcceptRace(t *testing.T) {
	const rideID = "ride-offer-accept-race"
	template := snapshotTestRide()
	template.ID = rideID
	geo := &fakeGeoRepo{drivers: []model.NearbyDriverResult{
		{DriverID: "driver-a", Lat: 9.931, Lng: -84.081},
		{DriverID: "driver-b", Lat: 9.932, Lng: -84.082},
	}}
	rideRepo := &fakeRideRepo{ride: template}
	hub := newFakeHub("driver-a", "driver-b")
	svc := newSnapshotDispatch(nil, rideRepo, geo, hub, nil, 0)
	traces := collectTraces(svc, 1)

	if err := svc.Dispatch(pendingRide(rideID)); err != nil {
		t.Fatalf("Dispatch: %v", err)
	}
	awaitParkedOffer(t, svc, rideID)
	if err := svc.HandleAccept("driver-a", rideID); err != nil {
		t.Fatalf("HandleAccept: %v", err)
	}
	tr := awaitTrace(t, traces)
	if tr.Outcome() != "accepted" {
		t.Errorf("trace outcome = %q, want accepted", tr.Outcome())
	}
	snapshots := hub.offerSnapshots()
	if len(snapshots) != 1 {
		t.Fatalf("ride.offer snapshots = %d, want 1 (driver-b must not be offered after accept)", len(snapshots))
	}
	if snapshots[0].RideID != rideID {
		t.Errorf("snapshot ride_id = %q, want %q", snapshots[0].RideID, rideID)
	}
	assertSnapshotPrivacy(t, snapshots[0], template.PickupAddress, template.DropoffAddress)
	if got := hub.offersSentTo("driver-b"); got != 0 {
		t.Errorf("offers to driver-b = %d, want 0 after accept race", got)
	}
}

func TestDispatchOfferSnapshotRouteFailureStillSendsOffer(t *testing.T) {
	const rideID = "ride-offer-route-fail"
	template := snapshotTestRide()
	template.ID = rideID
	geo := &fakeGeoRepo{drivers: []model.NearbyDriverResult{{DriverID: "driver-a", Lat: 9.931, Lng: -84.081}}}
	rideRepo := &fakeRideRepo{ride: template}
	hub := newFakeHub("driver-a")
	navRepo := &snapshotNavRepo{
		routeFn: func(_, _, _, _ float64) ([]repository.RouteResult, error) {
			return nil, errors.New("routing outage")
		},
	}
	svc := newSnapshotDispatch(navRepo, rideRepo, geo, hub, nil, 0)
	traces := collectTraces(svc, 1)

	if err := svc.Dispatch(pendingRide(rideID)); err != nil {
		t.Fatalf("Dispatch: %v", err)
	}
	awaitParkedOffer(t, svc, rideID)
	snapshots := hub.offerSnapshots()
	if len(snapshots) != 1 {
		t.Fatalf("ride.offer snapshots = %d, want 1", len(snapshots))
	}
	snap := snapshots[0]
	if snap.RideID != rideID || snap.OfferTimeoutSeconds != 30 || snap.ExpiresAt == "" {
		t.Errorf("base snapshot fields missing: %+v", snap)
	}
	if snap.TripDistanceM != nil || snap.TripETASeconds != nil || snap.PickupDistanceM != nil || snap.PickupETASeconds != nil {
		t.Errorf("route metrics = %v/%v/%v/%v, want omitted on route failure",
			snap.TripDistanceM, snap.TripETASeconds, snap.PickupDistanceM, snap.PickupETASeconds)
	}
	if snap.StopsCount == nil || *snap.StopsCount != 0 {
		t.Errorf("stops_count = %v, want 0 (direct ride)", snap.StopsCount)
	}
	if snap.PayoutAmountMinor == nil || *snap.PayoutAmountMinor != 1240 || snap.Currency != "USD" ||
		snap.MinorUnitExponent == nil || *snap.MinorUnitExponent != 2 {
		t.Errorf("payout = %v/%q/%v, want 1240/USD/2", snap.PayoutAmountMinor, snap.Currency, snap.MinorUnitExponent)
	}
	if err := svc.DeclineOffer("driver-a", rideID); err != nil {
		t.Fatalf("DeclineOffer: %v", err)
	}
	_ = awaitTrace(t, traces)
}

func TestDispatchOfferSnapshotStopsFailureOmitsTripButSends(t *testing.T) {
	const rideID = "ride-offer-stops-fail"
	template := snapshotTestRide()
	template.ID = rideID
	geo := &fakeGeoRepo{drivers: []model.NearbyDriverResult{{DriverID: "driver-a", Lat: 9.931, Lng: -84.081}}}
	rideRepo := &fakeRideRepo{ride: template, stopsErr: errors.New("stops read failed")}
	hub := newFakeHub("driver-a")
	navRepo := &snapshotNavRepo{routeFn: snapshotDispatchRouteFn(9.931, -84.081)}
	svc := newSnapshotDispatch(navRepo, rideRepo, geo, hub, nil, 0)
	traces := collectTraces(svc, 1)

	if err := svc.Dispatch(pendingRide(rideID)); err != nil {
		t.Fatalf("Dispatch: %v", err)
	}
	awaitParkedOffer(t, svc, rideID)
	snapshots := hub.offerSnapshots()
	if len(snapshots) != 1 {
		t.Fatalf("ride.offer snapshots = %d, want 1", len(snapshots))
	}
	snap := snapshots[0]
	if snap.StopsCount != nil {
		t.Errorf("stops_count = %v, want omitted when stops read fails", *snap.StopsCount)
	}
	if snap.TripDistanceM != nil || snap.TripETASeconds != nil {
		t.Errorf("trip metrics = %v/%v, want omitted when stops read fails", snap.TripDistanceM, snap.TripETASeconds)
	}
	if snap.PickupDistanceM == nil || *snap.PickupDistanceM != 825 || snap.PickupETASeconds == nil || *snap.PickupETASeconds != 75 {
		t.Errorf("pickup metrics = %v/%v, want 825/75", snap.PickupDistanceM, snap.PickupETASeconds)
	}
	if len(navRepo.recordedCalls()) != 1 {
		t.Errorf("route calls = %d, want 1 pickup leg only (no trip route)", len(navRepo.recordedCalls()))
	}
	if err := svc.DeclineOffer("driver-a", rideID); err != nil {
		t.Fatalf("DeclineOffer: %v", err)
	}
	_ = awaitTrace(t, traces)
}
