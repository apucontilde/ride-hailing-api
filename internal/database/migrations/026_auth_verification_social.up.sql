-- 026_auth_verification_social.up.sql
--
-- Email/phone verification codes and social login identities
-- (api_plans/[auth]_verification_and_social.md). Verification codes are
-- stored ONLY as SHA-256 hashes and are single-use (consumed_at) and
-- time-limited (expires_at). Social identities are keyed by provider +
-- subject; provider tokens and secrets are never persisted.

CREATE TABLE verification_codes (
    id          UUID        PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id     UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    channel     TEXT        NOT NULL CHECK (channel IN ('email', 'phone')),
    code_hash   TEXT        NOT NULL,
    expires_at  TIMESTAMPTZ NOT NULL,
    consumed_at TIMESTAMPTZ,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_verification_codes_user_channel_consumed
    ON verification_codes(user_id, channel, consumed_at);
CREATE INDEX idx_verification_codes_user_channel_created
    ON verification_codes(user_id, channel, created_at DESC);

CREATE TABLE social_identities (
    id          UUID        PRIMARY KEY DEFAULT uuid_generate_v4(),
    provider    TEXT        NOT NULL,
    subject     TEXT        NOT NULL,
    user_id     UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    email       TEXT        NOT NULL DEFAULT '',
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (provider, subject)
);

CREATE INDEX idx_social_identities_user ON social_identities(user_id);
