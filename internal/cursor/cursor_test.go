package cursor

import (
	"encoding/base64"
	"errors"
	"strings"
	"testing"
	"time"
)

func TestCursorRoundTripAndStableUTC(t *testing.T) {
	created := time.Date(2026, 12, 28, 10, 11, 12, 123456789, time.FixedZone("CRT", -6*3600))
	c1 := Encode(created, "11111111-1111-1111-1111-111111111111")
	c2 := Encode(created.UTC(), "11111111-1111-1111-1111-111111111111")
	if c1 != c2 {
		t.Fatalf("same instant produced different cursors: %q vs %q", c1, c2)
	}
	key, err := Decode(c1)
	if err != nil {
		t.Fatalf("Decode: %v", err)
	}
	if key == nil || !key.CreatedAt.Equal(created) || key.ID != "11111111-1111-1111-1111-111111111111" {
		t.Fatalf("decoded = %+v", key)
	}
	if key.CreatedAt.Location() != time.UTC {
		t.Fatalf("decoded time location = %v, want UTC", key.CreatedAt.Location())
	}

	empty, err := Decode("   ")
	if err != nil || empty != nil {
		t.Fatalf("empty cursor = (%v, %v), want (nil, nil)", empty, err)
	}
}

func TestCursorRejectsMalformedValues(t *testing.T) {
	now := time.Date(2026, 12, 28, 0, 0, 0, 0, time.UTC)
	valid := now.Format(time.RFC3339Nano)
	bad := []string{
		"not-base64!",
		base64.RawURLEncoding.EncodeToString([]byte("no-separator")),
		base64.RawURLEncoding.EncodeToString([]byte(valid + "|")),
		base64.RawURLEncoding.EncodeToString([]byte(valid + "|has space")),
		base64.RawURLEncoding.EncodeToString([]byte("bad-time|11111111-1111-1111-1111-111111111111")),
		base64.RawURLEncoding.EncodeToString([]byte(valid + "|" + strings.Repeat("a", MaxIDLength+1))),
		strings.Repeat("a", MaxCursorLength+1),
	}
	for _, raw := range bad {
		if key, err := Decode(raw); !errors.Is(err, ErrInvalidCursor) {
			t.Errorf("Decode(%q) = (%v, %v), want ErrInvalidCursor", raw, key, err)
		}
	}
}

func TestParseLimitDefaultsClampsAndRejects(t *testing.T) {
	cases := []struct {
		raw      string
		def, max int
		want     int
		wantErr  bool
	}{
		{"", 20, 50, 20, false},
		{"1", 20, 50, 1, false},
		{"50", 20, 50, 50, false},
		{"51", 20, 50, 50, false},
		{"500", 50, 200, 200, false},
		{"0", 20, 50, 0, true},
		{"-1", 20, 50, 0, true},
		{"abc", 20, 50, 0, true},
		{"1.5", 20, 50, 0, true},
	}
	for _, tc := range cases {
		got, err := ParseLimit(tc.raw, tc.def, tc.max)
		if (err != nil) != tc.wantErr {
			t.Errorf("ParseLimit(%q,%d,%d) err = %v, wantErr %v", tc.raw, tc.def, tc.max, err, tc.wantErr)
			continue
		}
		if tc.wantErr && !errors.Is(err, ErrInvalidLimit) {
			t.Errorf("ParseLimit(%q) error must wrap ErrInvalidLimit, got %v", tc.raw, err)
		}
		if !tc.wantErr && got != tc.want {
			t.Errorf("ParseLimit(%q,%d,%d) = %d, want %d", tc.raw, tc.def, tc.max, got, tc.want)
		}
	}
}

func TestPageMeta(t *testing.T) {
	created := time.Date(2026, 12, 28, 1, 2, 3, 0, time.UTC)
	last := PageMeta(true, created, "abc")
	if !last.HasMore || last.NextCursor == "" {
		t.Fatalf("non-final page = %+v", last)
	}
	final := PageMeta(false, created, "abc")
	if final.HasMore || final.NextCursor != "" {
		t.Fatalf("final page = %+v", final)
	}
	fromCursor := PageMetaFromCursor(last.NextCursor)
	if !fromCursor.HasMore || fromCursor.NextCursor != last.NextCursor {
		t.Fatalf("PageMetaFromCursor = %+v", fromCursor)
	}
	if empty := PageMetaFromCursor("  "); empty.HasMore || empty.NextCursor != "" {
		t.Fatalf("empty PageMetaFromCursor = %+v", empty)
	}
}
