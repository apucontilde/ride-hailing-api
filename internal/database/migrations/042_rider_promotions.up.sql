-- 042_rider_promotions.up.sql
--
-- Persisted, region-aware rider promotions and idempotent redemptions
-- (api_plans/[promotions]_rider_promotions.md).
--
-- The canonical `promotions` table is created by migration 007 with integer
-- minor-unit discounts and region/currency scope. This migration adds the
-- lookup indexes and the `promotion_redemptions` ledger. A promotion is scoped
-- to exactly ONE region and ONE ISO-4217 currency; there is no cross-region or
-- cross-currency fallback.

CREATE UNIQUE INDEX IF NOT EXISTS uq_promotions_code_upper
    ON promotions(upper(code));
CREATE UNIQUE INDEX IF NOT EXISTS uq_promotions_slug
    ON promotions(slug) WHERE slug <> '';
CREATE INDEX IF NOT EXISTS idx_promotions_region_active
    ON promotions(region_id, is_active, effective_from, effective_to);

CREATE TABLE IF NOT EXISTS promotion_redemptions (
    id              UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    promotion_id    UUID        NOT NULL REFERENCES promotions(id) ON DELETE CASCADE,
    rider_id        UUID        NOT NULL REFERENCES users(id),
    ride_id         UUID        REFERENCES rides(id) ON DELETE SET NULL,
    idempotency_key TEXT        NOT NULL DEFAULT '',
    discount_cents  BIGINT      NOT NULL DEFAULT 0 CHECK (discount_cents >= 0),
    fare_cents      BIGINT      NOT NULL DEFAULT 0 CHECK (fare_cents >= 0),
    currency        TEXT        NOT NULL DEFAULT 'USD' CHECK (length(btrim(currency)) > 0),
    status          TEXT        NOT NULL DEFAULT 'redeemed'
                                CHECK (status IN ('redeemed', 'cancelled')),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- One redemption per ride: a ride can never be discounted twice, even under
-- concurrent retries. NULL ride_id (legacy/evaluation rows) does not collide.
CREATE UNIQUE INDEX IF NOT EXISTS uq_promotion_redemptions_ride
    ON promotion_redemptions(ride_id) WHERE ride_id IS NOT NULL;
-- Idempotency-Key is scoped per rider; the same key can never create a second
-- redemption or consume a second use.
CREATE UNIQUE INDEX IF NOT EXISTS uq_promotion_redemptions_idempotency
    ON promotion_redemptions(rider_id, idempotency_key)
    WHERE idempotency_key <> '';
CREATE INDEX IF NOT EXISTS idx_promotion_redemptions_promo_status
    ON promotion_redemptions(promotion_id, status);
CREATE INDEX IF NOT EXISTS idx_promotion_redemptions_rider_promo
    ON promotion_redemptions(rider_id, promotion_id, status);
CREATE INDEX IF NOT EXISTS idx_promotion_redemptions_created
    ON promotion_redemptions(created_at DESC, id DESC);
