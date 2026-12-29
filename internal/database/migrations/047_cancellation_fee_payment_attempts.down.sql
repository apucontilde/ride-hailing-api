-- 047_cancellation_fee_payment_attempts.down.sql (documentation only; startup
-- never executes down migrations). Restoring the old per-ride index is only
-- safe once no ride has simultaneous active fare + cancellation-fee attempts.

DROP INDEX IF EXISTS uq_payment_attempts_active_ride_legacy;
DROP INDEX IF EXISTS uq_payment_attempts_active_payment;
CREATE UNIQUE INDEX IF NOT EXISTS uq_payment_attempts_active_ride
    ON payment_attempts(ride_id)
    WHERE status IN ('pending','processing');
