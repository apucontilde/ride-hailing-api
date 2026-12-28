-- 032_region_features.up.sql
--
-- Per-region opt-in feature overrides shared by tips and pgRouting
-- (api_plans/[features]_opt_in_feature_flags.md,
-- api_plans/01_[routing]_pgrouting_opt_in.md). A row overrides the global
-- FEATURE_<NAME>_ENABLED env default for that routing region in both directions
-- (true enables, false disables); no row means the env default applies. No
-- enabled rows are seeded, so every feature stays off by default.
--
-- Append-only and idempotent like the other migrations. The region id namespace
-- is shared with fare_regions; the FK is to the registry row that must already
-- exist (013/region imports).

CREATE TABLE IF NOT EXISTS region_features (
    region_id   TEXT        NOT NULL REFERENCES routing_regions(region_id) ON DELETE CASCADE,
    feature_key TEXT        NOT NULL,
    enabled     BOOLEAN     NOT NULL,
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (region_id, feature_key)
);
