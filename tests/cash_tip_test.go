package tests

import (
	"errors"
	"net/http"
	"testing"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
	"ride-hailing-api/tests/testutil"
)

const expectedCashTipConflictMessage = "Cash rides are paid directly to the driver; tips are only available for card or wallet rides."

func seedCompletedTypedRide(t *testing.T, srv *riderServicesFixture, riderID, methodType string) *model.Ride {
	t.Helper()
	currency := "USD"
	ride := &model.Ride{
		RiderID:           riderID,
		PickupLat:         40.71,
		PickupLng:         -74.01,
		DropoffLat:        40.72,
		DropoffLng:        -74.02,
		PaymentMethodType: methodType,
		PaymentStatus:     model.PaymentStatusPending,
		TotalFare:         12.5,
		BaseFare:          2,
		DistanceFare:      8,
		TimeFare:          2.5,
		SurgeMultiplier:   1,
		FareCurrency:      &currency,
	}
	if err := srv.RideRepo.CreateRide(ride); err != nil {
		t.Fatalf("seed %s ride: %v", methodType, err)
	}
	testutil.SeedRideBreakdown(srv.FareRepo, ride)
	if err := srv.RideRepo.UpdateRideStatus(ride.ID, "completed", nil); err != nil {
		t.Fatalf("complete %s ride: %v", methodType, err)
	}
	ride.Status = "completed"
	return ride
}

func TestCashRideTipsRejectedWithoutObligation(t *testing.T) {
	srv := newRiderServicesFixture(t)
	riderToken, riderID := srv.register(t, "cash.tip.rider@test.com", "+12000008201")
	cardID := createPaymentMethod(t, srv, riderToken)
	cashRide := seedCompletedTypedRide(t, srv, riderID, model.PaymentMethodTypeCash)

	cases := []struct {
		name string
		body map[string]any
	}{
		{"without saved method", map[string]any{"amount_cents": 500}},
		{"with saved card method", map[string]any{"amount_cents": 500, "payment_method_id": cardID}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			resp := srv.DoRequest("POST", "/api/v1/rides/"+cashRide.ID+"/tip", riderToken, tc.body)
			assertErrorCode(t, resp, http.StatusConflict, "CONFLICT")
			resp.AssertJSONHas(t, "error.message", expectedCashTipConflictMessage)
			if _, err := srv.tips.FindTipByRideID(cashRide.ID); !errors.Is(err, repository.ErrNotFound) {
				t.Fatalf("cash ride tip lookup = %v, want ErrNotFound", err)
			}
		})
	}

	// The mock repository mirrors the production transaction guard for direct
	// callers as well.
	if _, _, err := srv.tips.CreateTip(&model.RideTip{
		RideID: cashRide.ID, RiderID: riderID, AmountCents: 500,
	}); !errors.Is(err, repository.ErrConflict) || !errors.Is(err, repository.ErrCashPaymentOperationDenied) {
		t.Fatalf("direct cash tip error = %v, want ErrConflict + ErrCashPaymentOperationDenied", err)
	}

	receipt := srv.DoRequest("GET", "/api/v1/rides/"+cashRide.ID+"/receipt", riderToken, nil)
	receipt.AssertStatus(t, http.StatusOK)
	receipt.AssertJSONHas(t, "receipt.breakdown.tip_minor", float64(0))
}

func TestCardAndWalletRideTipsStillWorkAndReplay(t *testing.T) {
	srv := newRiderServicesFixture(t)
	riderToken, riderID := srv.register(t, "typed.tip.rider@test.com", "+12000008202")
	cardID := createPaymentMethod(t, srv, riderToken)

	walletResp := srv.DoRequest("POST", "/api/v1/rider/payment-methods", riderToken, map[string]any{
		"method_type": "wallet",
		"brand":       "wallet",
		"last4":       "9999",
	})
	walletResp.AssertStatus(t, http.StatusCreated)
	var walletOut struct {
		PaymentMethod struct {
			ID string `json:"id"`
		} `json:"payment_method"`
	}
	testutil.ParseJSON(t, walletResp.Body, &walletOut)
	walletID := walletOut.PaymentMethod.ID

	cases := []struct {
		name     string
		rideType string
		methodID string
	}{
		{"card", model.PaymentMethodTypeCard, cardID},
		{"wallet", model.PaymentMethodTypeWallet, walletID},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			ride := seedCompletedTypedRide(t, srv, riderID, tc.rideType)
			first := srv.DoRequest("POST", "/api/v1/rides/"+ride.ID+"/tip", riderToken, map[string]any{
				"amount_cents":      500,
				"payment_method_id": tc.methodID,
			})
			first.AssertStatus(t, http.StatusCreated)
			first.AssertJSONHas(t, "tip.ride_id", ride.ID)
			first.AssertJSONHas(t, "tip.amount_cents", float64(500))
			first.AssertJSONHas(t, "tip.currency", "USD")
			var firstOut struct {
				Tip struct {
					ID          string `json:"id"`
					AmountCents int64  `json:"amount_cents"`
				} `json:"tip"`
			}
			testutil.ParseJSON(t, first.Body, &firstOut)
			if firstOut.Tip.ID == "" {
				t.Fatal("tip id is empty")
			}

			replay := srv.DoRequest("POST", "/api/v1/rides/"+ride.ID+"/tip", riderToken, map[string]any{
				"amount_cents":      900,
				"payment_method_id": tc.methodID,
			})
			replay.AssertStatus(t, http.StatusOK)
			var replayOut struct {
				Tip struct {
					ID          string `json:"id"`
					AmountCents int64  `json:"amount_cents"`
				} `json:"tip"`
			}
			testutil.ParseJSON(t, replay.Body, &replayOut)
			if replayOut.Tip.ID != firstOut.Tip.ID || replayOut.Tip.AmountCents != 500 {
				t.Fatalf("replay tip = %+v, want stored id=%s amount_cents=500", replayOut.Tip, firstOut.Tip.ID)
			}

			receipt := srv.DoRequest("GET", "/api/v1/rides/"+ride.ID+"/receipt", riderToken, nil)
			receipt.AssertStatus(t, http.StatusOK)
			receipt.AssertJSONHas(t, "receipt.breakdown.tip_minor", float64(500))
		})
	}
}
