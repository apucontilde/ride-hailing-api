package main

import (
	"bytes"
	"context"
	"strings"
	"testing"
	"time"
)

func assertNoLeak(t *testing.T, text string, secrets ...string) {
	t.Helper()
	for _, secret := range secrets {
		if secret != "" && strings.Contains(text, secret) {
			t.Fatalf("secret leaked in output/error: %q", text)
		}
	}
}

func TestHelp(t *testing.T) {
	ctx := context.Background()
	out, _, err := executeCmd(t, ctx, []string{"--help"}, nil, time.Millisecond)
	if err != nil {
		t.Fatalf("--help error: %v", err)
	}
	for _, want := range []string{"step", "drive", "driver online", "ride request", "cancel", "RIDETOOL_API"} {
		if !strings.Contains(out, want) {
			t.Errorf("usage missing %q", want)
		}
	}
	out, _, err = executeCmd(t, ctx, []string{"step", "--help"}, nil, time.Millisecond)
	if err != nil || !strings.Contains(out, "status") {
		t.Fatalf("step --help = %q, %v", out, err)
	}
}

func TestBadArgs(t *testing.T) {
	ctx := context.Background()
	tests := []struct {
		name    string
		args    []string
		wantErr string
	}{
		{name: "no_command", args: nil, wantErr: "missing command"},
		{name: "unknown_command", args: []string{"bogus"}, wantErr: "unknown command"},
		{name: "driver_without_online", args: []string{"driver"}, wantErr: "driver online"},
		{name: "ride_without_request", args: []string{"ride"}, wantErr: "ride request"},
		{name: "bad_role", args: []string{"status", "--role", "admin", "--token", "t", "--api", "http://127.0.0.1:1"}, wantErr: "invalid --role"},
		{name: "bad_to_status", args: []string{"step", "--to", "weird", "--token", "t", "--api", "http://127.0.0.1:1"}, wantErr: "invalid --to status"},
		{name: "zero_timeout", args: []string{"step", "--timeout", "0s", "--token", "t"}, wantErr: "--timeout must be greater than zero"},
		{name: "negative_timeout", args: []string{"step", "--timeout", "-1s", "--token", "t"}, wantErr: "--timeout must be greater than zero"},
		{name: "unknown_flag", args: []string{"step", "--bogus"}, wantErr: "flag provided but not defined"},
		{name: "extra_argument", args: []string{"step", "extra", "--token", "t"}, wantErr: "unexpected argument"},
		{name: "negative_delay", args: []string{"drive", "--delay", "-1s", "--token", "t"}, wantErr: "--delay must not be negative"},
		{name: "request_missing_from", args: []string{"ride", "request", "--token", "t", "--to", "1,2"}, wantErr: "--from lat,lng is required"},
		{name: "request_missing_to", args: []string{"ride", "request", "--token", "t", "--from", "1,2"}, wantErr: "--to lat,lng is required"},
		{name: "request_bad_from", args: []string{"ride", "request", "--token", "t", "--from", "bad", "--to", "1,2"}, wantErr: "--from: invalid coordinates"},
		{name: "request_bad_to", args: []string{"ride", "request", "--token", "t", "--from", "1,2", "--to", "91,2"}, wantErr: "--to: invalid coordinates"},
		{name: "cancel_missing_as", args: []string{"cancel", "--token", "t"}, wantErr: "--as rider|driver is required"},
		{name: "cancel_bad_as", args: []string{"cancel", "--token", "t", "--as", "admin"}, wantErr: "invalid --as"},
		{name: "online_bad_at", args: []string{"driver", "online", "--token", "t", "--at", "bad"}, wantErr: "invalid coordinates"},
		{name: "missing_email", args: []string{"status"}, wantErr: "missing email"},
		{name: "missing_password", args: []string{"status", "--email", "rider1@test.com"}, wantErr: "missing password"},
		{name: "bad_api_scheme", args: []string{"status", "--api", "ftp://localhost:8080", "--token", "t"}, wantErr: "invalid API base URL"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			out, _, err := executeCmd(t, ctx, tc.args, nil, time.Millisecond)
			if err == nil {
				t.Fatalf("expected error, got output %q", out)
			}
			if !strings.Contains(err.Error(), tc.wantErr) {
				t.Fatalf("error = %q, want substring %q", err.Error(), tc.wantErr)
			}
			if out != "" {
				t.Fatalf("unexpected stdout on bad args: %q", out)
			}
		})
	}
}

func TestStatusCommand(t *testing.T) {
	ctx := context.Background()

	t.Run("rider_login_infers_role", func(t *testing.T) {
		fake := newFakeAPI(t)
		fake.setRide(StatusAccepted)
		out, _, err := executeCmd(t, ctx, []string{
			"status", "--api", fake.URL(), "--email", "rider1@test.com", "--password", testPassword,
		}, nil, time.Millisecond)
		if err != nil {
			t.Fatalf("status error: %v", err)
		}
		want := "ride " + testRideID + ": accepted\n"
		if out != want {
			t.Fatalf("output = %q, want %q", out, want)
		}
		requests := strings.Join(fake.requestsCopy(), "\n")
		if !strings.Contains(requests, "GET /api/v1/rides/current") {
			t.Fatalf("rider status did not use rider current endpoint:\n%s", requests)
		}
		if strings.Contains(requests, "/driver/") {
			t.Fatalf("rider status touched a driver endpoint:\n%s", requests)
		}
		assertNoLeak(t, out+errString(err), testPassword, testRiderToken)
	})

	t.Run("driver_login_infers_role", func(t *testing.T) {
		fake := newFakeAPI(t)
		fake.setRide(StatusInProgress)
		out, _, err := executeCmd(t, ctx, []string{
			"status", "--api", fake.URL(), "--email", "driver1@test.com", "--password", testPassword,
		}, nil, time.Millisecond)
		if err != nil {
			t.Fatalf("status error: %v", err)
		}
		want := "ride " + testRideID + ": in_progress\n"
		if out != want {
			t.Fatalf("output = %q, want %q", out, want)
		}
		requests := strings.Join(fake.requestsCopy(), "\n")
		if !strings.Contains(requests, "GET /api/v1/driver/rides/current") {
			t.Fatalf("driver status did not use driver current endpoint:\n%s", requests)
		}
	})

	t.Run("null_ride_is_honest_not_error", func(t *testing.T) {
		fake := newFakeAPI(t)
		fake.clearRide()
		out, _, err := executeCmd(t, ctx, []string{
			"status", "--api", fake.URL(), "--token", testRiderToken,
		}, nil, time.Millisecond)
		if err != nil {
			t.Fatalf("status null ride error: %v", err)
		}
		if out != "no current ride (rider)\n" {
			t.Fatalf("output = %q", out)
		}
		requests := strings.Join(fake.requestsCopy(), "\n")
		if !strings.Contains(requests, "GET /api/v1/driver/me") || !strings.Contains(requests, "GET /api/v1/rider/me") {
			t.Fatalf("token role inference probes missing:\n%s", requests)
		}
	})

	t.Run("ride_flag_uses_role_endpoint", func(t *testing.T) {
		fake := newFakeAPI(t)
		fake.setRideID("custom-ride-id")
		fake.setRide(StatusCompleted)
		out, _, err := executeCmd(t, ctx, []string{
			"status", "--api", fake.URL(), "--token", testDriverToken, "--role", "driver", "--ride", "custom-ride-id",
		}, nil, time.Millisecond)
		if err != nil {
			t.Fatalf("status error: %v", err)
		}
		if out != "ride custom-ride-id: completed\n" {
			t.Fatalf("output = %q", out)
		}
		requests := strings.Join(fake.requestsCopy(), "\n")
		if !strings.Contains(requests, "GET /api/v1/driver/rides/custom-ride-id") {
			t.Fatalf("expected driver by-id read:\n%s", requests)
		}
	})

	t.Run("role_mismatch_with_login", func(t *testing.T) {
		fake := newFakeAPI(t)
		_, _, err := executeCmd(t, ctx, []string{
			"status", "--api", fake.URL(), "--email", "driver1@test.com", "--password", testPassword, "--role", "rider",
		}, nil, time.Millisecond)
		if err == nil || !strings.Contains(err.Error(), `requires "rider"`) {
			t.Fatalf("error = %v", err)
		}
		requests := strings.Join(fake.requestsCopy(), "\n")
		if strings.Contains(requests, "/rides/current") {
			t.Fatalf("role mismatch still loaded a ride:\n%s", requests)
		}
	})

	t.Run("env_credentials_and_api", func(t *testing.T) {
		fake := newFakeAPI(t)
		fake.setRide(StatusDriverArrived)
		out, _, err := executeCmd(t, ctx, []string{"status"}, map[string]string{
			"RIDETOOL_API":      fake.URL(),
			"RIDETOOL_EMAIL":    "rider1@test.com",
			"RIDETOOL_PASSWORD": testPassword,
		}, time.Millisecond)
		if err != nil {
			t.Fatalf("env status error: %v", err)
		}
		if out != "ride "+testRideID+": driver_arrived\n" {
			t.Fatalf("output = %q", out)
		}
		assertNoLeak(t, out, testPassword, testRiderToken)
	})
}

func errString(err error) string {
	if err == nil {
		return ""
	}
	return err.Error()
}

func TestDriverOnlineCommand(t *testing.T) {
	ctx := context.Background()

	t.Run("no_hold_pushes_status_and_location_with_driver_aliases", func(t *testing.T) {
		fake := newFakeAPI(t)
		out, _, err := executeCmd(t, ctx, []string{
			"driver", "online", "--api", fake.URL(),
			"--driver-email", "driver1@test.com", "--driver-password", testPassword,
			"--at", "9.9,-84.1", "--no-hold",
		}, nil, time.Millisecond)
		if err != nil {
			t.Fatalf("driver online error: %v", err)
		}
		if out != "driver online: status=online location=9.9,-84.1\n" {
			t.Fatalf("output = %q", out)
		}
		fixes := fake.fixesCopy()
		if len(fixes) != 1 || fixes[0].Lat != 9.9 || fixes[0].Lng != -84.1 {
			t.Fatalf("fixes = %+v", fixes)
		}
		requests := strings.Join(fake.requestsCopy(), "\n")
		if !strings.Contains(requests, "PUT /api/v1/driver/me/status") {
			t.Fatalf("missing online status write:\n%s", requests)
		}
		if connects, _ := fake.wsCounts(); connects != 0 {
			t.Fatalf("--no-hold opened %d sockets", connects)
		}
		assertNoLeak(t, out+errString(err), testPassword, testDriverToken)
	})

	t.Run("once_alias_default_location_and_env_token", func(t *testing.T) {
		fake := newFakeAPI(t)
		out, _, err := executeCmd(t, ctx, []string{
			"online", "--api", fake.URL(), "--once",
		}, map[string]string{"RIDETOOL_TOKEN": testDriverToken}, time.Millisecond)
		if err != nil {
			t.Fatalf("online error: %v", err)
		}
		if !strings.Contains(out, "location=9.9281,-84.0907") {
			t.Fatalf("output = %q, want default seed location", out)
		}
		if connects, _ := fake.wsCounts(); connects != 0 {
			t.Fatalf("--once opened %d sockets", connects)
		}
		assertNoLeak(t, out, testDriverToken)
	})

	t.Run("hold_opens_socket_pings_and_stops_on_cancel", func(t *testing.T) {
		fake := newFakeAPI(t)
		holdCtx, cancel := context.WithCancel(context.Background())
		defer cancel()
		var out bytes.Buffer
		r := &runner{
			ctx:          holdCtx,
			out:          &out,
			errOut:       &out,
			getenv:       func(string) string { return "" },
			pingInterval: 5 * time.Millisecond,
		}
		done := make(chan error, 1)
		go func() {
			done <- r.run([]string{"driver", "online", "--api", fake.URL(), "--token", testDriverToken, "--hold"})
		}()

		deadline := time.Now().Add(3 * time.Second)
		for {
			connects, pings := fake.wsCounts()
			if connects >= 1 && pings >= 2 {
				break
			}
			if time.Now().After(deadline) {
				t.Fatalf("hold socket did not connect/ping (connects=%d pings=%d)", connects, pings)
			}
			time.Sleep(5 * time.Millisecond)
		}
		cancel()
		select {
		case err := <-done:
			if err != nil {
				t.Fatalf("driver online --hold error: %v", err)
			}
		case <-time.After(3 * time.Second):
			t.Fatal("driver online --hold did not stop on cancel")
		}
		fixes := fake.fixesCopy()
		if len(fixes) < 2 {
			t.Fatalf("hold did not keep driver location fresh: %d fix(es)", len(fixes))
		}
		text := out.String()
		if !strings.Contains(text, "driver socket connected") {
			t.Fatalf("output = %q", text)
		}
		assertNoLeak(t, text, testDriverToken)
	})
}

func TestRideRequestCommand(t *testing.T) {
	ctx := context.Background()

	t.Run("explicit_fields_match_create_contract", func(t *testing.T) {
		fake := newFakeAPI(t)
		out, _, err := executeCmd(t, ctx, []string{
			"ride", "request", "--api", fake.URL(),
			"--email", "rider1@test.com", "--password", testPassword,
			"--from", "9.9333,-84.0833", "--to", "9.936,-84.05",
			"--pickup-address", "Sabana Park", "--dropoff-address", "UCR",
			"--vehicle-type", "suv",
		}, nil, time.Millisecond)
		if err != nil {
			t.Fatalf("ride request error: %v", err)
		}
		if out != "ride ride-created-1: pending\n" {
			t.Fatalf("output = %q", out)
		}
		body, req, riderLoc := fake.createSnapshot()
		if len(body) != 7 {
			t.Fatalf("create body keys = %v, want exactly 7 contract fields", body)
		}
		for _, key := range []string{
			"pickup_lat", "pickup_lng", "dropoff_lat", "dropoff_lng",
			"pickup_address", "dropoff_address", "vehicle_type",
		} {
			if _, ok := body[key]; !ok {
				t.Errorf("create body missing %q: %v", key, body)
			}
		}
		if req.PickupLat != 9.9333 || req.PickupLng != -84.0833 || req.DropoffLat != 9.936 || req.DropoffLng != -84.05 {
			t.Fatalf("create request coords = %+v", req)
		}
		if req.PickupAddress != "Sabana Park" || req.DropoffAddress != "UCR" || req.VehicleType != "suv" {
			t.Fatalf("create request = %+v", req)
		}
		if riderLoc == nil || riderLoc.Lat != 9.9333 || riderLoc.Lng != -84.0833 {
			t.Fatalf("rider location = %+v, want pickup", riderLoc)
		}
		assertNoLeak(t, out+errString(err), testPassword, testRiderToken)
	})

	t.Run("defaults", func(t *testing.T) {
		fake := newFakeAPI(t)
		out, _, err := executeCmd(t, ctx, []string{
			"request", "--api", fake.URL(), "--token", testRiderToken,
			"--from", "10,-84", "--to", "10.1,-84.1",
		}, nil, time.Millisecond)
		if err != nil {
			t.Fatalf("request error: %v", err)
		}
		if out != "ride ride-created-1: pending\n" {
			t.Fatalf("output = %q", out)
		}
		_, req, _ := fake.createSnapshot()
		if req.PickupAddress != "Ridertool Pickup" || req.DropoffAddress != "Ridertool Destination" || req.VehicleType != "sedan" {
			t.Fatalf("default request = %+v", req)
		}
	})
}

func TestCancelCommand(t *testing.T) {
	ctx := context.Background()

	t.Run("rider_current_ride", func(t *testing.T) {
		fake := newFakeAPI(t)
		fake.setRide(StatusAccepted)
		out, _, err := executeCmd(t, ctx, []string{
			"cancel", "--api", fake.URL(), "--as", "rider", "--token", testRiderToken,
		}, nil, time.Millisecond)
		if err != nil {
			t.Fatalf("cancel error: %v", err)
		}
		if out != "accepted → cancelled (rider)\n" {
			t.Fatalf("output = %q", out)
		}
		if got := fake.status(); got != StatusCancelled {
			t.Fatalf("status = %q", got)
		}
		_, cancels := fake.counts()
		if cancels != 1 {
			t.Fatalf("cancel calls = %d", cancels)
		}
		requests := strings.Join(fake.requestsCopy(), "\n")
		if !strings.Contains(requests, "POST /api/v1/rides/"+testRideID+"/cancel") {
			t.Fatalf("missing rider cancel path:\n%s", requests)
		}
		if strings.Contains(requests, "/driver/") {
			t.Fatalf("rider cancel used driver path:\n%s", requests)
		}
	})

	t.Run("driver_with_ride_id", func(t *testing.T) {
		fake := newFakeAPI(t)
		fake.setRide(StatusDriverArrived)
		out, _, err := executeCmd(t, ctx, []string{
			"cancel", "--api", fake.URL(), "--as", "driver", "--ride", testRideID, "--token", testDriverToken,
		}, nil, time.Millisecond)
		if err != nil {
			t.Fatalf("cancel error: %v", err)
		}
		if out != "driver_arrived → cancelled (driver)\n" {
			t.Fatalf("output = %q", out)
		}
		requests := strings.Join(fake.requestsCopy(), "\n")
		if !strings.Contains(requests, "POST /api/v1/driver/rides/"+testRideID+"/cancel") {
			t.Fatalf("missing driver cancel path:\n%s", requests)
		}
	})

	t.Run("already_cancelled_is_noop", func(t *testing.T) {
		fake := newFakeAPI(t)
		fake.setRide(StatusCancelled)
		out, _, err := executeCmd(t, ctx, []string{
			"cancel", "--api", fake.URL(), "--as", "rider", "--ride", testRideID, "--token", testRiderToken,
		}, nil, time.Millisecond)
		if err != nil {
			t.Fatalf("already cancelled cancel error: %v", err)
		}
		if !strings.Contains(out, "already cancelled") {
			t.Fatalf("output = %q", out)
		}
		if _, cancels := fake.counts(); cancels != 0 {
			t.Fatalf("cancel endpoint called %d times", cancels)
		}
	})

	t.Run("no_current_ride", func(t *testing.T) {
		fake := newFakeAPI(t)
		fake.clearRide()
		_, _, err := executeCmd(t, ctx, []string{
			"cancel", "--api", fake.URL(), "--as", "driver", "--token", testDriverToken,
		}, nil, time.Millisecond)
		if err == nil || !strings.Contains(err.Error(), "no current ride") {
			t.Fatalf("error = %v", err)
		}
	})

	t.Run("backend_409_error_is_surfaced", func(t *testing.T) {
		fake := newFakeAPI(t)
		fake.setRide(StatusInProgress)
		out, _, err := executeCmd(t, ctx, []string{
			"cancel", "--api", fake.URL(), "--as", "rider", "--ride", testRideID,
			"--email", "rider1@test.com", "--password", testPassword,
		}, nil, time.Millisecond)
		if err == nil {
			t.Fatal("expected backend error")
		}
		if !strings.Contains(err.Error(), "API error 409 CONFLICT: ride can no longer be cancelled") {
			t.Fatalf("error = %v", err)
		}
		if out != "" {
			t.Fatalf("output = %q", out)
		}
		assertNoLeak(t, out+err.Error(), testPassword, testRiderToken)
	})

	t.Run("login_role_mismatch", func(t *testing.T) {
		fake := newFakeAPI(t)
		_, _, err := executeCmd(t, ctx, []string{
			"cancel", "--api", fake.URL(), "--as", "rider",
			"--email", "driver1@test.com", "--password", testPassword,
		}, nil, time.Millisecond)
		if err == nil || !strings.Contains(err.Error(), `requires "rider"`) {
			t.Fatalf("error = %v", err)
		}
		if _, cancels := fake.counts(); cancels != 0 {
			t.Fatalf("cancel calls = %d", cancels)
		}
	})
}

func TestAPIErrorSurfacingAndNoLeak(t *testing.T) {
	ctx := context.Background()

	t.Run("step_api_error_message_and_no_secrets", func(t *testing.T) {
		fake := newFakeAPI(t)
		fake.setRide(StatusPending)
		fake.forceError("POST", "/api/v1/driver/rides/"+testRideID+"/accept",
			409, "CONFLICT", "ride already accepted")
		out, _, err := executeCmd(t, ctx, []string{
			"step", "--api", fake.URL(), "--email", "driver1@test.com", "--password", testPassword,
			"--ride", testRideID,
		}, nil, time.Millisecond)
		if err == nil {
			t.Fatal("expected accept error")
		}
		for _, want := range []string{"409", "CONFLICT", "ride already accepted"} {
			if !strings.Contains(err.Error(), want) {
				t.Fatalf("error %q missing %q", err.Error(), want)
			}
		}
		if out != "" {
			t.Fatalf("output = %q", out)
		}
		assertNoLeak(t, out+err.Error(), testPassword, testDriverToken)
	})

	t.Run("api_message_echoing_token_is_redacted", func(t *testing.T) {
		fake := newFakeAPI(t)
		fake.forceError("GET", "/api/v1/driver/rides/current",
			500, "INTERNAL", "debug echo "+testDriverToken)
		out, _, err := executeCmd(t, ctx, []string{
			"status", "--api", fake.URL(), "--email", "driver1@test.com", "--password", testPassword,
		}, nil, time.Millisecond)
		if err == nil {
			t.Fatal("expected API error")
		}
		if strings.Contains(err.Error(), testDriverToken) {
			t.Fatalf("token leaked: %v", err)
		}
		if !strings.Contains(err.Error(), "***") {
			t.Fatalf("expected redaction marker: %v", err)
		}
		assertNoLeak(t, out+err.Error(), testPassword)
	})
}
