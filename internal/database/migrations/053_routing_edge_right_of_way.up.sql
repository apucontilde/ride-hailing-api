-- 053_routing_edge_right_of_way.up.sql
--
-- Right-of-way edge attributes for the NATIVE routing engine
-- (api_plans/STATUS.md [routing], right-of-way stage 01).
--
-- road_network_edges_pgr.cost stays pure road metres: no penalty, multiplier
-- or sentinel is ever written into cost. Search weight is computed in Go from
-- these additive attributes. Fresh-start/additive schema: existing rows keep
-- zero values (oneway = 0 bidirectional, road_class = 0 default identity) so
-- flag-off routing keeps today's undirected graph and old SQL.
--
-- oneway:       0 = both directions, 1 = source -> target only,
--               -1 = target -> source only. Zero value = today's behaviour.
-- highway_type: raw OSM highway class from the osm2pgrouting configuration
--               join (e.g. motorway, primary, residential, service, path).
-- road_class:   deterministic bucket derived by scripts/import-road-network.sh
--               from highway_type (0 = default/unknown identity):
--               1 motorway/trunk, 2 primary, 3 secondary, 4 tertiary,
--               5 residential/unclassified, 6 service/living_street,
--               7 track/path/footway/cycleway/other.
-- osm_way_id:   ways.osm_id; reserved for stage 02 turn-restriction
--               resolution and traceability (no stage-01 routing consumer).
-- max_speed_kmh: optional copied OSM speed, not used by routing in stage 01.

ALTER TABLE road_network_edges_pgr
    ADD COLUMN IF NOT EXISTS oneway        SMALLINT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS highway_type  TEXT,
    ADD COLUMN IF NOT EXISTS road_class    SMALLINT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS osm_way_id    BIGINT,
    ADD COLUMN IF NOT EXISTS max_speed_kmh INTEGER;

ALTER TABLE road_network_edges_pgr
    DROP CONSTRAINT IF EXISTS road_network_edges_pgr_oneway_check,
    ADD CONSTRAINT road_network_edges_pgr_oneway_check
        CHECK (oneway IN (-1, 0, 1)),
    DROP CONSTRAINT IF EXISTS road_network_edges_pgr_road_class_check,
    ADD CONSTRAINT road_network_edges_pgr_road_class_check
        CHECK (road_class >= 0 AND road_class <= 7);
