-- Documentation only: the migration runner executes only *.up.sql (see
-- internal/database/migrate.go). Kept alongside for the record of how to roll
-- back 050 by hand. Dropping the partial unique index removes the active-row
-- invariant and dropping `version` removes optimistic concurrency; existing
-- driver_vehicles rows remain intact.
DROP INDEX IF EXISTS ux_driver_vehicles_one_active;
ALTER TABLE driver_vehicles DROP COLUMN IF EXISTS version;
