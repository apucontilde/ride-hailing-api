-- 028_payment_attempts.up.sql
--
-- Durable payment attempts and their CAS state machine
-- (api_plans/01_[payments]_payment_money_safety.md). Money is integer minor
-- units here; the ride's major-unit fare is converted once when the attempt is
-- created. The provider idempotency key is persisted before the external charge
-- and reused for recovery, and the partial unique index guarantees at most one
-- non-terminal attempt exists per ride.
--
-- No provider secrets or raw card data live in this table: failure_detail is
-- server-side audit only and never serialized to the rider.

CREATE TABLE payment_attempts (
    id                       UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    ride_id                  UUID        NOT NULL REFERENCES rides(id) ON DELETE CASCADE,
    rider_id                 UUID        NOT NULL REFERENCES users(id),
    payment_method_id        UUID        REFERENCES rider_payment_methods(id) ON DELETE SET NULL,
    status                   TEXT        NOT NULL CHECK (status IN ('pending','processing','paid','failed')),
    amount_cents             BIGINT      NOT NULL CHECK (amount_cents > 0),
    currency                 TEXT        NOT NULL,
    provider_idempotency_key TEXT        NOT NULL UNIQUE,
    provider_charge_id       TEXT        NOT NULL DEFAULT '',
    failure_code             TEXT        NOT NULL DEFAULT '',
    failure_detail           TEXT        NOT NULL DEFAULT '',
    created_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    started_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at              TIMESTAMPTZ
);

-- At most one active (non-terminal) attempt per ride. This is the database
-- backstop behind the ride-row lock in ClaimAttempt: concurrent retries or a
-- completion racing a retry cannot create two chargeable attempts.
CREATE UNIQUE INDEX uq_payment_attempts_active_ride
    ON payment_attempts(ride_id)
    WHERE status IN ('pending','processing');

-- History/recovery reads (newest attempt first) and active-attempt lookups.
CREATE INDEX idx_payment_attempts_ride_created
    ON payment_attempts(ride_id, created_at DESC);
