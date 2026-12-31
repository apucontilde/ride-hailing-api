package handler

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"

	"ride-hailing-api/internal/cursor"
	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
)

func f64ptr(v float64) *float64 { return &v }

// TestDriverSafeRidePaymentProjection pins the driver-safe payment rule over
// authz.DriverPaymentStatus / authz.DriverPaymentMethodType: Cash and card/
// wallet expose valid pending/paid/failed status and method type read-only
// (pending Cash included for confirmation UI), only the public failure code
// survives on a failed status, invalid/legacy enum values are omitted from the
// wire instead of emitting "", saved method ids are always stripped and the
// source ride is never mutated.
func TestDriverSafeRidePaymentProjection(t *testing.T) {
	now := time.Date(2026, 12, 30, 10, 0, 0, 0, time.UTC)
	later := now.Add(time.Minute)
	secretMethodID := "11111111-2222-3333-4444-555555555555"

	withMethod := func(ride model.Ride) model.Ride {
		id := secretMethodID
		ride.PaymentMethodID = &id
		return ride
	}
	paidAt := now
	failedAt := later

	cases := []struct {
		name            string
		ride            model.Ride
		wantStatus      string
		wantMethodType  string
		wantPaidAt      *time.Time
		wantFailedAt    *time.Time
		wantFailureCode string
	}{
		{
			name: "pending cash exposed for confirmation",
			ride: model.Ride{
				PaymentMethodType:    model.PaymentMethodTypeCash,
				PaymentStatus:        model.PaymentStatusPending,
				PaymentFailureReason: "stale_failure",
			},
			wantStatus:     model.PaymentStatusPending,
			wantMethodType: model.PaymentMethodTypeCash,
		},
		{
			name: "pending card read-only exposed and companion fields cleared",
			ride: withMethod(model.Ride{
				PaymentMethodType:    model.PaymentMethodTypeCard,
				PaymentStatus:        model.PaymentStatusPending,
				PaymentPaidAt:        &paidAt,
				PaymentFailedAt:      &failedAt,
				PaymentFailureReason: "card_declined",
			}),
			wantStatus:     model.PaymentStatusPending,
			wantMethodType: model.PaymentMethodTypeCard,
		},
		{
			name: "pending wallet read-only exposed",
			ride: withMethod(model.Ride{
				PaymentMethodType: model.PaymentMethodTypeWallet,
				PaymentStatus:     model.PaymentStatusPending,
			}),
			wantStatus:     model.PaymentStatusPending,
			wantMethodType: model.PaymentMethodTypeWallet,
		},
		{
			name: "legacy empty method pending keeps valid status and omits method type",
			ride: model.Ride{
				PaymentStatus: model.PaymentStatusPending,
			},
			wantStatus: model.PaymentStatusPending,
		},
		{
			name: "empty payment status omits status and preserves valid cash method",
			ride: model.Ride{
				PaymentMethodType: model.PaymentMethodTypeCash,
				PaymentStatus:     "",
			},
			wantMethodType: model.PaymentMethodTypeCash,
		},
		{
			name: "invalid payment status is omitted while valid card method survives",
			ride: withMethod(model.Ride{
				PaymentMethodType:    model.PaymentMethodTypeCard,
				PaymentStatus:        "captured",
				PaymentPaidAt:        &paidAt,
				PaymentFailedAt:      &failedAt,
				PaymentFailureReason: "card_declined",
			}),
			wantMethodType: model.PaymentMethodTypeCard,
		},
		{
			name: "paid card exposes settled status and paid timestamp",
			ride: withMethod(model.Ride{
				PaymentMethodType:    model.PaymentMethodTypeCard,
				PaymentStatus:        model.PaymentStatusPaid,
				PaymentPaidAt:        &paidAt,
				PaymentFailedAt:      &failedAt,
				PaymentFailureReason: "stale_failure",
			}),
			wantStatus:     model.PaymentStatusPaid,
			wantMethodType: model.PaymentMethodTypeCard,
			wantPaidAt:     &paidAt,
		},
		{
			name: "paid wallet exposes settled status and paid timestamp",
			ride: withMethod(model.Ride{
				PaymentMethodType: model.PaymentMethodTypeWallet,
				PaymentStatus:     model.PaymentStatusPaid,
				PaymentPaidAt:     &paidAt,
			}),
			wantStatus:     model.PaymentStatusPaid,
			wantMethodType: model.PaymentMethodTypeWallet,
			wantPaidAt:     &paidAt,
		},
		{
			name: "paid cash exposes settled status and paid timestamp",
			ride: model.Ride{
				PaymentMethodType: model.PaymentMethodTypeCash,
				PaymentStatus:     model.PaymentStatusPaid,
				PaymentPaidAt:     &paidAt,
			},
			wantStatus:     model.PaymentStatusPaid,
			wantMethodType: model.PaymentMethodTypeCash,
			wantPaidAt:     &paidAt,
		},
		{
			name: "failed card exposes public failure code only",
			ride: withMethod(model.Ride{
				PaymentMethodType:    model.PaymentMethodTypeCard,
				PaymentStatus:        model.PaymentStatusFailed,
				PaymentPaidAt:        &paidAt,
				PaymentFailedAt:      &failedAt,
				PaymentFailureReason: "card_declined",
			}),
			wantStatus:      model.PaymentStatusFailed,
			wantMethodType:  model.PaymentMethodTypeCard,
			wantFailedAt:    &failedAt,
			wantFailureCode: "card_declined",
		},
		{
			name: "failed wallet exposes public failure code only",
			ride: withMethod(model.Ride{
				PaymentMethodType:    model.PaymentMethodTypeWallet,
				PaymentStatus:        model.PaymentStatusFailed,
				PaymentFailedAt:      &failedAt,
				PaymentFailureReason: "insufficient_funds",
			}),
			wantStatus:      model.PaymentStatusFailed,
			wantMethodType:  model.PaymentMethodTypeWallet,
			wantFailedAt:    &failedAt,
			wantFailureCode: "insufficient_funds",
		},
		{
			name: "failed cash exposes failure code",
			ride: model.Ride{
				PaymentMethodType:    model.PaymentMethodTypeCash,
				PaymentStatus:        model.PaymentStatusFailed,
				PaymentFailedAt:      &failedAt,
				PaymentFailureReason: "payment_failed",
			},
			wantStatus:      model.PaymentStatusFailed,
			wantMethodType:  model.PaymentMethodTypeCash,
			wantFailedAt:    &failedAt,
			wantFailureCode: "payment_failed",
		},
		{
			name: "legacy paid exposes settled status without method type",
			ride: model.Ride{
				PaymentStatus: model.PaymentStatusPaid,
				PaymentPaidAt: &paidAt,
			},
			wantStatus: model.PaymentStatusPaid,
			wantPaidAt: &paidAt,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			source := tc.ride
			got := driverSafeRide(&source)
			if got == nil {
				t.Fatal("driverSafeRide returned nil for non-nil ride")
			}
			if got.PaymentMethodID != nil {
				t.Fatalf("PaymentMethodID = %v, want nil", *got.PaymentMethodID)
			}
			if got.PaymentStatus != tc.wantStatus {
				t.Errorf("PaymentStatus = %q, want %q", got.PaymentStatus, tc.wantStatus)
			}
			if got.PaymentMethodType != tc.wantMethodType {
				t.Errorf("PaymentMethodType = %q, want %q", got.PaymentMethodType, tc.wantMethodType)
			}
			if (got.PaymentPaidAt == nil) != (tc.wantPaidAt == nil) ||
				(got.PaymentPaidAt != nil && !got.PaymentPaidAt.Equal(*tc.wantPaidAt)) {
				t.Errorf("PaymentPaidAt = %v, want %v", got.PaymentPaidAt, tc.wantPaidAt)
			}
			if (got.PaymentFailedAt == nil) != (tc.wantFailedAt == nil) ||
				(got.PaymentFailedAt != nil && !got.PaymentFailedAt.Equal(*tc.wantFailedAt)) {
				t.Errorf("PaymentFailedAt = %v, want %v", got.PaymentFailedAt, tc.wantFailedAt)
			}
			if got.PaymentFailureReason != tc.wantFailureCode {
				t.Errorf("PaymentFailureReason = %q, want %q", got.PaymentFailureReason, tc.wantFailureCode)
			}
			if tc.ride.PaymentMethodID != nil &&
				(source.PaymentMethodID == nil || *source.PaymentMethodID != *tc.ride.PaymentMethodID) {
				t.Fatal("projection mutated source PaymentMethodID")
			}
			if !reflect.DeepEqual(source, tc.ride) {
				t.Fatalf("projection mutated source ride: got %+v, want %+v", source, tc.ride)
			}

			body, err := json.Marshal(got)
			if err != nil {
				t.Fatalf("marshal projected ride: %v", err)
			}
			for _, forbidden := range []string{secretMethodID, "provider", "brand", "last4", "failure_detail"} {
				if strings.Contains(string(body), forbidden) {
					t.Fatalf("driver projection leaked %q: %s", forbidden, body)
				}
			}
			var raw map[string]json.RawMessage
			if err := json.Unmarshal(body, &raw); err != nil {
				t.Fatalf("decode projected ride JSON: %v", err)
			}
			assertProjectedEnumWire(t, raw, "payment_status", tc.wantStatus)
			assertProjectedEnumWire(t, raw, "payment_method_type", tc.wantMethodType)
		})
	}

	if driverSafeRide(nil) != nil {
		t.Fatal("driverSafeRide(nil) should be nil")
	}
}

// assertProjectedEnumWire enforces the generated ModelRideSchema enum contract
// on a raw projected ride object: a valid value is present verbatim and an
// unknown/omitted value must be absent (never the invalid empty string).
func assertProjectedEnumWire(t *testing.T, raw map[string]json.RawMessage, key, want string) {
	t.Helper()
	value, present := raw[key]
	if want == "" {
		if present {
			t.Errorf("%s present for unknown/legacy value: %s", key, value)
		}
		return
	}
	if !present {
		t.Errorf("%s missing, want %q", key, want)
		return
	}
	var got string
	if err := json.Unmarshal(value, &got); err != nil || got != want {
		t.Errorf("%s = %s, want %q", key, value, want)
	}
}

// TestDriverProjectionParsesThroughGeneratedModelRideSchema feeds the actual
// projected driver wire payloads for pending Cash, pending card, paid, and
// failed states (plus the legacy/unknown omission shape) through the generated
// packages/api-client ModelRideSchema, so an empty enum value or wrong field
// type fails at the contract boundary.
func TestDriverProjectionParsesThroughGeneratedModelRideSchema(t *testing.T) {
	now := time.Date(2026, 12, 30, 12, 0, 0, 0, time.UTC)
	methodID := "11111111-2222-3333-4444-555555555555"
	rides := []model.Ride{
		{
			ID:                "11111111-1111-1111-1111-111111111111",
			PaymentMethodType: model.PaymentMethodTypeCash,
			PaymentStatus:     model.PaymentStatusPending,
		},
		{
			ID:                "22222222-2222-2222-2222-222222222222",
			PaymentMethodID:   &methodID,
			PaymentMethodType: model.PaymentMethodTypeCard,
			PaymentStatus:     model.PaymentStatusPending,
		},
		{
			ID:                "33333333-3333-3333-3333-333333333333",
			PaymentMethodID:   &methodID,
			PaymentMethodType: model.PaymentMethodTypeCard,
			PaymentStatus:     model.PaymentStatusPaid,
			PaymentPaidAt:     &now,
		},
		{
			ID:                   "44444444-4444-4444-4444-444444444444",
			PaymentMethodID:      &methodID,
			PaymentMethodType:    model.PaymentMethodTypeWallet,
			PaymentStatus:        model.PaymentStatusFailed,
			PaymentFailedAt:      &now,
			PaymentFailureReason: "insufficient_funds",
		},
		{
			ID:            "55555555-5555-5555-5555-555555555555",
			PaymentStatus: "unknown", // invalid enum: must be omitted from wire
		},
	}
	payloads := make([]json.RawMessage, 0, len(rides))
	for i := range rides {
		body, err := json.Marshal(driverSafeRide(&rides[i]))
		if err != nil {
			t.Fatalf("marshal projected ride %d: %v", i, err)
		}
		payloads = append(payloads, body)
	}
	parsePayloadsWithGeneratedModelRideSchema(t, payloads)
}

func parsePayloadsWithGeneratedModelRideSchema(t *testing.T, payloads []json.RawMessage) {
	t.Helper()
	if _, err := exec.LookPath("node"); err != nil {
		t.Skipf("node not available for generated ModelRideSchema check: %v", err)
	}
	_, thisFile, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("runtime.Caller failed to locate handler test file")
	}
	schemaPath := filepath.Join(filepath.Dir(thisFile), "..", "..",
		"packages", "api-client", "src", "generated", "schemas.ts")
	if _, err := os.Stat(schemaPath); err != nil {
		t.Fatalf("generated ModelRideSchema not found at %s: %v", schemaPath, err)
	}
	input, err := json.Marshal(payloads)
	if err != nil {
		t.Fatalf("marshal projected payloads: %v", err)
	}
	const script = `
import { pathToFileURL } from 'node:url';
const { ModelRideSchema } = await import(pathToFileURL(process.argv[1]).href);
let input = '';
for await (const chunk of process.stdin) input += chunk;
for (const payload of JSON.parse(input)) ModelRideSchema.parse(payload);
`
	cmd := exec.Command("node", "--input-type=module", "-e", script, "--", schemaPath)
	cmd.Stdin = bytes.NewReader(input)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("generated ModelRideSchema rejected projected driver payload: %v\n%s", err, out)
	}
}

func TestDriverSafeRidesAppliesSameProjection(t *testing.T) {
	now := time.Date(2026, 12, 30, 11, 0, 0, 0, time.UTC)
	id := "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
	rides := []model.Ride{
		{
			ID:                "1",
			PaymentMethodType: model.PaymentMethodTypeCash,
			PaymentStatus:     model.PaymentStatusPending,
		},
		{
			ID:                   "2",
			PaymentMethodID:      &id,
			PaymentMethodType:    model.PaymentMethodTypeCard,
			PaymentStatus:        model.PaymentStatusPending,
			PaymentPaidAt:        &now,
			PaymentFailureReason: "card_declined",
		},
		{
			ID:                   "3",
			PaymentMethodID:      &id,
			PaymentMethodType:    model.PaymentMethodTypeWallet,
			PaymentStatus:        model.PaymentStatusFailed,
			PaymentFailedAt:      &now,
			PaymentFailureReason: "insufficient_funds",
		},
	}

	got := driverSafeRides(rides)
	if len(got) != len(rides) {
		t.Fatalf("len(driverSafeRides) = %d, want %d", len(got), len(rides))
	}
	for i := range rides {
		want := driverSafeRide(&rides[i])
		if !reflect.DeepEqual(got[i], *want) {
			t.Errorf("driverSafeRides[%d] = %+v, want %+v", i, got[i], *want)
		}
	}
	if !reflect.DeepEqual(rides[0].PaymentStatus, model.PaymentStatusPending) ||
		rides[0].PaymentMethodType != model.PaymentMethodTypeCash {
		t.Fatalf("pending cash row changed by projection: %+v", rides[0])
	}
	if rides[1].PaymentStatus != model.PaymentStatusPending || rides[1].PaymentMethodID == nil {
		t.Fatalf("pending card source row mutated by projection: %+v", rides[1])
	}
	if got[1].PaymentStatus != model.PaymentStatusPending ||
		got[1].PaymentMethodType != model.PaymentMethodTypeCard ||
		got[1].PaymentFailureReason != "" || got[1].PaymentPaidAt != nil ||
		got[1].PaymentMethodID != nil {
		t.Fatalf("pending card projection = %+v, want read-only status/type without companion fields", got[1])
	}
	if got[2].PaymentStatus != model.PaymentStatusFailed ||
		got[2].PaymentMethodType != model.PaymentMethodTypeWallet ||
		got[2].PaymentFailureReason != "insufficient_funds" ||
		got[2].PaymentMethodID != nil {
		t.Fatalf("failed wallet projection = %+v", got[2])
	}
}

// driverProjectionRepo is a minimal RideRepository stub for the three driver
// ride read paths (detail/current/history); the embedded interface is nil so
// any unexpected method panics.
type driverProjectionRepo struct {
	repository.RideRepository
	ride  *model.Ride
	rides []model.Ride
}

func (s driverProjectionRepo) FindByID(id string) (*model.Ride, error) {
	if id != s.ride.ID {
		return nil, repository.ErrNotFound
	}
	cp := *s.ride
	return &cp, nil
}
func (s driverProjectionRepo) FindStopsByRideID(string) ([]model.RideStop, error) {
	return []model.RideStop{}, nil
}
func (s driverProjectionRepo) FindStopsByRideIDs([]string) (map[string][]model.RideStop, error) {
	return map[string][]model.RideStop{}, nil
}
func (s driverProjectionRepo) FindCurrentRideByDriver(string) (*model.Ride, error) {
	cp := *s.ride
	return &cp, nil
}
func (s driverProjectionRepo) FindRidesByDriver(string, int, *cursor.Key) ([]model.Ride, bool, error) {
	return append([]model.Ride(nil), s.rides...), false, nil
}

// TestDriverRideReadPathsUsePaymentProjection drives the actual driver detail,
// current and history handlers: pending Cash, pending card, paid and failed
// states all expose valid read-only payment status/method type (with the public
// failure code only on failed), saved method ids are never serialized, and a
// foreign driver stays hidden as 404.
func TestDriverRideReadPathsUsePaymentProjection(t *testing.T) {
	gin.SetMode(gin.TestMode)
	const (
		riderID  = "11111111-1111-1111-1111-111111111111"
		driverID = "22222222-2222-2222-2222-222222222222"
		otherID  = "33333333-3333-3333-3333-333333333333"
		secretPM = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
	)
	now := time.Date(2026, 12, 30, 12, 0, 0, 0, time.UTC)
	assignedDriver := driverID
	methodID := secretPM
	cashPending := model.Ride{
		ID: "44444444-4444-4444-4444-444444444444", RiderID: riderID, DriverID: &assignedDriver,
		Status: "completed", PaymentMethodType: model.PaymentMethodTypeCash,
		PaymentStatus: model.PaymentStatusPending,
	}
	cardPending := model.Ride{
		ID: "55555555-5555-5555-5555-555555555555", RiderID: riderID, DriverID: &assignedDriver,
		Status: "completed", PaymentMethodID: &methodID,
		PaymentMethodType: model.PaymentMethodTypeCard, PaymentStatus: model.PaymentStatusPending,
		PaymentPaidAt: &now, PaymentFailedAt: &now, PaymentFailureReason: "card_declined",
	}
	cardPaid := model.Ride{
		ID: "77777777-7777-7777-7777-777777777777", RiderID: riderID, DriverID: &assignedDriver,
		Status: "completed", PaymentMethodID: &methodID,
		PaymentMethodType: model.PaymentMethodTypeCard, PaymentStatus: model.PaymentStatusPaid,
		PaymentPaidAt: &now, PaymentFailedAt: &now, PaymentFailureReason: "stale_failure",
	}
	walletFailed := model.Ride{
		ID: "66666666-6666-6666-6666-666666666666", RiderID: riderID, DriverID: &assignedDriver,
		Status: "completed", PaymentMethodID: &methodID,
		PaymentMethodType: model.PaymentMethodTypeWallet, PaymentStatus: model.PaymentStatusFailed,
		PaymentFailedAt: &now, PaymentFailureReason: "insufficient_funds",
	}

	readDetail := func(t *testing.T, repo driverProjectionRepo, rideID, actorID string) *httptest.ResponseRecorder {
		t.Helper()
		h := NewRideHandler(nil, nil, repo, 8)
		c, w := newTestContext()
		c.Request = httptest.NewRequest(http.MethodGet, "/api/v1/driver/rides/"+rideID, nil)
		c.Set("user_id", actorID)
		c.Set("role", "driver")
		c.Params = gin.Params{{Key: "id", Value: rideID}}
		h.GetRideByID(c)
		return w
	}

	// Pending Cash stays visible on detail/current/history for confirmation.
	repo := driverProjectionRepo{ride: &cashPending, rides: []model.Ride{cashPending, cardPending, cardPaid, walletFailed}}
	detail := readDetail(t, repo, cashPending.ID, driverID)
	if detail.Code != http.StatusOK {
		t.Fatalf("driver detail status = %d, want 200 (%s)", detail.Code, detail.Body.String())
	}
	var body struct {
		Ride  model.Ride   `json:"ride"`
		Rides []model.Ride `json:"rides"`
	}
	if err := json.Unmarshal(detail.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode detail: %v", err)
	}
	if body.Ride.PaymentStatus != model.PaymentStatusPending || body.Ride.PaymentMethodType != model.PaymentMethodTypeCash {
		t.Fatalf("pending Cash detail = %+v, want visible pending cash", body.Ride)
	}

	h := NewRideHandler(nil, nil, repo, 8)
	c, w := newTestContext()
	c.Request = httptest.NewRequest(http.MethodGet, "/api/v1/driver/rides/current", nil)
	c.Set("user_id", driverID)
	c.Set("role", "driver")
	h.GetCurrentRide(c)
	if w.Code != http.StatusOK {
		t.Fatalf("driver current status = %d, want 200 (%s)", w.Code, w.Body.String())
	}
	body.Ride = model.Ride{}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode current: %v", err)
	}
	if body.Ride.PaymentStatus != model.PaymentStatusPending || body.Ride.PaymentMethodType != model.PaymentMethodTypeCash {
		t.Fatalf("pending Cash current = %+v", body.Ride)
	}

	c, w = newTestContext()
	c.Request = httptest.NewRequest(http.MethodGet, "/api/v1/driver/rides/history", nil)
	c.Set("user_id", driverID)
	c.Set("role", "driver")
	h.GetRideHistory(c)
	if w.Code != http.StatusOK {
		t.Fatalf("driver history status = %d, want 200 (%s)", w.Code, w.Body.String())
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode history: %v", err)
	}
	if len(body.Rides) != 4 {
		t.Fatalf("driver history rows = %d, want 4", len(body.Rides))
	}
	if body.Rides[0].PaymentStatus != model.PaymentStatusPending || body.Rides[0].PaymentMethodType != model.PaymentMethodTypeCash {
		t.Fatalf("history pending Cash = %+v", body.Rides[0])
	}
	if body.Rides[1].PaymentStatus != model.PaymentStatusPending ||
		body.Rides[1].PaymentMethodType != model.PaymentMethodTypeCard ||
		body.Rides[1].PaymentFailureReason != "" || body.Rides[1].PaymentPaidAt != nil ||
		body.Rides[1].PaymentFailedAt != nil || body.Rides[1].PaymentMethodID != nil {
		t.Fatalf("history pending card = %+v, want read-only pending card without companion fields", body.Rides[1])
	}
	if body.Rides[2].PaymentStatus != model.PaymentStatusPaid ||
		body.Rides[2].PaymentMethodType != model.PaymentMethodTypeCard ||
		body.Rides[2].PaymentFailureReason != "" || body.Rides[2].PaymentPaidAt == nil ||
		body.Rides[2].PaymentFailedAt != nil || body.Rides[2].PaymentMethodID != nil {
		t.Fatalf("history paid card = %+v", body.Rides[2])
	}
	if body.Rides[3].PaymentStatus != model.PaymentStatusFailed ||
		body.Rides[3].PaymentMethodType != model.PaymentMethodTypeWallet ||
		body.Rides[3].PaymentFailureReason != "insufficient_funds" ||
		body.Rides[3].PaymentMethodID != nil {
		t.Fatalf("history failed wallet = %+v", body.Rides[3])
	}
	if strings.Contains(w.Body.String(), secretPM) {
		t.Fatalf("driver history leaked payment_method_id: %s", w.Body.String())
	}

	// Pending card detail exposes status/method read-only and clears companion
	// timestamps/failure code that do not belong to a pending state.
	cardDetail := readDetail(t, driverProjectionRepo{ride: &cardPending}, cardPending.ID, driverID)
	if cardDetail.Code != http.StatusOK {
		t.Fatalf("pending card detail status = %d, want 200 (%s)", cardDetail.Code, cardDetail.Body.String())
	}
	body.Ride = model.Ride{}
	if err := json.Unmarshal(cardDetail.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode pending card detail: %v", err)
	}
	if body.Ride.PaymentStatus != model.PaymentStatusPending ||
		body.Ride.PaymentMethodType != model.PaymentMethodTypeCard ||
		body.Ride.PaymentFailureReason != "" || body.Ride.PaymentPaidAt != nil ||
		body.Ride.PaymentFailedAt != nil || body.Ride.PaymentMethodID != nil {
		t.Fatalf("pending card detail = %+v, want read-only pending card without companion fields", body.Ride)
	}
	if strings.Contains(cardDetail.Body.String(), secretPM) {
		t.Fatalf("pending card detail leaked payment_method_id: %s", cardDetail.Body.String())
	}

	// Paid card detail exposes paid + timestamp and strips failure metadata.
	paidDetail := readDetail(t, driverProjectionRepo{ride: &cardPaid}, cardPaid.ID, driverID)
	if paidDetail.Code != http.StatusOK {
		t.Fatalf("paid card detail status = %d, want 200 (%s)", paidDetail.Code, paidDetail.Body.String())
	}
	body.Ride = model.Ride{}
	if err := json.Unmarshal(paidDetail.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode paid card detail: %v", err)
	}
	if body.Ride.PaymentStatus != model.PaymentStatusPaid ||
		body.Ride.PaymentMethodType != model.PaymentMethodTypeCard ||
		body.Ride.PaymentFailureReason != "" || body.Ride.PaymentPaidAt == nil ||
		body.Ride.PaymentFailedAt != nil || body.Ride.PaymentMethodID != nil {
		t.Fatalf("paid card detail = %+v", body.Ride)
	}

	// Failed wallet keeps only the public failure code and hides method id.
	walletDetail := readDetail(t, driverProjectionRepo{ride: &walletFailed}, walletFailed.ID, driverID)
	if walletDetail.Code != http.StatusOK {
		t.Fatalf("failed wallet detail status = %d, want 200 (%s)", walletDetail.Code, walletDetail.Body.String())
	}
	body.Ride = model.Ride{}
	if err := json.Unmarshal(walletDetail.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode failed wallet detail: %v", err)
	}
	if body.Ride.PaymentStatus != model.PaymentStatusFailed ||
		body.Ride.PaymentMethodType != model.PaymentMethodTypeWallet ||
		body.Ride.PaymentFailureReason != "insufficient_funds" ||
		body.Ride.PaymentMethodID != nil {
		t.Fatalf("failed wallet detail = %+v", body.Ride)
	}
	if strings.Contains(walletDetail.Body.String(), secretPM) {
		t.Fatalf("failed wallet detail leaked payment_method_id: %s", walletDetail.Body.String())
	}

	// Foreign driver is hidden 404 and receives no payment metadata.
	foreign := readDetail(t, driverProjectionRepo{ride: &cardPending}, cardPending.ID, otherID)
	if foreign.Code != http.StatusNotFound {
		t.Fatalf("foreign driver status = %d, want 404 (%s)", foreign.Code, foreign.Body.String())
	}
	if strings.Contains(foreign.Body.String(), secretPM) || strings.Contains(foreign.Body.String(), cardPending.ID) {
		t.Fatalf("foreign driver response leaked ride metadata: %s", foreign.Body.String())
	}
}

// TestValidateCreateCoordinates pins the create-ride top-level bounds check
// (STATUS.md known bug #23): 0 and the exact limits are valid, and each of the
// four coordinates is rejected by its own public name, with a non-nil cause so
// fail() logs which value was bad.
func TestValidateCreateCoordinates(t *testing.T) {
	tests := []struct {
		name                                         string
		pickupLat, pickupLng, dropoffLat, dropoffLng float64
		wantMsg                                      string
	}{
		{name: "all zero is valid (equator / prime meridian)", wantMsg: ""},
		{name: "the exact limits are valid", pickupLat: 90, pickupLng: 180, dropoffLat: -90, dropoffLng: -180, wantMsg: ""},
		{name: "pickup latitude above range", pickupLat: 91, pickupLng: -74, dropoffLat: 40.7, dropoffLng: -74, wantMsg: "Pickup latitude out of range"},
		{name: "pickup latitude below range", pickupLat: -91, pickupLng: -74, dropoffLat: 40.7, dropoffLng: -74, wantMsg: "Pickup latitude out of range"},
		{name: "pickup longitude above range", pickupLat: 40.7, pickupLng: 181, dropoffLat: 40.7, dropoffLng: -74, wantMsg: "Pickup longitude out of range"},
		{name: "pickup longitude below range", pickupLat: 40.7, pickupLng: -181, dropoffLat: 40.7, dropoffLng: -74, wantMsg: "Pickup longitude out of range"},
		{name: "drop-off latitude above range", pickupLat: 40.7, pickupLng: -74, dropoffLat: 999, dropoffLng: -74, wantMsg: "Drop-off latitude out of range"},
		{name: "drop-off longitude above range", pickupLat: 40.7, pickupLng: -74, dropoffLat: 40.7, dropoffLng: 181, wantMsg: "Drop-off longitude out of range"},
		{name: "drop-off longitude below range", pickupLat: 40.7, pickupLng: -74, dropoffLat: 40.7, dropoffLng: -181, wantMsg: "Drop-off longitude out of range"},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			req := &rideRequest{
				coordinateStopsRequest: coordinateStopsRequest{
					PickupLat:  f64ptr(tt.pickupLat),
					PickupLng:  f64ptr(tt.pickupLng),
					DropoffLat: f64ptr(tt.dropoffLat),
					DropoffLng: f64ptr(tt.dropoffLng),
				},
			}

			msg, cause := validateCreateCoordinates(req)

			if tt.wantMsg == "" {
				if msg != "" || cause != nil {
					t.Fatalf("valid coordinates rejected: msg=%q cause=%v", msg, cause)
				}
				return
			}
			if msg != tt.wantMsg {
				t.Errorf("message = %q, want %q", msg, tt.wantMsg)
			}
			if cause == nil {
				t.Error("cause is nil; fail() would log nothing for this rejection")
			}
		})
	}
}
