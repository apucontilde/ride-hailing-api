package model

import (
	"math"
	"testing"
)

func TestValidSnappedPairRejectsPlaceholderAndInvalidPairs(t *testing.T) {
	ptr := func(v float64) *float64 { return &v }
	valid := []struct {
		name     string
		lat, lng *float64
		want     bool
	}{
		{"valid", ptr(9.931), ptr(-84.079), true},
		{"valid boundary", ptr(90), ptr(180), true},
		{"valid negative boundary", ptr(-90), ptr(-180), true},
		{"nil lat", nil, ptr(-84.079), false},
		{"nil lng", ptr(9.931), nil, false},
		{"placeholder 0,0", ptr(0), ptr(0), false},
		{"negative zero placeholder", ptr(math.Copysign(0, -1)), ptr(0), false},
		{"out of range lat", ptr(90.001), ptr(-84.079), false},
		{"out of range lng", ptr(9.931), ptr(180.001), false},
	}
	for _, tc := range valid {
		t.Run(tc.name, func(t *testing.T) {
			if got := ValidSnappedPair(tc.lat, tc.lng); got != tc.want {
				t.Errorf("ValidSnappedPair(%v, %v) = %v, want %v", tc.lat, tc.lng, got, tc.want)
			}
		})
	}
}

func TestEffectivePointFallsBackOnPlaceholderSnap(t *testing.T) {
	stop := &RideStop{
		Lat: 9.93, Lng: -84.08,
		SnappedLat: floatPtrTest(0), SnappedLng: floatPtrTest(0),
	}
	lat, lng := stop.EffectivePoint()
	if lat != 9.93 || lng != -84.08 {
		t.Fatalf("EffectivePoint placeholder fallback = (%v,%v), want raw (9.93,-84.08)", lat, lng)
	}
	stop.SnappedLat, stop.SnappedLng = floatPtrTest(9.931), floatPtrTest(-84.079)
	lat, lng = stop.EffectivePoint()
	if lat != 9.931 || lng != -84.079 {
		t.Fatalf("EffectivePoint = (%v,%v), want snapped (9.931,-84.079)", lat, lng)
	}
}

func floatPtrTest(v float64) *float64 { return &v }
