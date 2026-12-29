package tests

import (
	"net/http"
	"testing"

	"ride-hailing-api/tests/testutil"
)

func TestCancelRideReasonContractValidation(t *testing.T) {
	srv := testutil.NewStrictTestServer(t)
	defer srv.Close()
	rider, riderID := cancelRegisterUser(t, srv, 2001, false)

	t.Run("malformed json body is 400", func(t *testing.T) {
		rideID := cancelSeedRide(t, srv, riderID)
		resp := doRawRequest(t, srv, http.MethodPost, "/api/v1/rides/"+rideID+"/cancel", rider, "{", map[string]string{"Idempotency-Key": "cancel-malformed-body-1"})
		resp.AssertStatus(t, http.StatusBadRequest)
		resp.AssertJSONHas(t, "error.code", "BAD_REQUEST")
		resp.AssertJSONHas(t, "error.message", "Malformed request body")
		if events := srv.RideRepo.EventsForRide(rideID); len(events) != 0 {
			t.Fatalf("malformed body wrote events: %+v", events)
		}
	})

	t.Run("missing or blank reason is 422 before writes", func(t *testing.T) {
		for _, tc := range []struct {
			name string
			body map[string]string
		}{
			{"absent body", nil},
			{"empty object", map[string]string{}},
			{"blank reason", map[string]string{"reason_code": "   "}},
		} {
			t.Run(tc.name, func(t *testing.T) {
				rideID := cancelSeedRide(t, srv, riderID)
				resp := srv.DoRequest(http.MethodPost, "/api/v1/rides/"+rideID+"/cancel", rider, tc.body)
				resp.AssertStatus(t, http.StatusUnprocessableEntity)
				resp.AssertJSONHas(t, "error.code", "VALIDATION_ERROR")
				resp.AssertJSONHas(t, "error.message", "Cancellation reason is required")
				if events := srv.RideRepo.EventsForRide(rideID); len(events) != 0 {
					t.Fatalf("missing reason wrote events: %+v", events)
				}
				got, err := srv.RideRepo.FindByID(rideID)
				if err != nil {
					t.Fatalf("reload ride: %v", err)
				}
				if got.Status != "pending" {
					t.Errorf("status = %q, want pending after missing reason", got.Status)
				}
			})
		}
	})

	t.Run("detail alias is rejected", func(t *testing.T) {
		rideID := cancelSeedRide(t, srv, riderID)
		resp := srv.DoRequest(http.MethodPost, "/api/v1/rides/"+rideID+"/cancel", rider, map[string]string{
			"reason_code": "rider_changed_plan",
			"detail":      "legacy alias",
		})
		resp.AssertStatus(t, http.StatusUnprocessableEntity)
		resp.AssertJSONHas(t, "error.code", "VALIDATION_ERROR")
		resp.AssertJSONHas(t, "error.message", "Invalid detail")
		if events := srv.RideRepo.EventsForRide(rideID); len(events) != 0 {
			t.Fatalf("detail alias wrote events: %+v", events)
		}
		got, err := srv.RideRepo.FindByID(rideID)
		if err != nil {
			t.Fatalf("reload ride: %v", err)
		}
		if got.Status != "pending" {
			t.Errorf("status = %q, want pending after detail alias", got.Status)
		}
	})

	t.Run("unknown reason code is 422 standard envelope", func(t *testing.T) {
		rideID := cancelSeedRide(t, srv, riderID)
		resp := srv.DoRequest(http.MethodPost, "/api/v1/rides/"+rideID+"/cancel", rider, map[string]string{
			"reason_code": "not_a_real_reason",
		})
		resp.AssertStatus(t, http.StatusUnprocessableEntity)
		resp.AssertJSONHas(t, "error.code", "VALIDATION_ERROR")
		resp.AssertJSONHas(t, "error.message", "Invalid cancellation reason")
		if events := srv.RideRepo.EventsForRide(rideID); len(events) != 0 {
			t.Fatalf("invalid reason wrote events: %+v", events)
		}
		got, err := srv.RideRepo.FindByID(rideID)
		if err != nil {
			t.Fatalf("reload ride: %v", err)
		}
		if got.Status != "pending" {
			t.Errorf("status = %q, want pending after invalid reason", got.Status)
		}
	})

	t.Run("actor mismatch reason is 422", func(t *testing.T) {
		rideID := cancelSeedRide(t, srv, riderID)
		resp := srv.DoRequest(http.MethodPost, "/api/v1/rides/"+rideID+"/cancel", rider, map[string]string{
			"reason_code": "driver_unavailable",
		})
		resp.AssertStatus(t, http.StatusUnprocessableEntity)
		resp.AssertJSONHas(t, "error.code", "VALIDATION_ERROR")
		resp.AssertJSONHas(t, "error.message", "Cancellation reason does not apply to this ride")
	})

	t.Run("valid reason and note are recorded and returned", func(t *testing.T) {
		rideID := cancelSeedRide(t, srv, riderID)
		resp := srv.DoRequest(http.MethodPost, "/api/v1/rides/"+rideID+"/cancel", rider, map[string]string{
			"reason_code": "rider_changed_plan",
			"note":        "plans changed",
		})
		resp.AssertStatus(t, http.StatusOK)
		resp.AssertJSONHas(t, "ride.status", "cancelled")
		resp.AssertJSONHas(t, "ride.cancelled_by", "rider")
		resp.AssertJSONHas(t, "ride.cancellation_reason_code", "rider_changed_plan")
		resp.AssertJSONHas(t, "ride.cancellation_reason_label", "Rider changed plans")
		resp.AssertJSONHas(t, "ride.cancellation_note", "plans changed")
		resp.AssertJSONHas(t, "ride.cancellation_fee_cents", float64(0))
		resp.AssertJSONHas(t, "ride.cancellation_fee_waiver_reason", "no_policy")
		events := srv.RideRepo.EventsForRide(rideID)
		if len(events) != 1 || events[0].Actor != "rider" || events[0].Reason != "rider_changed_plan" {
			t.Fatalf("events = %+v, want one rider event with reason", events)
		}
		// The reason/fee snapshot is visible on subsequent ride/history/receipt reads.
		get := srv.DoRequest(http.MethodGet, "/api/v1/rides/"+rideID, rider, nil)
		get.AssertStatus(t, http.StatusOK)
		get.AssertJSONHas(t, "ride.cancellation_reason_code", "rider_changed_plan")
		get.AssertJSONHas(t, "ride.cancellation_fee_cents", float64(0))
		history := srv.DoRequest(http.MethodGet, "/api/v1/rides/history", rider, nil)
		history.AssertStatus(t, http.StatusOK)
		history.AssertJSONHas(t, "rides.0.cancellation_reason_code", "rider_changed_plan")
		history.AssertJSONHas(t, "rides.0.cancellation_fee_waiver_reason", "no_policy")
		receipt := srv.DoRequest(http.MethodGet, "/api/v1/rides/"+rideID+"/receipt", rider, nil)
		receipt.AssertStatus(t, http.StatusOK)
		receipt.AssertJSONHas(t, "receipt.cancellation.reason_code", "rider_changed_plan")
		receipt.AssertJSONHas(t, "receipt.cancellation.reason_label", "Rider changed plans")
		receipt.AssertJSONHas(t, "receipt.cancellation.fee_cents", float64(0))
		missingReasonRepeat := srv.DoRequest(http.MethodPost, "/api/v1/rides/"+rideID+"/cancel", rider, map[string]string{})
		missingReasonRepeat.AssertStatus(t, http.StatusUnprocessableEntity)
		missingReasonRepeat.AssertJSONHas(t, "error.code", "VALIDATION_ERROR")
		missingReasonRepeat.AssertJSONHas(t, "error.message", "Cancellation reason is required")
		repeat := srv.DoRequest(http.MethodPost, "/api/v1/rides/"+rideID+"/cancel", rider, map[string]string{
			"reason_code": "rider_changed_plan",
		})
		repeat.AssertStatus(t, http.StatusOK)
		repeat.AssertJSONHas(t, "ride.status", "cancelled")
		badRepeat := srv.DoRequest(http.MethodPost, "/api/v1/rides/"+rideID+"/cancel", rider, map[string]string{
			"reason_code": "unknown_code",
		})
		badRepeat.AssertStatus(t, http.StatusUnprocessableEntity)
		if events := srv.RideRepo.EventsForRide(rideID); len(events) != 1 {
			t.Fatalf("events after repeats = %d, want 1", len(events))
		}
	})

	t.Run("note length limit", func(t *testing.T) {
		rideID := cancelSeedRide(t, srv, riderID)
		long := make([]byte, 501)
		for i := range long {
			long[i] = 'a'
		}
		resp := srv.DoRequest(http.MethodPost, "/api/v1/rides/"+rideID+"/cancel", rider, map[string]string{
			"reason_code": "safety",
			"note":        string(long),
		})
		resp.AssertStatus(t, http.StatusUnprocessableEntity)
		resp.AssertJSONHas(t, "error.message", "Cancellation note must be 500 characters or fewer")
	})
}

func TestCancelRideReasonDriverNoShowAccepted(t *testing.T) {
	srv := testutil.NewStrictTestServer(t)
	defer srv.Close()
	_, riderID := cancelRegisterUser(t, srv, 2002, false)
	driver, driverID := cancelRegisterUser(t, srv, 2003, true)
	rideID := cancelSeedRide(t, srv, riderID)
	if err := srv.RideRepo.AssignDriver(rideID, driverID); err != nil {
		t.Fatalf("assign driver: %v", err)
	}
	resp := srv.DoRequest(http.MethodPost, "/api/v1/driver/rides/"+rideID+"/cancel", driver, map[string]string{
		"reason_code": "rider_no_show",
		"note":        "rider never arrived",
	})
	resp.AssertStatus(t, http.StatusOK)
	resp.AssertJSONHas(t, "ride.status", "cancelled")
	resp.AssertJSONHas(t, "ride.cancelled_by", "driver")
	resp.AssertJSONHas(t, "ride.cancellation_reason_code", "rider_no_show")
	resp.AssertJSONHas(t, "ride.cancellation_note", "rider never arrived")
}
