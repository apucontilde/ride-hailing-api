-- 033_rider_favorites.up.sql
--
-- Rider-scoped saved places (api_plans/01_[favorites]_rider_favorites.md).
-- Every row belongs to one rider; reads/deletes are scoped by rider_id so a
-- foreign favorite id is indistinguishable from a missing one.
--
-- place_id/provider are optional provider identifiers. When place_id is
-- present, the partial unique index makes the same place (within provider)
-- unique per rider and lets the API answer 409 on a duplicate save. Rows
-- without place_id are free-form saved places and are not deduplicated.

CREATE TABLE IF NOT EXISTS rider_favorites (
    id          UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    rider_id    UUID        NOT NULL REFERENCES riders(user_id) ON DELETE CASCADE,
    name        TEXT        NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
    address     TEXT        NOT NULL DEFAULT '' CHECK (char_length(address) <= 500),
    lat         DOUBLE PRECISION NOT NULL CHECK (lat >= -90 AND lat <= 90),
    lng         DOUBLE PRECISION NOT NULL CHECK (lng >= -180 AND lng <= 180),
    provider    TEXT        NOT NULL DEFAULT '' CHECK (char_length(provider) <= 64),
    place_id    TEXT        CHECK (place_id IS NULL OR char_length(place_id) BETWEEN 1 AND 255),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Migration 007 created the original rider_favorites table without the newer
-- optional provider/place identity columns. Evolve an existing table in place
-- instead of relying on CREATE TABLE IF NOT EXISTS to add them.
ALTER TABLE rider_favorites
    ADD COLUMN IF NOT EXISTS provider TEXT NOT NULL DEFAULT '' CHECK (char_length(provider) <= 64),
    ADD COLUMN IF NOT EXISTS place_id TEXT CHECK (place_id IS NULL OR char_length(place_id) BETWEEN 1 AND 255),
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE INDEX IF NOT EXISTS idx_rider_favorites_rider_created
    ON rider_favorites(rider_id, created_at DESC, id DESC);

CREATE UNIQUE INDEX IF NOT EXISTS uq_rider_favorites_rider_place
    ON rider_favorites(rider_id, provider, place_id)
    WHERE place_id IS NOT NULL;
