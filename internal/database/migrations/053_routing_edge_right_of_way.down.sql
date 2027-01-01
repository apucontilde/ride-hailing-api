-- 053_routing_edge_right_of_way.down.sql
--
-- Documentation only: the embedded migration chain executes only *.up.sql and
-- the project uses the fresh-start schema policy. This file records the inverse
-- shape for readers; it is not applied by the migrator.

ALTER TABLE road_network_edges_pgr
    DROP CONSTRAINT IF EXISTS road_network_edges_pgr_road_class_check,
    DROP CONSTRAINT IF EXISTS road_network_edges_pgr_oneway_check,
    DROP COLUMN IF EXISTS max_speed_kmh,
    DROP COLUMN IF EXISTS osm_way_id,
    DROP COLUMN IF EXISTS road_class,
    DROP COLUMN IF EXISTS highway_type,
    DROP COLUMN IF EXISTS oneway;
