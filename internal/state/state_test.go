package state

import "testing"

func TestParseBackendAcceptsOnlyMemoryAndPostgres(t *testing.T) {
	cases := []struct {
		raw     string
		want    string
		wantErr bool
	}{
		{"", BackendMemory, false},
		{"memory", BackendMemory, false},
		{" MEMORY ", BackendMemory, false},
		{"postgres", BackendPostgres, false},
		{" Postgres ", BackendPostgres, false},
		{"shared", "", true},
		{"single", "", true},
		{"single-instance", "", true},
		{"redis", "", true},
	}
	for _, tc := range cases {
		t.Run(tc.raw, func(t *testing.T) {
			got, err := ParseBackend(tc.raw)
			if (err != nil) != tc.wantErr {
				t.Fatalf("ParseBackend(%q) error = %v, wantErr=%v", tc.raw, err, tc.wantErr)
			}
			if got != tc.want {
				t.Errorf("ParseBackend(%q) = %q, want %q", tc.raw, got, tc.want)
			}
		})
	}
}
