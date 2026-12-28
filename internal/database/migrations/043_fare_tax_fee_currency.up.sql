-- 043_fare_tax_fee_currency.up.sql
--
-- Versioned per-region tax/fee rules and reconciling integer-minor-unit fare
-- breakdown snapshots (api_plans/[fare]_tax_fees_currency.md).
--
-- Append-only and self-healing: valid on a fresh database and on an existing
-- schema because every table/column/index is IF NOT EXISTS and constraints are
-- added only when absent. All money in the new columns is INTEGER minor units
-- with an explicit currency; no float money column is introduced. Existing
-- fare_rates/fare_regions versioning semantics are unchanged: a rule change
-- closes the active row (effective_to) and appends a new effective-dated row,
-- and completed rides keep the booked rule snapshot in the additive rides
-- columns below. Legacy rides have NULL breakdown columns and behave as before
-- (zero tax/fees, existing wire fields unchanged).

-- ---------------------------------------------------------------------------
-- (a) Versioned, region-scoped tax and fee rules.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS fare_tax_fee_rules (
    id               UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    region_id        TEXT        NOT NULL REFERENCES fare_regions(region_id),
    code             TEXT        NOT NULL CHECK (length(btrim(code)) > 0),
    name             TEXT        NOT NULL DEFAULT '',
    kind             TEXT        NOT NULL CHECK (kind IN ('tax', 'fee')),
    jurisdiction     TEXT        NOT NULL DEFAULT '',
    currency         TEXT        NOT NULL CHECK (length(btrim(currency)) = 3 AND currency = upper(btrim(currency))),
    rate_type        TEXT        NOT NULL CHECK (rate_type IN ('percentage_bps', 'fixed_minor')),
    rate_bps         INTEGER     NOT NULL DEFAULT 0 CHECK (rate_bps >= 0 AND rate_bps <= 10000),
    fixed_minor      BIGINT      NOT NULL DEFAULT 0 CHECK (fixed_minor >= 0),
    max_amount_minor BIGINT      NOT NULL DEFAULT 0 CHECK (max_amount_minor >= 0),
    taxable_base     TEXT        NOT NULL DEFAULT 'subtotal'
                                 CHECK (taxable_base IN ('subtotal', 'base', 'distance', 'time')),
    inclusive        BOOLEAN     NOT NULL DEFAULT FALSE,
    rounding_mode    TEXT        NOT NULL DEFAULT 'half_up' CHECK (rounding_mode IN ('half_up')),
    effective_from   TIMESTAMPTZ NOT NULL DEFAULT now(),
    effective_to     TIMESTAMPTZ,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT fare_tax_fee_rules_rate_shape_check CHECK (
        (rate_type = 'percentage_bps' AND fixed_minor = 0)
        OR (rate_type = 'fixed_minor' AND rate_bps = 0)
    ),
    CONSTRAINT fare_tax_fee_rules_fee_inclusive_check CHECK (
        NOT (kind = 'fee' AND inclusive)
    ),
    CONSTRAINT fare_tax_fee_rules_effective_window_check CHECK (
        effective_to IS NULL OR effective_to > effective_from
    )
);

-- Exactly one active row per (region, code) at a time, mirroring fare_rates'
-- partial unique active index. A change closes the predecessor and inserts a
-- new effective-dated successor; history is never mutated in place.
CREATE UNIQUE INDEX IF NOT EXISTS uq_fare_tax_fee_rules_active
    ON fare_tax_fee_rules(region_id, code) WHERE effective_to IS NULL;
CREATE INDEX IF NOT EXISTS idx_fare_tax_fee_rules_region_effective
    ON fare_tax_fee_rules(region_id, effective_from, effective_to);

-- Currency consistency fail-closed at the schema boundary: a rule's currency
-- must equal its region's currency. Any cross-currency mismatch is rejected by
-- the database as well as by the service/repository validation.
CREATE OR REPLACE FUNCTION fare_tax_fee_rules_currency_matches_region()
RETURNS trigger AS $$
DECLARE
    region_currency TEXT;
BEGIN
    SELECT currency INTO region_currency
    FROM fare_regions
    WHERE region_id = NEW.region_id;
    IF NOT FOUND OR upper(btrim(region_currency)) <> upper(btrim(NEW.currency)) THEN
        RAISE EXCEPTION 'fare_tax_fee_rules currency % does not match region % currency %',
            NEW.currency, NEW.region_id, COALESCE(region_currency, '');
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_fare_tax_fee_rules_currency ON fare_tax_fee_rules;
CREATE TRIGGER trg_fare_tax_fee_rules_currency
    BEFORE INSERT OR UPDATE OF region_id, currency ON fare_tax_fee_rules
    FOR EACH ROW EXECUTE FUNCTION fare_tax_fee_rules_currency_matches_region();

-- ---------------------------------------------------------------------------
-- (b) Booked ride fare breakdown snapshot + booked rule snapshot.
-- ---------------------------------------------------------------------------
-- Additive nullable columns on rides: NULL = legacy ride with no stored
-- breakdown (receipt derives a zero-tax/fee breakdown at the boundary from the
-- legacy fields). New bookings write integer minor-unit components plus the
-- effective-dated rules that priced them, so completion recomputes against the
-- BOOKED rules and later rule changes never reprice an existing ride.
ALTER TABLE rides
    ADD COLUMN IF NOT EXISTS fare_minor_unit_exponent SMALLINT,
    ADD COLUMN IF NOT EXISTS fare_base_minor          BIGINT,
    ADD COLUMN IF NOT EXISTS fare_distance_minor      BIGINT,
    ADD COLUMN IF NOT EXISTS fare_time_minor          BIGINT,
    ADD COLUMN IF NOT EXISTS fare_subtotal_minor      BIGINT,
    ADD COLUMN IF NOT EXISTS fare_tax_minor           BIGINT,
    ADD COLUMN IF NOT EXISTS fare_tax_added_minor     BIGINT,
    ADD COLUMN IF NOT EXISTS fare_tax_included_minor  BIGINT,
    ADD COLUMN IF NOT EXISTS fare_fee_minor           BIGINT,
    ADD COLUMN IF NOT EXISTS fare_discount_minor      BIGINT,
    ADD COLUMN IF NOT EXISTS fare_total_minor         BIGINT,
    ADD COLUMN IF NOT EXISTS fare_rules_snapshot      JSONB,
    ADD COLUMN IF NOT EXISTS fare_breakdown_lines     JSONB,
    ADD COLUMN IF NOT EXISTS fare_breakdown_updated_at TIMESTAMPTZ;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'rides'::regclass
          AND conname = 'rides_fare_breakdown_minor_check'
    ) THEN
        ALTER TABLE rides
            ADD CONSTRAINT rides_fare_breakdown_minor_check CHECK (
                fare_total_minor IS NULL OR (
                    fare_minor_unit_exponent BETWEEN 0 AND 4
                    AND fare_base_minor >= 0
                    AND fare_distance_minor >= 0
                    AND fare_time_minor >= 0
                    AND fare_subtotal_minor >= 0
                    AND fare_tax_minor >= 0
                    AND fare_tax_added_minor >= 0
                    AND fare_tax_included_minor >= 0
                    AND fare_fee_minor >= 0
                    AND fare_discount_minor >= 0
                    AND fare_total_minor >= 0
                    AND fare_base_minor + fare_distance_minor + fare_time_minor = fare_subtotal_minor
                    AND fare_tax_added_minor + fare_tax_included_minor = fare_tax_minor
                    AND fare_subtotal_minor + fare_tax_added_minor + fare_fee_minor - fare_discount_minor = fare_total_minor
                )
            );
    END IF;
END $$;
