-- 049_rider_payment_method_default.up.sql
-- Persisted rider default payment method
-- (api_plans/[payments]_rider_default_payment_method.md).
--
-- One default at most per rider, enforced by the database partial unique index.
-- Fresh-start schema policy: existing rows remain non-default until the rider
-- explicitly chooses a default; there is no implicit creation promotion.
ALTER TABLE rider_payment_methods
    ADD COLUMN is_default BOOLEAN NOT NULL DEFAULT FALSE;

CREATE UNIQUE INDEX ux_rider_payment_methods_one_default
    ON rider_payment_methods(rider_id)
    WHERE is_default;
