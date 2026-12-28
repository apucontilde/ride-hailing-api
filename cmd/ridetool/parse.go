package main

import (
	"fmt"
	"math"
	"strconv"
	"strings"
)

// Ride statuses as defined by the backend state machine
// (internal/service/ride.go validTransitions).
const (
	StatusPending           = "pending"
	StatusAccepted          = "accepted"
	StatusDriverArrived     = "driver_arrived"
	StatusInProgress        = "in_progress"
	StatusCompleted         = "completed"
	StatusCancelled         = "cancelled"
	StatusNoDriverAvailable = "no_driver_available"
)

// rideStatusOrder maps the forward driver path onto increasing ranks. Terminal
// non-completed statuses (cancelled/no_driver_available) are deliberately not
// ranked: they cannot be reached by walking forward and must be handled as
// terminal.
var rideStatusOrder = map[string]int{
	StatusPending:       0,
	StatusAccepted:      1,
	StatusDriverArrived: 2,
	StatusInProgress:    3,
	StatusCompleted:     4,
}

// StatusOrder returns the forward rank of a status.
func StatusOrder(status string) (int, bool) {
	order, ok := rideStatusOrder[status]
	return order, ok
}

// IsTerminalStatus reports whether no outgoing transition exists.
func IsTerminalStatus(status string) bool {
	switch status {
	case StatusCompleted, StatusCancelled, StatusNoDriverAvailable:
		return true
	default:
		return false
	}
}

// NextStatus is the single next edge on the driver companion path. The
// accepted -> driver_arrived edge is server-owned (geofence); NextStatus still
// names it so --to walking can include it.
func NextStatus(current string) (string, bool) {
	switch current {
	case StatusPending:
		return StatusAccepted, true
	case StatusAccepted:
		return StatusDriverArrived, true
	case StatusDriverArrived:
		return StatusInProgress, true
	case StatusInProgress:
		return StatusCompleted, true
	default:
		return "", false
	}
}

// ParseStepTarget validates the --to value for step/drive.
func ParseStepTarget(raw string) (string, error) {
	target := strings.TrimSpace(raw)
	switch target {
	case StatusAccepted, StatusDriverArrived, StatusInProgress, StatusCompleted:
		return target, nil
	default:
		return "", fmt.Errorf("invalid --to status %q: must be one of accepted, driver_arrived, in_progress, completed", raw)
	}
}

// FormatTransition renders one confirmed server transition.
func FormatTransition(from, to, actor string) string {
	return fmt.Sprintf("%s → %s (%s)", from, to, actor)
}

// FormatRideStatus renders a status command answer. A nil ride is the honest
// API answer {"ride": null}; it is not an error for a status read.
func FormatRideStatus(role string, ride *Ride) string {
	if ride == nil {
		if role != "" {
			return fmt.Sprintf("no current ride (%s)", role)
		}
		return "no current ride"
	}
	return fmt.Sprintf("ride %s: %s", ride.ID, ride.Status)
}

// ParseLatLng parses a "lat,lng" pair and range-checks it.
func ParseLatLng(raw string) (float64, float64, error) {
	parts := strings.Split(strings.TrimSpace(raw), ",")
	if len(parts) != 2 {
		return 0, 0, fmt.Errorf("invalid coordinates %q: expected lat,lng", raw)
	}
	lat, err := strconv.ParseFloat(strings.TrimSpace(parts[0]), 64)
	if err != nil {
		return 0, 0, fmt.Errorf("invalid latitude in %q: %v", raw, err)
	}
	lng, err := strconv.ParseFloat(strings.TrimSpace(parts[1]), 64)
	if err != nil {
		return 0, 0, fmt.Errorf("invalid longitude in %q: %v", raw, err)
	}
	if math.IsNaN(lat) || math.IsInf(lat, 0) || lat < -90 || lat > 90 {
		return 0, 0, fmt.Errorf("invalid coordinates %q: latitude must be between -90 and 90", raw)
	}
	if math.IsNaN(lng) || math.IsInf(lng, 0) || lng < -180 || lng > 180 {
		return 0, 0, fmt.Errorf("invalid coordinates %q: longitude must be between -180 and 180", raw)
	}
	return lat, lng, nil
}

// FormatLatLng renders coordinates without losing precision or adding zeros.
func FormatLatLng(lat, lng float64) string {
	return fmt.Sprintf("%s,%s",
		strconv.FormatFloat(lat, 'f', -1, 64),
		strconv.FormatFloat(lng, 'f', -1, 64))
}

// parseCommand splits the command path from its flags. Both the two-word forms
// ("driver online", "ride request") and their short single-word forms are
// accepted. Flags always follow the command.
func parseCommand(args []string) (command string, rest []string, err error) {
	if len(args) == 0 {
		return "", nil, fmt.Errorf("missing command (commands: status, step, drive, driver online, ride request, cancel)")
	}
	switch args[0] {
	case "-h", "--help", "help":
		return "help", nil, nil
	case "driver":
		if len(args) < 2 || args[1] != "online" {
			return "", nil, fmt.Errorf("unknown command %q (did you mean: driver online?)", strings.Join(args, " "))
		}
		return "driver online", args[2:], nil
	case "online":
		return "driver online", args[1:], nil
	case "ride":
		if len(args) < 2 || args[1] != "request" {
			return "", nil, fmt.Errorf("unknown command %q (did you mean: ride request?)", strings.Join(args, " "))
		}
		return "ride request", args[2:], nil
	case "request":
		return "ride request", args[1:], nil
	default:
		return args[0], args[1:], nil
	}
}
