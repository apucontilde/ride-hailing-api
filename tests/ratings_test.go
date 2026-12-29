package tests

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"testing"
	"time"

	"ride-hailing-api/internal/cursor"
	"ride-hailing-api/internal/model"
)

// ratingList mirrors the public envelope of GET /api/v1/{rider,driver}/ratings.
type ratingList struct {
	Ratings []struct {
		ID        string `json:"id"`
		RideID    string `json:"ride_id"`
		RaterRole string `json:"rater_role"`
		Score     int    `json:"score"`
		Comment   string `json:"comment"`
	} `json:"ratings"`
	NextCursor string `json:"next_cursor"`
	HasMore    bool   `json:"has_more"`
}

func decodeRatings(t *testing.T, body []byte) ratingList {
	t.Helper()
	var got ratingList
	if err := json.Unmarshal(body, &got); err != nil {
		t.Fatalf("decoding ratings response: %v (body=%s)", err, body)
	}
	return got
}

// TestDriverRatingsReturnsSubmittedRatings pins the server half of
// driver_app_plans bug #5: GET /api/v1/driver/ratings must return the driver's
// own submissions (not the old stub) with the ride_id the app folds into its
// "already rated" set, and must not leak the rider's row on the same ride.
func TestDriverRatingsReturnsSubmittedRatings(t *testing.T) {
	riderEmail := "rider.ratings.drv@test.com"
	driverEmail := "driver.ratings.drv@test.com"
	registerAndLogin(t, riderEmail, "+7903000001")
	driverToken := registerDriver(t, driverEmail, "+7903000002")

	riderUser, err := ts.UserRepo.FindByEmail(riderEmail)
	if err != nil {
		t.Fatalf("load rider user: %v", err)
	}
	driverUser, err := ts.UserRepo.FindByEmail(driverEmail)
	if err != nil {
		t.Fatalf("load driver user: %v", err)
	}

	// The driver submitted two ratings; the rider also rated the SAME first
	// ride (the UNIQUE(ride_id, rater_role) pair). Role scoping means the
	// driver response carries only the driver rows.
	seedRatings(t,
		model.Rating{RideID: "ride-ratings-drv-1", RaterRole: "driver", RaterID: driverUser.ID, RateeID: riderUser.ID, Score: 5, Comment: "smooth"},
		model.Rating{RideID: "ride-ratings-drv-2", RaterRole: "driver", RaterID: driverUser.ID, RateeID: riderUser.ID, Score: 4},
		model.Rating{RideID: "ride-ratings-drv-1", RaterRole: "rider", RaterID: riderUser.ID, RateeID: driverUser.ID, Score: 1, Comment: "rider side"},
	)

	resp := ts.DoRequest("GET", "/api/v1/driver/ratings", driverToken, nil)
	resp.AssertStatus(t, http.StatusOK)
	got := decodeRatings(t, resp.Body)
	if len(got.Ratings) != 2 {
		t.Fatalf("returned %d ratings, want 2 (only the driver's rows)", len(got.Ratings))
	}
	if got.HasMore || got.NextCursor != "" {
		t.Errorf("final page has_more=%v next_cursor=%q, want false/empty", got.HasMore, got.NextCursor)
	}
	assertCursorMeta(t, resp.Body, false, false)
	seen := map[string]int{}
	for _, r := range got.Ratings {
		if r.RaterRole != "driver" {
			t.Errorf("rater_role = %q, want driver (role leak)", r.RaterRole)
		}
		if r.RideID == "ride-ratings-drv-1" && r.Score != 5 {
			t.Errorf("ride-ratings-drv-1 score = %d, want 5", r.Score)
		}
		seen[r.RideID] = r.Score
	}
	if seen["ride-ratings-drv-2"] != 4 {
		t.Errorf("ride-ratings-drv-2 score = %d, want 4", seen["ride-ratings-drv-2"])
	}
	// The public shape must not carry ratee_id.
	if strings.Contains(string(resp.Body), "ratee_id") {
		t.Errorf("body leaks ratee_id: %s", resp.Body)
	}
}

// TestDriverRatingsRideIDFilter is the driver-route half of the per-ride
// existence filter: the shared handler must resolve a known ride to the
// driver's own row and an unknown ride to an empty 200, never the rider's row
// on the same ride.
func TestDriverRatingsRideIDFilter(t *testing.T) {
	riderEmail := "rider.ratings.drv.exist@test.com"
	driverEmail := "driver.ratings.drv.exist@test.com"
	registerAndLogin(t, riderEmail, "+7909000001")
	driverToken := registerDriver(t, driverEmail, "+7909000002")

	riderUser, err := ts.UserRepo.FindByEmail(riderEmail)
	if err != nil {
		t.Fatalf("load rider user: %v", err)
	}
	driverUser, err := ts.UserRepo.FindByEmail(driverEmail)
	if err != nil {
		t.Fatalf("load driver user: %v", err)
	}

	const (
		rideA = "12121212-3434-5656-7878-909090909090"
		rideC = "abababab-cdcd-efef-0101-232323232323"
	)
	seedRatings(t,
		model.Rating{RideID: rideA, RaterRole: "driver", RaterID: driverUser.ID, RateeID: riderUser.ID, Score: 5},
		model.Rating{RideID: rideA, RaterRole: "rider", RaterID: riderUser.ID, RateeID: driverUser.ID, Score: 1},
	)

	resp := ts.DoRequest("GET", "/api/v1/driver/ratings?ride_id="+rideA, driverToken, nil)
	resp.AssertStatus(t, http.StatusOK)
	got := decodeRatings(t, resp.Body)
	if len(got.Ratings) != 1 || got.Ratings[0].RaterRole != "driver" || got.Ratings[0].Score != 5 {
		t.Fatalf("driver rideA filter rows=%+v, want one driver score-5 row", got.Ratings)
	}
	assertCursorMeta(t, resp.Body, false, false)

	resp = ts.DoRequest("GET", "/api/v1/driver/ratings?ride_id="+rideC, driverToken, nil)
	resp.AssertStatus(t, http.StatusOK)
	if got := decodeRatings(t, resp.Body); len(got.Ratings) != 0 {
		t.Fatalf("driver rideC filter rows=%d, want 0", len(got.Ratings))
	}
	assertCursorMeta(t, resp.Body, false, false)
}

// TestRiderRatingsReturnsSubmittedRatings is the symmetric rider endpoint.
func TestRiderRatingsReturnsSubmittedRatings(t *testing.T) {
	riderEmail := "rider.ratings.rdr@test.com"
	driverEmail := "driver.ratings.rdr@test.com"
	riderToken := registerAndLogin(t, riderEmail, "+7904000001")
	registerDriver(t, driverEmail, "+7904000002")

	riderUser, err := ts.UserRepo.FindByEmail(riderEmail)
	if err != nil {
		t.Fatalf("load rider user: %v", err)
	}
	driverUser, err := ts.UserRepo.FindByEmail(driverEmail)
	if err != nil {
		t.Fatalf("load driver user: %v", err)
	}

	seedRatings(t,
		model.Rating{RideID: "ride-ratings-rdr-1", RaterRole: "rider", RaterID: riderUser.ID, RateeID: driverUser.ID, Score: 3, Comment: "ok"},
		model.Rating{RideID: "ride-ratings-rdr-1", RaterRole: "driver", RaterID: driverUser.ID, RateeID: riderUser.ID, Score: 5},
	)

	resp := ts.DoRequest("GET", "/api/v1/rider/ratings", riderToken, nil)
	resp.AssertStatus(t, http.StatusOK)
	got := decodeRatings(t, resp.Body)
	if len(got.Ratings) != 1 {
		t.Fatalf("len=%d, want 1 (only the rider's row)", len(got.Ratings))
	}
	if got.Ratings[0].RaterRole != "rider" || got.Ratings[0].Score != 3 {
		t.Errorf("got role=%q score=%d, want rider/3", got.Ratings[0].RaterRole, got.Ratings[0].Score)
	}
	assertCursorMeta(t, resp.Body, false, false)
}

// TestRatingsCursorPaginationAndTieOrdering walks cursor pages with limit 1,
// asserting no duplicate/gap rows, equal-timestamp id DESC tiebreak, and the
// final page omitting next_cursor.
func TestRatingsCursorPaginationAndTieOrdering(t *testing.T) {
	email := "rider.ratings.cursor@test.com"
	token := registerAndLogin(t, email, "+7905000001")
	user, err := ts.UserRepo.FindByEmail(email)
	if err != nil {
		t.Fatalf("load user: %v", err)
	}

	const (
		id1 = "11111111-1111-1111-1111-111111111111"
		id2 = "22222222-2222-2222-2222-222222222222"
		id3 = "33333333-3333-3333-3333-333333333333"
	)
	base := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	// id2 and id3 share the same created_at; id DESC puts id3 first.
	seedRatings(t,
		model.Rating{ID: id1, RideID: "ride-page-1", RaterRole: "rider", RaterID: user.ID, RateeID: user.ID, Score: 5, CreatedAt: base.Add(-2 * time.Hour)},
		model.Rating{ID: id2, RideID: "ride-page-2", RaterRole: "rider", RaterID: user.ID, RateeID: user.ID, Score: 4, CreatedAt: base},
		model.Rating{ID: id3, RideID: "ride-page-3", RaterRole: "rider", RaterID: user.ID, RateeID: user.ID, Score: 2, CreatedAt: base},
	)

	// Default limit (20) returns all three in stable order.
	resp := ts.DoRequest("GET", "/api/v1/rider/ratings", token, nil)
	resp.AssertStatus(t, http.StatusOK)
	got := decodeRatings(t, resp.Body)
	if len(got.Ratings) != 3 {
		t.Fatalf("default list returned %d ratings, want 3", len(got.Ratings))
	}
	if got.Ratings[0].ID != id3 || got.Ratings[1].ID != id2 || got.Ratings[2].ID != id1 {
		t.Fatalf("tie order = [%s %s %s], want [%s %s %s] (created_at DESC, id DESC)",
			got.Ratings[0].ID, got.Ratings[1].ID, got.Ratings[2].ID, id3, id2, id1)
	}
	assertCursorMeta(t, resp.Body, false, false)

	var cursorValue string
	var seen []string
	for page := 1; page <= 3; page++ {
		url := "/api/v1/rider/ratings?limit=1"
		if cursorValue != "" {
			url += "&cursor=" + cursorValue
		}
		p := ts.DoRequest("GET", url, token, nil)
		p.AssertStatus(t, http.StatusOK)
		body := decodeRatings(t, p.Body)
		if len(body.Ratings) != 1 {
			t.Fatalf("page %d returned %d ratings, want 1", page, len(body.Ratings))
		}
		seen = append(seen, body.Ratings[0].ID)
		switch page {
		case 1:
			if body.Ratings[0].ID != id3 || !body.HasMore || body.NextCursor == "" {
				t.Fatalf("page 1 = id %s has_more=%v cursor=%q, want id3 + cursor", body.Ratings[0].ID, body.HasMore, body.NextCursor)
			}
			assertCursorMeta(t, p.Body, true, true)
		case 2:
			if body.Ratings[0].ID != id2 || !body.HasMore || body.NextCursor == "" {
				t.Fatalf("page 2 = id %s has_more=%v cursor=%q, want id2 + cursor", body.Ratings[0].ID, body.HasMore, body.NextCursor)
			}
			assertCursorMeta(t, p.Body, true, true)
		case 3:
			if body.Ratings[0].ID != id1 || body.HasMore || body.NextCursor != "" {
				t.Fatalf("page 3 = id %s has_more=%v cursor=%q, want id1 final", body.Ratings[0].ID, body.HasMore, body.NextCursor)
			}
			assertCursorMeta(t, p.Body, false, false)
		}
		cursorValue = body.NextCursor
	}
	if strings.Join(seen, ",") != strings.Join([]string{id3, id2, id1}, ",") {
		t.Fatalf("walked ids = %v, want [%s %s %s] with no dup/gap", seen, id3, id2, id1)
	}
}

// TestRatingsLimitClampAndValidation covers limit default 20, clamp 50,
// invalid limit/cursor 422s, and the legacy page/per_page hard cutover.
func TestRatingsLimitClampAndValidation(t *testing.T) {
	email := "rider.ratings.limits@test.com"
	token := registerAndLogin(t, email, "+7905000002")
	user, err := ts.UserRepo.FindByEmail(email)
	if err != nil {
		t.Fatalf("load user: %v", err)
	}

	ratings := make([]model.Rating, 0, 55)
	for i := 0; i < 55; i++ {
		ratings = append(ratings, model.Rating{
			RideID: "ride-limit", RaterRole: "rider", RaterID: user.ID, RateeID: user.ID, Score: 5,
		})
	}
	seedRatings(t, ratings...)

	// Default limit is 20.
	resp := ts.DoRequest("GET", "/api/v1/rider/ratings", token, nil)
	resp.AssertStatus(t, http.StatusOK)
	got := decodeRatings(t, resp.Body)
	if len(got.Ratings) != 20 || !got.HasMore || got.NextCursor == "" {
		t.Fatalf("default page len=%d has_more=%v cursor=%q, want 20 + cursor", len(got.Ratings), got.HasMore, got.NextCursor)
	}
	assertCursorMeta(t, resp.Body, true, true)

	// Values above 50 are clamped to 50.
	resp = ts.DoRequest("GET", "/api/v1/rider/ratings?limit=999", token, nil)
	resp.AssertStatus(t, http.StatusOK)
	got = decodeRatings(t, resp.Body)
	if len(got.Ratings) != 50 || !got.HasMore || got.NextCursor == "" {
		t.Fatalf("clamped page len=%d has_more=%v cursor=%q, want 50 + cursor", len(got.Ratings), got.HasMore, got.NextCursor)
	}
	assertCursorMeta(t, resp.Body, true, true)

	// Non-integer and non-positive limits are 422 "Invalid limit".
	for _, limit := range []string{"0", "-1", "abc", "1.5"} {
		bad := ts.DoRequest("GET", "/api/v1/rider/ratings?limit="+limit, token, nil)
		assertValidationError(t, bad, http.StatusUnprocessableEntity, "Invalid limit")
	}

	// Malformed cursor and a syntactically valid cursor with a non-UUID id are
	// both 422 "Invalid cursor" without leaking parser/SQL detail.
	for _, badCursor := range []string{
		"not-a-cursor",
		cursor.Encode(time.Now().UTC(), "not-a-uuid"),
	} {
		bad := ts.DoRequest("GET", "/api/v1/rider/ratings?cursor="+badCursor, token, nil)
		assertValidationError(t, bad, http.StatusUnprocessableEntity, "Invalid cursor")
		if strings.Contains(string(bad.Body), "pq:") || strings.Contains(string(bad.Body), "not-a-uuid") {
			t.Fatalf("invalid cursor body leaks detail: %s", bad.Body)
		}
	}

	// The ride_id filter composes with limit/cursor.
	filtered := ts.DoRequest("GET", "/api/v1/rider/ratings?ride_id=11111111-2222-3333-4444-555555555555&limit=999", token, nil)
	filtered.AssertStatus(t, http.StatusOK)
	if got := decodeRatings(t, filtered.Body); len(got.Ratings) != 0 || got.HasMore || got.NextCursor != "" {
		t.Fatalf("filtered unrated list = %+v, want empty final page", got)
	}
	assertCursorMeta(t, filtered.Body, false, false)
}

// TestRatingsLegacyPaginationRejected pins the hard cutover guard on both
// ratings routes: page/per_page are always 422 VALIDATION_ERROR, even when
// supplied alongside otherwise-valid cursor parameters.
func TestRatingsLegacyPaginationRejected(t *testing.T) {
	riderToken := registerAndLogin(t, "rider.ratings.legacy@test.com", "+7905000003")
	driverToken := registerDriver(t, "driver.ratings.legacy@test.com", "+7905000004")
	validCursor := cursor.Encode(time.Date(2026, 12, 28, 0, 0, 0, 0, time.UTC), "11111111-1111-1111-1111-111111111111")

	routes := []struct {
		path  string
		token string
	}{
		{"/api/v1/rider/ratings", riderToken},
		{"/api/v1/driver/ratings", driverToken},
	}
	queries := []string{
		"?page=1",
		"?per_page=20",
		"?page=2&limit=1",
		"?per_page=10&cursor=" + validCursor,
		"?page=1&per_page=20&limit=5&cursor=" + validCursor,
	}
	for _, route := range routes {
		for _, q := range queries {
			resp := ts.DoRequest("GET", route.path+q, route.token, nil)
			assertValidationError(t, resp, http.StatusUnprocessableEntity, "Use limit and cursor for pagination")
		}
	}
}

// TestRatingsRepoFailureIs500 pins the error contract: a repository read
// failure is 5xx INTERNAL with the operation sentence, never a 4xx and never a
// stub-shaped 200.
func TestRatingsRepoFailureIs500(t *testing.T) {
	email := "rider.ratings.outage@test.com"
	token := registerAndLogin(t, email, "+7906000001")
	if _, err := ts.UserRepo.FindByEmail(email); err != nil {
		t.Fatalf("load user: %v", err)
	}

	ts.RideRepo.SetFailNext(errors.New("pq: connection reset by peer"))

	resp := ts.DoRequest("GET", "/api/v1/rider/ratings", token, nil)
	resp.AssertStatus(t, http.StatusInternalServerError)
	if !strings.Contains(string(resp.Body), "failed to load ratings") {
		t.Fatalf("body = %s, want operation sentence 'failed to load ratings'", resp.Body)
	}
	if strings.Contains(string(resp.Body), "pq:") || strings.Contains(string(resp.Body), "connection reset") {
		t.Fatalf("body leaks driver error: %s", resp.Body)
	}
	if strings.Contains(string(resp.Body), `"status":"stub"`) {
		t.Fatalf("body is the old stub shape: %s", resp.Body)
	}
}

// TestRatingsRideIDFilterResolvesExistence covers the per-ride existence
// filter: a known ride_id returns that rater's 0-or-1 row, an unknown ride is
// a definitive empty 200, and the filter never leaks another rater's row on
// the same ride.
func TestRatingsRideIDFilterResolvesExistence(t *testing.T) {
	riderEmail := "rider.ratings.exist@test.com"
	otherEmail := "rider.ratings.exist.other@test.com"
	token := registerAndLogin(t, riderEmail, "+7907000001")
	registerAndLogin(t, otherEmail, "+7907000002")

	riderUser, err := ts.UserRepo.FindByEmail(riderEmail)
	if err != nil {
		t.Fatalf("load rider user: %v", err)
	}
	otherUser, err := ts.UserRepo.FindByEmail(otherEmail)
	if err != nil {
		t.Fatalf("load other user: %v", err)
	}

	const (
		rideA = "11111111-2222-3333-4444-555555555555"
		rideB = "66666666-7777-8888-9999-aaaaaaaaaaaa"
		rideC = "bbbbbbbb-cccc-dddd-eeee-ffffffffffff"
	)
	seedRatings(t,
		model.Rating{RideID: rideA, RaterRole: "rider", RaterID: riderUser.ID, RateeID: otherUser.ID, Score: 5, Comment: "a"},
		model.Rating{RideID: rideB, RaterRole: "rider", RaterID: riderUser.ID, RateeID: otherUser.ID, Score: 4},
		model.Rating{RideID: rideA, RaterRole: "rider", RaterID: otherUser.ID, RateeID: riderUser.ID, Score: 1, Comment: "other"},
	)

	// A rated ride resolves to exactly one row.
	resp := ts.DoRequest("GET", "/api/v1/rider/ratings?ride_id="+rideA, token, nil)
	resp.AssertStatus(t, http.StatusOK)
	got := decodeRatings(t, resp.Body)
	if len(got.Ratings) != 1 || got.Ratings[0].Score != 5 || got.Ratings[0].RideID != rideA {
		t.Fatalf("rideA filter rows=%+v, want one score-5 row", got.Ratings)
	}
	if got.Ratings[0].RaterRole != "rider" {
		t.Errorf("rater_role = %q, want rider (role leak)", got.Ratings[0].RaterRole)
	}
	assertCursorMeta(t, resp.Body, false, false)

	// An unrated ride is a definitive empty answer, never a list or an error.
	resp = ts.DoRequest("GET", "/api/v1/rider/ratings?ride_id="+rideC, token, nil)
	resp.AssertStatus(t, http.StatusOK)
	got = decodeRatings(t, resp.Body)
	if len(got.Ratings) != 0 {
		t.Fatalf("rideC filter rows=%d, want 0 (false unrated)", len(got.Ratings))
	}
	assertCursorMeta(t, resp.Body, false, false)

	// No param preserves the list behavior for the same seeded data: only the
	// caller's two rows, never the other user's same-ride row.
	resp = ts.DoRequest("GET", "/api/v1/rider/ratings", token, nil)
	resp.AssertStatus(t, http.StatusOK)
	got = decodeRatings(t, resp.Body)
	if len(got.Ratings) != 2 {
		t.Fatalf("no-param rows=%d, want 2", len(got.Ratings))
	}
	assertCursorMeta(t, resp.Body, false, false)
}

// TestRatingsRideIDFilterValidationAndAuth pins the edge contract: a malformed
// ride_id is a 422 VALIDATION_ERROR (not a Postgres cast 500), and the filtered
// route stays behind the same Bearer auth as the list.
func TestRatingsRideIDFilterValidationAndAuth(t *testing.T) {
	email := "rider.ratings.exist.bad@test.com"
	token := registerAndLogin(t, email, "+7908000001")

	resp := ts.DoRequest("GET", "/api/v1/rider/ratings?ride_id=not-a-uuid", token, nil)
	resp.AssertStatus(t, http.StatusUnprocessableEntity)
	if !strings.Contains(string(resp.Body), "invalid ride_id") {
		t.Fatalf("body = %s, want 'invalid ride_id'", resp.Body)
	}
	if strings.Contains(string(resp.Body), "not-a-uuid") {
		t.Fatalf("body echoes the bad value: %s", resp.Body)
	}

	resp = ts.DoRequest("GET", "/api/v1/rider/ratings?ride_id=11111111-2222-3333-4444-555555555555", "", nil)
	resp.AssertStatus(t, http.StatusUnauthorized)
}

func seedRatings(t *testing.T, ratings ...model.Rating) {
	t.Helper()
	for i := range ratings {
		r := ratings[i]
		if err := ts.RideRepo.CreateRating(&r); err != nil {
			t.Fatalf("seed rating: %v", err)
		}
	}
}
