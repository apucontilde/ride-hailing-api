package tests

import (
	"errors"
	"net/http"
	"strings"
	"testing"
	"time"

	"ride-hailing-api/tests/testutil"
)

func newDriverVehicleServer(t *testing.T) *testutil.TestServer {
	t.Helper()
	srv, err := testutil.NewTestServerE()
	if err != nil {
		t.Fatalf("new test server: %v", err)
	}
	t.Cleanup(srv.Close)
	return srv
}

func registerVehicleDriver(t *testing.T, srv *testutil.TestServer, email, phone string) (token, id string) {
	t.Helper()
	srv.DoRequest("POST", "/api/v1/auth/register", "", map[string]string{
		"email": email, "phone": phone, "password": "SecurePass1",
	}).AssertStatus(t, http.StatusCreated)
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
	srv.DoRequest("POST", "/api/v1/driver/register", out.AccessToken, nil).AssertStatus(t, http.StatusCreated)
	relogin := srv.DoRequest("POST", "/api/v1/auth/login", "", map[string]string{
		"email": email, "password": "SecurePass1",
	})
	relogin.AssertStatus(t, http.StatusOK)
	var driverOut struct {
		AccessToken string `json:"access_token"`
		User        struct {
			ID string `json:"id"`
		} `json:"user"`
	}
	testutil.ParseJSON(t, relogin.Body, &driverOut)
	if driverOut.AccessToken == "" || driverOut.User.ID == "" {
		t.Fatalf("driver login missing token/id: %s", relogin.Body)
	}
	return driverOut.AccessToken, driverOut.User.ID
}

func registerVehicleRider(t *testing.T, srv *testutil.TestServer, email, phone string) (token, id string) {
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
	return out.AccessToken, out.User.ID
}

func validVehicleBody() map[string]any {
	return map[string]any{
		"make":         "Toyota",
		"model":        "Camry",
		"color":        "Blanco",
		"year":         2020,
		"plate_number": "BCC123",
		"vehicle_type": "sedan",
	}
}

func TestDriverVehicleGetNullAndCreateUpdate(t *testing.T) {
	srv := newDriverVehicleServer(t)
	token, driverID := registerVehicleDriver(t, srv, "vehicle.happy.driver@test.com", "+12000006001")

	empty := srv.DoRequest("GET", "/api/v1/driver/me/vehicle", token, nil)
	empty.AssertStatus(t, http.StatusOK)
	var emptyBody map[string]any
	testutil.ParseJSON(t, empty.Body, &emptyBody)
	if v, exists := emptyBody["vehicle"]; !exists || v != nil {
		t.Fatalf("empty vehicle response = %s, want {\"vehicle\":null}", empty.Body)
	}

	// First create ignores any supplied expected_version (including non-zero).
	createBody := validVehicleBody()
	createBody["expected_version"] = 99
	created := srv.DoRequest("PUT", "/api/v1/driver/me/vehicle", token, createBody)
	created.AssertStatus(t, http.StatusOK)
	created.AssertJSONHas(t, "vehicle.make", "Toyota")
	created.AssertJSONHas(t, "vehicle.model", "Camry")
	created.AssertJSONHas(t, "vehicle.color", "Blanco")
	created.AssertJSONHas(t, "vehicle.year", float64(2020))
	created.AssertJSONHas(t, "vehicle.plate_number", "BCC123")
	created.AssertJSONHas(t, "vehicle.vehicle_type", "sedan")
	created.AssertJSONHas(t, "vehicle.driver_id", driverID)
	created.AssertJSONHas(t, "vehicle.is_active", true)
	created.AssertJSONHas(t, "vehicle.version", float64(1))
	if got := created.Header.Get("X-Entity-Version"); got != "1" {
		t.Fatalf("X-Entity-Version = %q, want 1", got)
	}

	got := srv.DoRequest("GET", "/api/v1/driver/me/vehicle", token, nil)
	got.AssertStatus(t, http.StatusOK)
	got.AssertJSONHas(t, "vehicle.version", float64(1))
	got.AssertJSONHas(t, "vehicle.driver_id", driverID)

	// Existing row update increments version and trims text fields.
	updateBody := map[string]any{
		"make":             "  Honda ",
		"model":            " Civic ",
		"color":            " Rojo ",
		"year":             2021,
		"plate_number":     " XYZ999 ",
		"vehicle_type":     "suv",
		"expected_version": 1,
	}
	updated := srv.DoRequest("PUT", "/api/v1/driver/me/vehicle", token, updateBody)
	updated.AssertStatus(t, http.StatusOK)
	updated.AssertJSONHas(t, "vehicle.make", "Honda")
	updated.AssertJSONHas(t, "vehicle.model", "Civic")
	updated.AssertJSONHas(t, "vehicle.color", "Rojo")
	updated.AssertJSONHas(t, "vehicle.plate_number", "XYZ999")
	updated.AssertJSONHas(t, "vehicle.vehicle_type", "suv")
	updated.AssertJSONHas(t, "vehicle.version", float64(2))
	if got := updated.Header.Get("X-Entity-Version"); got != "2" {
		t.Fatalf("X-Entity-Version = %q, want 2", got)
	}

	// Repeating the update after reading the returned version succeeds.
	repeat := srv.DoRequest("PUT", "/api/v1/driver/me/vehicle", token, map[string]any{
		"make":             "Honda",
		"model":            "Civic",
		"color":            "Rojo",
		"year":             2021,
		"plate_number":     "XYZ999",
		"vehicle_type":     "suv",
		"expected_version": 2,
	})
	repeat.AssertStatus(t, http.StatusOK)
	repeat.AssertJSONHas(t, "vehicle.version", float64(3))
	if got := repeat.Header.Get("X-Entity-Version"); got != "3" {
		t.Fatalf("X-Entity-Version = %q, want 3", got)
	}

	// Stale body version -> 409 with the documented public message.
	stale := srv.DoRequest("PUT", "/api/v1/driver/me/vehicle", token, map[string]any{
		"make":             "Mazda",
		"model":            "3",
		"color":            "Azul",
		"year":             2022,
		"plate_number":     "ABC111",
		"vehicle_type":     "hatchback",
		"expected_version": 1,
	})
	assertErrorCode(t, stale, http.StatusConflict, "CONFLICT")
	stale.AssertJSONHas(t, "error.message", "vehicle details were modified; refresh and retry")
	if strings.Contains(string(stale.Body), "stale version") {
		t.Fatalf("response leaked internal cause: %s", stale.Body)
	}

	// Stale header version (X-Expected-Version and If-Match) also conflicts.
	for _, header := range []string{"X-Expected-Version", "If-Match"} {
		rawBody := `{"make":"Mazda","model":"3","color":"Azul","year":2022,"plate_number":"ABC111","vehicle_type":"hatchback"}`
		resp := doRawRequest(t, srv, "PUT", "/api/v1/driver/me/vehicle", token, rawBody, map[string]string{header: "1"})
		assertErrorCode(t, resp, http.StatusConflict, "CONFLICT")
		resp.AssertJSONHas(t, "error.message", "vehicle details were modified; refresh and retry")
	}

	// Malformed expected_version header -> 422.
	rawBody := `{"make":"Mazda","model":"3","color":"Azul","year":2022,"plate_number":"ABC111","vehicle_type":"hatchback"}`
	badHeader := doRawRequest(t, srv, "PUT", "/api/v1/driver/me/vehicle", token, rawBody, map[string]string{"X-Expected-Version": "nope"})
	assertErrorCode(t, badHeader, http.StatusUnprocessableEntity, "VALIDATION_ERROR")
	// Negative body expected_version -> 422.
	negative := srv.DoRequest("PUT", "/api/v1/driver/me/vehicle", token, map[string]any{
		"make": "Mazda", "model": "3", "color": "Azul", "year": 2022,
		"plate_number": "ABC111", "vehicle_type": "hatchback", "expected_version": -1,
	})
	assertErrorCode(t, negative, http.StatusUnprocessableEntity, "VALIDATION_ERROR")

	// The failed writes left the authoritative row at version 3.
	after := srv.DoRequest("GET", "/api/v1/driver/me/vehicle", token, nil)
	after.AssertStatus(t, http.StatusOK)
	after.AssertJSONHas(t, "vehicle.version", float64(3))
	after.AssertJSONHas(t, "vehicle.make", "Honda")
}

func TestDriverVehicleValidationBoundaries(t *testing.T) {
	srv := newDriverVehicleServer(t)
	token, _ := registerVehicleDriver(t, srv, "vehicle.validation.driver@test.com", "+12000006002")

	currentYear := time.Now().UTC().Year()
	baseBody := func(overrides map[string]any) map[string]any {
		body := validVehicleBody()
		for k, v := range overrides {
			if v == nil {
				delete(body, k)
			} else {
				body[k] = v
			}
		}
		return body
	}

	cases := []struct {
		name       string
		body       map[string]any
		wantStatus int
		wantCode   string
		wantMsg    string
	}{
		{"blank make", baseBody(map[string]any{"make": "   "}), http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Make"},
		{"blank model", baseBody(map[string]any{"model": ""}), http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Model"},
		{"blank color", baseBody(map[string]any{"color": "\t"}), http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Color"},
		{"blank plate", baseBody(map[string]any{"plate_number": " "}), http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Plate number"},
		{"long make", baseBody(map[string]any{"make": strings.Repeat("a", 65)}), http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Make"},
		{"long model unicode", baseBody(map[string]any{"model": strings.Repeat("é", 65)}), http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Model"},
		{"long color", baseBody(map[string]any{"color": strings.Repeat("c", 65)}), http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Color"},
		{"long plate", baseBody(map[string]any{"plate_number": strings.Repeat("p", 65)}), http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Plate number"},
		{"control make", baseBody(map[string]any{"make": "Toy\x00ota"}), http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Make"},
		{"control plate newline", baseBody(map[string]any{"plate_number": "BCC\n123"}), http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Plate number"},
		{"control color tab", baseBody(map[string]any{"color": "Blanco\t"}), http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Color"},
		{"year below min", baseBody(map[string]any{"year": 1979}), http.StatusUnprocessableEntity, "VALIDATION_ERROR", "year"},
		{"year missing", baseBody(map[string]any{"year": nil}), http.StatusUnprocessableEntity, "VALIDATION_ERROR", "year"},
		{"year above max", baseBody(map[string]any{"year": currentYear + 2}), http.StatusUnprocessableEntity, "VALIDATION_ERROR", "year"},
		{"year string", baseBody(map[string]any{"year": "2020"}), http.StatusUnprocessableEntity, "VALIDATION_ERROR", "year"},
		{"invalid vehicle type", baseBody(map[string]any{"vehicle_type": "truck"}), http.StatusUnprocessableEntity, "VALIDATION_ERROR", "vehicle type"},
		{"uppercase vehicle type", baseBody(map[string]any{"vehicle_type": "SEDAN"}), http.StatusUnprocessableEntity, "VALIDATION_ERROR", "vehicle type"},
		{"unknown id", baseBody(map[string]any{"id": "11111111-1111-1111-1111-111111111111"}), http.StatusUnprocessableEntity, "VALIDATION_ERROR", "id"},
		{"unknown driver_id", baseBody(map[string]any{"driver_id": "11111111-1111-1111-1111-111111111111"}), http.StatusUnprocessableEntity, "VALIDATION_ERROR", "driver_id"},
		{"unknown is_active", baseBody(map[string]any{"is_active": false}), http.StatusUnprocessableEntity, "VALIDATION_ERROR", "is_active"},
		{"unknown version", baseBody(map[string]any{"version": 2}), http.StatusUnprocessableEntity, "VALIDATION_ERROR", "version"},
		{"unknown created_at", baseBody(map[string]any{"created_at": "2026-01-01T00:00:00Z"}), http.StatusUnprocessableEntity, "VALIDATION_ERROR", "created_at"},
		{"unknown updated_at", baseBody(map[string]any{"updated_at": "2026-01-01T00:00:00Z"}), http.StatusUnprocessableEntity, "VALIDATION_ERROR", "updated_at"},
		{"unknown extra field", baseBody(map[string]any{"vin": "ABC"}), http.StatusUnprocessableEntity, "VALIDATION_ERROR", "vin"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			resp := srv.DoRequest("PUT", "/api/v1/driver/me/vehicle", token, tc.body)
			assertErrorCode(t, resp, tc.wantStatus, tc.wantCode)
			body := decodeJSONBody(t, resp)
			errObj, _ := body["error"].(map[string]any)
			msg, _ := errObj["message"].(string)
			if !strings.Contains(strings.ToLower(msg), strings.ToLower(tc.wantMsg)) {
				t.Fatalf("message = %q, want it to mention %q", msg, tc.wantMsg)
			}
		})
	}

	// Malformed JSON and trailing data are 400 BAD_REQUEST.
	for _, raw := range []string{`{"make":`, `{"make":"Toyota"} trailing`} {
		resp := doRawRequest(t, srv, "PUT", "/api/v1/driver/me/vehicle", token, raw, nil)
		assertErrorCode(t, resp, http.StatusBadRequest, "BAD_REQUEST")
	}

	// GET still returns null: none of the rejected writes created a row.
	empty := srv.DoRequest("GET", "/api/v1/driver/me/vehicle", token, nil)
	empty.AssertStatus(t, http.StatusOK)
	if v, ok := decodeJSONBody(t, empty)["vehicle"]; !ok || v != nil {
		t.Fatalf("rejected writes created a vehicle: %s", empty.Body)
	}

	// Boundary valid values: 64-rune unicode field, min/max years and every
	// allowed vehicle type all succeed.
	types := []string{"sedan", "suv", "hatchback", "van", "premium", "motorcycle", "bicycle"}
	expectedVersion := 0
	for i, vt := range types {
		year := currentYear + 1
		if i == 0 {
			year = 1980
		}
		body := baseBody(map[string]any{
			"make":         strings.Repeat("é", 64),
			"model":        "M",
			"color":        "C",
			"plate_number": "P",
			"year":         year,
			"vehicle_type": vt,
		})
		if expectedVersion > 0 {
			body["expected_version"] = expectedVersion
		}
		resp := srv.DoRequest("PUT", "/api/v1/driver/me/vehicle", token, body)
		resp.AssertStatus(t, http.StatusOK)
		expectedVersion++
		resp.AssertJSONHas(t, "vehicle.version", float64(expectedVersion))
		resp.AssertJSONHas(t, "vehicle.vehicle_type", vt)
		resp.AssertJSONHas(t, "vehicle.year", float64(year))
	}
}

func TestDriverVehicleAuthAndErrors(t *testing.T) {
	srv := newDriverVehicleServer(t)
	driverToken, _ := registerVehicleDriver(t, srv, "vehicle.auth.driver@test.com", "+12000006003")
	riderToken, _ := registerVehicleRider(t, srv, "vehicle.auth.rider@test.com", "+12000006004")

	// 401 unauthenticated.
	srv.DoRequest("GET", "/api/v1/driver/me/vehicle", "", nil).AssertStatus(t, http.StatusUnauthorized)
	srv.DoRequest("PUT", "/api/v1/driver/me/vehicle", "", validVehicleBody()).AssertStatus(t, http.StatusUnauthorized)

	// 403 non-driver role.
	riderGet := srv.DoRequest("GET", "/api/v1/driver/me/vehicle", riderToken, nil)
	riderGet.AssertStatus(t, http.StatusForbidden)
	riderPut := srv.DoRequest("PUT", "/api/v1/driver/me/vehicle", riderToken, validVehicleBody())
	riderPut.AssertStatus(t, http.StatusForbidden)

	// 404 driver-role user without a driver profile record.
	mail := "vehicle.auth.noprofile@test.com"
	registerToken, userID := registerVehicleRider(t, srv, mail, "+12000006005")
	user, err := srv.UserRepo.FindByID(userID)
	if err != nil {
		t.Fatalf("load user: %v", err)
	}
	user.Role = "driver"
	if err := srv.UserRepo.UpdateUser(user); err != nil {
		t.Fatalf("update user role: %v", err)
	}
	_ = registerToken
	noProfileToken, _ := loginOn(t, srv, mail)
	noProfileGet := srv.DoRequest("GET", "/api/v1/driver/me/vehicle", noProfileToken, nil)
	assertErrorCode(t, noProfileGet, http.StatusNotFound, "NOT_FOUND")
	noProfilePut := srv.DoRequest("PUT", "/api/v1/driver/me/vehicle", noProfileToken, validVehicleBody())
	assertErrorCode(t, noProfilePut, http.StatusNotFound, "NOT_FOUND")

	// 500 repository outage on GET and PUT, without leaking the internal cause.
	srv.DriverVehicleRepo.SetFailNext(errors.New("vehicle db down"))
	outageGet := srv.DoRequest("GET", "/api/v1/driver/me/vehicle", driverToken, nil)
	assertErrorCode(t, outageGet, http.StatusInternalServerError, "INTERNAL")
	if strings.Contains(string(outageGet.Body), "vehicle db down") {
		t.Fatalf("GET leaked internal cause: %s", outageGet.Body)
	}
	srv.DriverVehicleRepo.SetFailNext(errors.New("vehicle db down"))
	outagePut := srv.DoRequest("PUT", "/api/v1/driver/me/vehicle", driverToken, validVehicleBody())
	assertErrorCode(t, outagePut, http.StatusInternalServerError, "INTERNAL")
	if strings.Contains(string(outagePut.Body), "vehicle db down") {
		t.Fatalf("PUT leaked internal cause: %s", outagePut.Body)
	}
}

func TestDriverVehicleIsScopedToAuthenticatedDriver(t *testing.T) {
	srv := newDriverVehicleServer(t)
	tokenA, idA := registerVehicleDriver(t, srv, "vehicle.scope.a@test.com", "+12000006006")
	tokenB, idB := registerVehicleDriver(t, srv, "vehicle.scope.b@test.com", "+12000006007")

	aSave := srv.DoRequest("PUT", "/api/v1/driver/me/vehicle", tokenA, validVehicleBody())
	aSave.AssertStatus(t, http.StatusOK)
	aSave.AssertJSONHas(t, "vehicle.driver_id", idA)

	bEmpty := srv.DoRequest("GET", "/api/v1/driver/me/vehicle", tokenB, nil)
	bEmpty.AssertStatus(t, http.StatusOK)
	if v, ok := decodeJSONBody(t, bEmpty)["vehicle"]; !ok || v != nil {
		t.Fatalf("driver B saw another driver's vehicle: %s", bEmpty.Body)
	}
	bSave := srv.DoRequest("PUT", "/api/v1/driver/me/vehicle", tokenB, map[string]any{
		"make": "Kia", "model": "Rio", "color": "Gris", "year": 2019,
		"plate_number": "B222222", "vehicle_type": "hatchback",
	})
	bSave.AssertStatus(t, http.StatusOK)
	bSave.AssertJSONHas(t, "vehicle.driver_id", idB)
	bSave.AssertJSONHas(t, "vehicle.version", float64(1))

	aAfter := srv.DoRequest("GET", "/api/v1/driver/me/vehicle", tokenA, nil)
	aAfter.AssertStatus(t, http.StatusOK)
	aAfter.AssertJSONHas(t, "vehicle.driver_id", idA)
	aAfter.AssertJSONHas(t, "vehicle.make", "Toyota")
	aAfter.AssertJSONHas(t, "vehicle.version", float64(1))
}

func TestDriverVehicleStubRemovedButDocumentsStubRemains(t *testing.T) {
	srv := newDriverVehicleServer(t)
	token, _ := registerVehicleDriver(t, srv, "vehicle.stub.driver@test.com", "+12000006008")

	// The vehicle routes no longer return the payment stub payload.
	resp := srv.DoRequest("GET", "/api/v1/driver/me/vehicle", token, nil)
	resp.AssertStatus(t, http.StatusOK)
	resp.AssertJSONMissing(t, "status")
	resp.AssertJSONMissing(t, "message")

	// Unrelated driver document stubs stay untouched.
	docs := srv.DoRequest("GET", "/api/v1/driver/me/documents", token, nil)
	docs.AssertStatus(t, http.StatusOK)
	docs.AssertJSONHas(t, "status", "stub")
	docs.AssertJSONHas(t, "message", "Payment integration pending")
}
