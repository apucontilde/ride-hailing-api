package tests

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"ride-hailing-api/internal/config"
	"ride-hailing-api/internal/router"
	"ride-hailing-api/tests/testutil"
)

type favoritesFixture struct {
	*testutil.TestServer
	favorites *testutil.MockFavoriteRepo
}

func newFavoritesFixture(t *testing.T) *favoritesFixture {
	t.Helper()
	cfg := config.Load()
	cfg.RateLimitRegister = 9999
	cfg.RateLimitLogin = 9999
	cfg.RateLimitGeneral = 99999
	cfg.RateLimitRide = 99999

	userRepo := testutil.NewMockUserRepo()
	rideRepo := testutil.NewMockRideRepo()
	geoRepo := testutil.NewMockGeoRepo()
	navRepo := testutil.NewMockNavigationRepo()
	placesRepo := testutil.NewMockPlacesRepo()
	deviceRepo := testutil.NewMockDeviceTokenRepo()
	feedbackRepo := testutil.NewMockFeedbackRepo()
	earningsRepo := testutil.NewMockEarningsRepo()
	favorites := testutil.NewMockFavoriteRepo()

	r := router.SetupWithRepos(cfg, userRepo, rideRepo, geoRepo, navRepo, placesRepo, nil,
		router.WithDeviceTokenRepository(deviceRepo),
		router.WithFeedbackRepository(feedbackRepo),
		router.WithFareRepository(testutil.NewMockFareRepo()),
		router.WithEarningsRepository(earningsRepo),
		router.WithFavoriteRepository(favorites),
	)
	srv := &testutil.TestServer{
		Server:       httptest.NewServer(r),
		Config:       cfg,
		AuthTokens:   make(map[string]string),
		UserRepo:     userRepo,
		RideRepo:     rideRepo,
		GeoRepo:      geoRepo,
		PlacesRepo:   placesRepo,
		DeviceRepo:   deviceRepo,
		FeedbackRepo: feedbackRepo,
		EarningsRepo: earningsRepo,
	}
	t.Cleanup(srv.Close)
	return &favoritesFixture{TestServer: srv, favorites: favorites}
}

func registerFavoriteRider(t *testing.T, srv *testutil.TestServer, email, phone string) (token, id string) {
	t.Helper()
	resp := srv.DoRequest("POST", "/api/v1/auth/register", "", map[string]string{
		"email": email, "phone": phone, "password": "SecurePass1",
	})
	resp.AssertStatus(t, http.StatusCreated)

	login := srv.DoRequest("POST", "/api/v1/auth/login", "", map[string]string{
		"email": email, "password": "SecurePass1",
	})
	login.AssertStatus(t, http.StatusOK)
	var out struct {
		AccessToken string `json:"access_token"`
		User        struct {
			ID string `json:"id"`
		} `json:"user"`
	}
	testutil.ParseJSON(t, login.Body, &out)
	if out.AccessToken == "" || out.User.ID == "" {
		t.Fatalf("login response missing token/user id: %s", login.Body)
	}
	return out.AccessToken, out.User.ID
}

func createFavoriteBody(name string) map[string]any {
	return map[string]any{
		"name":    name,
		"address": "1 Main St",
		"lat":     9.93,
		"lng":     -84.08,
	}
}

func TestFavoritesPersistAndAreRiderScoped(t *testing.T) {
	srv := newFavoritesFixture(t)
	ownerToken, _ := registerFavoriteRider(t, srv.TestServer, "fav.owner@test.com", "+13000000001")
	otherToken, _ := registerFavoriteRider(t, srv.TestServer, "fav.other@test.com", "+13000000002")

	empty := srv.DoRequest("GET", "/api/v1/rider/favorites", ownerToken, nil)
	empty.AssertStatus(t, http.StatusOK)
	emptyBody := decodeJSONBody(t, empty)
	if list, ok := emptyBody["favorites"].([]any); !ok || len(list) != 0 {
		t.Fatalf("empty favorites = %#v, want []", emptyBody["favorites"])
	}

	home := srv.DoRequest("POST", "/api/v1/rider/favorites", ownerToken, map[string]any{
		"name":     " Home ",
		"address":  " 1 Main St ",
		"lat":      9.93,
		"lng":      -84.08,
		"provider": " google ",
		"place_id": " place-home ",
	})
	home.AssertStatus(t, http.StatusCreated)
	home.AssertJSONHas(t, "message", "favorite saved")
	home.AssertJSONHas(t, "favorite.name", "Home")
	home.AssertJSONHas(t, "favorite.address", "1 Main St")
	home.AssertJSONHas(t, "favorite.lat", 9.93)
	home.AssertJSONHas(t, "favorite.lng", -84.08)
	home.AssertJSONHas(t, "favorite.provider", "google")
	home.AssertJSONHas(t, "favorite.place_id", "place-home")
	home.AssertJSONHas(t, "favorite.id")
	home.AssertJSONMissing(t, "favorite.rider_id")
	var homeOut struct {
		Favorite struct {
			ID string `json:"id"`
		} `json:"favorite"`
	}
	testutil.ParseJSON(t, home.Body, &homeOut)
	if homeOut.Favorite.ID == "" {
		t.Fatal("created favorite has empty id")
	}

	// Zero coordinates are valid and must not be mistaken for omitted fields.
	work := srv.DoRequest("POST", "/api/v1/rider/favorites", ownerToken, map[string]any{
		"name": "Work",
		"lat":  0,
		"lng":  0,
	})
	work.AssertStatus(t, http.StatusCreated)

	list := srv.DoRequest("GET", "/api/v1/rider/favorites", ownerToken, nil)
	list.AssertStatus(t, http.StatusOK)
	listBody := decodeJSONBody(t, list)
	favorites, _ := listBody["favorites"].([]any)
	if len(favorites) != 2 {
		t.Fatalf("favorites len = %d, want 2: %s", len(favorites), list.Body)
	}
	first, _ := favorites[0].(map[string]any)
	second, _ := favorites[1].(map[string]any)
	if first["name"] != "Work" || second["name"] != "Home" {
		t.Fatalf("favorites order = %v, %v; want newest Work then Home", first["name"], second["name"])
	}

	// Another rider sees none of these and cannot delete them.
	otherList := srv.DoRequest("GET", "/api/v1/rider/favorites", otherToken, nil)
	otherList.AssertStatus(t, http.StatusOK)
	if b := decodeJSONBody(t, otherList); len(b["favorites"].([]any)) != 0 {
		t.Fatalf("other rider saw favorites: %s", otherList.Body)
	}
	otherDelete := srv.DoRequest("DELETE", "/api/v1/rider/favorites/"+homeOut.Favorite.ID, otherToken, nil)
	assertErrorCode(t, otherDelete, http.StatusNotFound, "NOT_FOUND")
	stillThere := srv.DoRequest("GET", "/api/v1/rider/favorites", ownerToken, nil)
	if b := decodeJSONBody(t, stillThere); len(b["favorites"].([]any)) != 2 {
		t.Fatalf("foreign delete removed favorite: %s", stillThere.Body)
	}

	unknownDelete := srv.DoRequest("DELETE", "/api/v1/rider/favorites/33333333-3333-3333-3333-333333333333", ownerToken, nil)
	assertErrorCode(t, unknownDelete, http.StatusNotFound, "NOT_FOUND")
	malformedDelete := srv.DoRequest("DELETE", "/api/v1/rider/favorites/nope", ownerToken, nil)
	assertErrorCode(t, malformedDelete, http.StatusUnprocessableEntity, "VALIDATION_ERROR")

	deleted := srv.DoRequest("DELETE", "/api/v1/rider/favorites/"+homeOut.Favorite.ID, ownerToken, nil)
	deleted.AssertStatus(t, http.StatusOK)
	deleted.AssertJSONHas(t, "message", "favorite deleted")
	after := srv.DoRequest("GET", "/api/v1/rider/favorites", ownerToken, nil)
	after.AssertStatus(t, http.StatusOK)
	if b := decodeJSONBody(t, after); len(b["favorites"].([]any)) != 1 {
		t.Fatalf("after delete favorites = %s, want 1", after.Body)
	}
	repeatDelete := srv.DoRequest("DELETE", "/api/v1/rider/favorites/"+homeOut.Favorite.ID, ownerToken, nil)
	assertErrorCode(t, repeatDelete, http.StatusNotFound, "NOT_FOUND")
}

func TestFavoritesCreateValidationAndConflict(t *testing.T) {
	srv := newFavoritesFixture(t)
	ownerToken, _ := registerFavoriteRider(t, srv.TestServer, "fav.validation@test.com", "+13000000003")
	otherToken, _ := registerFavoriteRider(t, srv.TestServer, "fav.validation.other@test.com", "+13000000004")

	validationCases := []struct {
		name string
		body any
	}{
		{"missing name", map[string]any{"lat": 9.93, "lng": -84.08}},
		{"blank name", map[string]any{"name": "   ", "lat": 9.93, "lng": -84.08}},
		{"long name", map[string]any{"name": strings.Repeat("x", 81), "lat": 9.93, "lng": -84.08}},
		{"missing lat", map[string]any{"name": "Home", "lng": -84.08}},
		{"missing lng", map[string]any{"name": "Home", "lat": 9.93}},
		{"lat out of range", map[string]any{"name": "Home", "lat": 90.1, "lng": 0}},
		{"lng out of range", map[string]any{"name": "Home", "lat": 0, "lng": -180.1}},
		{"long address", map[string]any{"name": "Home", "lat": 0, "lng": 0, "address": strings.Repeat("a", 501)}},
		{"long provider", map[string]any{"name": "Home", "lat": 0, "lng": 0, "provider": strings.Repeat("p", 65)}},
		{"long place_id", map[string]any{"name": "Home", "lat": 0, "lng": 0, "place_id": strings.Repeat("q", 256)}},
		{"unknown rider_id", map[string]any{"name": "Home", "lat": 0, "lng": 0, "rider_id": "11111111-1111-1111-1111-111111111111"}},
		{"wrong lat type", map[string]any{"name": "Home", "lat": "9.93", "lng": 0}},
	}
	for _, tc := range validationCases {
		t.Run(tc.name, func(t *testing.T) {
			resp := srv.DoRequest("POST", "/api/v1/rider/favorites", ownerToken, tc.body)
			assertErrorCode(t, resp, http.StatusUnprocessableEntity, "VALIDATION_ERROR")
			if tc.name == "unknown rider_id" && !strings.Contains(string(resp.Body), "rider_id") {
				t.Fatalf("unknown field error does not name rider_id: %s", resp.Body)
			}
		})
	}

	malformed := doRawRequest(t, srv.TestServer, http.MethodPost, "/api/v1/rider/favorites", ownerToken, "{bad", nil)
	assertErrorCode(t, malformed, http.StatusBadRequest, "BAD_REQUEST")

	oversized := doRawRequest(t, srv.TestServer, http.MethodPost, "/api/v1/rider/favorites", ownerToken,
		`{"name":"Home","lat":0,"lng":0,"address":"`+strings.Repeat("a", 64*1024)+`"}`, nil)
	assertErrorCode(t, oversized, http.StatusUnprocessableEntity, "VALIDATION_ERROR")

	first := srv.DoRequest("POST", "/api/v1/rider/favorites", ownerToken, map[string]any{
		"name":     "Home",
		"lat":      9.93,
		"lng":      -84.08,
		"provider": "google",
		"place_id": "place-1",
	})
	first.AssertStatus(t, http.StatusCreated)

	duplicate := srv.DoRequest("POST", "/api/v1/rider/favorites", ownerToken, map[string]any{
		"name":     "Home again",
		"lat":      9.93,
		"lng":      -84.08,
		"provider": "google",
		"place_id": "place-1",
	})
	assertErrorCode(t, duplicate, http.StatusConflict, "CONFLICT")
	duplicate.AssertJSONHas(t, "error.message", "favorite already exists")

	// Same provider place for another rider is independent, and a different
	// provider on the same rider is a distinct favorite.
	other := srv.DoRequest("POST", "/api/v1/rider/favorites", otherToken, map[string]any{
		"name":     "Other rider home",
		"lat":      9.93,
		"lng":      -84.08,
		"provider": "google",
		"place_id": "place-1",
	})
	other.AssertStatus(t, http.StatusCreated)
	otherProvider := srv.DoRequest("POST", "/api/v1/rider/favorites", ownerToken, map[string]any{
		"name":     "Home other provider",
		"lat":      9.93,
		"lng":      -84.08,
		"provider": "mapbox",
		"place_id": "place-1",
	})
	otherProvider.AssertStatus(t, http.StatusCreated)

	// Free-form favorites without place_id are not deduplicated.
	srv.DoRequest("POST", "/api/v1/rider/favorites", ownerToken, map[string]any{
		"name": "Gym", "lat": 9.94, "lng": -84.09,
	}).AssertStatus(t, http.StatusCreated)
	srv.DoRequest("POST", "/api/v1/rider/favorites", ownerToken, map[string]any{
		"name": "Gym", "lat": 9.94, "lng": -84.09,
	}).AssertStatus(t, http.StatusCreated)
}

func TestFavoritesWriteFailuresAre500(t *testing.T) {
	srv := newFavoritesFixture(t)
	token, _ := registerFavoriteRider(t, srv.TestServer, "fav.fail@test.com", "+13000000005")

	srv.favorites.SetFailNext(errors.New("pq: connection refused"))
	listFail := srv.DoRequest("GET", "/api/v1/rider/favorites", token, nil)
	assertErrorCode(t, listFail, http.StatusInternalServerError, "INTERNAL")
	if !strings.Contains(string(listFail.Body), "failed to load favorites") {
		t.Fatalf("list failure body = %s", listFail.Body)
	}
	if strings.Contains(string(listFail.Body), "pq:") || strings.Contains(string(listFail.Body), "connection refused") {
		t.Fatalf("list failure leaked internal error: %s", listFail.Body)
	}

	srv.favorites.SetFailNext(errors.New("pq: connection refused"))
	createFail := srv.DoRequest("POST", "/api/v1/rider/favorites", token, createFavoriteBody("Home"))
	assertErrorCode(t, createFail, http.StatusInternalServerError, "INTERNAL")
	if !strings.Contains(string(createFail.Body), "failed to save favorite") {
		t.Fatalf("create failure body = %s", createFail.Body)
	}

	stillEmpty := srv.DoRequest("GET", "/api/v1/rider/favorites", token, nil)
	stillEmpty.AssertStatus(t, http.StatusOK)
	if b := decodeJSONBody(t, stillEmpty); len(b["favorites"].([]any)) != 0 {
		t.Fatalf("failed create stored a favorite: %s", stillEmpty.Body)
	}

	created := srv.DoRequest("POST", "/api/v1/rider/favorites", token, createFavoriteBody("Home"))
	created.AssertStatus(t, http.StatusCreated)
	var out struct {
		Favorite struct {
			ID string `json:"id"`
		} `json:"favorite"`
	}
	testutil.ParseJSON(t, created.Body, &out)

	srv.favorites.SetFailNext(errors.New("pq: connection refused"))
	deleteFail := srv.DoRequest("DELETE", "/api/v1/rider/favorites/"+out.Favorite.ID, token, nil)
	assertErrorCode(t, deleteFail, http.StatusInternalServerError, "INTERNAL")
	if !strings.Contains(string(deleteFail.Body), "failed to delete favorite") {
		t.Fatalf("delete failure body = %s", deleteFail.Body)
	}

	stillOne := srv.DoRequest("GET", "/api/v1/rider/favorites", token, nil)
	stillOne.AssertStatus(t, http.StatusOK)
	if b := decodeJSONBody(t, stillOne); len(b["favorites"].([]any)) != 1 {
		t.Fatalf("failed delete removed favorite: %s", stillOne.Body)
	}
}
