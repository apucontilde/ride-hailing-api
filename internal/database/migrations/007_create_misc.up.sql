CREATE TABLE promotions (
    id                     UUID          PRIMARY KEY DEFAULT uuid_generate_v4(),
    code                   TEXT          UNIQUE NOT NULL,
    slug                   TEXT          NOT NULL DEFAULT '',
    name                   TEXT          NOT NULL DEFAULT '',
    description            TEXT          NOT NULL DEFAULT '',
    region_id              TEXT          NOT NULL DEFAULT '',
    currency               TEXT          NOT NULL DEFAULT 'USD',
    discount_type          TEXT          NOT NULL,
    discount_cents         BIGINT        NOT NULL DEFAULT 0,
    discount_bps           INTEGER       NOT NULL DEFAULT 0,
    max_discount_cents     BIGINT        NOT NULL DEFAULT 0,
    min_fare_cents         BIGINT        NOT NULL DEFAULT 0,
    eligible_vehicle_types TEXT[]        NOT NULL DEFAULT '{}',
    new_riders_only        BOOLEAN       NOT NULL DEFAULT FALSE,
    effective_from         TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
    effective_to           TIMESTAMPTZ,
    max_redemptions        INTEGER       NOT NULL DEFAULT 0,
    per_rider_limit        INTEGER       NOT NULL DEFAULT 1,
    current_uses           INTEGER       NOT NULL DEFAULT 0,
    archived_at            TIMESTAMPTZ,
    is_active              BOOLEAN       NOT NULL DEFAULT TRUE,
    created_at             TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
    updated_at             TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
    CONSTRAINT promotions_discount_type_check
        CHECK (discount_type IN ('fixed_cents', 'percentage_bps')),
    CONSTRAINT promotions_discount_cents_check CHECK (discount_cents >= 0),
    CONSTRAINT promotions_discount_bps_check
        CHECK (discount_bps >= 0 AND discount_bps <= 10000),
    CONSTRAINT promotions_max_discount_cents_check CHECK (max_discount_cents >= 0),
    CONSTRAINT promotions_min_fare_cents_check CHECK (min_fare_cents >= 0),
    CONSTRAINT promotions_max_redemptions_check CHECK (max_redemptions >= 0),
    CONSTRAINT promotions_per_rider_limit_check CHECK (per_rider_limit >= 0),
    CONSTRAINT promotions_currency_nonempty_check CHECK (length(btrim(currency)) > 0)
);

CREATE TABLE device_tokens (
    id             UUID          PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id        UUID          NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token          TEXT          NOT NULL,
    platform       TEXT          NOT NULL CHECK (platform IN ('ios', 'android', 'web')),
    is_active      BOOLEAN       NOT NULL DEFAULT TRUE,
    created_at     TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
    updated_at     TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
    UNIQUE(user_id, token)
);

CREATE INDEX idx_device_tokens_user ON device_tokens(user_id);

CREATE TABLE sos_alerts (
    id             UUID          PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id        UUID          NOT NULL REFERENCES users(id),
    user_role      TEXT          NOT NULL CHECK (user_role IN ('rider', 'driver')),
    ride_id        UUID          REFERENCES rides(id),
    lat            DOUBLE PRECISION NOT NULL,
    lng            DOUBLE PRECISION NOT NULL,
    status         TEXT          NOT NULL DEFAULT 'active'
                                  CHECK (status IN ('active', 'resolved')),
    resolved_at    TIMESTAMPTZ,
    created_at     TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);

CREATE TABLE feedback (
    id             UUID          PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id        UUID          NOT NULL REFERENCES users(id),
    ride_id        UUID          REFERENCES rides(id),
    message        TEXT          NOT NULL,
    created_at     TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);

CREATE TABLE idempotency_keys (
    key             TEXT          PRIMARY KEY,
    user_id         UUID          NOT NULL REFERENCES users(id),
    response_status INTEGER       NOT NULL,
    response_body   JSONB         NOT NULL,
    created_at      TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_idempotency_keys_user ON idempotency_keys(user_id);
