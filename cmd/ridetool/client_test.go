package main

import (
	"bytes"
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestParseLatLng(t *testing.T) {
	lat, lng, err := ParseLatLng(" 9.9333 , -84.0833 ")
	if err != nil {
		t.Fatalf("ParseLatLng valid: %v", err)
	}
	if lat != 9.9333 || lng != -84.0833 {
		t.Fatalf("got %v,%v", lat, lng)
	}
	if got := FormatLatLng(lat, lng); got != "9.9333,-84.0833" {
		t.Fatalf("FormatLatLng = %q", got)
	}

	bad := []string{
		"",
		"9.9",
		"a,-84",
		"9.9,b",
		"91,0",
		"-91,0",
		"0,181",
		"0,-181",
		"NaN,0",
		"Inf,0",
	}
	for _, raw := range bad {
		if _, _, err := ParseLatLng(raw); err == nil {
			t.Errorf("ParseLatLng(%q) expected error", raw)
		}
	}
}

func TestStatusHelpers(t *testing.T) {
	for from, want := range map[string]string{
		StatusPending:       StatusAccepted,
		StatusAccepted:      StatusDriverArrived,
		StatusDriverArrived: StatusInProgress,
		StatusInProgress:    StatusCompleted,
	} {
		got, ok := NextStatus(from)
		if !ok || got != want {
			t.Errorf("NextStatus(%s) = %q,%v want %q", from, got, ok, want)
		}
	}
	for _, terminal := range []string{StatusCompleted, StatusCancelled, StatusNoDriverAvailable} {
		if !IsTerminalStatus(terminal) {
			t.Errorf("%s should be terminal", terminal)
		}
		if _, ok := NextStatus(terminal); ok {
			t.Errorf("terminal %s has a next status", terminal)
		}
	}

	if _, err := ParseStepTarget("bogus"); err == nil || !strings.Contains(err.Error(), "invalid --to status") {
		t.Fatalf("ParseStepTarget bogus err = %v", err)
	}
	if got, err := ParseStepTarget(" completed "); err != nil || got != "completed" {
		t.Fatalf("ParseStepTarget completed = %q, %v", got, err)
	}
	if got := FormatTransition("pending", "accepted", "driver"); got != "pending → accepted (driver)" {
		t.Fatalf("FormatTransition = %q", got)
	}
	if got := FormatRideStatus("rider", nil); got != "no current ride (rider)" {
		t.Fatalf("FormatRideStatus nil = %q", got)
	}
	if got := FormatRideStatus("driver", &Ride{ID: "r1", Status: StatusAccepted}); got != "ride r1: accepted" {
		t.Fatalf("FormatRideStatus = %q", got)
	}
}

func TestParseCommand(t *testing.T) {
	tests := []struct {
		args    []string
		cmd     string
		restLen int
		wantErr bool
	}{
		{args: []string{"status", "--ride", "x"}, cmd: "status", restLen: 2},
		{args: []string{"step", "--to", "completed"}, cmd: "step", restLen: 2},
		{args: []string{"driver", "online", "--at", "1,2"}, cmd: "driver online", restLen: 2},
		{args: []string{"online"}, cmd: "driver online", restLen: 0},
		{args: []string{"ride", "request", "--from", "1,2"}, cmd: "ride request", restLen: 2},
		{args: []string{"request"}, cmd: "ride request", restLen: 0},
		{args: []string{"--help"}, cmd: "help"},
		{args: nil, wantErr: true},
		{args: []string{"driver"}, wantErr: true},
		{args: []string{"ride", "cancel"}, wantErr: true},
	}
	for _, tc := range tests {
		cmd, rest, err := parseCommand(tc.args)
		if tc.wantErr {
			if err == nil {
				t.Errorf("parseCommand(%v) expected error", tc.args)
			}
			continue
		}
		if err != nil {
			t.Errorf("parseCommand(%v): %v", tc.args, err)
			continue
		}
		if cmd != tc.cmd || len(rest) != tc.restLen {
			t.Errorf("parseCommand(%v) = %q rest=%v, want %q len=%d", tc.args, cmd, rest, tc.cmd, tc.restLen)
		}
	}
}

func TestNewClientValidation(t *testing.T) {
	for _, raw := range []string{"", "localhost:8080", "ftp://localhost", "http://"} {
		if _, err := NewClient(raw, nil); err == nil {
			t.Errorf("NewClient(%q) expected error", raw)
		}
	}
	c, err := NewClient("http://localhost:8080///", nil)
	if err != nil {
		t.Fatal(err)
	}
	if c.BaseURL != "http://localhost:8080" {
		t.Fatalf("BaseURL = %q", c.BaseURL)
	}
}

func TestClientLoginAndRoleInference(t *testing.T) {
	fake := newFakeAPI(t)
	ctx := context.Background()
	c, err := NewClient(fake.URL(), nil)
	if err != nil {
		t.Fatal(err)
	}

	login, err := c.Login(ctx, "driver1@test.com", testPassword)
	if err != nil {
		t.Fatalf("login: %v", err)
	}
	if login.User.Role != "driver" || c.Token != testDriverToken {
		t.Fatalf("login result role=%q tokenSet=%v", login.User.Role, c.Token != "")
	}
	role, err := c.InferRole(ctx)
	if err != nil || role != "driver" {
		t.Fatalf("InferRole driver = %q, %v", role, err)
	}

	riderClient, _ := NewClient(fake.URL(), nil)
	riderClient.Token = testRiderToken
	role, err = riderClient.InferRole(ctx)
	if err != nil || role != "rider" {
		t.Fatalf("InferRole rider = %q, %v", role, err)
	}

	badClient, _ := NewClient(fake.URL(), nil)
	badClient.Token = "nope"
	if _, err := badClient.InferRole(ctx); err == nil || !strings.Contains(err.Error(), "401") {
		t.Fatalf("InferRole bad token err = %v", err)
	}
}

func TestClientLoginErrors(t *testing.T) {
	fake := newFakeAPI(t)
	ctx := context.Background()
	c, _ := NewClient(fake.URL(), nil)

	if _, err := c.Login(ctx, "", testPassword); err == nil || !strings.Contains(err.Error(), "missing email") {
		t.Fatalf("missing email err = %v", err)
	}
	if _, err := c.Login(ctx, "driver1@test.com", ""); err == nil || !strings.Contains(err.Error(), "missing password") {
		t.Fatalf("missing password err = %v", err)
	}
	if len(fake.requestsCopy()) != 0 {
		t.Fatalf("missing credential checks should not hit the API, got %v", fake.requestsCopy())
	}

	_, err := c.Login(ctx, "driver1@test.com", "wrong-password-value")
	if err == nil {
		t.Fatal("expected login error")
	}
	var apiErr *APIError
	if !errors.As(err, &apiErr) {
		t.Fatalf("expected APIError, got %T: %v", err, err)
	}
	if apiErr.StatusCode != http.StatusUnauthorized || apiErr.Code != "UNAUTHORIZED" || apiErr.Message != "invalid credentials" {
		t.Fatalf("APIError = %+v", apiErr)
	}
	if !strings.Contains(err.Error(), "invalid credentials") {
		t.Fatalf("error missing API message: %v", err)
	}
	if strings.Contains(err.Error(), "wrong-password-value") {
		t.Fatalf("error leaked password: %v", err)
	}
}

func TestAPIErrorMappingAndRedaction(t *testing.T) {
	fake := newFakeAPI(t)
	ctx := context.Background()
	c, _ := NewClient(fake.URL(), nil)
	c.Token = testDriverToken
	path := "/api/v1/driver/rides/" + testRideID

	fake.forceError(http.MethodGet, path, http.StatusConflict, "CONFLICT", "ride is locked")
	_, err := c.GetRide(ctx, "driver", testRideID)
	var apiErr *APIError
	if !errors.As(err, &apiErr) {
		t.Fatalf("expected APIError, got %T: %v", err, err)
	}
	if apiErr.StatusCode != 409 || apiErr.Code != "CONFLICT" || apiErr.Message != "ride is locked" {
		t.Fatalf("APIError = %+v", apiErr)
	}
	if !strings.Contains(err.Error(), "API error 409 CONFLICT: ride is locked") {
		t.Fatalf("error string = %v", err)
	}

	fake.forceError(http.MethodGet, path, http.StatusInternalServerError, "INTERNAL", "echo "+testDriverToken)
	_, err = c.GetRide(ctx, "driver", testRideID)
	if err == nil {
		t.Fatal("expected error")
	}
	if strings.Contains(err.Error(), testDriverToken) {
		t.Fatalf("token leaked in error: %v", err)
	}
	if !strings.Contains(err.Error(), "***") {
		t.Fatalf("expected redaction marker: %v", err)
	}

	plain := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.Contains(r.URL.Path, "/rides/current") {
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte("not-json"))
			return
		}
		w.WriteHeader(http.StatusBadGateway)
		_, _ = w.Write([]byte("  upstream exploded  \n"))
	}))
	defer plain.Close()
	pc, _ := NewClient(plain.URL, nil)
	pc.Token = testDriverToken
	if _, err := pc.CurrentRide(ctx, "driver"); err == nil || !strings.Contains(err.Error(), "invalid JSON response") {
		t.Fatalf("malformed JSON err = %v", err)
	}
	if _, err := pc.GetRide(ctx, "driver", "x"); err == nil || !strings.Contains(err.Error(), "upstream exploded") {
		t.Fatalf("non-JSON API error = %v", err)
	}
}

func TestWebSocketURL(t *testing.T) {
	got, err := WebSocketURL("http://localhost:8080/", testDriverToken)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(got, "ws://localhost:8080/ws?access_token=") {
		t.Fatalf("ws URL = %q", got)
	}
	if !strings.Contains(got, testDriverToken) {
		t.Fatalf("ws URL missing token query param: %q", got)
	}
	got, err = WebSocketURL("https://api.example.com/prefix", "a+b/c")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(got, "wss://api.example.com/prefix/ws?access_token=") || strings.Contains(got, "a+b/c") {
		t.Fatalf("wss URL = %q", got)
	}
	if _, err := WebSocketURL("http://localhost:8080", ""); err == nil {
		t.Fatal("expected error without token")
	}
	if _, err := WebSocketURL("ftp://localhost:8080", "tok"); err == nil {
		t.Fatal("expected error for bad scheme")
	}
}

func TestHoldDriverSocketSendsPingsAndStopsOnCancel(t *testing.T) {
	fake := newFakeAPI(t)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	var out bytes.Buffer
	done := make(chan error, 1)
	go func() {
		done <- HoldDriverSocket(ctx, fake.URL(), testDriverToken, 5*time.Millisecond, &out)
	}()

	deadline := time.Now().Add(3 * time.Second)
	for {
		connects, pings := fake.wsCounts()
		if connects >= 1 && pings >= 2 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("socket did not connect/ping in time (connects=%d pings=%d)", connects, pings)
		}
		time.Sleep(5 * time.Millisecond)
	}
	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("HoldDriverSocket returned %v", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("HoldDriverSocket did not stop on cancel")
	}
	if !strings.Contains(out.String(), "driver socket connected") {
		t.Fatalf("output = %q", out.String())
	}
	if strings.Contains(out.String(), testDriverToken) {
		t.Fatalf("output leaked token: %q", out.String())
	}

	// Bad credentials must fail honestly and never echo the token.
	const badToken = "bad-token-SECRET-999"
	var badOut bytes.Buffer
	err := HoldDriverSocket(context.Background(), fake.URL(), badToken, time.Second, &badOut)
	if err == nil {
		t.Fatal("expected websocket dial failure")
	}
	if strings.Contains(err.Error(), badToken) || strings.Contains(badOut.String(), badToken) {
		t.Fatalf("bad token leaked: err=%v out=%q", err, badOut.String())
	}
}
