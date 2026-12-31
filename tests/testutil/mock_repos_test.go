package testutil

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"testing"
	"time"

	"ride-hailing-api/internal/config"
	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
	"ride-hailing-api/internal/service"
)

// TestMockErrorsLockstep pins the lockstep from api_plans [errors] step 3: the
// mocks must return the repository sentinels, not their own invented taxonomy.
// A missed mock fails silently (the suite stays green while asserting behaviour
// that cannot happen in production), so this is enforced by the suite.

func TestMockFindByEmailReturnsErrNotFound(t *testing.T) {
	m := NewMockUserRepo()
	_, err := m.FindByEmail("nobody@example.com")
	if !errors.Is(err, repository.ErrNotFound) {
		t.Fatalf("mock FindByEmail missing user = %v, want ErrNotFound", err)
	}
}

func TestMockCreateUserDuplicateEmailReturnsErrConflict(t *testing.T) {
	m := NewMockUserRepo()
	if err := m.CreateUser(&model.User{Email: "dup@example.com", Phone: "+15550000001"}); err != nil {
		t.Fatalf("first CreateUser failed: %v", err)
	}
	err := m.CreateUser(&model.User{Email: "dup@example.com", Phone: "+15550000002"})
	if !errors.Is(err, repository.ErrConflict) {
		t.Fatalf("mock CreateUser duplicate email = %v, want ErrConflict", err)
	}
}

// TestAuthServiceRejectsExpiredRefreshToken pins the expiry divergence fixed in
// api_plans [errors] step 3: the mock returns the token model (with a past
// ExpiresAt) and the SERVICE rejects it, so the real service-expiry branch is
// the thing under test rather than a mock-side invented error.
func TestAuthServiceRejectsExpiredRefreshToken(t *testing.T) {
	repo := NewMockUserRepo()
	svc := service.NewAuthService(&config.Config{JWTSecret: "test-secret"}, repo)

	// A token whose ExpiresAt is in the past. The repository returns it as-is;
	// the expiry rule lives in AuthService.RefreshAccessToken.
	const plaintext = "some-refresh-token"
	sum := sha256.Sum256([]byte(plaintext))
	if err := repo.CreateRefreshToken(&model.RefreshToken{
		UserID:    "user-1",
		TokenHash: hex.EncodeToString(sum[:]),
		ExpiresAt: time.Now().Add(-time.Minute),
	}); err != nil {
		t.Fatalf("CreateRefreshToken failed: %v", err)
	}

	_, err := svc.RefreshAccessToken(plaintext)
	if err == nil {
		t.Fatal("RefreshAccessToken with an expired token = nil, want error")
	}
	if !errors.Is(err, service.ErrInvalidRefreshToken) {
		t.Fatalf("RefreshAccessToken expired token error = %v, want ErrInvalidRefreshToken", err)
	}
}

// TestMockReplaceDestinationWithSnapsEnforcesStopSnapMapping mirrors the
// production all-or-nothing validation: the stop-snap map must cover every
// intermediate kind='stop' row exactly once (missing/unknown/duplicate sequence
// clears ALL persisted snaps).
func TestMockReplaceDestinationWithSnapsEnforcesStopSnapMapping(t *testing.T) {
	fp := func(v float64) *float64 { return &v }
	cases := []struct {
		name      string
		stopSnaps func() []repository.RideStopSnap
		wantSnaps bool
	}{
		{
			name: "valid one-to-one mapping persists",
			stopSnaps: func() []repository.RideStopSnap {
				return []repository.RideStopSnap{
					{Sequence: 1, SnappedLat: fp(9.936), SnappedLng: fp(-84.076)},
					{Sequence: 2, SnappedLat: fp(9.937), SnappedLng: fp(-84.075)},
				}
			},
			wantSnaps: true,
		},
		{
			name: "missing sequence clears all snaps",
			stopSnaps: func() []repository.RideStopSnap {
				return []repository.RideStopSnap{
					{Sequence: 1, SnappedLat: fp(9.936), SnappedLng: fp(-84.076)},
				}
			},
			wantSnaps: false,
		},
		{
			name: "unknown sequence clears all snaps",
			stopSnaps: func() []repository.RideStopSnap {
				return []repository.RideStopSnap{
					{Sequence: 1, SnappedLat: fp(9.936), SnappedLng: fp(-84.076)},
					{Sequence: 99, SnappedLat: fp(9.937), SnappedLng: fp(-84.075)},
				}
			},
			wantSnaps: false,
		},
		{
			name: "duplicate sequence clears all snaps",
			stopSnaps: func() []repository.RideStopSnap {
				return []repository.RideStopSnap{
					{Sequence: 1, SnappedLat: fp(9.936), SnappedLng: fp(-84.076)},
					{Sequence: 1, SnappedLat: fp(9.937), SnappedLng: fp(-84.075)},
				}
			},
			wantSnaps: false,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			repo := NewMockRideRepo()
			ride := &model.Ride{
				RiderID:   "rider-snap-mapping",
				PickupLat: 9.93, PickupLng: -84.08,
				PickupSnappedLat: fp(9.931), PickupSnappedLng: fp(-84.081),
				DropoffLat: 9.94, DropoffLng: -84.07,
				DropoffSnappedLat: fp(9.941), DropoffSnappedLng: fp(-84.071),
				Stops: []model.RideStop{
					{Sequence: 1, Kind: model.StopKind, Lat: 9.935, Lng: -84.075,
						SnappedLat: fp(9.9351), SnappedLng: fp(-84.0751), Address: "Stop 1"},
					{Sequence: 2, Kind: model.StopKind, Lat: 9.936, Lng: -84.074,
						SnappedLat: fp(9.9361), SnappedLng: fp(-84.0741), Address: "Stop 2"},
					{Sequence: 3, Kind: model.DestinationKind, Lat: 9.94, Lng: -84.07,
						SnappedLat: fp(9.941), SnappedLng: fp(-84.071), Address: "Old"},
				},
			}
			if err := repo.CreateRide(ride); err != nil {
				t.Fatalf("CreateRide: %v", err)
			}
			updated, err := repo.ReplaceDestinationWithSnaps(t.Context(), ride.ID, nil, repository.DestinationChange{
				Destination:      model.RideStop{Kind: model.DestinationKind, Lat: 9.95, Lng: -84.06, Address: "New"},
				PickupSnappedLat: fp(9.9311), PickupSnappedLng: fp(-84.0811),
				DropoffSnappedLat: fp(9.951), DropoffSnappedLng: fp(-84.061),
				StopSnaps: tc.stopSnaps(),
			})
			if err != nil {
				t.Fatalf("ReplaceDestinationWithSnaps: %v", err)
			}
			stops, err := repo.FindStopsByRideID(ride.ID)
			if err != nil {
				t.Fatalf("FindStopsByRideID: %v", err)
			}
			if !tc.wantSnaps {
				if updated.PickupSnappedLat != nil || updated.PickupSnappedLng != nil ||
					updated.DropoffSnappedLat != nil || updated.DropoffSnappedLng != nil {
					t.Fatalf("returned ride kept snaps on invalid mapping: %+v", updated)
				}
				for _, stop := range stops {
					if stop.SnappedLat != nil || stop.SnappedLng != nil {
						t.Fatalf("stop %d kept snaps on invalid mapping: %+v", stop.Sequence, stop)
					}
				}
				return
			}
			if updated.PickupSnappedLat == nil || *updated.PickupSnappedLat != 9.9311 ||
				updated.DropoffSnappedLat == nil || *updated.DropoffSnappedLat != 9.951 {
				t.Fatalf("returned ride snaps = %+v, want persisted pairs", updated)
			}
			if len(stops) != 3 {
				t.Fatalf("stops = %+v, want 3", stops)
			}
			for i, wantLat := range []float64{9.936, 9.937} {
				if stops[i].SnappedLat == nil || *stops[i].SnappedLat != wantLat {
					t.Fatalf("stop %d snaps = %+v, want lat %v", i+1, stops[i], wantLat)
				}
			}
			if stops[2].SnappedLat == nil || *stops[2].SnappedLat != 9.951 ||
				stops[2].Lat != 9.95 {
				t.Fatalf("destination stop = %+v, want mirrored dropoff snap and new raw dest", stops[2])
			}
		})
	}
}

// TestOfferIsNotFabricatedForUnknownDrivers guards the mock itself: with
// FabricateNearbyDriver off, an empty service area must yield an empty result
// set. If this regresses, every dispatch/offer test silently stops exercising
// the real candidate path and starts testing the fabricated driver instead.
func TestOfferIsNotFabricatedForUnknownDrivers(t *testing.T) {
	repo := NewStrictMockGeoRepo()
	drivers, err := repo.FindNearbyDrivers(40.7128, -74.0060, 10000, 5)
	if err != nil {
		t.Fatalf("FindNearbyDrivers: %v", err)
	}
	if len(drivers) != 0 {
		t.Fatalf("strict geo repo fabricated %d driver(s) with an empty service area", len(drivers))
	}

	// Sanity check that the lenient repo still fabricates, so the two modes
	// cannot be silently conflated.
	lenient := NewMockGeoRepo()
	drivers, err = lenient.FindNearbyDrivers(40.7128, -74.0060, 10000, 5)
	if err != nil {
		t.Fatalf("FindNearbyDrivers: %v", err)
	}
	if len(drivers) != 1 {
		t.Fatalf("expected the lenient repo to fabricate 1 driver, got %d", len(drivers))
	}
}
