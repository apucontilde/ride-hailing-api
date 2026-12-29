-- 048_ride_stop_progress.up.sql
-- Server-authoritative pending/passed ride stop progress
-- (api_plans/[rides]_pending_stop_progress.md).
--
-- Intermediate stops (`kind='stop'`) start pending and may transition once to
-- `passed` with a `passed_at` timestamp. The destination sentinel is never part
-- of pass progression and is constrained to stay `pending` / `passed_at IS NULL`.
ALTER TABLE ride_stops
    ADD COLUMN status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'passed')),
    ADD COLUMN passed_at TIMESTAMPTZ;

ALTER TABLE ride_stops
    ADD CONSTRAINT ride_stops_status_passed_at_check
        CHECK ((status = 'passed') = (passed_at IS NOT NULL)),
    ADD CONSTRAINT ride_stops_destination_pending_check
        CHECK (kind <> 'destination' OR (status = 'pending' AND passed_at IS NULL));
