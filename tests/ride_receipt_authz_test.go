package tests

import (
	"net/http"
	"strings"
	"testing"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/tests/testutil"
)

func seedAuthzRideWithDriver(t *testing.T, srv *testutil.TestServer, riderID, driverID, paymentMethodID, status string) *model.Ride {
	t.Helper()
	currency := "USD"
	ride := &model.Ride{
		RiderID:      riderID,
		PickupLat:    40.71,
		PickupLng:    -74.01,
		DropoffLat:   40.72,
		DropoffLng:   -74.02,
		FareCurrency: &currency,
		TotalFare:    12.5,
		BaseFare:     2,
		DistanceFare: 8,
		TimeFare:     2.5,
	}
	if driverID != "" {
		id := driverID
		ride.DriverID = &id
	}
	if paymentMethodID != "" {
		id := paymentMethodID
		ride.PaymentMethodID = &id
	}
	if err := srv.RideRepo.CreateRide(ride); err != nil {
		t.Fatalf("seed ride: %v", err)
	}
	testutil.SeedRideBreakdown(srv.FareRepo, ride)
	if status != "pending" {
		if err := srv.RideRepo.UpdateRideStatus(ride.ID, status, nil); err != nil {
			t.Fatalf("set ride status %q: %v", status, err)
		}
	}
	return ride
}

func TestRideAndReceiptObjectAuthorization(t *testing.T) {
	srv := newAuthzPaymentFixture(t)
	ownerToken, ownerID := authzRegisterUser(t, srv.TestServer, "authz.read.owner@test.com", "+12000001101")
	otherRiderToken, _ := authzRegisterUser(t, srv.TestServer, "authz.read.other@test.com", "+12000001102")
	assignedDriverToken, assignedDriverID := authzRegisterDriver(t, srv.TestServer, "authz.read.driver@test.com", "+12000001103")
	otherDriverToken, _ := authzRegisterDriver(t, srv.TestServer, "authz.read.driver2@test.com", "+12000001104")

	pmID := authzCreatePaymentMethod(t, srv.TestServer, ownerToken)
	ride := seedAuthzRideWithDriver(t, srv.TestServer, ownerID, assignedDriverID, pmID, "completed")

	// Put a tip on the ride to prove the receipt projects it only to the owner.
	tip := srv.DoRequest("POST", "/api/v1/rides/"+ride.ID+"/tip", ownerToken, map[string]any{"amount_cents": 750})
	tip.AssertStatus(t, http.StatusCreated)

	// Owner rider can read both the ride and its receipt, including tip and
	// payment metadata.
	ownerRide := srv.DoRequest("GET", "/api/v1/rides/"+ride.ID, ownerToken, nil)
	ownerRide.AssertStatus(t, http.StatusOK)
	ownerRide.AssertJSONHas(t, "ride.id", ride.ID)
	ownerRide.AssertJSONHas(t, "ride.payment_method_id", pmID)

	ownerReceipt := srv.DoRequest("GET", "/api/v1/rides/"+ride.ID+"/receipt", ownerToken, nil)
	ownerReceipt.AssertStatus(t, http.StatusOK)
	ownerReceipt.AssertJSONHas(t, "receipt.breakdown.tip_minor", float64(750))
	ownerReceipt.AssertJSONMissing(t, "receipt.tip_amount")

	// Assigned driver can read the ride and fare receipt, but gets the
	// driver-safe projection (no payment-method id, no rider tip amount).
	driverRide := srv.DoRequest("GET", "/api/v1/rides/"+ride.ID, assignedDriverToken, nil)
	driverRide.AssertStatus(t, http.StatusOK)
	driverRide.AssertJSONHas(t, "ride.id", ride.ID)
	driverRide.AssertJSONHas(t, "ride.payment_method_id", nil)
	if strings.Contains(string(driverRide.Body), pmID) {
		t.Fatalf("driver ride projection leaked payment_method_id: %s", driverRide.Body)
	}

	driverReceipt := srv.DoRequest("GET", "/api/v1/rides/"+ride.ID+"/receipt", assignedDriverToken, nil)
	driverReceipt.AssertStatus(t, http.StatusOK)
	driverReceipt.AssertJSONHas(t, "receipt.breakdown.total_minor", float64(1250))
	driverReceipt.AssertJSONHas(t, "receipt.breakdown.tip_minor", float64(0))
	driverReceipt.AssertJSONMissing(t, "receipt.tip_amount")

	// Foreign actors get 404 (no existence oracle) and no leaked payment/tip
	// data on either endpoint.
	for name, token := range map[string]string{
		"other rider":  otherRiderToken,
		"other driver": otherDriverToken,
	} {
		t.Run(name, func(t *testing.T) {
			read := srv.DoRequest("GET", "/api/v1/rides/"+ride.ID, token, nil)
			assertErrorCode(t, read, http.StatusNotFound, "NOT_FOUND")
			if strings.Contains(string(read.Body), pmID) {
				t.Fatalf("%s response leaked payment metadata: %s", name, read.Body)
			}
			receipt := srv.DoRequest("GET", "/api/v1/rides/"+ride.ID+"/receipt", token, nil)
			assertErrorCode(t, receipt, http.StatusNotFound, "NOT_FOUND")
			if strings.Contains(string(receipt.Body), "7.5") {
				t.Fatalf("%s receipt leaked tip: %s", name, receipt.Body)
			}
		})
	}

	// A driver not assigned to a ride is hidden on both endpoints.
	unassignedRide := seedAuthzRideWithDriver(t, srv.TestServer, ownerID, "", "", "completed")
	unassignedRideRead := srv.DoRequest("GET", "/api/v1/rides/"+unassignedRide.ID, assignedDriverToken, nil)
	assertErrorCode(t, unassignedRideRead, http.StatusNotFound, "NOT_FOUND")
	unassignedReceipt := srv.DoRequest("GET", "/api/v1/rides/"+unassignedRide.ID+"/receipt", assignedDriverToken, nil)
	assertErrorCode(t, unassignedReceipt, http.StatusNotFound, "NOT_FOUND")
	otherDriverRideRead := srv.DoRequest("GET", "/api/v1/rides/"+ride.ID, otherDriverToken, nil)
	assertErrorCode(t, otherDriverRideRead, http.StatusNotFound, "NOT_FOUND")
	otherDriverReceipt := srv.DoRequest("GET", "/api/v1/rides/"+ride.ID+"/receipt", otherDriverToken, nil)
	assertErrorCode(t, otherDriverReceipt, http.StatusNotFound, "NOT_FOUND")

	// Missing ride stays 404 for everyone.
	missing := srv.DoRequest("GET", "/api/v1/rides/44444444-4444-4444-4444-444444444444", ownerToken, nil)
	assertErrorCode(t, missing, http.StatusNotFound, "NOT_FOUND")
	missingReceipt := srv.DoRequest("GET", "/api/v1/rides/44444444-4444-4444-4444-444444444444/receipt", ownerToken, nil)
	assertErrorCode(t, missingReceipt, http.StatusNotFound, "NOT_FOUND")
}
