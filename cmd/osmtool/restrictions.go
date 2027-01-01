package main

import (
	"encoding/xml"
	"fmt"
	"io"
	"sort"
	"strings"

	"github.com/jmoiron/sqlx"
	"github.com/lib/pq"
)

// rawRestriction is one normalized via-node restriction relation, still in OSM
// id space. Resolution against the imported pgr ids happens afterwards.
type rawRestriction struct {
	RelationID int64
	FromWayOSM int64
	ViaNodeOSM int64
	ToWayOSM   int64
	Kind       string
	Manoeuvre  string
}

type parsedRestrictions struct {
	Read         int
	Restrictions []rawRestriction
	Skipped      map[string]int
}

type osmRelation struct {
	ID      int64       `xml:"id,attr"`
	Members []osmMember `xml:"member"`
	Tags    []osmTag    `xml:"tag"`
}

type osmMember struct {
	Type string `xml:"type,attr"`
	Ref  int64  `xml:"ref,attr"`
	Role string `xml:"role,attr"`
}

type osmTag struct {
	K string `xml:"k,attr"`
	V string `xml:"v,attr"`
}

// knownRestrictionKinds is the closed manoeuvre whitelist. Every value maps to
// road_turn_restrictions.kind ("no" or "only"). Anything else is reported and
// skipped rather than guessed.
var knownRestrictionKinds = map[string]string{
	"no_left_turn":     "no",
	"no_right_turn":    "no",
	"no_straight_on":   "no",
	"no_u_turn":        "no",
	"no_entry":         "no",
	"no_exit":          "no",
	"only_left_turn":   "only",
	"only_right_turn":  "only",
	"only_straight_on": "only",
	"only_u_turn":      "only",
	"only_entry":       "only",
	"only_exit":        "only",
}

// parseRestrictions streams an OSM XML extract and extracts type=restriction
// relations supported by this stage (via-node from-way/to-way only). Skipped
// relations are counted by reason, never silently ignored.
func parseRestrictions(r io.Reader) (parsedRestrictions, error) {
	out := parsedRestrictions{Skipped: make(map[string]int)}
	dec := xml.NewDecoder(r)
	for {
		tok, err := dec.Token()
		if err == io.EOF {
			return out, nil
		}
		if err != nil {
			return out, fmt.Errorf("parse OSM XML: %w", err)
		}
		start, ok := tok.(xml.StartElement)
		if !ok || start.Name.Local != "relation" {
			continue
		}
		var rel osmRelation
		if err := dec.DecodeElement(&rel, &start); err != nil {
			return out, fmt.Errorf("parse OSM relation: %w", err)
		}
		tags := make(map[string]string, len(rel.Tags))
		for _, tag := range rel.Tags {
			tags[tag.K] = tag.V
		}
		if tags["type"] != "restriction" {
			continue
		}
		out.Read++

		reason, raw, ok := classifyRelation(rel, tags)
		if !ok {
			out.Skipped[reason]++
			continue
		}
		out.Restrictions = append(out.Restrictions, raw)
	}
}

func classifyRelation(rel osmRelation, tags map[string]string) (string, rawRestriction, bool) {
	if hasConditionalRestrictionTag(tags) {
		return "conditional", rawRestriction{}, false
	}
	if exceptCoversMotorVehicle(tags["except"]) {
		return "except", rawRestriction{}, false
	}

	var fromWays, toWays, viaNodes []int64
	wayVia := false
	for _, m := range rel.Members {
		switch m.Role {
		case "from":
			if m.Type == "way" {
				fromWays = append(fromWays, m.Ref)
			}
		case "to":
			if m.Type == "way" {
				toWays = append(toWays, m.Ref)
			}
		case "via":
			switch m.Type {
			case "way":
				wayVia = true
			case "node":
				viaNodes = append(viaNodes, m.Ref)
			}
		}
	}
	if wayVia {
		return "way-via", rawRestriction{}, false
	}
	if len(viaNodes) == 0 {
		return "missing-via", rawRestriction{}, false
	}
	if len(viaNodes) > 1 {
		return "multiple-via", rawRestriction{}, false
	}
	if len(fromWays) != 1 || len(toWays) != 1 {
		return "missing-from-to", rawRestriction{}, false
	}

	manoeuvre := tags["restriction"]
	if manoeuvre == "" {
		manoeuvre = tags["restriction:motorcar"]
	}
	kind, ok := knownRestrictionKinds[manoeuvre]
	if !ok {
		return "unknown-manoeuvre", rawRestriction{}, false
	}
	return "", rawRestriction{
		RelationID: rel.ID,
		FromWayOSM: fromWays[0],
		ViaNodeOSM: viaNodes[0],
		ToWayOSM:   toWays[0],
		Kind:       kind,
		Manoeuvre:  manoeuvre,
	}, true
}

func hasConditionalRestrictionTag(tags map[string]string) bool {
	for k := range tags {
		if k == "restriction:conditional" {
			return true
		}
		if strings.HasPrefix(k, "restriction:") && strings.HasSuffix(k, ":conditional") {
			return true
		}
	}
	return false
}

// exceptCoversMotorVehicle implements the car-routing policy: restrictions
// whose except list exempts motor vehicles are ignored for car routing. The
// plan's policy explicitly includes psv in this skip list.
func exceptCoversMotorVehicle(except string) bool {
	if strings.TrimSpace(except) == "" {
		return false
	}
	fields := strings.FieldsFunc(except, func(r rune) bool {
		return r == ';' || r == ',' || r == ' ' || r == '\t' || r == '\n'
	})
	for _, field := range fields {
		switch strings.ToLower(strings.TrimSpace(field)) {
		case "motorcar", "motor_vehicle", "psv":
			return true
		}
	}
	return false
}

type edgeCandidate struct {
	EdgeID int64
	Source int64
	Target int64
}

type resolverData struct {
	// VerticesByOSM maps ways_vertices_pgr.osm_id -> ways_vertices_pgr.id.
	VerticesByOSM map[int64]int64
	// EdgesByOSMWay maps ways.osm_id -> its pgr edges (ways.gid/source/target).
	EdgesByOSMWay map[int64][]edgeCandidate
}

type resolvedRestriction struct {
	FromEdgeID int64
	ViaNodeID  int64
	ToEdgeID   int64
	Kind       string
	Manoeuvre  string
}

type resolvedRestrictions struct {
	Resolved []resolvedRestriction
	Skipped  map[string]int
}

// resolveRestrictions maps raw OSM restriction relations onto pgr edge/vertex
// ids. The guided rules are:
//   - via node OSM id -> ways_vertices_pgr.id (missing -> skip missing-via);
//   - from/to way OSM id -> the unique pgr edge whose osm_id matches AND whose
//     source or target is the via pgr vertex (split OSM ways produce several
//     pgr edges; zero incident candidates -> missing-*, several -> ambiguous-*,
//     both skipped and reported, never guessed);
//   - exact duplicate (from, via, to, kind) rows are skipped as duplicate.
func resolveRestrictions(raw []rawRestriction, data resolverData) resolvedRestrictions {
	out := resolvedRestrictions{Skipped: make(map[string]int)}
	type restrictionKey struct {
		from, via, to int64
		kind          string
	}
	seen := make(map[restrictionKey]bool, len(raw))
	lookupEdge := func(wayOSM, viaID int64) (int64, string) {
		var match int64
		count := 0
		for _, cand := range data.EdgesByOSMWay[wayOSM] {
			if cand.Source == viaID || cand.Target == viaID {
				match = cand.EdgeID
				count++
			}
		}
		switch count {
		case 0:
			return 0, "missing"
		case 1:
			return match, ""
		default:
			return 0, "ambiguous"
		}
	}

	for _, r := range raw {
		viaID, ok := data.VerticesByOSM[r.ViaNodeOSM]
		if !ok {
			out.Skipped["missing-via"]++
			continue
		}
		fromID, why := lookupEdge(r.FromWayOSM, viaID)
		if why == "missing" {
			out.Skipped["missing-from"]++
			continue
		}
		if why == "ambiguous" {
			out.Skipped["ambiguous-from"]++
			continue
		}
		toID, why := lookupEdge(r.ToWayOSM, viaID)
		if why == "missing" {
			out.Skipped["missing-to"]++
			continue
		}
		if why == "ambiguous" {
			out.Skipped["ambiguous-to"]++
			continue
		}
		key := restrictionKey{from: fromID, via: viaID, to: toID, kind: r.Kind}
		if seen[key] {
			out.Skipped["duplicate"]++
			continue
		}
		seen[key] = true
		out.Resolved = append(out.Resolved, resolvedRestriction{
			FromEdgeID: fromID,
			ViaNodeID:  viaID,
			ToEdgeID:   toID,
			Kind:       r.Kind,
			Manoeuvre:  r.Manoeuvre,
		})
	}
	return out
}

func uniqueInt64s(values []int64) []int64 {
	if len(values) == 0 {
		return nil
	}
	seen := make(map[int64]bool, len(values))
	out := make([]int64, 0, len(values))
	for _, v := range values {
		if v == 0 || seen[v] {
			continue
		}
		seen[v] = true
		out = append(out, v)
	}
	sort.Slice(out, func(i, j int) bool { return out[i] < out[j] })
	return out
}

func loadResolverData(db *sqlx.DB, raw []rawRestriction) (resolverData, error) {
	wayIDs := make([]int64, 0, len(raw)*2)
	nodeIDs := make([]int64, 0, len(raw))
	for _, r := range raw {
		wayIDs = append(wayIDs, r.FromWayOSM, r.ToWayOSM)
		nodeIDs = append(nodeIDs, r.ViaNodeOSM)
	}
	wayIDs = uniqueInt64s(wayIDs)
	nodeIDs = uniqueInt64s(nodeIDs)

	data := resolverData{
		VerticesByOSM: make(map[int64]int64, len(nodeIDs)),
		EdgesByOSMWay: make(map[int64][]edgeCandidate, len(wayIDs)),
	}

	if len(nodeIDs) > 0 {
		var rows []struct {
			ID    int64 `db:"id"`
			OSMID int64 `db:"osm_id"`
		}
		query := `SELECT id, osm_id FROM ways_vertices_pgr WHERE osm_id = ANY($1) AND osm_id IS NOT NULL`
		if err := db.Select(&rows, query, pq.Array(nodeIDs)); err != nil {
			return data, fmt.Errorf("load ways_vertices_pgr osm ids (is the osm2pgrouting raw table present?): %w", err)
		}
		for _, row := range rows {
			data.VerticesByOSM[row.OSMID] = row.ID
		}
	}

	if len(wayIDs) > 0 {
		var rows []struct {
			GID    int64 `db:"gid"`
			OSMID  int64 `db:"osm_id"`
			Source int64 `db:"source"`
			Target int64 `db:"target"`
		}
		query := `
			SELECT gid, osm_id, source, target
			FROM ways
			WHERE osm_id = ANY($1)
			  AND osm_id IS NOT NULL
			  AND source IS NOT NULL
			  AND target IS NOT NULL
		`
		if err := db.Select(&rows, query, pq.Array(wayIDs)); err != nil {
			return data, fmt.Errorf("load ways osm ids (is the osm2pgrouting raw table present?): %w", err)
		}
		for _, row := range rows {
			data.EdgesByOSMWay[row.OSMID] = append(data.EdgesByOSMWay[row.OSMID], edgeCandidate{
				EdgeID: row.GID,
				Source: row.Source,
				Target: row.Target,
			})
		}
	}
	return data, nil
}

func replaceRegionRestrictions(db *sqlx.DB, regionID string, resolved []resolvedRestriction) (int, error) {
	tx, err := db.Beginx()
	if err != nil {
		return 0, fmt.Errorf("begin turn restriction transaction: %w", err)
	}
	committed := false
	defer func() {
		if !committed {
			_ = tx.Rollback()
		}
	}()

	if _, delErr := tx.Exec(`DELETE FROM road_turn_restrictions WHERE region_id = $1`, regionID); delErr != nil {
		return 0, fmt.Errorf("clear road_turn_restrictions for region %q (apply migration 054): %w", regionID, delErr)
	}
	stmt, err := tx.Preparex(`
		INSERT INTO road_turn_restrictions
			(region_id, from_edge_id, via_node_id, to_edge_id, kind, manoeuvre)
		VALUES ($1, $2, $3, $4, $5, NULLIF($6, ''))
	`)
	if err != nil {
		return 0, fmt.Errorf("prepare turn restriction insert: %w", err)
	}
	defer func() {
		_ = stmt.Close()
	}()
	for _, r := range resolved {
		if _, insErr := stmt.Exec(regionID, r.FromEdgeID, r.ViaNodeID, r.ToEdgeID, r.Kind, r.Manoeuvre); insErr != nil {
			return 0, fmt.Errorf("insert turn restriction from edge %d via %d to edge %d for region %q: %w",
				r.FromEdgeID, r.ViaNodeID, r.ToEdgeID, regionID, insErr)
		}
	}
	if commitErr := tx.Commit(); commitErr != nil {
		return 0, fmt.Errorf("commit turn restrictions for region %q: %w", regionID, commitErr)
	}
	committed = true
	return len(resolved), nil
}

func mergeCounts(a, b map[string]int) map[string]int {
	out := make(map[string]int, len(a)+len(b))
	for k, v := range a {
		out[k] += v
	}
	for k, v := range b {
		out[k] += v
	}
	return out
}

func printReport(w io.Writer, regionID string, read, inserted int, skipped map[string]int) {
	_, _ = fmt.Fprintf(w, "==> Turn restrictions for region '%s': relations read=%d resolved=%d inserted=%d\n",
		regionID, read, inserted, inserted)
	if len(skipped) > 0 {
		reasons := make([]string, 0, len(skipped))
		for reason := range skipped {
			reasons = append(reasons, reason)
		}
		sort.Strings(reasons)
		parts := make([]string, 0, len(reasons))
		for _, reason := range reasons {
			parts = append(parts, fmt.Sprintf("%s=%d", reason, skipped[reason]))
		}
		_, _ = fmt.Fprintf(w, "    skipped: %s\n", strings.Join(parts, ", "))
	}
	if inserted == 0 {
		_, _ = fmt.Fprintf(w, "    WARNING: region '%s' imported ZERO turn restrictions; the flag-on graph routes as if the region has no restrictions.\n", regionID)
	}
}
