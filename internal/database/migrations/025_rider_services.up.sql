-- 025_rider_services.up.sql
--
-- Rider payment-method metadata, opaque rider preferences and recorded ride
-- tips (api_plans/[payments]_rider_payment_methods.md,
-- [preferences]_rider_preferences.md, [tips]_rider_tips.md).
--
-- No PAN/CVV/provider secrets are stored here: payment methods hold only
-- non-sensitive display metadata. Tips are accounting records with no external
-- charge/payout provider; the UNIQUE ride_id makes a second tip on the same
-- ride impossible at the database level.

CREATE TABLE rider_payment_methods (
    id          UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    rider_id    UUID        NOT NULL REFERENCES riders(user_id) ON DELETE CASCADE,
    method_type TEXT        NOT NULL CHECK (method_type IN ('card','wallet')),
    brand       TEXT        NOT NULL DEFAULT '',
    last4       TEXT        NOT NULL DEFAULT '',
    exp_month   INTEGER,
    exp_year    INTEGER,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_rider_payment_methods_rider
    ON rider_payment_methods(rider_id, created_at DESC);

CREATE TABLE rider_preferences (
    user_id     UUID        PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    preferences JSONB       NOT NULL DEFAULT '{}'::jsonb,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE ride_tips (
    id                UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    ride_id           UUID        NOT NULL UNIQUE REFERENCES rides(id) ON DELETE CASCADE,
    rider_id          UUID        NOT NULL REFERENCES users(id),
    payment_method_id UUID        REFERENCES rider_payment_methods(id) ON DELETE SET NULL,
    amount_cents      BIGINT      NOT NULL CHECK (amount_cents > 0),
    currency          TEXT        NOT NULL DEFAULT 'USD',
    created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_ride_tips_rider ON ride_tips(rider_id);
