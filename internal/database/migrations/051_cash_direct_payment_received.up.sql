-- 051_cash_direct_payment_received.up.sql
--
-- Cash ("pay the driver directly") payment method + driver payment-received
-- confirmation + earnings settlement split
-- (api_plans/STATUS.md [payments]).
--
-- Fresh-start schema policy: rides.payment_method_type is added with
-- NOT NULL DEFAULT 'cash' and rides created before this migration cannot carry
-- the truthful method snapshot. This migration is therefore guarded: it fails
-- fast with an explicit reset instruction when any existing rides row is
-- present instead of silently relabeling historical rides as cash.

DO $$
DECLARE
    existing_rides BIGINT;
BEGIN
    SELECT COUNT(*) INTO existing_rides FROM rides;
    IF existing_rides > 0 THEN
        RAISE EXCEPTION 'migration 051_cash_direct_payment_received requires a fresh local database: % existing rides row(s) would be silently relabeled. Drop and recreate the local/dev database (or reset its schema) and rerun migrations.', existing_rides;
    END IF;
END
$$;

ALTER TABLE rides
    ADD COLUMN payment_method_type TEXT NOT NULL DEFAULT 'cash'
        CONSTRAINT rides_payment_method_type_check CHECK (payment_method_type IN ('cash', 'card', 'wallet')),
    ADD CONSTRAINT rides_cash_no_payment_method_check
        CHECK (payment_method_type <> 'cash' OR payment_method_id IS NULL);

ALTER TABLE driver_earnings
    ADD COLUMN settlement_type TEXT NOT NULL DEFAULT 'platform'
        CONSTRAINT driver_earnings_settlement_type_check CHECK (settlement_type IN ('platform', 'cash'));

-- Replace migration 024's unnamed inline status CHECK with a named constraint
-- that adds the cash-only confirmed state. confirmed is valid only for a cash
-- ride_earning credit; platform credits remain available/pending/paid/failed/
-- reversed and cash ride credits move pending -> confirmed on confirmation.
ALTER TABLE driver_earnings
    DROP CONSTRAINT IF EXISTS driver_earnings_status_check;
ALTER TABLE driver_earnings
    ADD CONSTRAINT driver_earnings_status_check CHECK (
        status IN ('available', 'pending', 'paid', 'failed', 'reversed')
        OR (status = 'confirmed' AND kind = 'ride_earning' AND settlement_type = 'cash')
    );
