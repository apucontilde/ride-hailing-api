package tests

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/lib/pq"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/tests/testutil"
)

func seedPromotion(srv *testutil.TestServer, mutate func(p *model.Promotion)) *model.Promotion {
	now := time.Now().UTC()
	to := now.Add(24 * time.Hour)
	p := &model.Promotion{
		Code:                 "WELCOME5",
		Name:                 "Welcome 5",
		Description:          "$5 off",
		RegionID:             "cr-sj",
		Currency:             "USD",
		DiscountType:         model.PromotionDiscountFixedCents,
		DiscountCents:        500,
		EffectiveFrom:        now.Add(-time.Hour),
		EffectiveTo:          &to,
		Active:               true,
		MaxRedemptions:       100,
		PerRiderLimit:        1,
		EligibleVehicleTypes: pq.StringArray{},
	}
	if mutate != nil {
		mutate(p)
	}
	return srv.PromotionsRepo.AddPromotion(p)
}

func seedPromotionRide(t *testing.T, srv *testutil.TestServer, riderID, status string, totalFare float64, regionID, currency, vehicleType string) *model.Ride {
	t.Helper()
	ride := &model.Ride{
		RiderID:      riderID,
		PickupLat:    9.93,
		PickupLng:    -84.08,
		DropoffLat:   9.94,
		DropoffLng:   -84.09,
		VehicleType:  vehicleType,
		FareRegionID: &regionID,
		FareCurrency: &currency,
		TotalFare:    totalFare,
		BaseFare:     totalFare,
	}
	if err := srv.RideRepo.CreateRide(ride); err != nil {
		t.Fatalf("seed ride: %v", err)
	}
	if status != "" && status != "pending" {
		if err := srv.RideRepo.UpdateRideStatus(ride.ID, status, nil); err != nil {
			t.Fatalf("set ride status: %v", err)
		}
	}
	return ride
}

func TestPromotionsListAndQuoteApply(t *testing.T) {
	srv, err := testutil.NewTestServerE()
	if err != nil {
		t.Fatalf("server: %v", err)
	}
	t.Cleanup(srv.Close)
	riderToken, _ := registerOn(t, srv, "promo.list@test.com", "+13000001001")
	driverToken, _ := registerDriverOn(t, srv, "promo.driver@test.com", "+13000001002")

	seedPromotion(srv, nil)
	seedPromotion(srv, func(p *model.Promotion) {
		p.Code = "EXPIRED5"
		p.EffectiveFrom = time.Now().UTC().Add(-2 * time.Hour)
		past := time.Now().UTC().Add(-time.Hour)
		p.EffectiveTo = &past
	})
	seedPromotion(srv, func(p *model.Promotion) {
		p.Code = "CRC5"
		p.Currency = "CRC"
		p.RegionID = "cr-lc"
	})

	// Unauthenticated and non-rider callers are rejected by policy.
	unauth := srv.DoRequest("GET", "/api/v1/promotions", "", nil)
	assertErrorCode(t, unauth, http.StatusUnauthorized, "UNAUTHORIZED")
	driverList := srv.DoRequest("GET", "/api/v1/promotions", driverToken, nil)
	assertErrorCode(t, driverList, http.StatusForbidden, "FORBIDDEN")

	list := srv.DoRequest("GET", "/api/v1/promotions?region_id=cr-sj", riderToken, nil)
	list.AssertStatus(t, http.StatusOK)
	list.AssertJSONHas(t, "promotions.0.code", "WELCOME5")
	list.AssertJSONHas(t, "promotions.0.discount_type", "fixed_cents")
	list.AssertJSONHas(t, "promotions.0.discount_cents", float64(500))
	list.AssertJSONHas(t, "promotions.0.region_id", "cr-sj")
	list.AssertJSONHas(t, "promotions.0.currency", "USD")
	var listed struct {
		Promotions []struct {
			ID   string `json:"id"`
			Code string `json:"code"`
		} `json:"promotions"`
		NextCursor string `json:"next_cursor"`
	}
	testutil.ParseJSON(t, list.Body, &listed)
	if len(listed.Promotions) != 1 || listed.Promotions[0].Code != "WELCOME5" {
		t.Fatalf("cr-sj list = %+v, want only WELCOME5", listed.Promotions)
	}

	// Exact region filter: no cross-region fallback.
	otherRegion := srv.DoRequest("GET", "/api/v1/promotions?region_id=cr-lc", riderToken, nil)
	otherRegion.AssertStatus(t, http.StatusOK)
	var otherListed struct {
		Promotions []struct {
			Code string `json:"code"`
		} `json:"promotions"`
	}
	testutil.ParseJSON(t, otherRegion.Body, &otherListed)
	if len(otherListed.Promotions) != 1 || otherListed.Promotions[0].Code != "CRC5" {
		t.Fatalf("cr-lc list = %+v, want only CRC5", otherListed.Promotions)
	}

	// Cursor pagination with limit 1 walks both promotions once.
	page1 := srv.DoRequest("GET", "/api/v1/promotions?limit=1", riderToken, nil)
	page1.AssertStatus(t, http.StatusOK)
	var p1 struct {
		Promotions []struct {
			Code string `json:"code"`
		} `json:"promotions"`
		NextCursor string `json:"next_cursor"`
	}
	testutil.ParseJSON(t, page1.Body, &p1)
	if len(p1.Promotions) != 1 || p1.NextCursor == "" {
		t.Fatalf("page1 = %+v, want one row and next_cursor", p1)
	}
	page2 := srv.DoRequest("GET", "/api/v1/promotions?limit=1&cursor="+p1.NextCursor, riderToken, nil)
	page2.AssertStatus(t, http.StatusOK)
	var p2 struct {
		Promotions []struct {
			Code string `json:"code"`
		} `json:"promotions"`
		NextCursor string `json:"next_cursor"`
	}
	testutil.ParseJSON(t, page2.Body, &p2)
	if len(p2.Promotions) != 1 || p2.Promotions[0].Code == p1.Promotions[0].Code || p2.NextCursor != "" {
		t.Fatalf("page2 = %+v, want the other row and no cursor", p2)
	}
	badCursor := srv.DoRequest("GET", "/api/v1/promotions?cursor=not-a-cursor", riderToken, nil)
	assertErrorCode(t, badCursor, http.StatusUnprocessableEntity, "VALIDATION_ERROR")

	// Quote evaluation: integer-cent breakdown, no redemption consumed.
	apply := srv.DoRequest("POST", "/api/v1/promotions/apply", riderToken, map[string]any{
		"code": " welcome5 ", "region_id": "cr-sj", "currency": "USD",
		"vehicle_type": "sedan", "fare_cents": 1250,
	})
	apply.AssertStatus(t, http.StatusOK)
	apply.AssertJSONHas(t, "redeemed", false)
	apply.AssertJSONHas(t, "base_fare_cents", float64(1250))
	apply.AssertJSONHas(t, "discount_cents", float64(500))
	apply.AssertJSONHas(t, "final_fare_cents", float64(750))
	apply.AssertJSONHas(t, "currency", "USD")
	apply.AssertJSONMissing(t, "redemption")
	apply.AssertJSONHas(t, "promotion.code", "WELCOME5")

	// Re-evaluating does not consume the per-rider limit.
	applyAgain := srv.DoRequest("POST", "/api/v1/promotions/apply", riderToken, map[string]any{
		"code": "WELCOME5", "region_id": "cr-sj", "currency": "USD", "fare_cents": 1250,
	})
	applyAgain.AssertStatus(t, http.StatusOK)

	// Stable error envelope cases.
	unknown := srv.DoRequest("POST", "/api/v1/promotions/apply", riderToken, map[string]any{
		"code": "NOPE", "region_id": "cr-sj", "currency": "USD", "fare_cents": 1250,
	})
	assertErrorCode(t, unknown, http.StatusNotFound, "NOT_FOUND")
	expired := srv.DoRequest("POST", "/api/v1/promotions/apply", riderToken, map[string]any{
		"code": "EXPIRED5", "region_id": "cr-sj", "currency": "USD", "fare_cents": 1250,
	})
	assertErrorCode(t, expired, http.StatusConflict, "CONFLICT")
	expired.AssertJSONHas(t, "error.message", "promotion has expired")
	region := srv.DoRequest("POST", "/api/v1/promotions/apply", riderToken, map[string]any{
		"code": "WELCOME5", "region_id": "cr-lc", "currency": "USD", "fare_cents": 1250,
	})
	assertErrorCode(t, region, http.StatusConflict, "CONFLICT")
	currency := srv.DoRequest("POST", "/api/v1/promotions/apply", riderToken, map[string]any{
		"code": "WELCOME5", "region_id": "cr-sj", "currency": "CRC", "fare_cents": 1250,
	})
	assertErrorCode(t, currency, http.StatusConflict, "CONFLICT")
	missingFare := srv.DoRequest("POST", "/api/v1/promotions/apply", riderToken, map[string]any{
		"code": "WELCOME5", "region_id": "cr-sj", "currency": "USD",
	})
	assertErrorCode(t, missingFare, http.StatusUnprocessableEntity, "VALIDATION_ERROR")
	blankCode := srv.DoRequest("POST", "/api/v1/promotions/apply", riderToken, map[string]any{
		"code": "  ", "region_id": "cr-sj", "currency": "USD", "fare_cents": 1250,
	})
	assertErrorCode(t, blankCode, http.StatusUnprocessableEntity, "VALIDATION_ERROR")
	malformed := doRawRequest(t, srv, http.MethodPost, "/api/v1/promotions/apply", riderToken, "{bad", nil)
	assertErrorCode(t, malformed, http.StatusBadRequest, "BAD_REQUEST")
	driverApply := srv.DoRequest("POST", "/api/v1/promotions/apply", driverToken, map[string]any{
		"code": "WELCOME5", "region_id": "cr-sj", "currency": "USD", "fare_cents": 1250,
	})
	assertErrorCode(t, driverApply, http.StatusForbidden, "FORBIDDEN")

	// Min-fare and vehicle rules.
	seedPromotion(srv, func(p *model.Promotion) {
		p.Code = "SUV20"
		p.DiscountCents = 1000
		p.MinFareCents = 2000
		p.EligibleVehicleTypes = pq.StringArray{"suv"}
	})
	lowFare := srv.DoRequest("POST", "/api/v1/promotions/apply", riderToken, map[string]any{
		"code": "SUV20", "region_id": "cr-sj", "currency": "USD", "vehicle_type": "suv", "fare_cents": 1500,
	})
	assertErrorCode(t, lowFare, http.StatusConflict, "CONFLICT")
	lowFare.AssertJSONHas(t, "error.message", "fare is below the promotion minimum")
	wrongVehicle := srv.DoRequest("POST", "/api/v1/promotions/apply", riderToken, map[string]any{
		"code": "SUV20", "region_id": "cr-sj", "currency": "USD", "vehicle_type": "sedan", "fare_cents": 2500,
	})
	assertErrorCode(t, wrongVehicle, http.StatusConflict, "CONFLICT")
	wrongVehicle.AssertJSONHas(t, "error.message", "promotion is not available for this vehicle type")
}

func TestPromotionsRideRedemptionIdempotencyAndLimits(t *testing.T) {
	srv, err := testutil.NewTestServerE()
	if err != nil {
		t.Fatalf("server: %v", err)
	}
	t.Cleanup(srv.Close)
	riderToken, riderID := registerOn(t, srv, "promo.ride@test.com", "+13000001003")
	otherToken, otherID := registerOn(t, srv, "promo.other@test.com", "+13000001004")
	_ = otherID

	seedPromotion(srv, nil)
	ride := seedPromotionRide(t, srv, riderID, "pending", 12.5, "cr-sj", "USD", "sedan")

	applyBody := map[string]any{"code": "WELCOME5", "ride_id": ride.ID}
	first := doRawRequest(t, srv, http.MethodPost, "/api/v1/promotions/apply", riderToken,
		mustJSON(applyBody), map[string]string{"Idempotency-Key": "promo-ride-key-1"})
	first.AssertStatus(t, http.StatusOK)
	first.AssertJSONHas(t, "redeemed", true)
	first.AssertJSONHas(t, "base_fare_cents", float64(1250))
	first.AssertJSONHas(t, "discount_cents", float64(500))
	first.AssertJSONHas(t, "final_fare_cents", float64(750))
	first.AssertJSONHas(t, "redemption.ride_id", ride.ID)
	first.AssertJSONHas(t, "redemption.status", "redeemed")
	first.AssertJSONMissing(t, "redemption.rider_id")
	first.AssertJSONMissing(t, "redemption.idempotency_key")
	var firstOut struct {
		Redemption struct {
			ID string `json:"id"`
		} `json:"redemption"`
	}
	testutil.ParseJSON(t, first.Body, &firstOut)

	// Same Idempotency-Key / same ride replays the first redemption (same id,
	// no second use).
	replay := doRawRequest(t, srv, http.MethodPost, "/api/v1/promotions/apply", riderToken,
		mustJSON(applyBody), map[string]string{"Idempotency-Key": "promo-ride-key-1"})
	replay.AssertStatus(t, http.StatusOK)
	replay.AssertJSONHas(t, "redemption.id", firstOut.Redemption.ID)

	// Same ride with another key is still idempotent for the same promotion
	// (unique ride_id prevents a second redemption).
	sameRide := doRawRequest(t, srv, http.MethodPost, "/api/v1/promotions/apply", riderToken,
		mustJSON(applyBody), map[string]string{"Idempotency-Key": "promo-ride-key-2"})
	sameRide.AssertStatus(t, http.StatusOK)
	sameRide.AssertJSONHas(t, "redemption.id", firstOut.Redemption.ID)

	// Per-rider limit (default 1) rejects a second ride from the same rider.
	secondRide := seedPromotionRide(t, srv, riderID, "pending", 12.5, "cr-sj", "USD", "sedan")
	limitRide := doRawRequest(t, srv, http.MethodPost, "/api/v1/promotions/apply", riderToken,
		mustJSON(map[string]any{"code": "WELCOME5", "ride_id": secondRide.ID}),
		map[string]string{"Idempotency-Key": "promo-ride-key-3"})
	assertErrorCode(t, limitRide, http.StatusConflict, "CONFLICT")
	limitRide.AssertJSONHas(t, "error.message", "promotion redemption limit reached")

	// Another rider cannot redeem someone else's ride (hidden 404).
	foreign := doRawRequest(t, srv, http.MethodPost, "/api/v1/promotions/apply", otherToken,
		mustJSON(map[string]any{"code": "WELCOME5", "ride_id": secondRide.ID}), nil)
	assertErrorCode(t, foreign, http.StatusNotFound, "NOT_FOUND")

	// Closed/completed rides reject redemption.
	completed := seedPromotionRide(t, srv, otherID, "completed", 12.5, "cr-sj", "USD", "sedan")
	closed := doRawRequest(t, srv, http.MethodPost, "/api/v1/promotions/apply", otherToken,
		mustJSON(map[string]any{"code": "WELCOME5", "ride_id": completed.ID}), nil)
	assertErrorCode(t, closed, http.StatusConflict, "CONFLICT")
	closed.AssertJSONHas(t, "error.message", "promotion can no longer be applied to this ride")

	// Reusing the idempotency key for a different promotion conflicts.
	seedPromotion(srv, func(p *model.Promotion) {
		p.Code = "OTHER5"
		p.DiscountCents = 300
	})
	conflictKey := doRawRequest(t, srv, http.MethodPost, "/api/v1/promotions/apply", riderToken,
		mustJSON(map[string]any{"code": "OTHER5", "ride_id": secondRide.ID}),
		map[string]string{"Idempotency-Key": "promo-ride-key-1"})
	assertErrorCode(t, conflictKey, http.StatusConflict, "CONFLICT")

	// Write failure is a 500 with no fake success.
	srv.PromotionsRepo.SetFailNext(errors.New("pq: connection refused"))
	failApply := doRawRequest(t, srv, http.MethodPost, "/api/v1/promotions/apply", riderToken,
		mustJSON(map[string]any{"code": "WELCOME5", "region_id": "cr-sj", "currency": "USD", "fare_cents": 1000}), nil)
	assertErrorCode(t, failApply, http.StatusInternalServerError, "INTERNAL")
	if !strings.Contains(string(failApply.Body), "failed to apply promotion") {
		t.Fatalf("apply failure body = %s", failApply.Body)
	}
}

func TestPromotedRideDiscountReconcilesThroughCompletionAndReceipt(t *testing.T) {
	riderConn, riderToken, driverToken, rideID, _ := setupAcceptedRide(t, 990)
	_ = riderConn
	now := time.Now().UTC()
	to := now.Add(2 * time.Hour)
	ts.PromotionsRepo.AddPromotion(&model.Promotion{
		Code:                 "RIDE5",
		Name:                 "Ride 5",
		Description:          "$5 off a ride",
		RegionID:             "cr-sj",
		Currency:             "USD",
		DiscountType:         model.PromotionDiscountFixedCents,
		DiscountCents:        500,
		EffectiveFrom:        now.Add(-time.Hour),
		EffectiveTo:          &to,
		Active:               true,
		MaxRedemptions:       100,
		PerRiderLimit:        1,
		EligibleVehicleTypes: pq.StringArray{},
	})

	apply := doRawRequest(t, ts, http.MethodPost, "/api/v1/promotions/apply", riderToken,
		mustJSON(map[string]any{"code": "RIDE5", "ride_id": rideID}),
		map[string]string{"Idempotency-Key": "promo-e2e-ride"})
	apply.AssertStatus(t, http.StatusOK)
	apply.AssertJSONHas(t, "redeemed", true)
	apply.AssertJSONHas(t, "discount_cents", float64(500))
	var applied struct {
		BaseFareCents  int64 `json:"base_fare_cents"`
		DiscountCents  int64 `json:"discount_cents"`
		FinalFareCents int64 `json:"final_fare_cents"`
	}
	testutil.ParseJSON(t, apply.Body, &applied)
	if applied.BaseFareCents <= 500 || applied.DiscountCents != 500 ||
		applied.FinalFareCents != applied.BaseFareCents-500 {
		t.Fatalf("apply = %+v, want base > 500 and final = base - 500", applied)
	}

	// Idempotent replay returns the same redemption and never double-applies.
	replay := doRawRequest(t, ts, http.MethodPost, "/api/v1/promotions/apply", riderToken,
		mustJSON(map[string]any{"code": "RIDE5", "ride_id": rideID}),
		map[string]string{"Idempotency-Key": "promo-e2e-ride"})
	replay.AssertStatus(t, http.StatusOK)
	replay.AssertJSONHas(t, "final_fare_cents", float64(applied.FinalFareCents))

	receiptOf := func() (RideReceiptJSON, []byte) {
		resp := ts.DoRequest("GET", "/api/v1/rides/"+rideID+"/receipt", riderToken, nil)
		resp.AssertStatus(t, http.StatusOK)
		var out struct {
			Receipt RideReceiptJSON `json:"receipt"`
		}
		testutil.ParseJSON(t, resp.Body, &out)
		return out.Receipt, resp.Body
	}
	before, _ := receiptOf()
	if before.Breakdown.DiscountMinor != 500 ||
		before.Breakdown.SubtotalMinor+before.Breakdown.TaxAddedMinor+before.Breakdown.FeesMinor-before.Breakdown.DiscountMinor != before.Breakdown.TotalMinor ||
		before.Breakdown.BaseFareMinor+before.Breakdown.DistanceFareMinor+before.Breakdown.TimeFareMinor != before.Breakdown.SubtotalMinor ||
		before.Breakdown.TotalMinor+before.Breakdown.TipMinor != before.Breakdown.GrandTotalMinor {
		t.Fatalf("receipt before completion does not reconcile with promo: %+v", before.Breakdown)
	}
	if before.Breakdown.TotalMinor != applied.FinalFareCents {
		t.Fatalf("receipt total_minor = %d, want applied final %d", before.Breakdown.TotalMinor, applied.FinalFareCents)
	}
	if before.Total != float64(applied.FinalFareCents)/100.0 {
		t.Fatalf("legacy receipt total = %v, want discounted %v", before.Total, float64(applied.FinalFareCents)/100.0)
	}

	for _, status := range []string{"driver_arrived", "in_progress", "completed"} {
		ts.DoRequest("PUT", "/api/v1/driver/rides/"+rideID+"/status", driverToken,
			map[string]string{"status": status}).AssertStatus(t, http.StatusOK)
	}

	after, _ := receiptOf()
	if after.Breakdown.DiscountMinor != 500 {
		t.Fatalf("completed receipt discount = %d, want booked snapshot 500", after.Breakdown.DiscountMinor)
	}
	if after.Breakdown.SubtotalMinor+after.Breakdown.TaxAddedMinor+after.Breakdown.FeesMinor-after.Breakdown.DiscountMinor != after.Breakdown.TotalMinor {
		t.Fatalf("completed receipt does not reconcile: %+v", after.Breakdown)
	}
	if after.Total != float64(after.Breakdown.TotalMinor)/100.0 {
		t.Fatalf("completed legacy total = %v, breakdown total = %d", after.Total, after.Breakdown.TotalMinor)
	}
	rideResp := ts.DoRequest("GET", "/api/v1/rides/"+rideID, riderToken, nil)
	rideResp.AssertStatus(t, http.StatusOK)
	rideResp.AssertJSONHas(t, "ride.total_fare", after.Total)
	rideResp.AssertJSONHas(t, "ride.status", "completed")
}

type RideReceiptJSON struct {
	Total     float64 `json:"total"`
	Breakdown struct {
		Currency          string `json:"currency"`
		BaseFareMinor     int64  `json:"base_fare_minor"`
		DistanceFareMinor int64  `json:"distance_fare_minor"`
		TimeFareMinor     int64  `json:"time_fare_minor"`
		SubtotalMinor     int64  `json:"subtotal_minor"`
		TaxAddedMinor     int64  `json:"tax_added_minor"`
		FeesMinor         int64  `json:"fees_minor"`
		DiscountMinor     int64  `json:"discount_minor"`
		TotalMinor        int64  `json:"total_minor"`
		TipMinor          int64  `json:"tip_minor"`
		GrandTotalMinor   int64  `json:"grand_total_minor"`
	} `json:"breakdown"`
}

func mustJSON(v any) string {
	b, err := json.Marshal(v)
	if err != nil {
		panic(err)
	}
	return string(b)
}
