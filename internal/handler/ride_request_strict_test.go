package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

func TestRideRequestUnmarshalRejectsUnknownFields(t *testing.T) {
	valid := `{"pickup_lat":40.71,"pickup_lng":-74.01,"dropoff_lat":40.72,"dropoff_lng":-74.02,"payment_method_type":"cash","stops":[{"kind":"stop","lat":40.715,"lng":-74.015,"address":"Mid"}]}`
	var req rideRequest
	if err := json.Unmarshal([]byte(valid), &req); err != nil {
		t.Fatalf("valid request rejected: %v", err)
	}
	if req.PickupLat == nil || req.DropoffLng == nil || !req.paymentMethodTypePresent || len(req.Stops) != 1 {
		t.Fatalf("decoded request = %+v", req)
	}

	for _, tc := range []struct {
		name string
		body string
		want string
	}{
		{
			name: "unknown top-level field",
			body: `{"pickup_lat":40.71,"pickup_lng":-74.01,"dropoff_lat":40.72,"dropoff_lng":-74.02,"rider_id":"hidden","payment_method_type":"cash"}`,
			want: "rider_id",
		},
		{
			name: "unknown stop field",
			body: `{"pickup_lat":40.71,"pickup_lng":-74.01,"dropoff_lat":40.72,"dropoff_lng":-74.02,"payment_method_type":"cash","stops":[{"lat":40.715,"lng":-74.015,"sequence":1}]}`,
			want: "sequence",
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var got rideRequest
			err := json.Unmarshal([]byte(tc.body), &got)
			if err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("err = %v, want unknown field naming %q", err, tc.want)
			}
		})
	}
}

func TestCreateRideStrictJSONHTTPContract(t *testing.T) {
	gin.SetMode(gin.TestMode)
	h := NewRideHandler(nil, nil, nil, 8)

	run := func(t *testing.T, body string) *httptest.ResponseRecorder {
		t.Helper()
		c, w := newTestContext()
		c.Request = httptest.NewRequest(http.MethodPost, "/api/v1/rides", strings.NewReader(body))
		c.Request.Header.Set("Content-Type", "application/json")
		h.CreateRide(c)
		return w
	}

	unknown := run(t, `{"pickup_lat":40.71,"pickup_lng":-74.01,"dropoff_lat":40.72,"dropoff_lng":-74.02,"payment_method_type":"cash","rider_id":"hidden"}`)
	if unknown.Code != http.StatusUnprocessableEntity {
		t.Fatalf("unknown field status = %d, want 422 (%s)", unknown.Code, unknown.Body.String())
	}
	if !strings.Contains(unknown.Body.String(), `"VALIDATION_ERROR"`) ||
		!strings.Contains(unknown.Body.String(), "rider_id") {
		t.Fatalf("unknown field body = %s", unknown.Body.String())
	}

	missing := run(t, `{"pickup_lat":40.71,"dropoff_lat":40.72,"dropoff_lng":-74.02,"payment_method_type":"cash"}`)
	if missing.Code != http.StatusUnprocessableEntity {
		t.Fatalf("missing coordinate status = %d, want 422 (%s)", missing.Code, missing.Body.String())
	}
	if !strings.Contains(missing.Body.String(), "Invalid Pickup longitude") {
		t.Fatalf("missing coordinate body = %s", missing.Body.String())
	}

	for _, tc := range []struct {
		name string
		body string
	}{
		{name: "non-object JSON", body: `"not an object"`},
		{name: "malformed JSON", body: `{"pickup_lat":`},
		{name: "field type error", body: `{"pickup_lat":"nope","pickup_lng":-74.01,"dropoff_lat":40.72,"dropoff_lng":-74.02,"payment_method_type":"cash"}`},
		{name: "trailing data", body: `{"pickup_lat":40.71,"pickup_lng":-74.01,"dropoff_lat":40.72,"dropoff_lng":-74.02,"payment_method_type":"cash"} trailing`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			w := run(t, tc.body)
			if w.Code != http.StatusBadRequest {
				t.Fatalf("status = %d, want 400 (%s)", w.Code, w.Body.String())
			}
			if !strings.Contains(w.Body.String(), `"BAD_REQUEST"`) {
				t.Fatalf("body = %s", w.Body.String())
			}
		})
	}
}
