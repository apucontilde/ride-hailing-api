package tests

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/lib/pq"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/router"
	"ride-hailing-api/internal/service"
	"ride-hailing-api/tests/testutil"
)

type cancellationOptionBody struct {
	ReasonCode         string  `json:"reason_code"`
	Label              string  `json:"label"`
	FaultParty         string  `json:"fault_party"`
	Chargeable         bool    `json:"chargeable"`
	FeeCents           int64   `json:"fee_cents"`
	Currency           string  `json:"currency"`
	WaiverReason       string  `json:"waiver_reason"`
	FreeCancelUntil    *string `json:"free_cancel_until"`
	WaitThresholdUntil *string `json:"wait_threshold_until"`
	PolicyCode         string  `json:"policy_code"`
}

type cancellationOptionsBody struct {
	RideID      string                   `json:"ride_id"`
	Status      string                   `json:"status"`
	Actor       string                   `json:"actor"`
	AsOf        string                   `json:"as_of"`
	Currency    string                   `json:"currency"`
	Cancellable bool                     `json:"cancellable"`
	Options     []cancellationOptionBody `json:"options"`
}

func seedCancellationOptionsPolicy(t *testing.T, srv *riderServicesFixture, freeWindowS int) {
	t.Helper()
	_, err := srv.CancellationRepo.CreateCancellationFeePolicy(context.Background(), &model.CancellationFeePolicy{
		RegionID:         "cr-sj",
		Code:             "late",
		Name:             "Late cancellation",
		Currency:         "USD",
		ReasonCode:       model.CancellationReasonRiderChangedPlan,
		LiableParty:      model.CancellationActorRider,
		FeeType:          model.CancellationFeeTypeFixedMinor,
		FixedMinor:       350,
		FreeWindowS:      freeWindowS,
		ChargeOnStatuses: pq.StringArray{"accepted", "driver_arrived"},
		EffectiveFrom:    time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC),
	}, time.Time{})
	if err != nil {
		t.Fatalf("seed cancellation fee policy: %v", err)
	}
}

func seedCancellationOptionsRide(t *testing.T, srv *riderServicesFixture, riderID, driverID, status string) *model.Ride {
	t.Helper()
	region := "cr-sj"
	currency := "USD"
	ride := &model.Ride{
		RiderID:           riderID,
		PickupLat:         40.71,
		PickupLng:         -74.01,
		DropoffLat:        40.72,
		DropoffLng:        -74.02,
		PaymentMethodType: model.PaymentMethodTypeCard,
		FareRegionID:      &region,
		FareCurrency:      &currency,
		TotalFare:         12.5,
	}
	if err := srv.RideRepo.CreateRide(ride); err != nil {
		t.Fatalf("seed ride: %v", err)
	}
	testutil.SeedRideBreakdown(srv.FareRepo, ride)
	if driverID != "" {
		if err := srv.RideRepo.AssignDriver(ride.ID, driverID); err != nil {
			t.Fatalf("assign driver: %v", err)
		}
		ride.Status = "accepted"
		ride.DriverID = &driverID
	}
	if status != "pending" && (status != "accepted" || driverID == "") {
		if err := srv.RideRepo.UpdateRideStatus(ride.ID, status, nil); err != nil {
			t.Fatalf("set ride status %q: %v", status, err)
		}
		ride.Status = status
	}
	return ride
}

func fetchCancellationOptions(t *testing.T, srv *riderServicesFixture, path, token string) (*testutil.TestResponse, cancellationOptionsBody) {
	t.Helper()
	resp := srv.DoRequest(http.MethodGet, path, token, nil)
	var body cancellationOptionsBody
	if resp.StatusCode == http.StatusOK {
		if err := json.Unmarshal(resp.Body, &body); err != nil {
			t.Fatalf("decode cancellation options: %v (body: %s)", err, resp.Body)
		}
	}
	return resp, body
}

func TestCancellationOptionsPreviewHTTPPolicyAndAuthz(t *testing.T) {
	srv := newRiderServicesFixture(t)
	riderToken, riderID := srv.register(t, "cancel.preview.rider@test.com", "+12000009001")
	otherToken, _ := srv.register(t, "cancel.preview.other@test.com", "+12000009002")
	driverToken, driverID := registerDriverOn(t, srv.TestServer, "cancel.preview.driver@test.com", "+12000009003")
	seedCancellationOptionsPolicy(t, srv, 0)
	ride := seedCancellationOptionsRide(t, srv, riderID, driverID, "accepted")

	riderResp, riderBody := fetchCancellationOptions(t, srv, "/api/v1/rides/"+ride.ID+"/cancellation-options", riderToken)
	if riderResp.StatusCode != http.StatusOK {
		t.Fatalf("rider preview status = %d (body: %s)", riderResp.StatusCode, riderResp.Body)
	}
	if got := riderResp.Header.Get("Cache-Control"); got != "no-store" {
		t.Errorf("Cache-Control = %q, want no-store", got)
	}
	if riderBody.RideID != ride.ID || riderBody.Status != "accepted" || riderBody.Actor != "rider" ||
		riderBody.Currency != "USD" || !riderBody.Cancellable || riderBody.AsOf == "" {
		t.Errorf("rider preview envelope = %+v", riderBody)
	}
	chargedIndex := -1
	for i := range riderBody.Options {
		o := riderBody.Options[i]
		if o.ReasonCode == model.CancellationReasonRiderChangedPlan {
			chargedIndex = i
		}
		if o.ReasonCode == model.CancellationReasonDriverUnavailable {
			t.Errorf("rider preview leaked driver-only reason: %+v", o)
		}
	}
	if chargedIndex < 0 {
		t.Fatalf("rider_changed_plan option missing: %+v", riderBody.Options)
	}
	charged := riderBody.Options[chargedIndex]
	if !charged.Chargeable || charged.FeeCents != 350 || charged.Currency != "USD" ||
		charged.PolicyCode != "late" || charged.FaultParty != "rider" {
		t.Errorf("charged rider option = %+v", charged)
	}

	driverResp, driverBody := fetchCancellationOptions(t, srv, "/api/v1/driver/rides/"+ride.ID+"/cancellation-options", driverToken)
	if driverResp.StatusCode != http.StatusOK {
		t.Fatalf("driver preview status = %d (body: %s)", driverResp.StatusCode, driverResp.Body)
	}
	if driverBody.Actor != "driver" || !driverBody.Cancellable {
		t.Errorf("driver preview envelope = %+v", driverBody)
	}
	foundDriverReason := false
	for _, o := range driverBody.Options {
		if o.ReasonCode == model.CancellationReasonDriverUnavailable {
			foundDriverReason = true
		}
		if o.ReasonCode == model.CancellationReasonRiderChangedPlan {
			t.Errorf("driver preview leaked rider-only reason: %+v", o)
		}
	}
	if !foundDriverReason {
		t.Errorf("driver_unavailable missing from driver preview: %+v", driverBody.Options)
	}

	foreignResp, _ := fetchCancellationOptions(t, srv, "/api/v1/rides/"+ride.ID+"/cancellation-options", otherToken)
	assertErrorCode(t, foreignResp, http.StatusNotFound, "NOT_FOUND")
	foreignDriverResp, _ := fetchCancellationOptions(t, srv, "/api/v1/driver/rides/"+ride.ID+"/cancellation-options", otherToken)
	assertErrorCode(t, foreignDriverResp, http.StatusForbidden, "FORBIDDEN")

	malformedResp, _ := fetchCancellationOptions(t, srv, "/api/v1/rides/not-a-uuid/cancellation-options", riderToken)
	assertErrorCode(t, malformedResp, http.StatusUnprocessableEntity, "VALIDATION_ERROR")

	progress := seedCancellationOptionsRide(t, srv, riderID, driverID, "in_progress")
	progressResp, progressBody := fetchCancellationOptions(t, srv, "/api/v1/rides/"+progress.ID+"/cancellation-options", riderToken)
	if progressResp.StatusCode != http.StatusOK || progressBody.Cancellable || len(progressBody.Options) != 0 {
		t.Fatalf("in_progress preview = status %d body %+v", progressResp.StatusCode, progressBody)
	}
	if !strings.Contains(string(progressResp.Body), `"options":[]`) {
		t.Errorf("non-cancellable preview options must be []: %s", progressResp.Body)
	}
}

func TestCancellationFeeRetryHTTPAttemptsAndHonesty(t *testing.T) {
	provider := &fakePaymentProviderAdapter{result: service.PaymentProviderResult{ProviderReference: "ch_cancel_hook"}}
	srv := newRiderServicesFixtureWithOptions(t, router.WithPaymentProviderAdapter(provider))
	riderToken, riderID := srv.register(t, "cancel.fee.rider@test.com", "+12000009101")
	otherToken, _ := srv.register(t, "cancel.fee.other@test.com", "+12000009102")
	driverToken, driverID := registerDriverOn(t, srv.TestServer, "cancel.fee.driver@test.com", "+12000009103")
	pmID := createPaymentMethod(t, srv, riderToken)

	ride := seedCancellationOptionsRide(t, srv, riderID, driverID, "accepted")
	if _, err := srv.RideRepo.SeedCancellationSnapshot(ride.ID, "rider", model.CancellationReasonRiderChangedPlan,
		"Rider changed plans", "", 350, "USD", ""); err != nil {
		t.Fatalf("seed cancelled ride: %v", err)
	}
	payment := srv.domain.SeedPayment(model.Payment{
		RideID: ride.ID, RiderID: riderID, Kind: model.PaymentKindCancellationFee,
		AmountCents: 350, Currency: "USD", Status: model.PaymentDomainStatusPending,
		PaymentMethodID: &pmID, MethodType: "card", MethodBrand: "visa", MethodLast4: "4242",
	})
	srv.attempts.SetPaymentDomainRepository(srv.domain)

	// Malformed id, foreign rider, missing key and no-fee rides do not touch the provider.
	badID := srv.DoRequest(http.MethodPost, "/api/v1/rides/not-a-uuid/cancellation-fee/attempts", riderToken, nil)
	assertErrorCode(t, badID, http.StatusUnprocessableEntity, "VALIDATION_ERROR")
	foreign := srv.DoRequest(http.MethodPost, "/api/v1/rides/"+ride.ID+"/cancellation-fee/attempts", otherToken, nil)
	assertErrorCode(t, foreign, http.StatusNotFound, "NOT_FOUND")
	missingKey := doRawRequest(t, srv.TestServer, http.MethodPost, "/api/v1/rides/"+ride.ID+"/cancellation-fee/attempts", riderToken, "", map[string]string{})
	assertErrorCode(t, missingKey, http.StatusUnprocessableEntity, "VALIDATION_ERROR")
	if provider.callCount() != 0 {
		t.Fatalf("rejected retries invoked provider %d times", provider.callCount())
	}

	// Seed a second fee-less cancelled ride: retry is 409, not a fake success.
	noFeeRide := seedCancellationOptionsRide(t, srv, riderID, "", "accepted")
	if _, err := srv.RideRepo.SeedCancellationSnapshot(noFeeRide.ID, "rider", model.CancellationReasonRiderChangedPlan,
		"Rider changed plans", "", 0, "USD", model.CancellationWaiverNoPolicy); err != nil {
		t.Fatalf("seed fee-less cancelled ride: %v", err)
	}
	noFee := srv.DoRequest(http.MethodPost, "/api/v1/rides/"+noFeeRide.ID+"/cancellation-fee/attempts", riderToken, nil)
	assertErrorCode(t, noFee, http.StatusConflict, "CONFLICT")
	noFee.AssertJSONHas(t, "error.message", "cancellation fee cannot be retried")

	success := srv.DoRequest(http.MethodPost, "/api/v1/rides/"+ride.ID+"/cancellation-fee/attempts", riderToken, nil)
	success.AssertStatus(t, http.StatusOK)
	success.AssertJSONHas(t, "receipt.cancellation.reason_code", model.CancellationReasonRiderChangedPlan)
	success.AssertJSONHas(t, "receipt.cancellation.fee_cents", float64(350))
	success.AssertJSONHas(t, "receipt.cancellation.payment.payment_id", payment.ID)
	success.AssertJSONHas(t, "receipt.cancellation.payment.status", model.PaymentDomainStatusPaid)
	success.AssertJSONHas(t, "receipt.cancellation.payment.captured_cents", float64(350))
	success.AssertJSONHas(t, "receipt.cancellation.payment.net_cents", float64(350))
	if provider.callCount() != 1 {
		t.Fatalf("provider calls = %d, want 1", provider.callCount())
	}
	req := provider.requests()[0]
	if req.AmountCents != 350 || req.Currency != "USD" || req.Reason != model.PaymentKindCancellationFee ||
		req.IdempotencyKey == "" || req.PaymentID != payment.ID {
		t.Errorf("provider request = %+v", req)
	}
	if deadlines := provider.hasDeadlines(); len(deadlines) != 1 || !deadlines[0] {
		t.Errorf("provider deadlines = %v", deadlines)
	}
	// Cancellation-fee settlement must never mutate the ride's fare payment_status.
	rideResp := srv.DoRequest(http.MethodGet, "/api/v1/rides/"+ride.ID, riderToken, nil)
	rideResp.AssertStatus(t, http.StatusOK)
	rideResp.AssertJSONHas(t, "ride.payment_status", model.PaymentStatusPending)

	// Already paid obligation is a 409 and invokes no provider call.
	paidRetry := srv.DoRequest(http.MethodPost, "/api/v1/rides/"+ride.ID+"/cancellation-fee/attempts", riderToken, nil)
	assertErrorCode(t, paidRetry, http.StatusConflict, "CONFLICT")
	if provider.callCount() != 1 {
		t.Fatalf("paid retry invoked provider: calls=%d", provider.callCount())
	}

	// Driver projection of the receipt keeps reason/fee but strips payment detail.
	receipt := srv.DoRequest(http.MethodGet, "/api/v1/rides/"+ride.ID+"/receipt", driverToken, nil)
	receipt.AssertStatus(t, http.StatusOK)
	receipt.AssertJSONHas(t, "receipt.cancellation.fee_cents", float64(350))
	if strings.Contains(string(receipt.Body), `"payment":{`) {
		t.Fatalf("driver receipt leaked cancellation payment detail: %s", receipt.Body)
	}
}

func TestCancellationFeeRetryDeclineAndNoProcessor503(t *testing.T) {
	t.Run("decline persists failed and does not undo cancellation", func(t *testing.T) {
		provider := &fakePaymentProviderAdapter{err: &service.PaymentFailureError{Reason: "card_declined"}}
		srv := newRiderServicesFixtureWithOptions(t, router.WithPaymentProviderAdapter(provider))
		riderToken, riderID := srv.register(t, "cancel.fee.decline@test.com", "+12000009201")
		pmID := createPaymentMethod(t, srv, riderToken)
		ride := seedCancellationOptionsRide(t, srv, riderID, "", "accepted")
		if _, err := srv.RideRepo.SeedCancellationSnapshot(ride.ID, "rider", model.CancellationReasonRiderChangedPlan,
			"Rider changed plans", "", 350, "USD", ""); err != nil {
			t.Fatalf("seed cancelled ride: %v", err)
		}
		payment := srv.domain.SeedPayment(model.Payment{
			RideID: ride.ID, RiderID: riderID, Kind: model.PaymentKindCancellationFee,
			AmountCents: 350, Currency: "USD", Status: model.PaymentDomainStatusPending,
			PaymentMethodID: &pmID, MethodType: "card", MethodBrand: "visa", MethodLast4: "4242",
		})
		srv.attempts.SetPaymentDomainRepository(srv.domain)

		resp := srv.DoRequest(http.MethodPost, "/api/v1/rides/"+ride.ID+"/cancellation-fee/attempts", riderToken, nil)
		resp.AssertStatus(t, http.StatusOK)
		resp.AssertJSONHas(t, "receipt.cancellation.fee_cents", float64(350))
		resp.AssertJSONHas(t, "receipt.cancellation.payment.status", model.PaymentDomainStatusFailed)
		resp.AssertJSONHas(t, "receipt.cancellation.payment.captured_cents", float64(0))
		resp.AssertJSONHas(t, "receipt.cancellation.payment.net_cents", float64(0))
		if provider.callCount() != 1 {
			t.Fatalf("provider calls = %d, want 1", provider.callCount())
		}
		// The cancellation itself and its immutable fee obligation remain intact.
		got, err := srv.domain.FindPaymentByRide(context.Background(), ride.ID, model.PaymentKindCancellationFee)
		if err != nil || got.ID != payment.ID || got.Status != model.PaymentDomainStatusFailed {
			t.Fatalf("payment after decline = %+v err=%v", got, err)
		}
		loaded, err := srv.RideRepo.FindByID(ride.ID)
		if err != nil || loaded.Status != "cancelled" || loaded.CancellationFeeCents != 350 {
			t.Fatalf("ride after decline = %+v err=%v", loaded, err)
		}
	})

	t.Run("no configured processor answers 503 PAYMENT_UNAVAILABLE", func(t *testing.T) {
		srv := newRiderServicesFixture(t)
		riderToken, riderID := srv.register(t, "cancel.fee.noprovider@test.com", "+12000009202")
		pmID := createPaymentMethod(t, srv, riderToken)
		ride := seedCancellationOptionsRide(t, srv, riderID, "", "accepted")
		if _, err := srv.RideRepo.SeedCancellationSnapshot(ride.ID, "rider", model.CancellationReasonRiderChangedPlan,
			"Rider changed plans", "", 350, "USD", ""); err != nil {
			t.Fatalf("seed cancelled ride: %v", err)
		}
		srv.domain.SeedPayment(model.Payment{
			RideID: ride.ID, RiderID: riderID, Kind: model.PaymentKindCancellationFee,
			AmountCents: 350, Currency: "USD", Status: model.PaymentDomainStatusPending,
			PaymentMethodID: &pmID, MethodType: "card", MethodBrand: "visa", MethodLast4: "4242",
		})
		resp := srv.DoRequest(http.MethodPost, "/api/v1/rides/"+ride.ID+"/cancellation-fee/attempts", riderToken, nil)
		assertErrorCode(t, resp, http.StatusServiceUnavailable, "PAYMENT_UNAVAILABLE")
		resp.AssertJSONHas(t, "error.message", "payment processing is unavailable")
	})
}
