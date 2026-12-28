package handler

import (
	"testing"
	"time"
)

func TestCardExpiryValid(t *testing.T) {
	now := time.Date(2026, time.December, 28, 12, 0, 0, 0, time.UTC)

	tests := []struct {
		name     string
		month    int
		year     int
		expected bool
	}{
		{"last month in current year (expired)", 11, 2026, false},
		{"current month is valid", 12, 2026, true},
		{"next month in future year is valid", 1, 2027, true},
		{"past year even with future-looking month", 12, 2025, false},
		{"earlier year in same month is expired", 1, 2024, false},
		{"january next year", 1, 2027, true},
		{"december next year", 12, 2027, true},
		{"month zero invalid", 0, 2027, false},
		{"month thirteen invalid", 13, 2027, false},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := CardExpiryValid(tc.month, tc.year, now); got != tc.expected {
				t.Fatalf("CardExpiryValid(%d, %d) = %v, want %v", tc.month, tc.year, got, tc.expected)
			}
		})
	}

	// Boundary: the last month of a past year is expired, and the first month
	// of the next year is valid, independent of the time of day.
	edge := time.Date(2026, time.January, 31, 23, 59, 59, 0, time.UTC)
	if CardExpiryValid(12, 2025, edge) {
		t.Fatal("December of the previous year must be expired in January")
	}
	if !CardExpiryValid(1, 2026, edge) {
		t.Fatal("January of the current year must be valid in January")
	}
}
