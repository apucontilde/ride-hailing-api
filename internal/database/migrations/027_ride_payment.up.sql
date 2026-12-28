-- 027_ride_payment.up.sql
--
-- Links a ride to the rider's payment method and records the payment lifecycle
-- (api_plans/[payments]_ride_payment_lifecycle.md).
--
-- No external charge provider is introduced here: payment_status is an
-- accounting state of the ride, not evidence that a charge was captured.
-- pending is the default for new/legacy rides; paid is written only after a
-- real processor success; failed is written on a declined/errored attempt so
-- the rider can change the method before completion or recover a failed
-- payment afterwards.

ALTER TABLE rides
    ADD COLUMN payment_method_id UUID REFERENCES rider_payment_methods(id) ON DELETE SET NULL,
    ADD COLUMN payment_status TEXT NOT NULL DEFAULT 'pending'
        CHECK (payment_status IN ('pending', 'paid', 'failed')),
    ADD COLUMN payment_paid_at TIMESTAMPTZ,
    ADD COLUMN payment_failed_at TIMESTAMPTZ,
    ADD COLUMN payment_failure_reason TEXT NOT NULL DEFAULT '';

CREATE INDEX idx_rides_payment_method ON rides(payment_method_id);
