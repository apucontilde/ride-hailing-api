-- 054_turn_restrictions.up.sql
--
-- Right-of-way stage 02 (api_plans/02_[routing]_turn_restrictions.md):
-- OSM via-node turn restrictions scoped to a routing region.
--
-- Fresh-start additive schema. Edge ids are road_network_edges_pgr.id
-- (osm2pgrouting ways.gid); via node is road_network_vertices_pgr.id
-- (osm2pgrouting ways_vertices_pgr.id). The composite FKs keep a region's
-- restrictions tied to that region's own road network rows, so the importer's
-- region wipe MUST delete road_turn_restrictions before edges and vertices.
--
-- Only via-node restrictions are stored (from way + via node + to way).
-- Kind 'no' forbids one transition; kind 'only' forbids every other exit from
-- that approach at the via node. Multiple rows (including multiple only_* rows
-- for one approach) are allowed; duplicate rows are idempotent at load.

CREATE TABLE IF NOT EXISTS road_turn_restrictions (
    region_id    TEXT NOT NULL,
    id           BIGSERIAL NOT NULL,
    from_edge_id BIGINT NOT NULL,
    via_node_id  BIGINT NOT NULL,
    to_edge_id   BIGINT NOT NULL,
    kind         TEXT NOT NULL CHECK (kind IN ('no', 'only')),
    manoeuvre    TEXT,
    PRIMARY KEY (region_id, id),
    FOREIGN KEY (region_id, from_edge_id) REFERENCES road_network_edges_pgr (region_id, id),
    FOREIGN KEY (region_id, via_node_id)  REFERENCES road_network_vertices_pgr (region_id, id),
    FOREIGN KEY (region_id, to_edge_id)   REFERENCES road_network_edges_pgr (region_id, id)
);

CREATE INDEX IF NOT EXISTS rn_turn_restrictions_via
    ON road_turn_restrictions (region_id, via_node_id);

CREATE INDEX IF NOT EXISTS rn_turn_restrictions_from
    ON road_turn_restrictions (region_id, from_edge_id);
