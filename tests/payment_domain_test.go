package tests

import (
	"context"
	"net/http"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/router"
	"ride-hailing-api/internal/service"
)

const paymentDomainWebhookSecret = "whsec_payment_domain_test"

func newPaymentDomainFixture(t *testing.T) *riderServicesFixture {
	t.Helper()
	verifier := service.NewHMACWebhookVerifier(paymentDomainWebhookSecret, 5*time.Minute)
	return newRiderServicesFixtureWithOptions(t, router.WithPaymentWebhookVerifier(verifier))
}

func mintRoleToken(t *testing.T, secret, userID, role string) string {
	t.Helper()
	claims := service.TokenClaims{
		UserID: userID,
		Role:   role,
		RegisteredClaims: jwt.RegisteredClaims{
			ExpiresAt: jwt.NewNumericDate(time.Now().Add(time.Hour)),
			IssuedAt:  jwt.NewNumericDate(time.Now()),
		},
	}
	tok, err := jwt.NewWithClaims(jwt.SigningMethodHS256, claims).SignedString([]byte(secret))
	if err != nil {
		t.Fatalf("sign token: %v", err)
	}
	return tok
}

func TestPaymentReadEndpointsAuthorizationAndProjection(t *testing.T) {
	srv := newPaymentDomainFixture(t)
	ownerToken, ownerID := srv.register(t, "pd.read.owner@test.com", "+12000003001")
	otherToken, _ := srv.register(t, "pd.read.other@test.com", "+12000003002")
	driverToken, driverID := registerDriverOn(t, srv.TestServer, "pd.read.driver@test.com", "+12000003003")

	payment := srv.domain.SeedPayment(model.Payment{
		RideID:            "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
		RiderID:           ownerID,
		DriverID:          &driverID,
		Kind:              model.PaymentKindRideFare,
		AmountCents:       1250,
		Currency:          "USD",
		Status:            model.PaymentDomainStatusPartiallyRefunded,
		PaymentMethodID:   strPtrTest("bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"),
		MethodType:        "card",
		MethodBrand:       "visa",
		MethodLast4:       "4242",
		Provider:          "secret_provider_vendor",
		ProviderPaymentID: "ch_secret_provider_id",
	})
	srv.domain.SeedLedgerEntry(model.PaymentLedgerEntry{
		PaymentID: payment.ID, RideID: &payment.RideID,
		EntryType: model.LedgerEntryCapture, AmountCents: 1250, Currency: "USD",
		ProviderReference: "ch_secret_provider_id", IdempotencyKey: "capture:secret_key",
		Actor: "system:attempt",
	})
	srv.domain.SeedLedgerEntry(model.PaymentLedgerEntry{
		PaymentID: payment.ID, RideID: &payment.RideID,
		EntryType: model.LedgerEntryRefund, AmountCents: -250, Currency: "USD",
		ProviderReference: "re_secret_provider_id", IdempotencyKey: "refund:secret_key",
		Actor: "admin-secret",
	})

	owner := srv.DoRequest("GET", "/api/v1/payments/"+payment.ID, ownerToken, nil)
	owner.AssertStatus(t, http.StatusOK)
	owner.AssertJSONHas(t, "payment.id", payment.ID)
	owner.AssertJSONHas(t, "payment.amount_cents", float64(1250))
	owner.AssertJSONHas(t, "payment.method.brand", "visa")
	owner.AssertJSONHas(t, "payment.method.last4", "4242")
	owner.AssertJSONHas(t, "totals.captured_cents", float64(1250))
	owner.AssertJSONHas(t, "totals.refunded_cents", float64(250))
	owner.AssertJSONHas(t, "totals.net_cents", float64(1000))
	owner.AssertJSONHas(t, "ledger.0.entry_type", "capture")
	if body := string(owner.Body); strings.Contains(body, "secret_provider") || strings.Contains(body, "secret_key") || strings.Contains(body, "admin-secret") {
		t.Fatalf("public payment read leaked provider/ledger internals: %s", body)
	}

	foreign := srv.DoRequest("GET", "/api/v1/payments/"+payment.ID, otherToken, nil)
	assertErrorCode(t, foreign, http.StatusNotFound, "NOT_FOUND")

	driverView := srv.DoRequest("GET", "/api/v1/payments/"+payment.ID, driverToken, nil)
	assertErrorCode(t, driverView, http.StatusForbidden, "FORBIDDEN")

	adminToken := mintRoleToken(t, srv.Config.JWTSecret, "admin-1", "admin")
	adminView := srv.DoRequest("GET", "/api/v1/payments/"+payment.ID, adminToken, nil)
	adminView.AssertStatus(t, http.StatusOK)

	badID := srv.DoRequest("GET", "/api/v1/payments/not-a-uuid", ownerToken, nil)
	assertErrorCode(t, badID, http.StatusUnprocessableEntity, "VALIDATION_ERROR")
	missing := srv.DoRequest("GET", "/api/v1/payments/cccccccc-cccc-cccc-cccc-cccccccccccc", ownerToken, nil)
	assertErrorCode(t, missing, http.StatusNotFound, "NOT_FOUND")
}

func TestRidePaymentSummaryAndReceiptLedgerTotals(t *testing.T) {
	srv := newPaymentDomainFixture(t)
	riderToken, riderID := srv.register(t, "pd.ride.summary@test.com", "+12000003004")
	driverToken, driverID := registerDriverOn(t, srv.TestServer, "pd.ride.driver@test.com", "+12000003005")
	otherToken, _ := srv.register(t, "pd.ride.other@test.com", "+12000003006")
	pmID := createPaymentMethod(t, srv, riderToken)
	ride := seedRideWithPayment(t, srv, riderID, driverID, pmID, "completed", model.PaymentStatusPaid)
	payment := srv.domain.SeedPayment(model.Payment{
		RideID: ride.ID, RiderID: riderID, DriverID: &driverID,
		Kind: model.PaymentKindRideFare, AmountCents: 1250, Currency: "USD",
		Status: model.PaymentDomainStatusPaid,
	})
	srv.domain.SeedLedgerEntry(model.PaymentLedgerEntry{
		PaymentID: payment.ID, RideID: &ride.ID, EntryType: model.LedgerEntryCapture,
		AmountCents: 1250, Currency: "USD",
	})

	summary := srv.DoRequest("GET", "/api/v1/rides/"+ride.ID+"/payment", riderToken, nil)
	summary.AssertStatus(t, http.StatusOK)
	summary.AssertJSONHas(t, "payment.id", payment.ID)
	summary.AssertJSONHas(t, "totals.net_cents", float64(1250))

	foreign := srv.DoRequest("GET", "/api/v1/rides/"+ride.ID+"/payment", otherToken, nil)
	assertErrorCode(t, foreign, http.StatusNotFound, "NOT_FOUND")

	driverSummary := srv.DoRequest("GET", "/api/v1/rides/"+ride.ID+"/payment", driverToken, nil)
	assertErrorCode(t, driverSummary, http.StatusForbidden, "FORBIDDEN")

	receipt := srv.DoRequest("GET", "/api/v1/rides/"+ride.ID+"/receipt", riderToken, nil)
	receipt.AssertStatus(t, http.StatusOK)
	receipt.AssertJSONHas(t, "receipt.payment.payment_id", payment.ID)
	receipt.AssertJSONHas(t, "receipt.payment.amount_cents", float64(1250))
	receipt.AssertJSONHas(t, "receipt.payment.captured_cents", float64(1250))
	receipt.AssertJSONHas(t, "receipt.payment.net_cents", float64(1250))

	driverReceipt := srv.DoRequest("GET", "/api/v1/rides/"+ride.ID+"/receipt", driverToken, nil)
	driverReceipt.AssertStatus(t, http.StatusOK)
	if strings.Contains(string(driverReceipt.Body), `"payment":{`) {
		t.Fatalf("driver receipt leaked payment ledger summary: %s", driverReceipt.Body)
	}
}

func TestCompletionRecordsPendingObligationWithoutProcessorOrMethod(t *testing.T) {
	srv := newPaymentDomainFixture(t)
	riderToken, riderID := srv.register(t, "pd.pending.owner@test.com", "+12000003007")
	driverToken, driverID := registerDriverOn(t, srv.TestServer, "pd.pending.driver@test.com", "+12000003008")
	// Cash ride (no saved method id): completion records a pending cash
	// obligation from the final fare without a provider/charge attempt.
	ride := seedRideWithPayment(t, srv, riderID, driverID, "", "in_progress", model.PaymentStatusPending)
	completed := srv.DoRequest("PUT", "/api/v1/driver/rides/"+ride.ID+"/status", driverToken, map[string]string{"status": "completed"})
	completed.AssertStatus(t, http.StatusOK)
	completed.AssertJSONHas(t, "ride.payment_status", "pending")
	completed.AssertJSONHas(t, "ride.payment_method_type", "cash")

	summary := srv.DoRequest("GET", "/api/v1/rides/"+ride.ID+"/payment", riderToken, nil)
	summary.AssertStatus(t, http.StatusOK)
	summary.AssertJSONHas(t, "payment.status", "pending")
	summary.AssertJSONHas(t, "payment.amount_cents", float64(1250))
	summary.AssertJSONHas(t, "payment.method.method_type", "cash")
	summary.AssertJSONHas(t, "totals.captured_cents", float64(0))
	summary.AssertJSONHas(t, "totals.net_cents", float64(0))

	// Production pre-confirmation receipt wire shape: the pending ride_fare
	// obligation is present as receipt.payment with status pending and zero
	// captured/net until the assigned driver confirms receipt.
	receipt := srv.DoRequest("GET", "/api/v1/rides/"+ride.ID+"/receipt", riderToken, nil)
	receipt.AssertStatus(t, http.StatusOK)
	receipt.AssertJSONHas(t, "receipt.payment.status", "pending")
	receipt.AssertJSONHas(t, "receipt.payment.payment_method_type", "cash")
	receipt.AssertJSONHas(t, "receipt.payment.amount_cents", float64(1250))
	receipt.AssertJSONHas(t, "receipt.payment.captured_cents", float64(0))
	receipt.AssertJSONHas(t, "receipt.payment.net_cents", float64(0))
}

func TestPaymentWebhookSignatureReplayAndNoDoubleApply(t *testing.T) {
	srv := newPaymentDomainFixture(t)
	_, riderID := srv.register(t, "pd.webhook@test.com", "+12000003009")
	payment := srv.domain.SeedPayment(model.Payment{
		RideID: "dddddddd-dddd-dddd-dddd-dddddddddddd", RiderID: riderID,
		Kind: model.PaymentKindRideFare, AmountCents: 1250, Currency: "USD",
	})
	body := `{"id":"evt_domain_1","type":"payment.succeeded","data":{"payment_id":"` + payment.ID + `","provider_charge_id":"ch_dom_1","amount_cents":1250,"currency":"USD"}}`
	now := time.Now().UTC()
	ts := strconv.FormatInt(now.Unix(), 10)
	sig := service.SignWebhookBody(paymentDomainWebhookSecret, ts, []byte(body))

	missing := doRawRequest(t, srv.TestServer, "POST", "/api/v1/payments/webhooks/stripe", "", body, nil)
	assertErrorCode(t, missing, http.StatusUnauthorized, "UNAUTHORIZED")

	bad := doRawRequest(t, srv.TestServer, "POST", "/api/v1/payments/webhooks/stripe", "", body, map[string]string{
		"X-Payment-Signature": "deadbeef", "X-Payment-Timestamp": ts,
	})
	assertErrorCode(t, bad, http.StatusUnauthorized, "UNAUTHORIZED")

	staleTS := strconv.FormatInt(now.Add(-10*time.Minute).Unix(), 10)
	staleSig := service.SignWebhookBody(paymentDomainWebhookSecret, staleTS, []byte(body))
	stale := doRawRequest(t, srv.TestServer, "POST", "/api/v1/payments/webhooks/stripe", "", body, map[string]string{
		"X-Payment-Signature": staleSig, "X-Payment-Timestamp": staleTS,
	})
	assertErrorCode(t, stale, http.StatusUnauthorized, "UNAUTHORIZED")

	ok := doRawRequest(t, srv.TestServer, "POST", "/api/v1/payments/webhooks/stripe", "", body, map[string]string{
		"X-Payment-Signature": sig, "X-Payment-Timestamp": ts,
	})
	ok.AssertStatus(t, http.StatusOK)
	ok.AssertJSONHas(t, "status", "processed")
	if strings.Contains(string(ok.Body), payment.ID) || strings.Contains(string(ok.Body), riderID) {
		t.Fatalf("webhook response leaked tenant data: %s", ok.Body)
	}
	entries, _ := srv.domain.ListLedgerEntries(context.Background(), payment.ID)
	if len(entries) != 1 || entries[0].EntryType != model.LedgerEntryCapture || entries[0].AmountCents != 1250 {
		t.Fatalf("ledger after webhook = %+v", entries)
	}
	replay := doRawRequest(t, srv.TestServer, "POST", "/api/v1/payments/webhooks/stripe", "", body, map[string]string{
		"X-Payment-Signature": sig, "X-Payment-Timestamp": ts,
	})
	replay.AssertStatus(t, http.StatusOK)
	replay.AssertJSONHas(t, "status", "duplicate")
	entries, _ = srv.domain.ListLedgerEntries(context.Background(), payment.ID)
	if len(entries) != 1 {
		t.Fatalf("duplicate webhook double-applied ledger: %+v", entries)
	}
}

func TestAdminPaymentRefundAuthorizationAndIdempotency(t *testing.T) {
	srv := newPaymentDomainFixture(t)
	riderToken, riderID := srv.register(t, "pd.admin.rider@test.com", "+12000003010")
	payment := srv.domain.SeedPayment(model.Payment{
		RideID: "eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee", RiderID: riderID,
		Kind: model.PaymentKindRideFare, AmountCents: 1250, Currency: "USD", Status: model.PaymentDomainStatusPaid,
	})
	srv.domain.SeedLedgerEntry(model.PaymentLedgerEntry{
		PaymentID: payment.ID, RideID: &payment.RideID, EntryType: model.LedgerEntryCapture,
		AmountCents: 1250, Currency: "USD",
	})
	adminToken := mintRoleToken(t, srv.Config.JWTSecret, "admin-ops-1", "admin")
	supportToken := mintRoleToken(t, srv.Config.JWTSecret, "support-1", "support")

	riderBlocked := srv.DoRequest("POST", "/api/v1/admin/payments/"+payment.ID+"/refunds", riderToken,
		map[string]any{"amount_cents": 500, "reason": "test", "idempotency_key": "rf_blocked"})
	assertErrorCode(t, riderBlocked, http.StatusForbidden, "FORBIDDEN")
	supportBlocked := srv.DoRequest("POST", "/api/v1/admin/payments/"+payment.ID+"/refunds", supportToken,
		map[string]any{"amount_cents": 500, "reason": "test", "idempotency_key": "rf_blocked"})
	assertErrorCode(t, supportBlocked, http.StatusForbidden, "FORBIDDEN")

	body := `{"amount_cents":500,"reason":"goodwill","idempotency_key":"rf_1"}`
	created := doRawRequest(t, srv.TestServer, "POST", "/api/v1/admin/payments/"+payment.ID+"/refunds", adminToken, body, map[string]string{
		"Idempotency-Key": "rf_1",
	})
	created.AssertStatus(t, http.StatusCreated)
	created.AssertJSONHas(t, "refund.amount_cents", float64(500))
	replay := doRawRequest(t, srv.TestServer, "POST", "/api/v1/admin/payments/"+payment.ID+"/refunds", adminToken, body, map[string]string{
		"Idempotency-Key": "rf_1",
	})
	replay.AssertStatus(t, http.StatusOK)
	replay.AssertJSONHas(t, "refund.id", decodeJSONBody(t, created)["refund"].(map[string]any)["id"])

	over := srv.DoRequest("POST", "/api/v1/admin/payments/"+payment.ID+"/refunds", adminToken,
		map[string]any{"amount_cents": 900, "reason": "too much", "idempotency_key": "rf_over"})
	assertErrorCode(t, over, http.StatusConflict, "CONFLICT")

	dispute := srv.DoRequest("POST", "/api/v1/admin/payments/"+payment.ID+"/disputes", adminToken,
		map[string]any{"kind": "chargeback", "amount_cents": 750, "reason": "issuer", "provider_dispute_id": "dp_1", "idempotency_key": "cb_1"})
	dispute.AssertStatus(t, http.StatusCreated)
	disputeID := decodeJSONBody(t, dispute)["dispute"].(map[string]any)["id"].(string)
	resolved := srv.DoRequest("PATCH", "/api/v1/admin/payments/"+payment.ID+"/disputes/"+disputeID, adminToken,
		map[string]any{"status": "won"})
	resolved.AssertStatus(t, http.StatusOK)
	resolved.AssertJSONHas(t, "dispute.status", "won")

	riderView := srv.DoRequest("GET", "/api/v1/payments/"+payment.ID, riderToken, nil)
	riderView.AssertStatus(t, http.StatusOK)
	riderView.AssertJSONHas(t, "totals.refunded_cents", float64(500))
	riderView.AssertJSONHas(t, "disputes.0.status", "won")

	supportReport := srv.DoRequest("GET", "/api/v1/admin/payments/ops-report", supportToken, nil)
	supportReport.AssertStatus(t, http.StatusOK)
}

func strPtrTest(s string) *string { return &s }
