-- 052_ride_route_snap_coords.up.sql
--
-- Persisted road-edge snapped coordinates for rides and ride stops
-- (api_plans/STATUS.md [routing]).
--
-- Every snapped coordinate is an optional nullable pair: both columns are
-- present or both are NULL, and each is range-checked. Service persistence is
-- all-or-nothing across the whole itinerary (covered non-estimate single-region
-- route), so a ride's snapped columns are either all populated or all NULL.
--
-- The destination sentinel stop mirrors rides.dropoff_snapped_lat/lng when a
-- sentinel row exists: the constraint triggers below validate that mirror at
-- commit time (deferred so the ride + stop rows can be written in either order
-- inside one transaction). The sentinel already has the 048 never-passable
-- pending constraint.

ALTER TABLE rides
    ADD COLUMN pickup_snapped_lat  DOUBLE PRECISION,
    ADD COLUMN pickup_snapped_lng  DOUBLE PRECISION,
    ADD COLUMN dropoff_snapped_lat DOUBLE PRECISION,
    ADD COLUMN dropoff_snapped_lng DOUBLE PRECISION;

ALTER TABLE rides
    ADD CONSTRAINT rides_pickup_snapped_pair_check
        CHECK ((pickup_snapped_lat IS NULL) = (pickup_snapped_lng IS NULL)),
    ADD CONSTRAINT rides_pickup_snapped_lat_check
        CHECK (pickup_snapped_lat IS NULL OR (pickup_snapped_lat >= -90 AND pickup_snapped_lat <= 90)),
    ADD CONSTRAINT rides_pickup_snapped_lng_check
        CHECK (pickup_snapped_lng IS NULL OR (pickup_snapped_lng >= -180 AND pickup_snapped_lng <= 180)),
    ADD CONSTRAINT rides_dropoff_snapped_pair_check
        CHECK ((dropoff_snapped_lat IS NULL) = (dropoff_snapped_lng IS NULL)),
    ADD CONSTRAINT rides_dropoff_snapped_lat_check
        CHECK (dropoff_snapped_lat IS NULL OR (dropoff_snapped_lat >= -90 AND dropoff_snapped_lat <= 90)),
    ADD CONSTRAINT rides_dropoff_snapped_lng_check
        CHECK (dropoff_snapped_lng IS NULL OR (dropoff_snapped_lng >= -180 AND dropoff_snapped_lng <= 180));

ALTER TABLE ride_stops
    ADD COLUMN snapped_lat DOUBLE PRECISION,
    ADD COLUMN snapped_lng DOUBLE PRECISION;

ALTER TABLE ride_stops
    ADD CONSTRAINT ride_stops_snapped_pair_check
        CHECK ((snapped_lat IS NULL) = (snapped_lng IS NULL)),
    ADD CONSTRAINT ride_stops_snapped_lat_check
        CHECK (snapped_lat IS NULL OR (snapped_lat >= -90 AND snapped_lat <= 90)),
    ADD CONSTRAINT ride_stops_snapped_lng_check
        CHECK (snapped_lng IS NULL OR (snapped_lng >= -180 AND snapped_lng <= 180));

CREATE OR REPLACE FUNCTION ride_destination_snap_mirror_check()
RETURNS TRIGGER AS $$
DECLARE
    target_ride_id UUID;
    ride_lat       DOUBLE PRECISION;
    ride_lng       DOUBLE PRECISION;
    dest_lat       DOUBLE PRECISION;
    dest_lng       DOUBLE PRECISION;
    dest_count     INTEGER;
BEGIN
    IF TG_TABLE_NAME = 'ride_stops' THEN
        IF TG_OP = 'DELETE' OR NEW.kind <> 'destination' THEN
            RETURN NULL;
        END IF;
        target_ride_id := NEW.ride_id;
    ELSE
        IF TG_OP = 'DELETE' THEN
            RETURN NULL;
        END IF;
        target_ride_id := NEW.id;
    END IF;

    SELECT dropoff_snapped_lat, dropoff_snapped_lng
      INTO ride_lat, ride_lng
      FROM rides
     WHERE id = target_ride_id;
    IF NOT FOUND THEN
        RETURN NULL;
    END IF;

    SELECT COUNT(*), MAX(snapped_lat), MAX(snapped_lng)
      INTO dest_count, dest_lat, dest_lng
      FROM ride_stops
     WHERE ride_id = target_ride_id AND kind = 'destination';

    IF dest_count = 0 THEN
        RETURN NULL;
    END IF;
    IF dest_count > 1 THEN
        RAISE EXCEPTION 'ride % has more than one destination sentinel stop', target_ride_id
            USING ERRCODE = 'check_violation';
    END IF;
    IF ride_lat IS DISTINCT FROM dest_lat OR ride_lng IS DISTINCT FROM dest_lng THEN
        RAISE EXCEPTION 'ride % destination sentinel snapped coordinates must mirror rides.dropoff_snapped_lat/lng', target_ride_id
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_rides_destination_snap_mirror ON rides;
CREATE CONSTRAINT TRIGGER trg_rides_destination_snap_mirror
    AFTER INSERT OR UPDATE OR DELETE ON rides
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION ride_destination_snap_mirror_check();

DROP TRIGGER IF EXISTS trg_ride_stops_destination_snap_mirror ON ride_stops;
CREATE CONSTRAINT TRIGGER trg_ride_stops_destination_snap_mirror
    AFTER INSERT OR UPDATE OR DELETE ON ride_stops
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION ride_destination_snap_mirror_check();
