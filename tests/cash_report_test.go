package tests

import (
	"context"
	"net/http"
	"strconv"
	"strings"
	"testing"
	"time"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
	"ride-hailing-api/internal/router"
	"ride-hailing-api/tests/testutil"
)

func TestRiderCashPaymentReportFlow(t *testing.T) {
	auditRepo := testutil.NewMockAuditRepo()
	provider := newSpyPushProvider()
	srv := newRiderServicesFixtureWithOptions(t,
		router.WithAuditRepository(auditRepo),
		router.WithPushProvider(provider),
	)
	riderToken, riderID := srv.register(t, "cash.report.rider@test.com", "+12000008301")
	otherRiderToken, _ := srv.register(t, "cash.report.other@test.com", "+12000008302")
	driverToken, driverID := registerDriverOn(t, srv.TestServer, "cash.report.driver@test.com", "+12000008303")
	if _, err := srv.DeviceRepo.Register(driverID, "cash-report-device-token", "android"); err != nil {
		t.Fatalf("register device token: %v", err)
	}

	ride := seedCompletedCashRide(t, srv, riderID, driverID, 12.5)
	srv.EarningsRepo.CreditCash(driverID, ride.ID, 1250)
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
	path := "/api/v1/rides/" + ride.ID + "/payment/cash-report"

	// Missing Idempotency-Key.
	missingKey := doRawRequest(t, srv.TestServer, "POST", path, riderToken, "", nil)
	assertErrorCode(t, missingKey, http.StatusUnprocessableEntity, "VALIDATION_ERROR")
	missingKey.AssertJSONHas(t, "error.message", "Idempotency-Key header is required")

	// Malformed ride id.
	assertErrorCode(t, srv.DoRequest("POST", "/api/v1/rides/not-a-uuid/payment/cash-report", riderToken, nil),
		http.StatusUnprocessableEntity, "VALIDATION_ERROR")

	// Foreign ride hidden as 404.
	assertErrorCode(t, srv.DoRequest("POST", path, otherRiderToken, nil), http.StatusNotFound, "NOT_FOUND")

	// Driver role cannot call the rider-only endpoint.
	assertErrorCode(t, srv.DoRequest("POST", path, driverToken, nil), http.StatusForbidden, "FORBIDDEN")

	// Stale expected_version is a guarded-write conflict with no mutation.
	stale := doRawRequest(t, srv.TestServer, "POST", path, riderToken, "",
		map[string]string{"Idempotency-Key": "cash-report-stale-1", "X-Expected-Version": strconv.FormatInt(before.Version+99, 10)})
	assertErrorCode(t, stale, http.StatusConflict, "CONFLICT")
	afterStale, err := srv.RideRepo.FindByID(ride.ID)
	if err != nil {
		t.Fatalf("reload ride: %v", err)
	}
	if afterStale.Version != before.Version || afterStale.CashPaymentReportedAt != nil {
		t.Fatalf("stale report mutated ride: %+v", afterStale)
	}

	// Non-cash completed ride rejected 409.
	currency := "USD"
	cardMethodID := createPaymentMethod(t, srv, riderToken)
	cardRide := &model.Ride{
		RiderID: riderID, DriverID: &driverID, PickupLat: 40.71, PickupLng: -74.01,
		DropoffLat: 40.72, DropoffLng: -74.02, PaymentMethodID: &cardMethodID,
		PaymentMethodType: model.PaymentMethodTypeCard, PaymentStatus: model.PaymentStatusPending,
		TotalFare: 12.5, FareCurrency: &currency,
	}
	if cerr := srv.RideRepo.CreateRide(cardRide); cerr != nil {
		t.Fatalf("seed card ride: %v", cerr)
	}
	if cerr := srv.RideRepo.UpdateRideStatus(cardRide.ID, "completed", nil); cerr != nil {
		t.Fatalf("complete card ride: %v", cerr)
	}
	nonCash := srv.DoRequest("POST", "/api/v1/rides/"+cardRide.ID+"/payment/cash-report", riderToken, nil)
	assertErrorCode(t, nonCash, http.StatusConflict, "CONFLICT")
	nonCash.AssertJSONHas(t, "error.message", "cash payment reporting is only available for cash rides")

	// Non-completed cash ride rejected 409.
	openCash := &model.Ride{
		RiderID: riderID, DriverID: &driverID, PickupLat: 40.71, PickupLng: -74.01,
		DropoffLat: 40.72, DropoffLng: -74.02, PaymentMethodType: model.PaymentMethodTypeCash,
		PaymentStatus: model.PaymentStatusPending, TotalFare: 12.5, FareCurrency: &currency,
	}
	if cerr := srv.RideRepo.CreateRide(openCash); cerr != nil {
		t.Fatalf("seed open cash ride: %v", cerr)
	}
	nonCompleted := srv.DoRequest("POST", "/api/v1/rides/"+openCash.ID+"/payment/cash-report", riderToken, nil)
	assertErrorCode(t, nonCompleted, http.StatusConflict, "CONFLICT")
	nonCompleted.AssertJSONHas(t, "error.message", "cash payment can only be reported after the ride is completed")

	// First successful report: 200 {ride, stops}, timestamp + version bump,
	// payment status stays pending, no ledger/earning mutation.
	reported := srv.DoRequest("POST", path, riderToken, nil)
	reported.AssertStatus(t, http.StatusOK)
	reported.AssertJSONHas(t, "ride.payment_status", "pending")
	reported.AssertJSONHas(t, "ride.payment_method_type", "cash")
	reported.AssertJSONHas(t, "ride.cash_payment_reported_at")
	reported.AssertJSONHas(t, "stops")
	if got := reported.Header.Get("X-Entity-Version"); got != strconv.FormatInt(before.Version+1, 10) {
		t.Fatalf("X-Entity-Version = %q, want %d", got, before.Version+1)
	}
	var reportedBody struct {
		Ride struct {
			Version               int64      `json:"version"`
			CashPaymentReportedAt *time.Time `json:"cash_payment_reported_at"`
		} `json:"ride"`
	}
	testutil.ParseJSON(t, reported.Body, &reportedBody)
	if reportedBody.Ride.Version != before.Version+1 || reportedBody.Ride.CashPaymentReportedAt == nil {
		t.Fatalf("reported ride = %+v, want version %d + timestamp", reportedBody.Ride, before.Version+1)
	}
	firstReportedAt := *reportedBody.Ride.CashPaymentReportedAt

	// Payment obligation/ledger/earning remain pending/unchanged.
	payment, err := srv.domain.FindPaymentByRide(context.Background(), ride.ID, model.PaymentKindRideFare)
	if err != nil {
		t.Fatalf("load payment obligation: %v", err)
	}
	if payment.Status != model.PaymentDomainStatusPending {
		t.Fatalf("report changed payment obligation status = %s, want pending", payment.Status)
	}
	entries, err := srv.domain.ListLedgerEntries(context.Background(), payment.ID)
	if err != nil {
		t.Fatalf("list ledger entries: %v", err)
	}
	if len(entries) != 0 {
		t.Fatalf("report created ledger entries: %+v", entries)
	}
	if status, settlement, ok := srv.EarningsRepo.CashEarningStatus(driverID, ride.ID); !ok || status != "pending" || settlement != model.SettlementTypeCash {
		t.Fatalf("report changed cash earning = %q/%q ok=%v, want pending cash", status, settlement, ok)
	}

	// Offline driver gets a best-effort push once (no live WS).
	select {
	case send := <-provider.ch:
		if send.token != "cash-report-device-token" {
			t.Fatalf("push token = %q", send.token)
		}
		if send.msg.Data["type"] != "ride.updated" || send.msg.Data["ride_id"] != ride.ID {
			t.Fatalf("push data = %+v", send.msg.Data)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("expected driver push on first cash report")
	}
	if n := provider.count(); n != 1 {
		t.Fatalf("push count after first report = %d, want 1", n)
	}

	// Audit written once for the report.
	auditCount := 0
	for _, e := range auditRepo.Entries() {
		if e.Action == "payment.cash_reported" && e.ResourceID == ride.ID && e.ActorID != nil && *e.ActorID == riderID {
			auditCount++
		}
	}
	if auditCount != 1 {
		t.Fatalf("cash report audit rows = %d, want 1", auditCount)
	}

	// Rider detail exposes the additive timestamp; driver-safe detail may too.
	riderDetail := srv.DoRequest("GET", "/api/v1/rides/"+ride.ID, riderToken, nil)
	riderDetail.AssertStatus(t, http.StatusOK)
	riderDetail.AssertJSONHas(t, "ride.cash_payment_reported_at")
	driverDetail := srv.DoRequest("GET", "/api/v1/driver/rides/"+ride.ID, driverToken, nil)
	driverDetail.AssertStatus(t, http.StatusOK)
	driverDetail.AssertJSONHas(t, "ride.cash_payment_reported_at")

	// Repeat call is an idempotent no-op: original timestamp, same version, no
	// push or audit mutation.
	replay := srv.DoRequest("POST", path, riderToken, nil)
	replay.AssertStatus(t, http.StatusOK)
	var replayBody struct {
		Ride struct {
			Version               int64      `json:"version"`
			CashPaymentReportedAt *time.Time `json:"cash_payment_reported_at"`
		} `json:"ride"`
	}
	testutil.ParseJSON(t, replay.Body, &replayBody)
	if replayBody.Ride.Version != before.Version+1 || replayBody.Ride.CashPaymentReportedAt == nil ||
		!replayBody.Ride.CashPaymentReportedAt.Equal(firstReportedAt) {
		t.Fatalf("replay ride = %+v, want unchanged version %d + %s", replayBody.Ride, before.Version+1, firstReportedAt)
	}
	if n := provider.count(); n != 1 {
		t.Fatalf("replay emitted extra push, count = %d", n)
	}
	auditCount = 0
	for _, e := range auditRepo.Entries() {
		if e.Action == "payment.cash_reported" && e.ResourceID == ride.ID {
			auditCount++
		}
	}
	if auditCount != 1 {
		t.Fatalf("replay wrote extra audit rows = %d, want 1", auditCount)
	}

	// Driver confirmation still settles the ride and preserves the advisory
	// timestamp; a later rider report is an idempotent no-op.
	confirmed := srv.DoRequest("POST", "/api/v1/driver/rides/"+ride.ID+"/payment/received", driverToken, nil)
	confirmed.AssertStatus(t, http.StatusOK)
	confirmed.AssertJSONHas(t, "ride.payment_status", "paid")
	confirmed.AssertJSONHas(t, "ride.cash_payment_reported_at")
	afterPaid := srv.DoRequest("POST", path, riderToken, nil)
	afterPaid.AssertStatus(t, http.StatusOK)
	afterPaid.AssertJSONHas(t, "ride.payment_status", "paid")
	afterPaid.AssertJSONHas(t, "ride.cash_payment_reported_at")
	if strings.Contains(string(afterPaid.Body), `"cash_payment_reported_at":null`) {
		t.Fatalf("paid replay dropped reported timestamp: %s", afterPaid.Body)
	}
}

func TestRiderCashPaymentReportNotifiesConnectedDriverOnceOverWS(t *testing.T) {
	srv := newRiderServicesFixture(t)
	riderToken, riderID := srv.register(t, "cash.report.ws.rider@test.com", "+12000008311")
	driverToken, driverID := registerDriverOn(t, srv.TestServer, "cash.report.ws.driver@test.com", "+12000008312")
	ride := seedCompletedCashRide(t, srv, riderID, driverID, 12.5)
	before, err := srv.RideRepo.FindByID(ride.ID)
	if err != nil {
		t.Fatalf("load ride: %v", err)
	}
	driverConn := srv.DialWS(t, driverToken)
	defer func() { _ = driverConn.Close() }()

	path := "/api/v1/rides/" + ride.ID + "/payment/cash-report"
	first := srv.DoRequest("POST", path, riderToken, nil)
	first.AssertStatus(t, http.StatusOK)

	msg := testutil.ReadWSMessage(t, driverConn)
	if msg["type"] != "ride.updated" {
		t.Fatalf("ws frame type = %v, want ride.updated", msg["type"])
	}
	data, ok := msg["data"].(map[string]interface{})
	if !ok {
		t.Fatalf("ws frame missing data: %+v", msg)
	}
	if data["ride_id"] != ride.ID || data["version"] != float64(before.Version+1) {
		t.Fatalf("ws frame data = %+v", data)
	}
	if data["status"] != "completed" || data["payment_status"] != "pending" {
		t.Fatalf("ws frame status/payment = %+v", data)
	}
	if data["cash_payment_reported_at"] == nil {
		t.Fatalf("ws frame missing cash_payment_reported_at: %+v", data)
	}

	// Replay emits no second frame.
	replay := srv.DoRequest("POST", path, riderToken, nil)
	replay.AssertStatus(t, http.StatusOK)
	if extra, err := testutil.TryReadWSMessage(driverConn, 300*time.Millisecond); err != nil {
		t.Fatalf("ws read after replay: %v", err)
	} else if extra != nil {
		t.Fatalf("replay emitted unexpected ws frame: %+v", extra)
	}
}
