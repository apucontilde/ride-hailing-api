-- Documentation only: the migration runner executes only *.up.sql (see
-- internal/database/migrate.go). Kept alongside for the record of how to roll
-- back 048 by hand. Dropping the columns removes all stop progress; ride_stops
-- rows and rides remain intact.
ALTER TABLE ride_stops DROP CONSTRAINT IF EXISTS ride_stops_destination_pending_check;
ALTER TABLE ride_stops DROP CONSTRAINT IF EXISTS ride_stops_status_passed_at_check;
ALTER TABLE ride_stops DROP COLUMN IF EXISTS passed_at;
ALTER TABLE ride_stops DROP COLUMN IF EXISTS status;
