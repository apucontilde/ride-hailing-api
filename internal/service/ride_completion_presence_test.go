package service

import (
	"errors"
	"testing"
	"time"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
	"ride-hailing-api/internal/websocket"
)

type presenceUserRepo struct {
	repository.UserRepository
	driver *model.Driver
	err    error
}

func (r presenceUserRepo) FindDriverByID(string) (*model.Driver, error) {
	return r.driver, r.err
}

type presenceGeoRepo struct {
	repository.GeoRepository
	calls    int
	driverID string
	status   string
	touchErr error
}

func (r *presenceGeoRepo) TouchDriverPresence(driverID, status string) error {
	r.calls++
	r.driverID = driverID
	r.status = status
	return r.touchErr
}

func completionFixture(status string) (*captureFinalizeRepo, *model.Ride, string) {
	driverID := "driver-presence-1"
	ride := &model.Ride{
		ID: "ride-presence-1", DriverID: &driverID, Status: status,
		BaseFare: 1, DistanceFare: 1, TimeFare: 1, TotalFare: 3,
	}
	return &captureFinalizeRepo{ride: ride}, ride, driverID
}

func TestCompletionRefreshesOnlineDriverPresence(t *testing.T) {
	repo, ride, driverID := completionFixture("in_progress")
	userRepo := presenceUserRepo{driver: &model.Driver{UserID: driverID, Status: "online"}}
	geoRepo := &presenceGeoRepo{}
	svc := NewRideService(repo, userRepo, websocket.NewHub(), nil)
	svc.SetGeoRepository(geoRepo)

	if _, err := svc.AdvanceStatus(ride.ID, "completed", "driver", driverID); err != nil {
		t.Fatalf("AdvanceStatus: %v", err)
	}
	if geoRepo.calls != 1 || geoRepo.driverID != driverID || geoRepo.status != "online" {
		t.Fatalf("TouchDriverPresence calls=%d driver=%q status=%q, want 1/%q/online",
			geoRepo.calls, geoRepo.driverID, geoRepo.status, driverID)
	}
}

func TestCompletionDoesNotResurrectOfflineDriver(t *testing.T) {
	repo, ride, driverID := completionFixture("in_progress")
	userRepo := presenceUserRepo{driver: &model.Driver{UserID: driverID, Status: "offline"}}
	geoRepo := &presenceGeoRepo{}
	svc := NewRideService(repo, userRepo, websocket.NewHub(), nil)
	svc.SetGeoRepository(geoRepo)

	if _, err := svc.AdvanceStatus(ride.ID, "completed", "driver", driverID); err != nil {
		t.Fatalf("AdvanceStatus: %v", err)
	}
	if geoRepo.calls != 0 {
		t.Fatalf("TouchDriverPresence called %d times for an offline driver, want 0", geoRepo.calls)
	}
}

func TestCompletionSurvivesPresenceRefreshFailures(t *testing.T) {
	tests := []struct {
		name     string
		userRepo presenceUserRepo
		touchErr error
	}{
		{
			name:     "driver profile read fails",
			userRepo: presenceUserRepo{err: errors.New("db down")},
		},
		{
			name:     "driver has no position row",
			userRepo: presenceUserRepo{driver: &model.Driver{Status: "online"}},
			touchErr: repository.ErrNotFound,
		},
		{
			name:     "presence write fails",
			userRepo: presenceUserRepo{driver: &model.Driver{Status: "online"}},
			touchErr: errors.New("db down"),
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			repo, ride, driverID := completionFixture("in_progress")
			tt.userRepo.driver = withDriverID(tt.userRepo.driver, driverID)
			geoRepo := &presenceGeoRepo{touchErr: tt.touchErr}
			svc := NewRideService(repo, tt.userRepo, websocket.NewHub(), nil)
			svc.SetGeoRepository(geoRepo)

			got, err := svc.AdvanceStatus(ride.ID, "completed", "driver", driverID)
			if err != nil {
				t.Fatalf("AdvanceStatus must not fail because presence refresh failed: %v", err)
			}
			if got == nil || got.Status != "completed" {
				t.Fatalf("ride = %+v, want completed", got)
			}
		})
	}
}

func withDriverID(driver *model.Driver, id string) *model.Driver {
	if driver == nil {
		return nil
	}
	cp := *driver
	cp.UserID = id
	return &cp
}

func TestNonTerminalTransitionDoesNotRefreshPresence(t *testing.T) {
	repo, ride, driverID := completionFixture("accepted")
	userRepo := presenceUserRepo{driver: &model.Driver{UserID: driverID, Status: "online"}}
	geoRepo := &presenceGeoRepo{}
	svc := NewRideService(repo, userRepo, websocket.NewHub(), nil)
	svc.SetGeoRepository(geoRepo)

	ride.UpdatedAt = time.Now()
	if _, err := svc.AdvanceStatus(ride.ID, "driver_arrived", "driver", driverID); err != nil {
		t.Fatalf("AdvanceStatus: %v", err)
	}
	if geoRepo.calls != 0 {
		t.Fatalf("TouchDriverPresence called %d times on driver_arrived, want 0", geoRepo.calls)
	}
}
