-- 042_rider_promotions.up.sql
--
-- Persisted, region-aware rider promotions and idempotent redemptions
-- (api_plans/[promotions]_rider_promotions.md).
--
-- Append-only and self-healing: migration 007 already created a legacy
-- `promotions` table (float discount_value, legacy discount_type values,
-- max_uses/expires_at) and `applied_promotions`. This migration evolves the
-- legacy table in place, converts legacy discount rows to the integer-cent
-- schema, and adds the new `promotion_redemptions` ledger. All money in the
-- new columns is integer minor units (cents); legacy columns stay present for
-- compatibility but are no longer written by the promotions domain.
--
-- A promotion is scoped to exactly ONE region and ONE ISO-4217 currency. There
-- is no cross-region or cross-currency fallback: an empty region_id on a
-- legacy row makes it inert until an operator assigns it explicitly.

ALTER TABLE promotions
    ADD COLUMN IF NOT EXISTS slug TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS name TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS region_id TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'USD',
    ADD COLUMN IF NOT EXISTS discount_cents BIGINT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS discount_bps INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS max_discount_cents BIGINT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS min_fare_cents BIGINT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS eligible_vehicle_types TEXT[] NOT NULL DEFAULT '{}',
    ADD COLUMN IF NOT EXISTS new_riders_only BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS effective_from TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    ADD COLUMN IF NOT EXISTS effective_to TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS max_redemptions INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS per_rider_limit INTEGER NOT NULL DEFAULT 1,
    ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- Legacy columns: relax NOT NULL/defaults so the new domain can write the
-- evolved table without fabricating legacy float values.
ALTER TABLE promotions ALTER COLUMN expires_at DROP NOT NULL;
ALTER TABLE promotions ALTER COLUMN discount_value SET DEFAULT 0;

-- Convert legacy discount rows before enforcing the new closed set
-- (fixed -> fixed_cents, percentage -> percentage_bps, free_ride -> capped
-- fixed_cents). Existing data is preserved; rows with no region remain inert.
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conrelid = 'promotions'::regclass
          AND conname = 'promotions_discount_type_check'
    ) THEN
        ALTER TABLE promotions DROP CONSTRAINT promotions_discount_type_check;
    END IF;
END $$;

UPDATE promotions
SET discount_cents = CASE
        WHEN discount_type IN ('fixed', 'free_ride')
            THEN GREATEST(0, round(discount_value * 100)::bigint)
        ELSE discount_cents
    END,
    discount_bps = CASE
        WHEN discount_type = 'percentage'
            THEN LEAST(10000, GREATEST(0, round(discount_value * 100)::integer))
        ELSE discount_bps
    END,
    discount_type = CASE
        WHEN discount_type = 'percentage' THEN 'percentage_bps'
        ELSE 'fixed_cents'
    END,
    slug = CASE WHEN slug = '' THEN lower(code) ELSE slug END,
    max_redemptions = CASE
        WHEN max_redemptions = 0 AND max_uses > 0 THEN max_uses
        ELSE max_redemptions
    END,
    effective_to = COALESCE(effective_to, expires_at)
WHERE discount_type IN ('fixed', 'percentage', 'free_ride');

UPDATE promotions
SET slug = lower(code)
WHERE slug = '';

UPDATE promotions
SET effective_to = expires_at
WHERE effective_to IS NULL AND expires_at IS NOT NULL;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'promotions'::regclass
          AND conname = 'promotions_discount_type_check'
    ) THEN
        ALTER TABLE promotions
            ADD CONSTRAINT promotions_discount_type_check
            CHECK (discount_type IN ('fixed_cents', 'percentage_bps'));
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'promotions'::regclass
          AND conname = 'promotions_discount_cents_check'
    ) THEN
        ALTER TABLE promotions
            ADD CONSTRAINT promotions_discount_cents_check CHECK (discount_cents >= 0);
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'promotions'::regclass
          AND conname = 'promotions_discount_bps_check'
    ) THEN
        ALTER TABLE promotions
            ADD CONSTRAINT promotions_discount_bps_check
            CHECK (discount_bps >= 0 AND discount_bps <= 10000);
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'promotions'::regclass
          AND conname = 'promotions_max_discount_cents_check'
    ) THEN
        ALTER TABLE promotions
            ADD CONSTRAINT promotions_max_discount_cents_check CHECK (max_discount_cents >= 0);
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'promotions'::regclass
          AND conname = 'promotions_min_fare_cents_check'
    ) THEN
        ALTER TABLE promotions
            ADD CONSTRAINT promotions_min_fare_cents_check CHECK (min_fare_cents >= 0);
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'promotions'::regclass
          AND conname = 'promotions_max_redemptions_check'
    ) THEN
        ALTER TABLE promotions
            ADD CONSTRAINT promotions_max_redemptions_check CHECK (max_redemptions >= 0);
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'promotions'::regclass
          AND conname = 'promotions_per_rider_limit_check'
    ) THEN
        ALTER TABLE promotions
            ADD CONSTRAINT promotions_per_rider_limit_check CHECK (per_rider_limit >= 0);
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'promotions'::regclass
          AND conname = 'promotions_currency_nonempty_check'
    ) THEN
        ALTER TABLE promotions
            ADD CONSTRAINT promotions_currency_nonempty_check CHECK (length(btrim(currency)) > 0);
    END IF;
END $$;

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
