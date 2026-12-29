package tests

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"

	"ride-hailing-api/tests/testutil"
)

func rawContractRequest(t *testing.T, srv *testutil.TestServer, method, path, token, body string, headers map[string]string) (int, []byte) {
	t.Helper()
	req, err := http.NewRequest(method, srv.URL+path, bytes.NewBufferString(body))
	if err != nil {
		t.Fatalf("build request: %v", err)
	}
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("request %s %s: %v", method, path, err)
	}
	defer func() { _ = resp.Body.Close() }()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("read body: %v", err)
	}
	return resp.StatusCode, raw
}

func TestContractRequiredIdempotencyKeyEnforcedOnMoneyStateMutations(t *testing.T) {
	srv := testutil.NewStrictTestServer(t)
	defer srv.Close()
	token, riderID := cancelRegisterUser(t, srv, 3001, false)
	rideID := cancelSeedRide(t, srv, riderID)

	for _, tc := range []struct {
		name   string
		method string
		path   string
		body   string
	}{
		{"ride create", http.MethodPost, "/api/v1/rides", `{"pickup_lat":1,"pickup_lng":2,"dropoff_lat":3,"dropoff_lng":4}`},
		{"ride cancel", http.MethodPost, "/api/v1/rides/" + rideID + "/cancel", `{"reason_code":"other"}`},
		{"destination", http.MethodPut, "/api/v1/rides/" + rideID + "/destination", `{"dropoff_lat":3,"dropoff_lng":4}`},
		{"tip", http.MethodPost, "/api/v1/rides/" + rideID + "/tip", `{"amount_cents":500}`},
		{"payment method create", http.MethodPost, "/api/v1/rider/payment-methods", `{"method_type":"card","brand":"visa","last4":"4242","exp_month":12,"exp_year":2030}`},
		{"payment method delete", http.MethodDelete, "/api/v1/rider/payment-methods/11111111-1111-1111-1111-111111111111", ``},
		{"payment method default", http.MethodPut, "/api/v1/rider/payment-methods/11111111-1111-1111-1111-111111111111/default", ``},
	} {
		t.Run(tc.name+" missing key", func(t *testing.T) {
			status, raw := rawContractRequest(t, srv, tc.method, tc.path, token, tc.body, nil)
			if status != http.StatusUnprocessableEntity {
				t.Fatalf("status = %d, want 422 (body=%s)", status, raw)
			}
			var envelope struct {
				Error struct {
					Code    string `json:"code"`
					Message string `json:"message"`
				} `json:"error"`
			}
			if err := json.Unmarshal(raw, &envelope); err != nil {
				t.Fatalf("decode envelope: %v (%s)", err, raw)
			}
			if envelope.Error.Code != "VALIDATION_ERROR" || envelope.Error.Message != "Idempotency-Key header is required" {
				t.Fatalf("envelope = %+v", envelope.Error)
			}
		})
	}

	for _, bad := range []string{"has space", strings.Repeat("a", 256)} {
		status, raw := rawContractRequest(t, srv, http.MethodPost, "/api/v1/rides/"+rideID+"/cancel", token, `{"reason_code":"other"}`,
			map[string]string{"Idempotency-Key": bad})
		if status != http.StatusUnprocessableEntity {
			t.Fatalf("malformed key %q status = %d, want 422 (body=%s)", bad, status, raw)
		}
		if !strings.Contains(string(raw), "Invalid Idempotency-Key") || !strings.Contains(string(raw), "VALIDATION_ERROR") {
			t.Fatalf("malformed key %q body = %s", bad, raw)
		}
	}

	// Valid key lets the mutation run; a non-required route is unaffected until
	// its own handler validation runs (malformed body -> 400, not key error).
	status, raw := rawContractRequest(t, srv, http.MethodPost, "/api/v1/rides/"+rideID+"/cancel", token, `{"reason_code":"other"}`,
		map[string]string{"Idempotency-Key": "contract-cancel-1"})
	if status != http.StatusOK {
		t.Fatalf("valid key cancel status = %d, want 200 (body=%s)", status, raw)
	}
	status, raw = rawContractRequest(t, srv, http.MethodPost, "/api/v1/promotions/apply", token, `{`, nil)
	if status != http.StatusBadRequest {
		t.Fatalf("optional-key route status = %d, want 400 (body=%s)", status, raw)
	}
	status, raw = rawContractRequest(t, srv, http.MethodGet, "/api/v1/rides/history", token, ``, nil)
	if status != http.StatusOK {
		t.Fatalf("non-required GET status = %d, want 200 (body=%s)", status, raw)
	}
}
