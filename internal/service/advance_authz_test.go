package service

import (
	"errors"
	"testing"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/websocket"
)

func TestAdvanceStatusEnforcesAssignedDriverPolicy(t *testing.T) {
	const (
		riderID    = "11111111-1111-1111-1111-111111111111"
		driverID   = "22222222-2222-2222-2222-222222222222"
		otherID    = "33333333-3333-3333-3333-333333333333"
		otherRider = "44444444-4444-4444-4444-444444444444"
	)

	tests := []struct {
		name      string
		status    string
		driverID  *string
		actor     string
		callerID  string
		newStatus string
		wantErr   error
		wantWrite bool
	}{
		{
			name: "assigned driver advances accepted", status: "accepted", driverID: strPtr(driverID),
			actor: "driver", callerID: driverID, newStatus: "driver_arrived", wantWrite: true,
		},
		{
			name: "unassigned driver hidden", status: "accepted", driverID: strPtr(driverID),
			actor: "driver", callerID: otherID, newStatus: "driver_arrived", wantErr: ErrNotRideDriver,
		},
		{
			name: "pending ride unassigned driver hidden", status: "pending",
			actor: "driver", callerID: driverID, newStatus: "accepted", wantErr: ErrNotRideDriver,
		},
		{
			name: "foreign rider hidden", status: "accepted", driverID: strPtr(driverID),
			actor: "rider", callerID: otherRider, newStatus: "driver_arrived", wantErr: ErrNotRideRider,
		},
		{
			name: "assigned driver terminal invalid transition", status: "completed", driverID: strPtr(driverID),
			actor: "driver", callerID: driverID, newStatus: "driver_arrived", wantErr: ErrInvalidTransition,
		},
		{
			name: "unknown role hidden", status: "accepted", driverID: strPtr(driverID),
			actor: "admin", callerID: riderID, newStatus: "driver_arrived", wantErr: ErrNotRideRider,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			ride := &model.Ride{ID: "ride-1", RiderID: riderID, DriverID: tt.driverID, Status: tt.status}
			repo := &cancelRideRepo{ride: ride}
			svc := NewRideService(repo, nil, websocket.NewHub(), nil)

			_, err := svc.AdvanceStatus("ride-1", tt.newStatus, tt.actor, tt.callerID)
			if tt.wantErr != nil {
				if !errors.Is(err, tt.wantErr) {
					t.Fatalf("error = %v, want %v", err, tt.wantErr)
				}
			} else if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if got := repo.updateCalls > 0; got != tt.wantWrite {
				t.Errorf("write attempted = %v, want %v", got, tt.wantWrite)
			}
		})
	}
}
