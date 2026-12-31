package tests

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"testing"
	"time"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
	"ride-hailing-api/internal/router"
	"ride-hailing-api/internal/service"
	"ride-hailing-api/tests/testutil"
)

func seedCompletedCashRide(t *testing.T, srv *riderServicesFixture, riderID, driverID string, totalFare float64) *model.Ride {
	t.Helper()
	currency := "USD"
	ride := &model.Ride{
		RiderID:           riderID,
		PickupLat:         40.71,
		PickupLng:         -74.01,
		DropoffLat:        40.72,
		DropoffLng:        -74.02,
		PaymentMethodType: model.PaymentMethodTypeCash,
		PaymentStatus:     model.PaymentStatusPending,
		TotalFare:         totalFare,
		BaseFare:          2,
		DistanceFare:      8,
		TimeFare:          2.5,
		SurgeMultiplier:   1,
		FareCurrency:      &currency,
	}
	if driverID != "" {
		id := driverID
		ride.DriverID = &id
	}
	if err := srv.RideRepo.CreateRide(ride); err != nil {
		t.Fatalf("seed cash ride: %v", err)
	}
	testutil.SeedRideBreakdown(srv.FareRepo, ride)
	if err := srv.RideRepo.UpdateRideStatus(ride.ID, "completed", nil); err != nil {
		t.Fatalf("complete cash ride: %v", err)
	}
	ride.Status = "completed"
	return ride
}

// TestDriverPaymentProjectionReadOnlyStatesOverHTTP pins the driver-safe
// projection on the actual detail/current/history/status responses: assigned
// drivers receive valid read-only payment_status/payment_method_type for
// pending Cash, pending card, paid and failed card/wallet states, while the
// saved payment_method_id and any non-public failure detail never appear.
func TestDriverPaymentProjectionReadOnlyStatesOverHTTP(t *testing.T) {
	srv := newRiderServicesFixture(t)
	riderToken, riderID := srv.register(t, "driver.proj.rider@test.com", "+12000008061")
	driverToken, driverID := registerDriverOn(t, srv.TestServer, "driver.proj.driver@test.com", "+12000008062")
	pmID := createPaymentMethod(t, srv, riderToken)
	now := time.Now().UTC()

	cashPending := seedRideWithPayment(t, srv, riderID, driverID, "", "completed", model.PaymentStatusPending)
	cardPending := seedRideWithPayment(t, srv, riderID, driverID, pmID, "completed", model.PaymentStatusPending)
	cardPaid := seedRideWithPayment(t, srv, riderID, driverID, pmID, "completed", model.PaymentStatusPending)
	if err := srv.RideRepo.UpdateRidePaymentStatus(cardPaid.ID, model.PaymentStatusPaid, "", now); err != nil {
		t.Fatalf("mark card paid: %v", err)
	}

	walletMethodID := pmID
	currency := "USD"
	walletFailed := &model.Ride{
		RiderID: riderID, DriverID: &driverID, PickupLat: 40.71, PickupLng: -74.01,
		DropoffLat: 40.72, DropoffLng: -74.02, PaymentMethodID: &walletMethodID,
		PaymentMethodType: model.PaymentMethodTypeWallet, PaymentStatus: model.PaymentStatusPending,
		TotalFare: 12.5, FareCurrency: &currency,
	}
	if err := srv.RideRepo.CreateRide(walletFailed); err != nil {
		t.Fatalf("seed wallet ride: %v", err)
	}
	if err := srv.RideRepo.UpdateRideStatus(walletFailed.ID, "completed", nil); err != nil {
		t.Fatalf("complete wallet ride: %v", err)
	}
	if err := srv.RideRepo.UpdateRidePaymentStatus(walletFailed.ID, model.PaymentStatusFailed, "insufficient_funds", now); err != nil {
		t.Fatalf("mark wallet failed: %v", err)
	}

	activeCardPending := seedRideWithPayment(t, srv, riderID, driverID, pmID, "accepted", model.PaymentStatusPending)

	decodeRide := func(t *testing.T, body []byte) model.Ride {
		t.Helper()
		var out struct {
			Ride *model.Ride `json:"ride"`
		}
		testutil.ParseJSON(t, body, &out)
		if out.Ride == nil {
			t.Fatalf("response missing ride: %s", body)
		}
		return *out.Ride
	}
	assertNoMethodID := func(t *testing.T, body []byte, ride model.Ride) {
		t.Helper()
		if ride.PaymentMethodID != nil {
			t.Fatalf("driver projection kept payment_method_id: %+v", ride)
		}
		if strings.Contains(string(body), pmID) {
			t.Fatalf("driver projection leaked payment_method_id: %s", body)
		}
	}

	// Detail responses for all states.
	detailCases := []struct {
		name         string
		rideID       string
		wantStatus   string
		wantMethod   string
		wantFailure  string
		wantPaidAt   bool
		wantFailedAt bool
	}{
		{"pending cash", cashPending.ID, model.PaymentStatusPending, model.PaymentMethodTypeCash, "", false, false},
		{"pending card", cardPending.ID, model.PaymentStatusPending, model.PaymentMethodTypeCard, "", false, false},
		{"paid card", cardPaid.ID, model.PaymentStatusPaid, model.PaymentMethodTypeCard, "", true, false},
		{"failed wallet", walletFailed.ID, model.PaymentStatusFailed, model.PaymentMethodTypeWallet, "insufficient_funds", false, true},
	}
	for _, tc := range detailCases {
		t.Run("detail/"+tc.name, func(t *testing.T) {
			resp := srv.DoRequest("GET", "/api/v1/driver/rides/"+tc.rideID, driverToken, nil)
			resp.AssertStatus(t, http.StatusOK)
			ride := decodeRide(t, resp.Body)
			if ride.PaymentStatus != tc.wantStatus || ride.PaymentMethodType != tc.wantMethod {
				t.Fatalf("detail payment = %q/%q, want %q/%q", ride.PaymentStatus, ride.PaymentMethodType, tc.wantStatus, tc.wantMethod)
			}
			if ride.PaymentFailureReason != tc.wantFailure {
				t.Fatalf("detail payment_failure_reason = %q, want %q", ride.PaymentFailureReason, tc.wantFailure)
			}
			if (ride.PaymentPaidAt != nil) != tc.wantPaidAt || (ride.PaymentFailedAt != nil) != tc.wantFailedAt {
				t.Fatalf("detail timestamps paid=%v failed=%v, want paid=%v failed=%v",
					ride.PaymentPaidAt, ride.PaymentFailedAt, tc.wantPaidAt, tc.wantFailedAt)
			}
			assertNoMethodID(t, resp.Body, ride)
		})
	}

	// Current ride response (active card pending).
	current := srv.DoRequest("GET", "/api/v1/driver/rides/current", driverToken, nil)
	current.AssertStatus(t, http.StatusOK)
	currentRide := decodeRide(t, current.Body)
	if currentRide.ID != activeCardPending.ID ||
		currentRide.PaymentStatus != model.PaymentStatusPending ||
		currentRide.PaymentMethodType != model.PaymentMethodTypeCard {
		t.Fatalf("driver current ride payment = %+v, want active pending card", currentRide)
	}
	assertNoMethodID(t, current.Body, currentRide)

	// History response carries every state read-only.
	history := srv.DoRequest("GET", "/api/v1/driver/rides/history", driverToken, nil)
	history.AssertStatus(t, http.StatusOK)
	var historyBody struct {
		Rides []model.Ride `json:"rides"`
	}
	testutil.ParseJSON(t, history.Body, &historyBody)
	byID := make(map[string]model.Ride, len(historyBody.Rides))
	for _, ride := range historyBody.Rides {
		byID[ride.ID] = ride
		assertNoMethodID(t, history.Body, ride)
	}
	for _, tc := range detailCases {
		ride, ok := byID[tc.rideID]
		if !ok {
			t.Fatalf("history missing ride %s", tc.name)
		}
		if ride.PaymentStatus != tc.wantStatus || ride.PaymentMethodType != tc.wantMethod ||
			ride.PaymentFailureReason != tc.wantFailure {
			t.Fatalf("history %s payment = %q/%q/%q, want %q/%q/%q", tc.name,
				ride.PaymentStatus, ride.PaymentMethodType, ride.PaymentFailureReason,
				tc.wantStatus, tc.wantMethod, tc.wantFailure)
		}
	}
	if active, ok := byID[activeCardPending.ID]; !ok || active.PaymentStatus != model.PaymentStatusPending ||
		active.PaymentMethodType != model.PaymentMethodTypeCard {
		t.Fatalf("history active card pending = %+v, want pending/card", active)
	}

	// Driver status transition response also uses the read-only projection.
	advance := srv.DoRequest("PUT", "/api/v1/driver/rides/"+activeCardPending.ID+"/status", driverToken,
		map[string]string{"status": "driver_arrived"})
	advance.AssertStatus(t, http.StatusOK)
	advancedRide := decodeRide(t, advance.Body)
	if advancedRide.Status != "driver_arrived" ||
		advancedRide.PaymentStatus != model.PaymentStatusPending ||
		advancedRide.PaymentMethodType != model.PaymentMethodTypeCard {
		t.Fatalf("driver status response payment = %+v, want pending card projection", advancedRide)
	}
	assertNoMethodID(t, advance.Body, advancedRide)
}

func TestCashRideExplicitSelectionValidationMatrix(t *testing.T) {
	srv := newRiderServicesFixture(t)
	token, _ := srv.register(t, "cash.validate@test.com", "+12000008001")
	otherToken, _ := srv.register(t, "cash.validate.other@test.com", "+12000008002")
	pmCard := createPaymentMethod(t, srv, token)
	otherPM := createPaymentMethod(t, srv, otherToken)

	walletResp := srv.DoRequest("POST", "/api/v1/rider/payment-methods", token, map[string]any{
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
	pmWallet := walletOut.PaymentMethod.ID

	coords := func() map[string]any {
		return map[string]any{
			"pickup_lat":  40.71,
			"pickup_lng":  -74.01,
			"dropoff_lat": 40.72,
			"dropoff_lng": -74.02,
		}
	}
	with := func(kv ...any) map[string]any {
		body := coords()
		for i := 0; i+1 < len(kv); i += 2 {
			body[kv[i].(string)] = kv[i+1]
		}
		return body
	}

	cases := []struct {
		name     string
		body     map[string]any
		status   int
		code     string
		contains string
	}{
		{"omitted both", coords(), http.StatusUnprocessableEntity, "VALIDATION_ERROR", "payment_method"},
		{"null id", with("payment_method_id", nil), http.StatusUnprocessableEntity, "VALIDATION_ERROR", "payment_method_id"},
		{"null type", with("payment_method_type", nil), http.StatusUnprocessableEntity, "VALIDATION_ERROR", "payment_method_type"},
		{"both supplied", with("payment_method_id", pmCard, "payment_method_type", "cash"), http.StatusUnprocessableEntity, "VALIDATION_ERROR", "payment_method"},
		{"uppercase type", with("payment_method_type", "CASH"), http.StatusUnprocessableEntity, "VALIDATION_ERROR", "payment_method_type"},
		{"whitespace type", with("payment_method_type", " cash "), http.StatusUnprocessableEntity, "VALIDATION_ERROR", "payment_method_type"},
		{"unsupported type card", with("payment_method_type", "card"), http.StatusUnprocessableEntity, "VALIDATION_ERROR", "payment_method_type"},
		{"non-string type", with("payment_method_type", 123), http.StatusUnprocessableEntity, "VALIDATION_ERROR", "payment_method_type"},
		{"empty id", with("payment_method_id", "  "), http.StatusUnprocessableEntity, "VALIDATION_ERROR", "payment_method_id"},
		{"malformed id", with("payment_method_id", "not-a-uuid"), http.StatusUnprocessableEntity, "VALIDATION_ERROR", "payment_method_id"},
		{"unknown id hidden", with("payment_method_id", "11111111-1111-1111-1111-111111111111"), http.StatusNotFound, "NOT_FOUND", "payment method"},
		{"foreign id hidden", with("payment_method_id", otherPM), http.StatusNotFound, "NOT_FOUND", "payment method"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			resp := srv.DoRequest("POST", "/api/v1/rides", token, tc.body)
			assertErrorCode(t, resp, tc.status, tc.code)
			if !strings.Contains(string(resp.Body), tc.contains) {
				t.Errorf("body %s does not mention %q", resp.Body, tc.contains)
			}
		})
	}

	// Explicit Cash.
	cash := srv.DoRequest("POST", "/api/v1/rides", token, with("payment_method_type", "cash"))
	cash.AssertStatus(t, http.StatusCreated)
	cash.AssertJSONHas(t, "ride.payment_method_type", "cash")
	cash.AssertJSONHas(t, "ride.payment_method_id", nil)
	cash.AssertJSONHas(t, "ride.payment_status", "pending")

	// Saved card snapshots its actual type.
	card := srv.DoRequest("POST", "/api/v1/rides", token, with("payment_method_id", pmCard))
	card.AssertStatus(t, http.StatusCreated)
	card.AssertJSONHas(t, "ride.payment_method_type", "card")
	card.AssertJSONHas(t, "ride.payment_method_id", pmCard)

	// Saved wallet snapshots its actual type even though the type is not sent
	// explicitly by the client.
	wallet := srv.DoRequest("POST", "/api/v1/rides", token, with("payment_method_id", pmWallet))
	wallet.AssertStatus(t, http.StatusCreated)
	wallet.AssertJSONHas(t, "ride.payment_method_type", "wallet")
	wallet.AssertJSONHas(t, "ride.payment_method_id", pmWallet)

	// The new selection keys still require an Idempotency-Key at the
	// centralized middleware boundary (db-less harnesses bypass storage replay,
	// so the live DB integration suite pins keyed replay/conflict separately).
	noKey := doRawRequest(t, srv.TestServer, "POST", "/api/v1/rides", token,
		`{"pickup_lat":40.71,"pickup_lng":-74.01,"dropoff_lat":40.72,"dropoff_lng":-74.02,"payment_method_type":"cash"}`, nil)
	assertErrorCode(t, noKey, http.StatusUnprocessableEntity, "VALIDATION_ERROR")
	noKey.AssertJSONHas(t, "error.message", "Idempotency-Key header is required")
}

func TestCashPaymentReceivedConfirmationFlow(t *testing.T) {
	auditRepo := testutil.NewMockAuditRepo()
	srv := newRiderServicesFixtureWithOptions(t, router.WithAuditRepository(auditRepo))
	riderToken, riderID := srv.register(t, "cash.confirm.rider@test.com", "+12000008011")
	driverToken, driverID := registerDriverOn(t, srv.TestServer, "cash.confirm.driver@test.com", "+12000008012")
	otherDriverToken, _ := registerDriverOn(t, srv.TestServer, "cash.confirm.other@test.com", "+12000008013")

	ride := seedCompletedCashRide(t, srv, riderID, driverID, 12.5)
	srv.EarningsRepo.CreditCash(driverID, ride.ID, 1250)
	// Production completion records the pending ride_fare obligation before the
	// driver confirms receipt; seed the same production state here.
	if _, err := srv.domain.EnsureRideObligation(context.Background(), repository.EnsurePaymentRequest{
		RideID: ride.ID, RiderID: riderID, DriverID: &driverID,
		MethodType: model.PaymentMethodTypeCash, Kind: model.PaymentKindRideFare,
		AmountCents: 1250, Currency: "USD",
	}); err != nil {
		t.Fatalf("seed pending cash obligation: %v", err)
	}
	before, err := srv.RideRepo.FindByID(ride.ID)
	if err != nil {
		t.Fatalf("load ride: %v", err)
	}
	path := "/api/v1/driver/rides/" + ride.ID + "/payment/received"

	// Missing/invalid Idempotency-Key.
	missingKey := doRawRequest(t, srv.TestServer, "POST", path, driverToken, "", nil)
	assertErrorCode(t, missingKey, http.StatusUnprocessableEntity, "VALIDATION_ERROR")
	missingKey.AssertJSONHas(t, "error.message", "Idempotency-Key header is required")

	// Malformed id.
	assertErrorCode(t, srv.DoRequest("POST", "/api/v1/driver/rides/not-a-uuid/payment/received", driverToken, nil),
		http.StatusUnprocessableEntity, "VALIDATION_ERROR")

	// Foreign/unassigned driver hidden as 404.
	assertErrorCode(t, srv.DoRequest("POST", path, otherDriverToken, nil), http.StatusNotFound, "NOT_FOUND")

	// Stale expected_version is a guarded-write conflict, no side effects.
	stale := doRawRequest(t, srv.TestServer, "POST", path, driverToken, "",
		map[string]string{"Idempotency-Key": "cash-stale-1", "X-Expected-Version": strconv.FormatInt(before.Version+99, 10)})
	assertErrorCode(t, stale, http.StatusConflict, "CONFLICT")

	// Non-cash completed ride is rejected 409 (cash-only, non-cash checked before
	// completion/state).
	cardCurrency := "USD"
	cardRide := &model.Ride{
		RiderID: riderID, DriverID: &driverID, PickupLat: 40.71, PickupLng: -74.01,
		DropoffLat: 40.72, DropoffLng: -74.02, PaymentMethodType: model.PaymentMethodTypeCard,
		PaymentStatus: model.PaymentStatusPending, TotalFare: 12.5, FareCurrency: &cardCurrency,
	}
	if cerr := srv.RideRepo.CreateRide(cardRide); cerr != nil {
		t.Fatalf("seed card ride: %v", cerr)
	}
	if cerr := srv.RideRepo.UpdateRideStatus(cardRide.ID, "completed", nil); cerr != nil {
		t.Fatalf("complete card ride: %v", cerr)
	}
	nonCash := srv.DoRequest("POST", "/api/v1/driver/rides/"+cardRide.ID+"/payment/received", driverToken, nil)
	assertErrorCode(t, nonCash, http.StatusConflict, "CONFLICT")
	nonCash.AssertJSONHas(t, "error.message", "cash payment confirmation is only available for cash rides")

	// Non-completed cash ride is rejected 409.
	openCash := &model.Ride{
		RiderID: riderID, DriverID: &driverID, PickupLat: 40.71, PickupLng: -74.01,
		DropoffLat: 40.72, DropoffLng: -74.02, PaymentMethodType: model.PaymentMethodTypeCash,
		PaymentStatus: model.PaymentStatusPending, TotalFare: 12.5, FareCurrency: &cardCurrency,
	}
	if cerr := srv.RideRepo.CreateRide(openCash); cerr != nil {
		t.Fatalf("seed open cash ride: %v", cerr)
	}
	nonCompleted := srv.DoRequest("POST", "/api/v1/driver/rides/"+openCash.ID+"/payment/received", driverToken, nil)
	assertErrorCode(t, nonCompleted, http.StatusConflict, "CONFLICT")
	nonCompleted.AssertJSONHas(t, "error.message", "cash payment can only be confirmed after the ride is completed")

	// Before confirmation production completion has recorded the pending
	// ride_fare obligation: the receipt payment summary is present with
	// status pending and zero captured/net, and the driver earning is pending
	// cash (excluded from available).
	riderReceiptBefore := srv.DoRequest("GET", "/api/v1/rides/"+ride.ID+"/receipt", riderToken, nil)
	riderReceiptBefore.AssertStatus(t, http.StatusOK)
	riderReceiptBefore.AssertJSONHas(t, "receipt.payment.status", "pending")
	riderReceiptBefore.AssertJSONHas(t, "receipt.payment.payment_method_type", "cash")
	riderReceiptBefore.AssertJSONHas(t, "receipt.payment.amount_cents", float64(1250))
	riderReceiptBefore.AssertJSONHas(t, "receipt.payment.captured_cents", float64(0))
	riderReceiptBefore.AssertJSONHas(t, "receipt.payment.net_cents", float64(0))
	riderReceiptBefore.AssertJSONHas(t, "receipt.payment.currency", "USD")
	srv.DoRequest("GET", "/api/v1/driver/me/earnings", driverToken, nil).
		AssertJSONHas(t, "earnings.cash_pending_cents", float64(1250))
	srv.DoRequest("GET", "/api/v1/driver/me/earnings", driverToken, nil).
		AssertJSONHas(t, "earnings.available_cents", float64(0))

	// Successful confirmation: 200 {ride, stops}, paid + version bump/header.
	confirmed := srv.DoRequest("POST", path, driverToken, nil)
	confirmed.AssertStatus(t, http.StatusOK)
	confirmed.AssertJSONHas(t, "ride.payment_status", "paid")
	confirmed.AssertJSONHas(t, "ride.payment_method_type", "cash")
	confirmed.AssertJSONHas(t, "ride.payment_method_id", nil)
	confirmed.AssertJSONHas(t, "ride.payment_paid_at")
	confirmed.AssertJSONHas(t, "stops")
	if got := confirmed.Header.Get("X-Entity-Version"); got != strconv.FormatInt(before.Version+1, 10) {
		t.Fatalf("X-Entity-Version = %q, want %d", got, before.Version+1)
	}
	var confirmedBody struct {
		Ride struct {
			Version int64 `json:"version"`
		} `json:"ride"`
	}
	testutil.ParseJSON(t, confirmed.Body, &confirmedBody)
	if confirmedBody.Ride.Version != before.Version+1 {
		t.Fatalf("confirmed version = %d, want %d", confirmedBody.Ride.Version, before.Version+1)
	}

	// Ledger capture exactly one positive entry; cash earning confirmed.
	payment, err := srv.domain.FindPaymentByRide(context.Background(), ride.ID, model.PaymentKindRideFare)
	if err != nil {
		t.Fatalf("load cash payment obligation: %v", err)
	}
	if payment.Status != model.PaymentDomainStatusPaid || payment.MethodType != "cash" || payment.PaymentMethodID != nil || payment.AmountCents != 1250 {
		t.Fatalf("payment after confirmation = %+v", payment)
	}
	entries, err := srv.domain.ListLedgerEntries(context.Background(), payment.ID)
	if err != nil {
		t.Fatalf("list ledger entries: %v", err)
	}
	if len(entries) != 1 || entries[0].EntryType != model.LedgerEntryCapture || entries[0].AmountCents != 1250 || entries[0].Actor != driverID {
		t.Fatalf("cash capture ledger = %+v", entries)
	}
	if status, settlement, ok := srv.EarningsRepo.CashEarningStatus(driverID, ride.ID); !ok || status != "confirmed" || settlement != model.SettlementTypeCash {
		t.Fatalf("cash earning after confirmation = status %q settlement %q ok=%v", status, settlement, ok)
	}
	earnings := srv.DoRequest("GET", "/api/v1/driver/me/earnings", driverToken, nil)
	earnings.AssertStatus(t, http.StatusOK)
	earnings.AssertJSONHas(t, "earnings.cash_pending_cents", float64(0))
	earnings.AssertJSONHas(t, "earnings.cash_confirmed_cents", float64(1250))
	earnings.AssertJSONHas(t, "earnings.cash_total_cents", float64(1250))
	earnings.AssertJSONHas(t, "earnings.available_cents", float64(0))
	earnings.AssertJSONHas(t, "earnings.pending_cents", float64(0))
	earnings.AssertJSONHas(t, "earnings.lifetime_cents", float64(1250))

	// Receipt payment method type is additive and reflects the confirmed
	// ledger capture; driver receipt still omits the rider payment summary.
	riderReceipt := srv.DoRequest("GET", "/api/v1/rides/"+ride.ID+"/receipt", riderToken, nil)
	riderReceipt.AssertStatus(t, http.StatusOK)
	riderReceipt.AssertJSONHas(t, "receipt.payment.payment_method_type", "cash")
	riderReceipt.AssertJSONHas(t, "receipt.payment.status", "paid")
	riderReceipt.AssertJSONHas(t, "receipt.payment.captured_cents", float64(1250))
	riderReceipt.AssertJSONHas(t, "receipt.payment.net_cents", float64(1250))
	driverReceipt := srv.DoRequest("GET", "/api/v1/rides/"+ride.ID+"/receipt", driverToken, nil)
	driverReceipt.AssertStatus(t, http.StatusOK)
	if strings.Contains(string(driverReceipt.Body), `"payment":{`) {
		t.Fatalf("driver receipt leaked rider payment summary: %s", driverReceipt.Body)
	}
	driverRide := srv.DoRequest("GET", "/api/v1/driver/rides/"+ride.ID, driverToken, nil)
	driverRide.AssertStatus(t, http.StatusOK)
	driverRide.AssertJSONHas(t, "ride.payment_status", "paid")
	driverRide.AssertJSONHas(t, "ride.payment_method_type", "cash")
	driverRide.AssertJSONHas(t, "ride.payment_method_id", nil)
	if strings.Contains(string(driverRide.Body), `"payment_failure_detail"`) {
		t.Fatalf("driver projection leaked failure detail: %s", driverRide.Body)
	}

	// Audit row is recorded once for the transition.
	auditCount := 0
	for _, e := range auditRepo.Entries() {
		if e.Action == "payment.cash_received" && e.ResourceID == payment.ID && e.ActorID != nil && *e.ActorID == driverID {
			auditCount++
		}
	}
	if auditCount != 1 {
		t.Fatalf("cash_received audit rows = %d, want 1 (%+v)", auditCount, auditRepo.Entries())
	}

	// Idempotent replay with a new Idempotency-Key returns the current ride and
	// version without bumping or duplicating ledger/earning/audit side effects.
	replay := srv.DoRequest("POST", path, driverToken, nil)
	replay.AssertStatus(t, http.StatusOK)
	replay.AssertJSONHas(t, "ride.payment_status", "paid")
	if got := replay.Header.Get("X-Entity-Version"); got != strconv.FormatInt(before.Version+1, 10) {
		t.Fatalf("replay X-Entity-Version = %q, want unchanged %d", got, before.Version+1)
	}
	entries, _ = srv.domain.ListLedgerEntries(context.Background(), payment.ID)
	if len(entries) != 1 {
		t.Fatalf("replay duplicated ledger entries: %+v", entries)
	}
	auditCount = 0
	for _, e := range auditRepo.Entries() {
		if e.Action == "payment.cash_received" {
			auditCount++
		}
	}
	if auditCount != 1 {
		t.Fatalf("replay duplicated audit rows: %d", auditCount)
	}

	// Replay ignores a stale expected_version (a lost-response retry still
	// carries the pre-transition version) and stays idempotent with no bump.
	staleReplay := doRawRequest(t, srv.TestServer, "POST", path, driverToken, "",
		map[string]string{
			"Idempotency-Key":    "cash-stale-version-replay",
			"X-Expected-Version": strconv.FormatInt(before.Version, 10),
		})
	staleReplay.AssertStatus(t, http.StatusOK)
	staleReplay.AssertJSONHas(t, "ride.payment_status", "paid")
	if got := staleReplay.Header.Get("X-Entity-Version"); got != strconv.FormatInt(before.Version+1, 10) {
		t.Fatalf("stale-version replay X-Entity-Version = %q, want unchanged %d", got, before.Version+1)
	}
	entries, _ = srv.domain.ListLedgerEntries(context.Background(), payment.ID)
	if len(entries) != 1 {
		t.Fatalf("stale-version replay duplicated ledger entries: %+v", entries)
	}
}

func TestCashConfirmationRollbackZeroFareAndStaleVersion(t *testing.T) {
	srv := newRiderServicesFixture(t)
	_, riderID := srv.register(t, "cash.rollback.rider@test.com", "+12000008021")
	driverToken, driverID := registerDriverOn(t, srv.TestServer, "cash.rollback.driver@test.com", "+12000008022")

	// Missing cash earning (prior completion-credit failure): retryable 5xx
	// and no partial paid/obligation/ledger mutation.
	ride := seedCompletedCashRide(t, srv, riderID, driverID, 12.5)
	beforeFailed, err := srv.RideRepo.FindByID(ride.ID)
	if err != nil {
		t.Fatalf("load ride before failed confirmation: %v", err)
	}
	path := "/api/v1/driver/rides/" + ride.ID + "/payment/received"
	failed := srv.DoRequest("POST", path, driverToken, nil)
	assertErrorCode(t, failed, http.StatusInternalServerError, "INTERNAL")
	after, err := srv.RideRepo.FindByID(ride.ID)
	if err != nil {
		t.Fatalf("reload ride: %v", err)
	}
	if after.PaymentStatus != model.PaymentStatusPending || after.Version != beforeFailed.Version {
		t.Fatalf("ride after failed confirmation = status %q version %d, want pending/%d", after.PaymentStatus, after.Version, beforeFailed.Version)
	}
	if _, err := srv.domain.FindPaymentByRide(context.Background(), ride.ID, model.PaymentKindRideFare); !errors.Is(err, repository.ErrNotFound) {
		t.Fatalf("failed confirmation persisted obligation: err=%v", err)
	}

	// Injected transaction failure also rolls back with 5xx.
	srv.EarningsRepo.CreditCash(driverID, ride.ID, 1250)
	srv.domain.SetFailNextConfirm(errors.New("simulated tx write failure"))
	injected := srv.DoRequest("POST", path, driverToken, nil)
	assertErrorCode(t, injected, http.StatusInternalServerError, "INTERNAL")
	after, _ = srv.RideRepo.FindByID(ride.ID)
	if after.PaymentStatus != model.PaymentStatusPending {
		t.Fatalf("injected failure changed ride payment_status to %q", after.PaymentStatus)
	}
	if status, _, ok := srv.EarningsRepo.CashEarningStatus(driverID, ride.ID); !ok || status != "pending" {
		t.Fatalf("injected failure changed earning status to %q", status)
	}

	// Retry succeeds after the transient failure clears.
	retried := srv.DoRequest("POST", path, driverToken, nil)
	retried.AssertStatus(t, http.StatusOK)
	retried.AssertJSONHas(t, "ride.payment_status", "paid")

	// Zero-net-fare Cash: marks paid with no ledger/earning row and replays
	// idempotently without a version bump.
	zero := seedCompletedCashRide(t, srv, riderID, driverID, 0)
	zeroPath := "/api/v1/driver/rides/" + zero.ID + "/payment/received"
	zeroConfirmed := srv.DoRequest("POST", zeroPath, driverToken, nil)
	zeroConfirmed.AssertStatus(t, http.StatusOK)
	zeroConfirmed.AssertJSONHas(t, "ride.payment_status", "paid")
	if _, err := srv.domain.FindPaymentByRide(context.Background(), zero.ID, model.PaymentKindRideFare); !errors.Is(err, repository.ErrNotFound) {
		t.Fatalf("zero-fare confirmation created an obligation: err=%v", err)
	}
	if _, _, ok := srv.EarningsRepo.CashEarningStatus(driverID, zero.ID); ok {
		t.Fatal("zero-fare confirmation created a cash earning row")
	}
	if _, err := srv.domain.FindPaymentByRide(context.Background(), zero.ID, model.PaymentKindRideFare); !errors.Is(err, repository.ErrNotFound) {
		t.Fatalf("zero-fare obligation lookup = %v, want ErrNotFound", err)
	}
	zeroReplay := srv.DoRequest("POST", zeroPath, driverToken, nil)
	zeroReplay.AssertStatus(t, http.StatusOK)
	if got := srv.DoRequest("GET", "/api/v1/driver/rides/"+zero.ID, driverToken, nil); got.StatusCode != http.StatusOK {
		t.Fatalf("zero fare driver read status = %d", got.StatusCode)
	}
}

func TestCashZeroNetEarningPositiveFareCompletionAndConfirmation(t *testing.T) {
	srv := newRiderServicesFixtureWithCommission(t, 1.0)
	_, riderID := srv.register(t, "cash.zeronet.rider@test.com", "+12000008027")
	driverToken, driverID := registerDriverOn(t, srv.TestServer, "cash.zeronet.driver@test.com", "+12000008028")
	currency := "USD"
	ride := &model.Ride{
		RiderID: riderID, DriverID: &driverID,
		PickupLat: 40.71, PickupLng: -74.01, DropoffLat: 40.72, DropoffLng: -74.02,
		PaymentMethodType: model.PaymentMethodTypeCash,
		PaymentStatus:     model.PaymentStatusPending,
		TotalFare:         12.5, BaseFare: 2, DistanceFare: 8, TimeFare: 2.5,
		SurgeMultiplier: 1, FareCurrency: &currency,
	}
	if err := srv.RideRepo.CreateRide(ride); err != nil {
		t.Fatalf("seed ride: %v", err)
	}
	testutil.SeedRideBreakdown(srv.FareRepo, ride)
	if err := srv.RideRepo.UpdateRideStatus(ride.ID, "in_progress", nil); err != nil {
		t.Fatalf("start ride: %v", err)
	}
	completed := srv.DoRequest("PUT", "/api/v1/driver/rides/"+ride.ID+"/status", driverToken, map[string]string{"status": "completed"})
	completed.AssertStatus(t, http.StatusOK)
	completed.AssertJSONHas(t, "ride.payment_status", "pending")

	// Full commission leaves zero net earning: completion inserts no earning
	// row but still records the positive ride_fare obligation as pending.
	if _, _, ok := srv.EarningsRepo.CashEarningStatus(driverID, ride.ID); ok {
		t.Fatal("zero-net-credit completion created a cash earning row")
	}
	payment, err := srv.domain.FindPaymentByRide(context.Background(), ride.ID, model.PaymentKindRideFare)
	if err != nil {
		t.Fatalf("load zero-net completion obligation: %v", err)
	}
	if payment.Status != model.PaymentDomainStatusPending || payment.AmountCents != 1250 ||
		payment.MethodType != model.PaymentMethodTypeCash || payment.PaymentMethodID != nil {
		t.Fatalf("zero-net completion obligation = %+v", payment)
	}

	// Confirmation agrees with completion: no earning row is required, the
	// positive fare is captured in the ledger, and the ride/payment are paid.
	path := "/api/v1/driver/rides/" + ride.ID + "/payment/received"
	confirmed := srv.DoRequest("POST", path, driverToken, nil)
	confirmed.AssertStatus(t, http.StatusOK)
	confirmed.AssertJSONHas(t, "ride.payment_status", "paid")
	payment, err = srv.domain.FindPaymentByRide(context.Background(), ride.ID, model.PaymentKindRideFare)
	if err != nil || payment.Status != model.PaymentDomainStatusPaid || payment.PaidAt == nil {
		t.Fatalf("zero-net payment after confirmation = %+v err=%v", payment, err)
	}
	entries, err := srv.domain.ListLedgerEntries(context.Background(), payment.ID)
	if err != nil || len(entries) != 1 || entries[0].EntryType != model.LedgerEntryCapture ||
		entries[0].AmountCents != 1250 || entries[0].Actor != driverID {
		t.Fatalf("zero-net capture ledger = %+v err=%v", entries, err)
	}
	if _, _, ok := srv.EarningsRepo.CashEarningStatus(driverID, ride.ID); ok {
		t.Fatal("zero-net confirmation created a cash earning row")
	}
	earnings := srv.DoRequest("GET", "/api/v1/driver/me/earnings", driverToken, nil)
	earnings.AssertStatus(t, http.StatusOK)
	earnings.AssertJSONHas(t, "earnings.cash_total_cents", float64(0))
	earnings.AssertJSONHas(t, "earnings.lifetime_cents", float64(0))

	// Idempotent replay does not duplicate the capture ledger.
	replay := srv.DoRequest("POST", path, driverToken, nil)
	replay.AssertStatus(t, http.StatusOK)
	replay.AssertJSONHas(t, "ride.payment_status", "paid")
	entries, _ = srv.domain.ListLedgerEntries(context.Background(), payment.ID)
	if len(entries) != 1 {
		t.Fatalf("zero-net replay duplicated ledger entries: %+v", entries)
	}
}

func TestCashCompletionCreditUsesCurrencyMinorExponentAndHalfUp(t *testing.T) {
	cases := []struct {
		name       string
		currency   string
		totalFare  float64
		commission float64
		wantGross  int64
		wantNet    int64
	}{
		{"USD half-cent half-up", "USD", 1.005, 0.5, 101, 51},
		{"JPY zero exponent", "JPY", 1000, 0.10, 1000, 900},
		{"KWD three exponent", "KWD", 12.345, 0.15, 12345, 10493},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			srv := newRiderServicesFixtureWithCommission(t, tc.commission)
			_, riderID := srv.register(t, "cash.cur.rider."+tc.currency+"@test.com", "+12000008060")
			driverToken, driverID := registerDriverOn(t, srv.TestServer, "cash.cur.driver."+tc.currency+"@test.com", "+12000008061")
			currency := tc.currency
			ride := &model.Ride{
				RiderID: riderID, DriverID: &driverID,
				PickupLat: 40.71, PickupLng: -74.01, DropoffLat: 40.72, DropoffLng: -74.02,
				PaymentMethodType: model.PaymentMethodTypeCash,
				PaymentStatus:     model.PaymentStatusPending,
				TotalFare:         tc.totalFare, BaseFare: tc.totalFare, SurgeMultiplier: 1,
				FareCurrency: &currency,
			}
			if err := srv.RideRepo.CreateRide(ride); err != nil {
				t.Fatalf("seed cash ride: %v", err)
			}
			testutil.SeedRideBreakdown(srv.FareRepo, ride)
			if err := srv.RideRepo.UpdateRideStatus(ride.ID, "in_progress", nil); err != nil {
				t.Fatalf("start ride: %v", err)
			}
			completed := srv.DoRequest("PUT", "/api/v1/driver/rides/"+ride.ID+"/status", driverToken, map[string]string{"status": "completed"})
			completed.AssertStatus(t, http.StatusOK)

			rows := srv.EarningsRepo.Rows(driverID)
			if len(rows) != 1 || rows[0].Kind != "ride_earning" || rows[0].SettlementType != model.SettlementTypeCash {
				t.Fatalf("cash completion earning rows = %+v, want one cash ride_earning", rows)
			}
			if rows[0].AmountCents != tc.wantNet {
				t.Fatalf("cash completion earning = %d %s, want %d", rows[0].AmountCents, tc.currency, tc.wantNet)
			}
			payment, err := srv.domain.FindPaymentByRide(context.Background(), ride.ID, model.PaymentKindRideFare)
			if err != nil {
				t.Fatalf("load cash completion obligation: %v", err)
			}
			if payment.AmountCents != tc.wantGross || payment.Currency != tc.currency ||
				payment.Status != model.PaymentDomainStatusPending {
				t.Fatalf("cash completion obligation = %+v, want pending %d %s", payment, tc.wantGross, tc.currency)
			}
		})
	}
}

func TestCashConfirmationStopReadFailureDoesNotCommit(t *testing.T) {
	srv := newRiderServicesFixture(t)
	_, riderID := srv.register(t, "cash.stops.rider@test.com", "+12000008025")
	driverToken, driverID := registerDriverOn(t, srv.TestServer, "cash.stops.driver@test.com", "+12000008026")

	ride := seedCompletedCashRide(t, srv, riderID, driverID, 12.5)
	srv.EarningsRepo.CreditCash(driverID, ride.ID, 1250)
	before, err := srv.RideRepo.FindByID(ride.ID)
	if err != nil {
		t.Fatalf("load ride before stop-read failure: %v", err)
	}
	path := "/api/v1/driver/rides/" + ride.ID + "/payment/received"

	// A stop-read failure must answer 500 BEFORE the payment commits: the ride
	// stays pending at its original version with no obligation/ledger/earning
	// side effects, so the client can safely retry after the read recovers.
	srv.RideRepo.SetFailNext(errors.New("pq: connection reset by peer"))
	failed := srv.DoRequest("POST", path, driverToken, nil)
	assertErrorCode(t, failed, http.StatusInternalServerError, "INTERNAL")
	after, err := srv.RideRepo.FindByID(ride.ID)
	if err != nil {
		t.Fatalf("reload ride after stop-read failure: %v", err)
	}
	if after.PaymentStatus != model.PaymentStatusPending || after.Version != before.Version {
		t.Fatalf("ride after stop-read failure = status %q version %d, want pending/%d",
			after.PaymentStatus, after.Version, before.Version)
	}
	if _, err := srv.domain.FindPaymentByRide(context.Background(), ride.ID, model.PaymentKindRideFare); !errors.Is(err, repository.ErrNotFound) {
		t.Fatalf("stop-read failure persisted obligation: err=%v", err)
	}
	if status, settlement, ok := srv.EarningsRepo.CashEarningStatus(driverID, ride.ID); !ok || status != "pending" || settlement != model.SettlementTypeCash {
		t.Fatalf("stop-read failure changed earning = status %q settlement %q ok=%v", status, settlement, ok)
	}

	// The stopped read clears on retry and confirmation succeeds exactly once.
	retried := srv.DoRequest("POST", path, driverToken, nil)
	retried.AssertStatus(t, http.StatusOK)
	retried.AssertJSONHas(t, "ride.payment_status", "paid")
	retried.AssertJSONHas(t, "stops")
	if got := retried.Header.Get("X-Entity-Version"); got != strconv.FormatInt(before.Version+1, 10) {
		t.Fatalf("retry X-Entity-Version = %q, want %d", got, before.Version+1)
	}
}

func TestCashCompletionNeverChargesProviderAndAttemptsAreRejected(t *testing.T) {
	proc := &fakePaymentProviderAdapter{result: service.PaymentProviderResult{ProviderReference: "ch_should_not_happen"}}
	srv := newRiderServicesFixtureWithOptions(t, router.WithPaymentProviderAdapter(proc))
	riderToken, riderID := srv.register(t, "cash.noproc.rider@test.com", "+12000008031")
	driverToken, driverID := registerDriverOn(t, srv.TestServer, "cash.noproc.driver@test.com", "+12000008032")
	currency := "USD"
	ride := &model.Ride{
		RiderID: riderID, DriverID: &driverID,
		PickupLat: 40.71, PickupLng: -74.01, DropoffLat: 40.72, DropoffLng: -74.02,
		PaymentMethodType: model.PaymentMethodTypeCash,
		PaymentStatus:     model.PaymentStatusPending,
		TotalFare:         12.5, BaseFare: 2, DistanceFare: 8, TimeFare: 2.5,
		SurgeMultiplier: 1, FareCurrency: &currency,
	}
	if err := srv.RideRepo.CreateRide(ride); err != nil {
		t.Fatalf("seed ride: %v", err)
	}
	testutil.SeedRideBreakdown(srv.FareRepo, ride)
	if err := srv.RideRepo.UpdateRideStatus(ride.ID, "in_progress", nil); err != nil {
		t.Fatalf("start ride: %v", err)
	}
	completed := srv.DoRequest("PUT", "/api/v1/driver/rides/"+ride.ID+"/status", driverToken, map[string]string{"status": "completed"})
	completed.AssertStatus(t, http.StatusOK)
	completed.AssertJSONHas(t, "ride.payment_status", "pending")
	completed.AssertJSONHas(t, "ride.payment_method_type", "cash")
	if proc.callCount() != 0 {
		t.Fatalf("Cash completion invoked provider %d times, want 0", proc.callCount())
	}
	payment, err := srv.domain.FindPaymentByRide(context.Background(), ride.ID, model.PaymentKindRideFare)
	if err != nil {
		t.Fatalf("load cash completion obligation: %v", err)
	}
	if payment.MethodType != "cash" || payment.Status != model.PaymentDomainStatusPending || payment.PaymentMethodID != nil {
		t.Fatalf("cash completion obligation = %+v", payment)
	}
	if status, settlement, ok := srv.EarningsRepo.CashEarningStatus(driverID, ride.ID); !ok || status != "pending" || settlement != model.SettlementTypeCash {
		t.Fatalf("cash completion earning = %q/%q ok=%v", status, settlement, ok)
	}
	earnings := srv.DoRequest("GET", "/api/v1/driver/me/earnings", driverToken, nil)
	earnings.AssertStatus(t, http.StatusOK)
	earnings.AssertJSONHas(t, "earnings.available_cents", float64(0))
	earnings.AssertJSONHas(t, "earnings.cash_pending_cents", float64(1250))
	earnings.AssertJSONHas(t, "earnings.cash_total_cents", float64(1250))

	attempt := srv.DoRequest("POST", "/api/v1/rides/"+ride.ID+"/payment/attempts", riderToken, nil)
	assertErrorCode(t, attempt, http.StatusConflict, "CONFLICT")
	attempt.AssertJSONHas(t, "error.message", service.MsgCashPaymentAttemptNotAllowed)
	if proc.callCount() != 0 {
		t.Fatalf("Cash attempt endpoint invoked provider %d times, want 0", proc.callCount())
	}
	attempts, aerr := srv.attempts.FindAttemptsByRide(context.Background(), ride.ID)
	if aerr != nil {
		t.Fatalf("list attempts: %v", aerr)
	}
	if len(attempts) != 0 {
		t.Fatalf("Cash ride created payment attempts: %+v", attempts)
	}

	// Cash cancellation-fee obligations are not created and remain
	// card/platform-only (no Cash retry).
	if _, err := srv.RideRepo.SeedCancellationSnapshot(ride.ID, "rider", model.CancellationReasonRiderChangedPlan, "changed", "", 350, "USD", ""); err != nil {
		t.Fatalf("seed cancellation snapshot: %v", err)
	}
	retryCancel := srv.DoRequest("POST", "/api/v1/rides/"+ride.ID+"/cancellation-fee/attempts", riderToken, nil)
	assertErrorCode(t, retryCancel, http.StatusConflict, "CONFLICT")
}

func TestAdminCashRefundAndDisputeRejected409(t *testing.T) {
	srv := newPaymentDomainFixture(t)
	_, riderID := srv.register(t, "cash.admin.rider@test.com", "+12000008041")
	driverID := "99999999-9999-9999-9999-999999999999"
	payment := srv.domain.SeedPayment(model.Payment{
		RideID: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", RiderID: riderID, DriverID: &driverID,
		Kind: model.PaymentKindRideFare, AmountCents: 1250, Currency: "USD",
		Status: model.PaymentDomainStatusPaid, MethodType: model.PaymentMethodTypeCash,
	})
	srv.domain.SeedLedgerEntry(model.PaymentLedgerEntry{
		PaymentID: payment.ID, RideID: &payment.RideID, EntryType: model.LedgerEntryCapture,
		AmountCents: 1250, Currency: "USD", Actor: driverID,
	})
	adminToken := mintRoleToken(t, srv.Config.JWTSecret, "admin-cash-1", "admin")

	refund := srv.DoRequest("POST", "/api/v1/admin/payments/"+payment.ID+"/refunds", adminToken, map[string]any{
		"amount_cents": 500, "reason": "cash refund", "idempotency_key": "cash-refund-1",
	})
	assertErrorCode(t, refund, http.StatusConflict, "CONFLICT")
	refund.AssertJSONHas(t, "error.message", "cash payments cannot be refunded")

	dispute := srv.DoRequest("POST", "/api/v1/admin/payments/"+payment.ID+"/disputes", adminToken, map[string]any{
		"kind": "dispute", "amount_cents": 500, "reason": "cash dispute", "idempotency_key": "cash-dispute-1",
	})
	assertErrorCode(t, dispute, http.StatusConflict, "CONFLICT")
	dispute.AssertJSONHas(t, "error.message", "cash payments cannot be disputed")

	// No ledger/refund/dispute rows were appended.
	entries, _ := srv.domain.ListLedgerEntries(context.Background(), payment.ID)
	if len(entries) != 1 {
		t.Fatalf("cash admin rejection changed ledger: %+v", entries)
	}
}

func TestEarningsWithdrawExcludesCashButSummaryReportsIt(t *testing.T) {
	srv := newRiderServicesFixture(t)
	driverToken, driverID := registerDriverOn(t, srv.TestServer, "cash.withdraw.driver@test.com", "+12000008051")
	srv.EarningsRepo.Credit(driverID, "platform-ride-1", 2000)
	srv.EarningsRepo.CreditCash(driverID, "cash-ride-1", 1500)
	if err := srv.EarningsRepo.ConfirmCashEarning(driverID, "cash-ride-1", time.Now()); err != nil {
		t.Fatalf("confirm cash earning: %v", err)
	}

	summary := srv.DoRequest("GET", "/api/v1/driver/me/earnings", driverToken, nil)
	summary.AssertStatus(t, http.StatusOK)
	summary.AssertJSONHas(t, "earnings.available_cents", float64(2000))
	summary.AssertJSONHas(t, "earnings.cash_pending_cents", float64(0))
	summary.AssertJSONHas(t, "earnings.cash_confirmed_cents", float64(1500))
	summary.AssertJSONHas(t, "earnings.cash_total_cents", float64(1500))
	summary.AssertJSONHas(t, "earnings.lifetime_cents", float64(3500))

	// Cash is excluded from the withdrawable balance even though total cash is
	// 1500: requesting 3500 is 409 insufficient balance.
	tooMuch := srv.DoRequest("POST", "/api/v1/driver/earnings/withdraw", driverToken, map[string]any{"amount_cents": 3500})
	assertErrorCode(t, tooMuch, http.StatusConflict, "CONFLICT")
	okWithdraw := srv.DoRequest("POST", "/api/v1/driver/earnings/withdraw", driverToken, map[string]any{"amount_cents": 2000})
	okWithdraw.AssertStatus(t, http.StatusOK)
	okWithdraw.AssertJSONHas(t, "earnings.available_cents", float64(0))
	okWithdraw.AssertJSONHas(t, "earnings.cash_confirmed_cents", float64(1500))
	okWithdraw.AssertJSONHas(t, "earnings.cash_total_cents", float64(1500))
}
