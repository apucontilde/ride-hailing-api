-- 050_driver_vehicle_details.up.sql
-- Driver self-service vehicle details: optimistic concurrency version and one
-- active vehicle per driver (api_plans/[vehicles]_driver_vehicle_details.md).
--
-- Fresh-start schema policy: append-only migration with no legacy data
-- backfill. Seed rows already have one active vehicle per driver. The partial
-- unique index below is the final guard for the invariant going forward.
--
-- Dirty local data conflict: if a pre-existing local database already has
-- more than one `is_active = TRUE` row for the same driver, creating
-- ux_driver_vehicles_one_active fails with SQLSTATE 23505 and leaves the
-- migration unapplied. Resolve the duplicate active rows by hand (keep one
-- active row per driver; deactivate or delete the extras) before re-running
-- migrations. No production database exists, so there is no automated repair.

ALTER TABLE driver_vehicles
    ADD COLUMN IF NOT EXISTS version BIGINT NOT NULL DEFAULT 1;

CREATE UNIQUE INDEX IF NOT EXISTS ux_driver_vehicles_one_active
    ON driver_vehicles(driver_id)
    WHERE is_active;
