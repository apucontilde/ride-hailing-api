package authz

import (
	"testing"

	"ride-hailing-api/internal/model"
)

func TestCanModifyRidePaymentRecoveryStates(t *testing.T) {
	owner := NewRiderActor(riderA)

	tests := []struct {
		name   string
		ride   model.Ride
		action RideAction
		want   Decision
	}{
		{
			name:   "completed pending with method editable",
			ride:   model.Ride{ID: rideID, RiderID: riderA, Status: "completed", PaymentStatus: model.PaymentStatusPending, PaymentMethodID: strptr("pm-1")},
			action: RideActionUpdatePaymentMethod,
			want:   Allow(),
		},
		{
			name:   "completed pending without method editable",
			ride:   model.Ride{ID: rideID, RiderID: riderA, Status: "completed", PaymentStatus: model.PaymentStatusPending},
			action: RideActionUpdatePaymentMethod,
			want:   Allow(),
		},
		{
			name:   "completed failed editable",
			ride:   model.Ride{ID: rideID, RiderID: riderA, Status: "completed", PaymentStatus: model.PaymentStatusFailed},
			action: RideActionUpdatePaymentMethod,
			want:   Allow(),
		},
		{
			name:   "completed paid locked",
			ride:   model.Ride{ID: rideID, RiderID: riderA, Status: "completed", PaymentStatus: model.PaymentStatusPaid},
			action: RideActionUpdatePaymentMethod,
			want:   Deny(ReasonInvalidState),
		},
		{
			name:   "no_driver_available locked",
			ride:   model.Ride{ID: rideID, RiderID: riderA, Status: "no_driver_available", PaymentStatus: model.PaymentStatusPending},
			action: RideActionUpdatePaymentMethod,
			want:   Deny(ReasonInvalidState),
		},
		{
			name:   "cancelled locked even with failed payment",
			ride:   model.Ride{ID: rideID, RiderID: riderA, Status: "cancelled", PaymentStatus: model.PaymentStatusFailed},
			action: RideActionUpdatePaymentMethod,
			want:   Deny(ReasonInvalidState),
		},
		{
			name:   "completed pending without method cannot retry before attach",
			ride:   model.Ride{ID: rideID, RiderID: riderA, Status: "completed", PaymentStatus: model.PaymentStatusPending},
			action: RideActionRetryPayment,
			want:   Deny(ReasonInvalidState),
		},
		{
			name:   "completed pending with method retry allowed",
			ride:   model.Ride{ID: rideID, RiderID: riderA, Status: "completed", PaymentStatus: model.PaymentStatusPending, PaymentMethodID: strptr("pm-1")},
			action: RideActionRetryPayment,
			want:   Allow(),
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := CanModifyRide(owner, tc.ride, tc.action); got != tc.want {
				t.Fatalf("CanModifyRide(%s) = %+v, want %+v", tc.action, got, tc.want)
			}
		})
	}
}
