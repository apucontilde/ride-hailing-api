package main

import (
	"bytes"
	"strings"
	"testing"
)

const syntheticRestrictionsXML = `<?xml version="1.0" encoding="UTF-8"?>
<osm version="0.6">
  <node id="100" lat="10.0" lon="10.0"/>
  <way id="10"><nd ref="1"/><nd ref="100"/></way>
  <way id="20"><nd ref="100"/><nd ref="2"/></way>
  <relation id="1001">
    <member type="way" ref="10" role="from"/>
    <member type="node" ref="100" role="via"/>
    <member type="way" ref="20" role="to"/>
    <tag k="type" v="restriction"/>
    <tag k="restriction" v="no_left_turn"/>
  </relation>
  <relation id="1002">
    <member type="way" ref="10" role="from"/>
    <member type="way" ref="30" role="via"/>
    <member type="way" ref="20" role="to"/>
    <tag k="type" v="restriction"/>
    <tag k="restriction" v="no_right_turn"/>
  </relation>
  <relation id="1003">
    <member type="way" ref="10" role="from"/>
    <member type="node" ref="100" role="via"/>
    <member type="way" ref="20" role="to"/>
    <tag k="type" v="restriction"/>
    <tag k="restriction" v="no_left_turn"/>
    <tag k="restriction:conditional" v="no_left_turn @ (Mo-Fr 07:00-09:00)"/>
  </relation>
  <relation id="1004">
    <member type="way" ref="10" role="from"/>
    <member type="node" ref="100" role="via"/>
    <member type="way" ref="20" role="to"/>
    <tag k="type" v="restriction"/>
    <tag k="restriction" v="no_left_turn"/>
    <tag k="except" v="bicycle;motorcar"/>
  </relation>
  <relation id="1005">
    <member type="way" ref="10" role="from"/>
    <member type="node" ref="100" role="via"/>
    <member type="way" ref="20" role="to"/>
    <tag k="type" v="restriction"/>
    <tag k="restriction" v="no_weird_turn"/>
  </relation>
  <relation id="1006">
    <member type="way" ref="10" role="from"/>
    <member type="node" ref="100" role="via"/>
    <member type="way" ref="20" role="to"/>
    <tag k="type" v="restriction"/>
    <tag k="restriction" v="no_left_turn"/>
  </relation>
  <relation id="1007">
    <member type="way" ref="20" role="from"/>
    <member type="node" ref="100" role="via"/>
    <member type="way" ref="10" role="to"/>
    <tag k="type" v="restriction"/>
    <tag k="restriction" v="only_straight_on"/>
    <tag k="except" v="bicycle"/>
  </relation>
  <relation id="1008">
    <member type="way" ref="40" role="from"/>
    <member type="node" ref="100" role="via"/>
    <member type="way" ref="50" role="to"/>
    <tag k="type" v="restriction"/>
    <tag k="restriction" v="only_right_turn"/>
  </relation>
  <relation id="1009">
    <member type="way" ref="60" role="from"/>
    <member type="node" ref="100" role="via"/>
    <member type="way" ref="20" role="to"/>
    <tag k="type" v="restriction"/>
    <tag k="restriction" v="no_left_turn"/>
  </relation>
  <relation id="1010">
    <member type="way" ref="10" role="from"/>
    <member type="node" ref="999" role="via"/>
    <member type="way" ref="20" role="to"/>
    <tag k="type" v="restriction"/>
    <tag k="restriction" v="no_left_turn"/>
  </relation>
  <relation id="1011">
    <member type="way" ref="10" role="from"/>
    <member type="node" ref="100" role="via"/>
    <member type="way" ref="999" role="to"/>
    <tag k="type" v="restriction"/>
    <tag k="restriction" v="no_left_turn"/>
  </relation>
  <relation id="1012">
    <member type="node" ref="100" role="via"/>
    <tag k="type" v="restriction"/>
    <tag k="restriction" v="no_left_turn"/>
  </relation>
  <relation id="2000">
    <member type="way" ref="10" role="outer"/>
    <tag k="type" v="multipolygon"/>
  </relation>
</osm>`

func syntheticResolverData() resolverData {
	return resolverData{
		VerticesByOSM: map[int64]int64{100: 2},
		EdgesByOSMWay: map[int64][]edgeCandidate{
			10: {{EdgeID: 501, Source: 1, Target: 2}},
			20: {{EdgeID: 502, Source: 2, Target: 3}},
			40: {{EdgeID: 600, Source: 7, Target: 8}, {EdgeID: 601, Source: 2, Target: 9}},
			50: {{EdgeID: 701, Source: 2, Target: 6}},
			60: {{EdgeID: 801, Source: 1, Target: 2}, {EdgeID: 802, Source: 2, Target: 3}},
		},
	}
}

func TestParseAndResolveRestrictionsFixture(t *testing.T) {
	parsed, err := parseRestrictions(strings.NewReader(syntheticRestrictionsXML))
	if err != nil {
		t.Fatalf("parseRestrictions: %v", err)
	}
	if parsed.Read != 12 {
		t.Fatalf("relations read = %d, want 12 type=restriction relations", parsed.Read)
	}
	wantParseSkipped := map[string]int{
		"way-via":           1,
		"conditional":       1,
		"except":            1,
		"unknown-manoeuvre": 1,
		"missing-from-to":   1,
	}
	for reason, want := range wantParseSkipped {
		if got := parsed.Skipped[reason]; got != want {
			t.Errorf("parse skipped[%s] = %d, want %d (all=%v)", reason, got, want, parsed.Skipped)
		}
	}

	resolved := resolveRestrictions(parsed.Restrictions, syntheticResolverData())
	wantResolved := []resolvedRestriction{
		{FromEdgeID: 501, ViaNodeID: 2, ToEdgeID: 502, Kind: "no", Manoeuvre: "no_left_turn"},
		// 1006 duplicates 1001 after resolution -> skipped duplicate.
		{FromEdgeID: 502, ViaNodeID: 2, ToEdgeID: 501, Kind: "only", Manoeuvre: "only_straight_on"},
		// split OSM way 40 -> pick the incident pgr edge 601, not 600.
		{FromEdgeID: 601, ViaNodeID: 2, ToEdgeID: 701, Kind: "only", Manoeuvre: "only_right_turn"},
	}
	if len(resolved.Resolved) != len(wantResolved) {
		t.Fatalf("resolved = %+v, want %d rows %+v", resolved.Resolved, len(wantResolved), wantResolved)
	}
	for i, want := range wantResolved {
		if resolved.Resolved[i] != want {
			t.Errorf("resolved[%d] = %+v, want %+v", i, resolved.Resolved[i], want)
		}
	}
	wantResolveSkipped := map[string]int{
		"duplicate":      1,
		"ambiguous-from": 1,
		"missing-via":    1,
		"missing-to":     1,
	}
	for reason, want := range wantResolveSkipped {
		if got := resolved.Skipped[reason]; got != want {
			t.Errorf("resolve skipped[%s] = %d, want %d (all=%v)", reason, got, want, resolved.Skipped)
		}
	}
}

func TestParseRestrictionsExceptAndConditionalPolicy(t *testing.T) {
	cases := []struct {
		name string
		tags string
		want string
	}{
		{"motorcar_except", `<tag k="except" v="motorcar"/>`, "except"},
		{"motor_vehicle_except", `<tag k="except" v="bicycle; motor_vehicle"/>`, "except"},
		{"psv_except_per_policy", `<tag k="except" v="psv"/>`, "except"},
		{"bicycle_only_kept", `<tag k="except" v="bicycle"/>`, ""},
		{"conditional_variant", `<tag k="restriction:motorcar:conditional" v="no_left_turn @ (22:00-06:00)"/>`, "conditional"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			xml := `<osm><relation id="1"><member type="way" ref="10" role="from"/><member type="node" ref="100" role="via"/><member type="way" ref="20" role="to"/><tag k="type" v="restriction"/><tag k="restriction" v="no_left_turn"/>` + tc.tags + `</relation></osm>`
			parsed, err := parseRestrictions(strings.NewReader(xml))
			if err != nil {
				t.Fatalf("parseRestrictions: %v", err)
			}
			if tc.want == "" {
				if len(parsed.Restrictions) != 1 {
					t.Fatalf("restrictions = %+v, want 1 kept relation", parsed.Restrictions)
				}
				if parsed.Skipped["except"] != 0 || parsed.Skipped["conditional"] != 0 {
					t.Fatalf("unexpected skips: %v", parsed.Skipped)
				}
				return
			}
			if len(parsed.Restrictions) != 0 {
				t.Fatalf("restrictions = %+v, want skipped %s", parsed.Restrictions, tc.want)
			}
			if parsed.Skipped[tc.want] != 1 {
				t.Fatalf("skipped = %v, want %s=1", parsed.Skipped, tc.want)
			}
		})
	}
}

func TestPrintReportZeroIsLoudButValid(t *testing.T) {
	var buf bytes.Buffer
	printReport(&buf, "cr-sj", 0, 0, map[string]int{"way-via": 2})
	out := buf.String()
	if !strings.Contains(out, "relations read=0 resolved=0 inserted=0") {
		t.Fatalf("report = %q, want read/resolved/inserted counts", out)
	}
	if !strings.Contains(out, "way-via=2") {
		t.Fatalf("report = %q, want skipped reasons", out)
	}
	if !strings.Contains(out, "WARNING") || !strings.Contains(out, "ZERO turn restrictions") {
		t.Fatalf("report = %q, want loud zero-restriction warning", out)
	}
}
