package repository

import (
	"strings"
	"testing"

	"ride-hailing-api/internal/model"
)

// TestStopSnapMappingMatches covers the all-or-nothing stop-snap mapping rule:
// it must cover every intermediate stop sequence exactly once, rejecting
// missing, unknown, and duplicate sequences.
func TestStopSnapMappingMatches(t *testing.T) {
	ptr := func(v float64) *float64 { return &v }
	mk := func(seqs ...int) []RideStopSnap {
		out := make([]RideStopSnap, 0, len(seqs))
		for _, seq := range seqs {
			out = append(out, RideStopSnap{Sequence: seq, SnappedLat: ptr(9.93), SnappedLng: ptr(-84.08)})
		}
		return out
	}
	cases := []struct {
		name  string
		stops []int
		snaps []RideStopSnap
		want  bool
	}{
		{"no intermediate stops and no snaps", nil, nil, true},
		{"exact one-to-one", []int{1, 2}, mk(1, 2), true},
		{"exact one-to-one out of order", []int{1, 2}, mk(2, 1), true},
		{"missing sequence", []int{1, 2}, mk(1), false},
		{"empty mapping with stops", []int{1}, nil, false},
		{"unknown sequence", []int{1}, mk(2), false},
		{"extra unknown alongside known", []int{1, 2}, mk(1, 99), false},
		{"duplicate sequence", []int{1, 2}, mk(1, 1), false},
		{"duplicate only", []int{1}, mk(1, 1), false},
		{"snaps with no stop rows", nil, mk(1), false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := stopSnapMappingMatches(tc.stops, tc.snaps); got != tc.want {
				t.Errorf("stopSnapMappingMatches(%v, %+v) = %v, want %v", tc.stops, tc.snaps, got, tc.want)
			}
		})
	}
}

// TestNormalizeDestinationChangeRejectsPlaceholderSnapPair ensures a (0,0)
// placeholder snap clears the whole itinerary snap set (all-or-nothing).
func TestNormalizeDestinationChangeRejectsPlaceholderSnapPair(t *testing.T) {
	ptr := func(v float64) *float64 { return &v }
	change := normalizeDestinationChange(DestinationChange{
		Destination:       model.RideStop{Lat: 9.95, Lng: -84.06},
		PickupSnappedLat:  ptr(9.931),
		PickupSnappedLng:  ptr(-84.081),
		DropoffSnappedLat: ptr(0),
		DropoffSnappedLng: ptr(0),
		StopSnaps: []RideStopSnap{
			{Sequence: 1, SnappedLat: ptr(9.94), SnappedLng: ptr(-84.07)},
		},
	})
	if change.PickupSnappedLat != nil || change.PickupSnappedLng != nil ||
		change.DropoffSnappedLat != nil || change.DropoffSnappedLng != nil ||
		change.StopSnaps != nil {
		t.Fatalf("placeholder snap did not clear all snaps: %+v", change)
	}
}

// TestUpdateRideStatusQuery pins the DB-free shape of the status UPDATE built by
// updateRideStatusQuery: a status WITH a timestamp column keeps the exact
// historical statement and argument order, and a status WITHOUT one omits the
// column entirely (the old Sprintf emitted `SET status=$1, =$2, ...`, which
// Postgres rejects — the no_driver_available defect).
//
// This is a shape guard, not proof the SQL executes; the DB-backed gate is
// TestRideRepoUpdateRideStatusNoDriverAvailable (integration build tag).
func TestUpdateRideStatusQuery(t *testing.T) {
	const (
		withTS = "UPDATE rides SET status=$1, %s=$2, updated_at=NOW() WHERE id=$3"
		noTS   = "UPDATE rides SET status=$1, updated_at=NOW() WHERE id=$2"
	)

	tests := []struct {
		status        string
		wantColumn    string // "" means no timestamp column
		wantQuery     string
		wantTimestamp bool
	}{
		{status: "accepted", wantColumn: "accepted_at", wantQuery: "UPDATE rides SET status=$1, accepted_at=$2, updated_at=NOW() WHERE id=$3", wantTimestamp: true},
		{status: "driver_arrived", wantColumn: "driver_arrived_at", wantQuery: "UPDATE rides SET status=$1, driver_arrived_at=$2, updated_at=NOW() WHERE id=$3", wantTimestamp: true},
		{status: "in_progress", wantColumn: "started_at", wantQuery: "UPDATE rides SET status=$1, started_at=$2, updated_at=NOW() WHERE id=$3", wantTimestamp: true},
		{status: "completed", wantColumn: "completed_at", wantQuery: "UPDATE rides SET status=$1, completed_at=$2, updated_at=NOW() WHERE id=$3", wantTimestamp: true},
		{status: "cancelled", wantColumn: "cancelled_at", wantQuery: "UPDATE rides SET status=$1, cancelled_at=$2, updated_at=NOW() WHERE id=$3", wantTimestamp: true},
		{status: "pending", wantColumn: "", wantQuery: noTS, wantTimestamp: false},
		{status: "no_driver_available", wantColumn: "", wantQuery: noTS, wantTimestamp: false},
	}

	for _, tt := range tests {
		t.Run(tt.status, func(t *testing.T) {
			if got := rideStatusTimestampColumn(tt.status); got != tt.wantColumn {
				t.Errorf("rideStatusTimestampColumn(%q) = %q, want %q", tt.status, got, tt.wantColumn)
			}

			query, withTimestamp := updateRideStatusQuery(tt.status)
			if query != tt.wantQuery {
				t.Errorf("updateRideStatusQuery(%q) query = %q, want %q", tt.status, query, tt.wantQuery)
			}
			if withTimestamp != tt.wantTimestamp {
				t.Errorf("updateRideStatusQuery(%q) withTimestamp = %v, want %v", tt.status, withTimestamp, tt.wantTimestamp)
			}

			// The defect signature: a dangling column assignment from the
			// unconditional Sprintf.
			if strings.Contains(query, ", =") || strings.Contains(query, ",=") {
				t.Errorf("query = %q contains a dangling column assignment", query)
			}
			// Never interpolate the caller-supplied status value into SQL; it
			// is always passed as $1. Check the quoted literal (the form an
			// injection/formatting bug would produce) rather than a bare
			// substring, which would collide with e.g. accepted/accepted_at.
			if strings.Contains(query, "'"+tt.status+"'") {
				t.Errorf("query = %q interpolates the status value %q", query, tt.status)
			}

			// Guard the historical statement shape too: every timestamped form
			// must be exactly the old statement.
			if tt.wantTimestamp && tt.wantColumn != "" {
				want := strings.Replace(withTS, "%s", tt.wantColumn, 1)
				if query != want {
					t.Errorf("timestamped query drifted: got %q, want %q", query, want)
				}
			}
		})
	}
}

// TestUpdateRideStatusFromQuery pins the conditional counterpart: the same
// fixed timestamp-column map plus `AND status = ANY($n)`, with the
// no-timestamp-column form preserved for no_driver_available.
func TestUpdateRideStatusFromQuery(t *testing.T) {
	query, withTimestamp := updateRideStatusFromQuery("cancelled")
	if !withTimestamp {
		t.Fatal("cancelled must use a timestamp column")
	}
	if want := "UPDATE rides SET status=$1, cancelled_at=$2, updated_at=NOW() WHERE id=$3 AND status = ANY($4)"; query != want {
		t.Errorf("query = %q, want %q", query, want)
	}
	query, withTimestamp = updateRideStatusFromQuery("no_driver_available")
	if withTimestamp {
		t.Fatal("no_driver_available must omit the timestamp column")
	}
	if want := "UPDATE rides SET status=$1, updated_at=NOW() WHERE id=$2 AND status = ANY($3)"; query != want {
		t.Errorf("query = %q, want %q", query, want)
	}
}

// TestTransitionRideStatusQuery pins the transactional conditional primitive:
// it keeps the no-timestamp-column form for no_driver_available, bumps version,
// supports the optional expected-version guard and returns the committed row.
func TestTransitionRideStatusQuery(t *testing.T) {
	query, withTimestamp := transitionRideStatusQuery("cancelled", false)
	if !withTimestamp {
		t.Fatal("cancelled must use a timestamp column")
	}
	if want := "UPDATE rides SET status=$1, cancelled_at=$2, updated_at=NOW(), version=version+1 WHERE id=$3 AND status = ANY($4) RETURNING *"; query != want {
		t.Errorf("query = %q, want %q", query, want)
	}
	query, withTimestamp = transitionRideStatusQuery("no_driver_available", true)
	if withTimestamp {
		t.Fatal("no_driver_available must omit the timestamp column")
	}
	if want := "UPDATE rides SET status=$1, updated_at=NOW(), version=version+1 WHERE id=$2 AND status = ANY($3) AND version=$4 RETURNING *"; query != want {
		t.Errorf("query = %q, want %q", query, want)
	}
	if strings.Contains(query, ", =") {
		t.Errorf("query = %q contains a dangling column assignment", query)
	}
}
