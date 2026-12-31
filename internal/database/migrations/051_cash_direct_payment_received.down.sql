-- 051_cash_direct_payment_received.down.sql
--
-- Documentation only: the embedded migration chain executes only *.up.sql and
-- the project uses the fresh-start schema policy. This file records the
-- inverse shape for readers; it is not applied by the migrator.
--
-- Note: restoring the pre-051 status CHECK requires no 'confirmed' rows.

ALTER TABLE driver_earnings
    DROP CONSTRAINT IF EXISTS driver_earnings_status_check;
ALTER TABLE driver_earnings
    ADD CONSTRAINT driver_earnings_status_check
        CHECK (status IN ('available', 'pending', 'paid', 'failed', 'reversed'));
ALTER TABLE driver_earnings
    DROP CONSTRAINT IF EXISTS driver_earnings_settlement_type_check;
ALTER TABLE driver_earnings
    DROP COLUMN IF EXISTS settlement_type;

ALTER TABLE rides
    DROP CONSTRAINT IF EXISTS rides_cash_no_payment_method_check;
ALTER TABLE rides
    DROP CONSTRAINT IF EXISTS rides_payment_method_type_check;
ALTER TABLE rides
    DROP COLUMN IF EXISTS payment_method_type;
