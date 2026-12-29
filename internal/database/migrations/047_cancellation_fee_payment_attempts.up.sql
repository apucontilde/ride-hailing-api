-- 047_cancellation_fee_payment_attempts.up.sql
--
-- Payment attempts are scoped to one logical payment obligation, not merely to
-- a ride: a cancelled ride can have both a ride_fare and a cancellation_fee
-- obligation whose attempts must not collide (api_plans/
-- 01_[cancel]_api_cancellation_fees.md). Existing single-active-attempt-per-ride
-- uniqueness is replaced by one active attempt per payment obligation, with a
-- legacy fallback for attempts that predate payment_id linkage.
--
-- Append-only and self-healing.

UPDATE payment_attempts a
SET payment_id = p.id
FROM payments p
WHERE a.payment_id IS NULL
  AND p.ride_id = a.ride_id
  AND p.kind = 'ride_fare';

DROP INDEX IF EXISTS uq_payment_attempts_active_ride;

CREATE UNIQUE INDEX IF NOT EXISTS uq_payment_attempts_active_payment
    ON payment_attempts(payment_id)
    WHERE status IN ('pending','processing') AND payment_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_payment_attempts_active_ride_legacy
    ON payment_attempts(ride_id)
    WHERE status IN ('pending','processing') AND payment_id IS NULL;
