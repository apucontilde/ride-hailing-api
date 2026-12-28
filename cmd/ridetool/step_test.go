package main

import (
	"bytes"
	"context"
	"strings"
	"testing"
	"time"
)

func executeCmd(t *testing.T, ctx context.Context, args []string, env map[string]string, poll time.Duration) (stdout, stderr string, err error) {
	t.Helper()
	out, errOut := &bytes.Buffer{}, &bytes.Buffer{}
	r := &runner{
		ctx:          ctx,
		out:          out,
		errOut:       errOut,
		getenv:       func(k string) string { return env[k] },
		pollInterval: poll,
	}
	err = r.run(args)
	return out.String(), errOut.String(), err
}

func TestStepOneEdgeTransitions(t *testing.T) {
	ctx := context.Background()
	cases := []struct {
		name        string
		status      string
		useCurrent  bool
		wantStatus  string
		wantOutput  string
		wantUpdates []string
		wantAccepts int
	}{
		{
			name:        "pending_to_accepted",
			status:      StatusPending,
			useCurrent:  true,
			wantStatus:  StatusAccepted,
			wantOutput:  "pending → accepted (driver)\n",
			wantAccepts: 1,
		},
		{
			name:        "driver_arrived_to_in_progress",
			status:      StatusDriverArrived,
			wantStatus:  StatusInProgress,
			wantOutput:  "driver_arrived → in_progress (driver)\n",
			wantUpdates: []string{StatusInProgress},
		},
		{
			name:        "in_progress_to_completed",
			status:      StatusInProgress,
			wantStatus:  StatusCompleted,
			wantOutput:  "in_progress → completed (driver)\n",
			wantUpdates: []string{StatusCompleted},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			fake := newFakeAPI(t)
			fake.setRide(tc.status)
			args := []string{"step", "--api", fake.URL(), "--token", testDriverToken}
			if !tc.useCurrent {
				args = append(args, "--ride", testRideID)
			}
			out, _, err := executeCmd(t, ctx, args, nil, time.Millisecond)
			if err != nil {
				t.Fatalf("step error: %v", err)
			}
			if out != tc.wantOutput {
				t.Fatalf("output = %q, want %q", out, tc.wantOutput)
			}
			if got := fake.status(); got != tc.wantStatus {
				t.Fatalf("status = %q, want %q", got, tc.wantStatus)
			}
			accepts, cancels := fake.counts()
			if accepts != tc.wantAccepts || cancels != 0 {
				t.Fatalf("accepts=%d cancels=%d, want accepts=%d", accepts, cancels, tc.wantAccepts)
			}
			updates := fake.statusUpdatesCopy()
			if strings.Join(updates, ",") != strings.Join(tc.wantUpdates, ",") {
				t.Fatalf("status updates = %v, want %v", updates, tc.wantUpdates)
			}
			requests := strings.Join(fake.requestsCopy(), "\n")
			if strings.Contains(requests, "arrive") || strings.Contains(requests, "/dev/") {
				t.Fatalf("step used a forbidden route:\n%s", requests)
			}
			if tc.useCurrent && !strings.Contains(requests, "GET /api/v1/driver/rides/current") {
				t.Fatalf("expected current-ride read, requests:\n%s", requests)
			}
		})
	}
}

func TestStepGeofencePollingSuccess(t *testing.T) {
	ctx := context.Background()
	fake := newFakeAPI(t)
	fake.setRide(StatusAccepted)
	fake.setGeofenceAfterFixes(3)

	out, _, err := executeCmd(t, ctx, []string{
		"step", "--api", fake.URL(), "--token", testDriverToken, "--ride", testRideID,
		"--timeout", "500ms",
	}, nil, 2*time.Millisecond)
	if err != nil {
		t.Fatalf("step error: %v", err)
	}
	if out != "accepted → driver_arrived (system)\n" {
		t.Fatalf("output = %q", out)
	}
	if got := fake.status(); got != StatusDriverArrived {
		t.Fatalf("status = %q", got)
	}
	if updates := fake.statusUpdatesCopy(); len(updates) != 0 {
		t.Fatalf("arrival must not use the status endpoint, updates=%v", updates)
	}
	fixes := fake.fixesCopy()
	if len(fixes) != 3 {
		t.Fatalf("fixes = %d, want 3", len(fixes))
	}
	for i, fix := range fixes {
		if fix.Lat != testPickupLat || fix.Lng != testPickupLng {
			t.Fatalf("fix %d = %+v, want pickup", i, fix)
		}
	}
	requests := strings.Join(fake.requestsCopy(), "\n")
	if strings.Contains(requests, "/status") || strings.Contains(requests, "arrive") || strings.Contains(requests, "/dev/") {
		t.Fatalf("unexpected request in geofence step:\n%s", requests)
	}
	if got := strings.Count(requests, "PUT /api/v1/geo/driver/location"); got != 3 {
		t.Fatalf("location pushes = %d, want 3\n%s", got, requests)
	}
}

func TestStepGeofenceTimeout(t *testing.T) {
	ctx := context.Background()
	fake := newFakeAPI(t)
	fake.setRide(StatusAccepted)
	fake.setGeofenceAfterFixes(0) // geofence never fires

	out, _, err := executeCmd(t, ctx, []string{
		"step", "--api", fake.URL(), "--token", testDriverToken, "--ride", testRideID,
		"--timeout", "40ms",
	}, nil, 5*time.Millisecond)
	if err == nil {
		t.Fatal("expected geofence timeout error")
	}
	msg := err.Error()
	for _, want := range []string{"geofence arrival did not fire", "still accepted", "no arrival endpoint was called"} {
		if !strings.Contains(msg, want) {
			t.Fatalf("timeout error %q missing %q", msg, want)
		}
	}
	if strings.Contains(msg, testDriverToken) {
		t.Fatalf("timeout error leaked token: %q", msg)
	}
	if out != "" {
		t.Fatalf("output = %q, want no fabricated transition", out)
	}
	if got := fake.status(); got != StatusAccepted {
		t.Fatalf("status = %q, want still accepted", got)
	}
	if len(fake.statusUpdatesCopy()) != 0 {
		t.Fatalf("status endpoint must not be called on arrival timeout")
	}
	if len(fake.fixesCopy()) == 0 {
		t.Fatal("expected at least one pickup location push before timeout")
	}
	requests := strings.Join(fake.requestsCopy(), "\n")
	if strings.Contains(requests, "arrive") || strings.Contains(requests, "/dev/") {
		t.Fatalf("forbidden route called:\n%s", requests)
	}
}

func TestStepToCompletedWalksAllEdges(t *testing.T) {
	ctx := context.Background()
	fake := newFakeAPI(t)
	fake.setRide(StatusPending)
	fake.setGeofenceAfterFixes(1)

	out, _, err := executeCmd(t, ctx, []string{
		"step", "--api", fake.URL(), "--token", testDriverToken, "--to", "completed",
		"--timeout", "500ms",
	}, nil, time.Millisecond)
	if err != nil {
		t.Fatalf("step --to completed error: %v", err)
	}
	want := strings.Join([]string{
		"pending → accepted (driver)",
		"accepted → driver_arrived (system)",
		"driver_arrived → in_progress (driver)",
		"in_progress → completed (driver)",
	}, "\n") + "\n"
	if out != want {
		t.Fatalf("output =\n%q\nwant\n%q", out, want)
	}
	if got := fake.status(); got != StatusCompleted {
		t.Fatalf("status = %q", got)
	}
	accepts, _ := fake.counts()
	if accepts != 1 {
		t.Fatalf("accepts = %d, want 1", accepts)
	}
	if got := strings.Join(fake.statusUpdatesCopy(), ","); got != "in_progress,completed" {
		t.Fatalf("status updates = %q", got)
	}
	if fixes := fake.fixesCopy(); len(fixes) != 1 {
		t.Fatalf("fixes = %d, want 1", len(fixes))
	}
}

func TestStepToFromAcceptedSkipsEarlierEdges(t *testing.T) {
	ctx := context.Background()
	fake := newFakeAPI(t)
	fake.setRide(StatusAccepted)
	fake.setGeofenceAfterFixes(1)

	out, _, err := executeCmd(t, ctx, []string{
		"step", "--api", fake.URL(), "--token", testDriverToken, "--ride", testRideID,
		"--to", "completed", "--timeout", "500ms",
	}, nil, time.Millisecond)
	if err != nil {
		t.Fatalf("step error: %v", err)
	}
	want := strings.Join([]string{
		"accepted → driver_arrived (system)",
		"driver_arrived → in_progress (driver)",
		"in_progress → completed (driver)",
	}, "\n") + "\n"
	if out != want {
		t.Fatalf("output = %q, want %q", out, want)
	}
	if got := fake.status(); got != StatusCompleted {
		t.Fatalf("status = %q", got)
	}
	if accepts, _ := fake.counts(); accepts != 0 {
		t.Fatalf("accepts = %d, want 0", accepts)
	}
}

func TestStepNoOpsAndTerminalStops(t *testing.T) {
	ctx := context.Background()

	t.Run("already_past_target", func(t *testing.T) {
		fake := newFakeAPI(t)
		fake.setRide(StatusInProgress)
		out, _, err := executeCmd(t, ctx, []string{
			"step", "--api", fake.URL(), "--token", testDriverToken, "--ride", testRideID,
			"--to", "driver_arrived",
		}, nil, time.Millisecond)
		if err != nil {
			t.Fatalf("step error: %v", err)
		}
		if !strings.Contains(out, "already in_progress") {
			t.Fatalf("output = %q", out)
		}
		if len(fake.statusUpdatesCopy()) != 0 {
			t.Fatalf("no-op step wrote status: %v", fake.statusUpdatesCopy())
		}
		accepts, _ := fake.counts()
		if accepts != 0 {
			t.Fatalf("no-op step accepted: %d", accepts)
		}
	})

	t.Run("completed_is_success_noop", func(t *testing.T) {
		fake := newFakeAPI(t)
		fake.setRide(StatusCompleted)
		out, _, err := executeCmd(t, ctx, []string{
			"step", "--api", fake.URL(), "--token", testDriverToken, "--ride", testRideID,
			"--to", "completed",
		}, nil, time.Millisecond)
		if err != nil {
			t.Fatalf("completed ride step should be a no-op success: %v", err)
		}
		if !strings.Contains(out, "already completed (terminal)") {
			t.Fatalf("output = %q", out)
		}
		if len(fake.statusUpdatesCopy()) != 0 {
			t.Fatalf("completed ride received status write: %v", fake.statusUpdatesCopy())
		}
	})

	t.Run("cancelled_is_terminal_error", func(t *testing.T) {
		fake := newFakeAPI(t)
		fake.setRide(StatusCancelled)
		out, _, err := executeCmd(t, ctx, []string{
			"step", "--api", fake.URL(), "--token", testDriverToken, "--ride", testRideID,
			"--to", "completed",
		}, nil, time.Millisecond)
		if err == nil {
			t.Fatal("expected terminal error for cancelled ride")
		}
		if !strings.Contains(err.Error(), "cancelled") || !strings.Contains(err.Error(), "terminal") {
			t.Fatalf("error = %v", err)
		}
		if strings.Contains(out, "→") {
			t.Fatalf("fabricated transition on terminal ride: %q", out)
		}
		if len(fake.statusUpdatesCopy()) != 0 {
			t.Fatalf("terminal ride received status write: %v", fake.statusUpdatesCopy())
		}
	})

	t.Run("no_driver_available_is_terminal_error", func(t *testing.T) {
		fake := newFakeAPI(t)
		fake.setRide(StatusNoDriverAvailable)
		_, _, err := executeCmd(t, ctx, []string{
			"step", "--api", fake.URL(), "--token", testDriverToken, "--ride", testRideID,
		}, nil, time.Millisecond)
		if err == nil || !strings.Contains(err.Error(), "no_driver_available") || !strings.Contains(err.Error(), "terminal") {
			t.Fatalf("error = %v", err)
		}
	})

	t.Run("no_current_ride", func(t *testing.T) {
		fake := newFakeAPI(t)
		fake.clearRide()
		_, _, err := executeCmd(t, ctx, []string{
			"step", "--api", fake.URL(), "--token", testDriverToken,
		}, nil, time.Millisecond)
		if err == nil || !strings.Contains(err.Error(), "no current ride") {
			t.Fatalf("error = %v", err)
		}
		accepts, _ := fake.counts()
		if accepts != 0 {
			t.Fatalf("accepts = %d", accepts)
		}
	})
}

func TestStepConfirmsServerState(t *testing.T) {
	ctx := context.Background()

	t.Run("accept_does_not_change_status", func(t *testing.T) {
		fake := newFakeAPI(t)
		fake.setRide(StatusPending)
		fake.setNoOpAccept(true)
		out, _, err := executeCmd(t, ctx, []string{
			"step", "--api", fake.URL(), "--token", testDriverToken, "--ride", testRideID,
		}, nil, time.Millisecond)
		if err == nil {
			t.Fatal("expected verification error")
		}
		if !strings.Contains(err.Error(), "server reports status pending") {
			t.Fatalf("error = %v", err)
		}
		if strings.Contains(out, "→") {
			t.Fatalf("fabricated transition: %q", out)
		}
	})

	t.Run("status_does_not_change", func(t *testing.T) {
		fake := newFakeAPI(t)
		fake.setRide(StatusInProgress)
		fake.setNoOpStatus(true)
		out, _, err := executeCmd(t, ctx, []string{
			"step", "--api", fake.URL(), "--token", testDriverToken, "--ride", testRideID,
		}, nil, time.Millisecond)
		if err == nil {
			t.Fatal("expected verification error")
		}
		if !strings.Contains(err.Error(), "server reports status in_progress") {
			t.Fatalf("error = %v", err)
		}
		if strings.Contains(out, "→") {
			t.Fatalf("fabricated transition: %q", out)
		}
	})
}

func TestDriveReachesCompletedFromAccepted(t *testing.T) {
	ctx := context.Background()
	fake := newFakeAPI(t)
	fake.setRide(StatusAccepted)
	fake.setGeofenceAfterFixes(1)

	out, _, err := executeCmd(t, ctx, []string{
		"drive", "--api", fake.URL(), "--token", testDriverToken,
		"--timeout", "500ms", "--delay", "1ms",
	}, nil, time.Millisecond)
	if err != nil {
		t.Fatalf("drive error: %v", err)
	}
	want := strings.Join([]string{
		"accepted → driver_arrived (system)",
		"driver_arrived → in_progress (driver)",
		"in_progress → completed (driver)",
	}, "\n") + "\n"
	if out != want {
		t.Fatalf("output = %q, want %q", out, want)
	}
	if got := fake.status(); got != StatusCompleted {
		t.Fatalf("status = %q", got)
	}
}
