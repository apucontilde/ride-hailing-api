package testutil

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/jmoiron/sqlx"

	"ride-hailing-api/internal/apicontract"
	"ride-hailing-api/internal/config"
	"ride-hailing-api/internal/router"
)

type TestServer struct {
	*httptest.Server
	DB         *sqlx.DB
	Config     *config.Config
	AuthTokens map[string]string
	RiderID    string
	DriverID   string
	UserRepo   *MockUserRepo
	RideRepo   *MockRideRepo
	GeoRepo    *MockGeoRepo
	PlacesRepo *MockPlacesRepo
	// DeviceRepo/FeedbackRepo are the in-memory stores behind the device-token
	// and feedback endpoints (api_plans/[push]).
	DeviceRepo   *MockDeviceTokenRepo
	FeedbackRepo *MockFeedbackRepo
	// EarningsRepo is the in-memory driver earnings ledger behind
	// GET /driver/me/earnings and POST /driver/earnings/withdraw
	// (api_plans/[payout]).
	EarningsRepo *MockEarningsRepo
	// PromotionsRepo is the in-memory region-aware promotions store behind
	// GET /api/v1/promotions and POST /api/v1/promotions/apply.
	PromotionsRepo *MockPromotionRepo
	// CancellationRepo is the in-memory cancellation reason/fee store behind
	// the atomic cancellation path.
	CancellationRepo *MockCancellationRepo
	// FareRepo is the in-memory fare card/breakdown store used when tests seed
	// rides directly (receipts require a stored integer breakdown).
	FareRepo *MockFareRepo
	// DriverVehicleRepo is the in-memory driver self-service vehicle store
	// behind GET/PUT /api/v1/driver/me/vehicle.
	DriverVehicleRepo *MockDriverVehicleRepo
	// PaymentMethods/PaymentAttempts/PaymentDomain are the in-memory payment
	// stores wired into the default harness (Cash + saved-method flows).
	PaymentMethods  *MockPaymentMethodRepo
	PaymentAttempts *MockPaymentAttemptRepo
	PaymentDomain   *MockPaymentDomainRepo
}

type TestResponse struct {
	*http.Response
	Body []byte
}

// NewStrictTestServer builds a server whose geo repo never fabricates a nearby
// driver (see MockGeoRepo.FabricateNearbyDriver). Use it for the dispatch/offer
// suites: with the lenient repo a ride is always dispatched to an invented
// driver, so "the driver never received the offer" cannot fail.
func NewStrictTestServer(t *testing.T) *TestServer {
	t.Helper()
	ts, err := newTestServerE(NewStrictMockGeoRepo(), NewMockNavigationRepo())
	if err != nil {
		t.Skipf("skipping: %v", err)
		return nil
	}
	return ts
}

// NewTestServerWithNav builds a server with a caller-supplied navigation
// repository so route-failure paths are reachable without a live road network
// (api_plans/STATUS.md [errors]). The geo repo is strict, so
// this server keeps the dispatch suites' "no invented driver" guarantee.
func NewTestServerWithNav(t *testing.T, navRepo *MockNavigationRepo) *TestServer {
	t.Helper()
	ts, err := newTestServerE(NewStrictMockGeoRepo(), navRepo)
	if err != nil {
		t.Skipf("skipping: %v", err)
		return nil
	}
	return ts
}

func NewTestServerE() (*TestServer, error) {
	return newTestServerE(NewMockGeoRepo(), NewMockNavigationRepo())
}

// newTestServerE is the single body behind every constructor above: the public
// ones differ only in which geo/navigation repository they inject.
func newTestServerE(geoRepo *MockGeoRepo, navRepo *MockNavigationRepo) (*TestServer, error) {
	cfg := config.Load()

	// Disable rate limiting for tests
	cfg.RateLimitRegister = 9999
	cfg.RateLimitLogin = 9999
	cfg.RateLimitGeneral = 9999
	cfg.RateLimitRide = 9999
	// Tests are a development harness: enable the explicit Go-only
	// verification-code issuance hook (no HTTP route exposes raw codes).
	cfg.Auth.DevIssueCodes = true
	// Promotions are opt-in and default off; the base test harness exercises
	// the enabled path (feature-flag tests inject an explicit resolver).
	cfg.Features.PromotionsEnabled = true

	userRepo := NewMockUserRepo()
	rideRepo := NewMockRideRepo()
	placesRepo := NewMockPlacesRepo()
	deviceRepo := NewMockDeviceTokenRepo()
	feedbackRepo := NewMockFeedbackRepo()
	earningsRepo := NewMockEarningsRepo()
	promotionsRepo := NewMockPromotionRepo()
	cancellationRepo := NewMockCancellationRepo(rideRepo)
	fareRepo := NewMockFareRepo()
	driverVehicleRepo := NewMockDriverVehicleRepo()
	paymentsRepo := NewMockPaymentMethodRepo()
	attemptsRepo := NewMockPaymentAttemptRepo(rideRepo)
	domainRepo := NewMockPaymentDomainRepo()
	domainRepo.SetConfirmCashLinks(rideRepo, earningsRepo)
	attemptsRepo.SetPaymentDomainRepository(domainRepo)
	rideRepo.SetPaymentMethodRepository(paymentsRepo)
	rideRepo.SetActiveAttemptChecker(attemptsRepo.HasActiveAttempt)
	paymentsRepo.SetInUseChecker(func(id string) bool {
		return rideRepo.PaymentMethodInUse(id) || attemptsRepo.HasActiveAttemptForMethod(id)
	})
	r := router.SetupWithRepos(cfg, userRepo, rideRepo, geoRepo, navRepo, placesRepo, nil,
		router.WithDeviceTokenRepository(deviceRepo),
		router.WithFeedbackRepository(feedbackRepo),
		router.WithFareRepository(fareRepo),
		router.WithEarningsRepository(earningsRepo),
		router.WithPaymentMethodRepository(paymentsRepo),
		router.WithPaymentAttemptRepository(attemptsRepo),
		router.WithPaymentDomainRepository(domainRepo),
		router.WithPromotionRepository(promotionsRepo),
		router.WithCancellationRepository(cancellationRepo),
		router.WithDriverVehicleRepository(driverVehicleRepo),
	)

	return &TestServer{
		Server:            httptest.NewServer(r),
		Config:            cfg,
		AuthTokens:        make(map[string]string),
		UserRepo:          userRepo,
		RideRepo:          rideRepo,
		GeoRepo:           geoRepo,
		PlacesRepo:        placesRepo,
		DeviceRepo:        deviceRepo,
		FeedbackRepo:      feedbackRepo,
		EarningsRepo:      earningsRepo,
		PromotionsRepo:    promotionsRepo,
		CancellationRepo:  cancellationRepo,
		FareRepo:          fareRepo,
		DriverVehicleRepo: driverVehicleRepo,
		PaymentMethods:    paymentsRepo,
		PaymentAttempts:   attemptsRepo,
		PaymentDomain:     domainRepo,
	}, nil
}

func (ts *TestServer) PostJSON(path string, body interface{}) *TestResponse {
	return ts.DoRequest("POST", path, ts.AuthTokens["rider"], body)
}

func (ts *TestServer) Get(path string) *TestResponse {
	return ts.DoRequest("GET", path, ts.AuthTokens["rider"], nil)
}

var testIdempotencySeq atomic.Uint64

// DoRequest is the convenience request helper used by the existing integration
// suite. Routes on which the API centrally requires an Idempotency-Key get a
// unique key by default so historical tests keep exercising their original
// concern; tests that need to exercise missing/replayed/malformed keys use raw
// requests with explicit headers (doRawRequest or rawGet).
func (ts *TestServer) DoRequest(method, path, token string, body interface{}) *TestResponse {
	var reqBody []byte
	if body != nil {
		reqBody, _ = json.Marshal(body)
	}

	req, _ := http.NewRequest(method, ts.URL+path, bytes.NewReader(reqBody))
	req.Header.Set("Content-Type", "application/json")
	requestPath := strings.SplitN(path, "?", 2)[0]
	_, hasExplicitKey := req.Header["Idempotency-Key"]
	if !hasExplicitKey && apicontract.IdempotencyKeyRequired(method, requestPath) {
		req.Header.Set("Idempotency-Key", fmt.Sprintf("test-%d-%d", time.Now().UnixNano(), testIdempotencySeq.Add(1)))
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		panic(err)
	}

	buf := new(bytes.Buffer)
	if _, err := buf.ReadFrom(resp.Body); err != nil {
		panic(fmt.Errorf("reading response body for %s %s: %w", method, path, err))
	}
	_ = resp.Body.Close()

	return &TestResponse{Response: resp, Body: buf.Bytes()}
}

func (ts *TestServer) LoginAsRider(email, password string) {
	resp := ts.DoRequest("POST", "/api/v1/auth/login", "", map[string]string{
		"email":    email,
		"password": password,
	})
	var result struct {
		AccessToken string `json:"access_token"`
	}
	if err := json.Unmarshal(resp.Body, &result); err != nil {
		panic(fmt.Errorf("login as %s: decoding response: %w", email, err))
	}
	ts.AuthTokens["rider"] = result.AccessToken
}

func (r *TestResponse) AssertStatus(t *testing.T, expected int) {
	t.Helper()
	if r.StatusCode != expected {
		t.Errorf("expected status %d, got %d", expected, r.StatusCode)
	}
}

// AssertJSONHas checks that key (a dot-separated path) exists, and if expected
// is supplied, that the value equals expected[0].
//
// Numeric caveat (I15): the body is decoded with encoding/json into
// interface{}, so every JSON number becomes a float64. Pass float64 for numeric
// expectations (e.g. float64(1), not 1) or the type mismatch will report a
// failure. This is not made type-tolerant on purpose: a silent int/float
// coercion would also paper over genuine shape changes.
func (r *TestResponse) AssertJSONHas(t *testing.T, key string, expected ...interface{}) {
	t.Helper()

	var body map[string]interface{}
	if err := json.Unmarshal(r.Body, &body); err != nil {
		t.Fatalf("decoding response body: %v (body=%s)", err, string(r.Body))
	}

	keys := nestedKeys(key)
	current := any(body)
	for i, k := range keys {
		val, exists := getKey(current, k)
		if !exists {
			t.Errorf("expected key %s in response body", key)
			return
		}
		if len(expected) > 0 && i == len(keys)-1 {
			if val != expected[0] {
				t.Errorf("expected %s=%v, got %v", key, expected[0], val)
			}
		}
		current = val
	}
}

func getKey(current any, k string) (any, bool) {
	switch v := current.(type) {
	case map[string]interface{}:
		val, ok := v[k]
		return val, ok
	case []interface{}:
		idx := 0
		if _, err := fmt.Sscanf(k, "%d", &idx); err == nil && idx >= 0 && idx < len(v) {
			return v[idx], true
		}
		return nil, false
	default:
		return nil, false
	}
}

func (r *TestResponse) AssertJSONMissing(t *testing.T, key string) {
	t.Helper()

	var body map[string]interface{}
	if err := json.Unmarshal(r.Body, &body); err != nil {
		t.Fatalf("decoding response body: %v (body=%s)", err, string(r.Body))
	}

	keys := nestedKeys(key)
	current := any(body)
	found := true
	for _, k := range keys {
		val, exists := getKey(current, k)
		if !exists {
			found = false
			break
		}
		current = val
	}

	if found {
		t.Errorf("expected key %s to be missing from response, but it was present", key)
	}
}

func nestedKeys(key string) []string {
	var keys []string
	current := ""
	for _, ch := range key {
		if ch == '.' {
			if current != "" {
				keys = append(keys, current)
				current = ""
			}
		} else {
			current += string(ch)
		}
	}
	if current != "" {
		keys = append(keys, current)
	}
	return keys
}

func ParseJSON(t *testing.T, data []byte, v interface{}) {
	t.Helper()
	if err := json.Unmarshal(data, v); err != nil {
		t.Fatalf("failed to parse json: %v", err)
	}
}

// DialWS connects a websocket for the authenticated user and returns only once
// the server has finished registering the client and entered its read loop.
// The /ws upgrader replies 101 as soon as the handshake completes, but
// hub.HandleWS registers the client a moment later; any push sent before that
// (e.g. the pending ride.updated) is silently dropped and the test's read
// times out. Waiting for a pong — which the server can only send from inside
// its read loop — makes registration deterministic and is the fix for this
// suite's intermittent WS read timeouts.
func (ts *TestServer) DialWS(t *testing.T, token string) *websocket.Conn {
	t.Helper()
	wsURL := "ws" + ts.URL[4:] + "/ws"
	header := http.Header{}
	header.Set("Authorization", "Bearer "+token)
	conn, _, err := websocket.DefaultDialer.Dial(wsURL, header)
	if err != nil {
		t.Fatalf("websocket dial failed: %v", err)
	}
	if err := conn.WriteJSON(map[string]string{"type": "ping"}); err != nil {
		t.Fatalf("readiness ping failed: %v", err)
	}
	if err := conn.SetReadDeadline(time.Now().Add(5 * time.Second)); err != nil {
		t.Fatalf("failed to set readiness read deadline: %v", err)
	}
	for {
		_, msgBytes, err := conn.ReadMessage()
		if err != nil {
			t.Fatalf("readiness ping failed: %v", err)
		}
		var msg map[string]interface{}
		if err := json.Unmarshal(msgBytes, &msg); err != nil {
			t.Fatalf("failed to parse ws message: %v", err)
		}
		if msg["type"] == "pong" {
			return conn
		}
	}
}

func ReadWSMessage(t *testing.T, conn *websocket.Conn) map[string]interface{} {
	t.Helper()
	if err := conn.SetReadDeadline(time.Now().Add(3 * time.Second)); err != nil {
		t.Fatalf("failed to set read deadline: %v", err)
	}
	_, msgBytes, err := conn.ReadMessage()
	if err != nil {
		t.Fatalf("websocket read failed: %v", err)
	}
	var msg map[string]interface{}
	if err := json.Unmarshal(msgBytes, &msg); err != nil {
		t.Fatalf("failed to parse ws message: %v", err)
	}
	return msg
}

// TryReadWSMessage reads one message without failing the test on timeout.
// Negative assertions need this: ReadWSMessage calls t.Fatalf, so it cannot
// express "the driver must NOT receive an offer". A read timeout returns
// (nil, nil) — silence is the expected outcome for those cases.
func TryReadWSMessage(conn *websocket.Conn, timeout time.Duration) (map[string]interface{}, error) {
	if err := conn.SetReadDeadline(time.Now().Add(timeout)); err != nil {
		return nil, err
	}
	_, msgBytes, err := conn.ReadMessage()
	if err != nil {
		if websocket.IsUnexpectedCloseError(err) || errors.Is(err, io.EOF) {
			return nil, err
		}
		var netErr net.Error
		if errors.As(err, &netErr) && netErr.Timeout() {
			return nil, nil
		}
		return nil, err
	}
	var msg map[string]interface{}
	if err := json.Unmarshal(msgBytes, &msg); err != nil {
		return nil, err
	}
	return msg, nil
}
