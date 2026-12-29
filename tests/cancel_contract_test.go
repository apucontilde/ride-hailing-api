package tests

import (
	"errors"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/tests/testutil"
)

func cancelRegisterUser(t *testing.T, srv *testutil.TestServer, seed int, driver bool) (token, userID string) {
	t.Helper()
	email := fmt.Sprintf("cancel.contract.%d@test.com", seed)
	srv.DoRequest("POST", "/api/v1/auth/register", "", map[string]string{
		"email":    email,
		"phone":    fmt.Sprintf("+55%08d", seed),
		"password": "SecurePass1",
	}).AssertStatus(t, http.StatusCreated)

	login := func() (string, string) {
		resp := srv.DoRequest("POST", "/api/v1/auth/login", "", map[string]string{
			"email":    email,
			"password": "SecurePass1",
		})
		resp.AssertStatus(t, http.StatusOK)
		var result struct {
			AccessToken string `json:"access_token"`
			User        struct {
				ID string `json:"id"`
			} `json:"user"`
		}
		testutil.ParseJSON(t, resp.Body, &result)
		return result.AccessToken, result.User.ID
	}
	token, userID = login()
	if driver {
		srv.DoRequest("POST", "/api/v1/driver/register", token, nil).AssertStatus(t, http.StatusCreated)
		// Re-login so the JWT carries role="driver".
		token, userID = login()
	}
	return token, userID
}

func cancelSeedRide(t *testing.T, srv *testutil.TestServer, riderID string) string {
	t.Helper()
	currency := "USD"
	ride := &model.Ride{
		RiderID:        riderID,
		PickupLat:      40.7128,
		PickupLng:      -74.0060,
		DropoffLat:     40.7580,
		DropoffLng:     -73.9855,
		PickupAddress:  "A",
		DropoffAddress: "B",
		VehicleType:    "sedan",
		FareCurrency:   &currency,
		TotalFare:      12.5,
	}
	if err := srv.RideRepo.CreateRide(ride); err != nil {
		t.Fatalf("seed ride: %v", err)
	}
	testutil.SeedRideBreakdown(srv.FareRepo, ride)
	return ride.ID
}

func TestCancelRideHandlerMalformedID422(t *testing.T) {
	srv := testutil.NewStrictTestServer(t)
	defer srv.Close()
	token, _ := cancelRegisterUser(t, srv, 1001, false)

	resp := srv.DoRequest("POST", "/api/v1/rides/not-a-uuid/cancel", token, nil)
	resp.AssertStatus(t, http.StatusUnprocessableEntity)
	resp.AssertJSONHas(t, "error.code", "VALIDATION_ERROR")
	resp.AssertJSONHas(t, "error.message", "invalid ride id")
}

func TestCancelRideHandlerOwnership404(t *testing.T) {
	srv := testutil.NewStrictTestServer(t)
	defer srv.Close()

	rider1, rider1ID := cancelRegisterUser(t, srv, 1002, false)
	rider2, _ := cancelRegisterUser(t, srv, 1003, false)
	driver1, driver1ID := cancelRegisterUser(t, srv, 1004, true)
	driver2, _ := cancelRegisterUser(t, srv, 1005, true)

	pendingID := cancelSeedRide(t, srv, rider1ID)
	assignedID := cancelSeedRide(t, srv, rider1ID)
	if err := srv.RideRepo.AssignDriver(assignedID, driver1ID); err != nil {
		t.Fatalf("assign driver: %v", err)
	}

	reason := map[string]string{"reason_code": "other"}

	t.Run("foreign rider", func(t *testing.T) {
		resp := srv.DoRequest("POST", "/api/v1/rides/"+pendingID+"/cancel", rider2, reason)
		resp.AssertStatus(t, http.StatusNotFound)
		resp.AssertJSONHas(t, "error.code", "NOT_FOUND")
		resp.AssertJSONHas(t, "error.message", "ride not found")
	})
	t.Run("unassigned driver", func(t *testing.T) {
		resp := srv.DoRequest("POST", "/api/v1/driver/rides/"+pendingID+"/cancel", driver1, reason)
		resp.AssertStatus(t, http.StatusNotFound)
		resp.AssertJSONHas(t, "error.code", "NOT_FOUND")
		resp.AssertJSONHas(t, "error.message", "ride not found")
	})
	t.Run("other driver", func(t *testing.T) {
		resp := srv.DoRequest("POST", "/api/v1/driver/rides/"+assignedID+"/cancel", driver2, reason)
		resp.AssertStatus(t, http.StatusNotFound)
		resp.AssertJSONHas(t, "error.code", "NOT_FOUND")
		resp.AssertJSONHas(t, "error.message", "ride not found")
	})
	t.Run("missing ride", func(t *testing.T) {
		resp := srv.DoRequest("POST", "/api/v1/rides/00000000-0000-0000-0000-000000000000/cancel", rider1, reason)
		resp.AssertStatus(t, http.StatusNotFound)
		resp.AssertJSONHas(t, "error.code", "NOT_FOUND")
		resp.AssertJSONHas(t, "error.message", "ride not found")
	})
}

func TestCancelRideHandlerRiderSuccessFreshAndRepeat(t *testing.T) {
	srv := testutil.NewStrictTestServer(t)
	defer srv.Close()
	rider, riderID := cancelRegisterUser(t, srv, 1006, false)
	rideID := cancelSeedRide(t, srv, riderID)

	cancelBody := map[string]string{"reason_code": "rider_changed_plan"}
	resp := srv.DoRequest("POST", "/api/v1/rides/"+rideID+"/cancel", rider, cancelBody)
	resp.AssertStatus(t, http.StatusOK)
	resp.AssertJSONHas(t, "ride.status", "cancelled")
	resp.AssertJSONHas(t, "ride.cancelled_at")
	resp.AssertJSONHas(t, "ride.cancellation_reason_code", "rider_changed_plan")
	if events := srv.RideRepo.EventsForRide(rideID); len(events) != 1 || events[0].Actor != "rider" || events[0].ToStatus != "cancelled" || events[0].Reason != "rider_changed_plan" {
		t.Fatalf("events = %+v, want one rider cancelled event", events)
	}

	repeat := srv.DoRequest("POST", "/api/v1/rides/"+rideID+"/cancel", rider, cancelBody)
	repeat.AssertStatus(t, http.StatusOK)
	repeat.AssertJSONHas(t, "ride.status", "cancelled")
	repeat.AssertJSONHas(t, "ride.cancelled_at")
	if events := srv.RideRepo.EventsForRide(rideID); len(events) != 1 {
		t.Fatalf("events after repeat = %d, want 1 (no duplicate)", len(events))
	}
}

func TestCancelRideHandlerAssignedDriverSuccess(t *testing.T) {
	srv := testutil.NewStrictTestServer(t)
	defer srv.Close()
	_, riderID := cancelRegisterUser(t, srv, 1007, false)
	driver, driverID := cancelRegisterUser(t, srv, 1008, true)
	rideID := cancelSeedRide(t, srv, riderID)
	if err := srv.RideRepo.AssignDriver(rideID, driverID); err != nil {
		t.Fatalf("assign driver: %v", err)
	}

	resp := srv.DoRequest("POST", "/api/v1/driver/rides/"+rideID+"/cancel", driver, map[string]string{
		"reason_code": "driver_unavailable",
	})
	resp.AssertStatus(t, http.StatusOK)
	resp.AssertJSONHas(t, "ride.status", "cancelled")
	resp.AssertJSONHas(t, "ride.cancelled_at")
	resp.AssertJSONHas(t, "ride.cancellation_reason_code", "driver_unavailable")
	events := srv.RideRepo.EventsForRide(rideID)
	if len(events) != 1 || events[0].Actor != "driver" || events[0].FromStatus != "accepted" || events[0].Reason != "driver_unavailable" {
		t.Fatalf("events = %+v, want one driver cancelled event from accepted", events)
	}
}

func TestCancelRideHandlerTerminalIs409(t *testing.T) {
	srv := testutil.NewStrictTestServer(t)
	defer srv.Close()
	rider, riderID := cancelRegisterUser(t, srv, 1009, false)

	for i, status := range []string{"in_progress", "completed", "no_driver_available"} {
		t.Run(status, func(t *testing.T) {
			rideID := cancelSeedRide(t, srv, riderID)
			if err := srv.RideRepo.UpdateRideStatus(rideID, status, nil); err != nil {
				t.Fatalf("seed %s (case %d): %v", status, i, err)
			}
			resp := srv.DoRequest("POST", "/api/v1/rides/"+rideID+"/cancel", rider, map[string]string{
				"reason_code": "other",
			})
			resp.AssertStatus(t, http.StatusConflict)
			resp.AssertJSONHas(t, "error.code", "CONFLICT")
			resp.AssertJSONHas(t, "error.message", "ride can no longer be cancelled")
			if events := srv.RideRepo.EventsForRide(rideID); len(events) != 0 {
				t.Errorf("events = %d, want 0 for terminal %s", len(events), status)
			}
		})
	}
}

func TestCancelRideHandlerRepoFailureIs500(t *testing.T) {
	srv := testutil.NewStrictTestServer(t)
	defer srv.Close()
	rider, riderID := cancelRegisterUser(t, srv, 1010, false)
	rideID := cancelSeedRide(t, srv, riderID)
	srv.RideRepo.SetFailNext(errors.New("pq: connection reset by peer"))

	resp := srv.DoRequest("POST", "/api/v1/rides/"+rideID+"/cancel", rider, map[string]string{
		"reason_code": "other",
	})
	resp.AssertStatus(t, http.StatusInternalServerError)
	resp.AssertJSONHas(t, "error.code", "INTERNAL")
	resp.AssertJSONHas(t, "error.message", "failed to cancel ride")
	if strings.Contains(string(resp.Body), "pq:") || strings.Contains(string(resp.Body), "connection reset") {
		t.Fatalf("body leaks driver error: %s", resp.Body)
	}
	got, err := srv.RideRepo.FindByID(rideID)
	if err != nil {
		t.Fatalf("reload ride: %v", err)
	}
	if got.Status != "pending" {
		t.Errorf("status = %q, want pending after failed cancel", got.Status)
	}
}
