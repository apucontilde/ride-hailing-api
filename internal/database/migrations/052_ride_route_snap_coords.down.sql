-- 052_ride_route_snap_coords.down.sql
--
-- Documentation only: the embedded migration chain executes only *.up.sql and
-- the project uses the fresh-start schema policy. This file records the inverse
-- shape for readers; it is not applied by the migrator.

DROP TRIGGER IF EXISTS trg_ride_stops_destination_snap_mirror ON ride_stops;
DROP TRIGGER IF EXISTS trg_rides_destination_snap_mirror ON rides;
DROP FUNCTION IF EXISTS ride_destination_snap_mirror_check();

ALTER TABLE ride_stops
    DROP CONSTRAINT IF EXISTS ride_stops_snapped_lng_check,
    DROP CONSTRAINT IF EXISTS ride_stops_snapped_lat_check,
    DROP CONSTRAINT IF EXISTS ride_stops_snapped_pair_check,
    DROP COLUMN IF EXISTS snapped_lng,
    DROP COLUMN IF EXISTS snapped_lat;

ALTER TABLE rides
    DROP CONSTRAINT IF EXISTS rides_dropoff_snapped_lng_check,
    DROP CONSTRAINT IF EXISTS rides_dropoff_snapped_lat_check,
    DROP CONSTRAINT IF EXISTS rides_dropoff_snapped_pair_check,
    DROP CONSTRAINT IF EXISTS rides_pickup_snapped_lng_check,
    DROP CONSTRAINT IF EXISTS rides_pickup_snapped_lat_check,
    DROP CONSTRAINT IF EXISTS rides_pickup_snapped_pair_check,
    DROP COLUMN IF EXISTS dropoff_snapped_lng,
    DROP COLUMN IF EXISTS dropoff_snapped_lat,
    DROP COLUMN IF EXISTS pickup_snapped_lng,
    DROP COLUMN IF EXISTS pickup_snapped_lat;
