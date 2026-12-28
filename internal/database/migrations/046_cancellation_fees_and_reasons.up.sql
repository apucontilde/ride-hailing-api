-- 046_cancellation_fees_and_reasons.up.sql
--
-- Explicit cancellation reasons and versioned integer-minor cancellation fee
-- policy (api_plans/[rides]_cancellation_fees_and_reasons.md).
--
-- Append-only and self-healing: every table/index/column is IF NOT EXISTS and
-- constraints are added only when absent. The canonical reason catalog is
-- seeded globally, while NO fee policy rows are seeded — the safe default is
-- free cancellation until an operator authors a region policy. All new money
-- is INTEGER minor units; the historical rides.cancellation_fee float column
-- is preserved only as a legacy mirror.

CREATE TABLE IF NOT EXISTS cancellation_reasons (
    id                   UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    code                 TEXT        NOT NULL CHECK (code <> '' AND code = lower(btrim(code))),
    region_id            TEXT        NOT NULL DEFAULT '',
    label                TEXT        NOT NULL CHECK (length(btrim(label)) > 0),
    actor                TEXT        NOT NULL CHECK (actor IN ('rider', 'driver', 'system', 'any')),
    fault_party          TEXT        NOT NULL CHECK (fault_party IN ('rider', 'driver', 'system', 'none', 'canceller', 'any')),
    applies_to_statuses  TEXT[]      NOT NULL DEFAULT ARRAY['pending','accepted','driver_arrived']::TEXT[]
                                     CHECK (cardinality(applies_to_statuses) > 0
                                            AND applies_to_statuses <@ ARRAY['pending','accepted','driver_arrived']::TEXT[]),
    active               BOOLEAN     NOT NULL DEFAULT TRUE,
    effective_from       TIMESTAMPTZ NOT NULL DEFAULT '2020-01-01T00:00:00Z',
    effective_to         TIMESTAMPTZ,
    created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT cancellation_reasons_effective_window_check CHECK (
        effective_to IS NULL OR effective_to > effective_from
    )
);

ALTER TABLE cancellation_reasons ADD COLUMN IF NOT EXISTS region_id TEXT NOT NULL DEFAULT '';
ALTER TABLE cancellation_reasons ADD COLUMN IF NOT EXISTS actor TEXT NOT NULL DEFAULT 'any';
ALTER TABLE cancellation_reasons ADD COLUMN IF NOT EXISTS fault_party TEXT NOT NULL DEFAULT 'canceller';
ALTER TABLE cancellation_reasons ADD COLUMN IF NOT EXISTS applies_to_statuses TEXT[] NOT NULL
    DEFAULT ARRAY['pending','accepted','driver_arrived']::TEXT[];
ALTER TABLE cancellation_reasons ADD COLUMN IF NOT EXISTS active BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE cancellation_reasons ADD COLUMN IF NOT EXISTS effective_from TIMESTAMPTZ NOT NULL DEFAULT '2020-01-01T00:00:00Z';
ALTER TABLE cancellation_reasons ADD COLUMN IF NOT EXISTS effective_to TIMESTAMPTZ;
ALTER TABLE cancellation_reasons ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE cancellation_reasons ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- One active row per (code, region) at a time; versioning closes the
-- predecessor (effective_to) and appends a successor.
CREATE UNIQUE INDEX IF NOT EXISTS uq_cancellation_reasons_active
    ON cancellation_reasons(code, region_id) WHERE active AND effective_to IS NULL;
CREATE INDEX IF NOT EXISTS idx_cancellation_reasons_code_region_effective
    ON cancellation_reasons(code, region_id, effective_from, effective_to);

CREATE TABLE IF NOT EXISTS cancellation_fee_policies (
    id                     UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    region_id              TEXT        NOT NULL REFERENCES fare_regions(region_id),
    code                   TEXT        NOT NULL CHECK (length(btrim(code)) > 0),
    name                   TEXT        NOT NULL DEFAULT '',
    currency               TEXT        NOT NULL CHECK (length(btrim(currency)) = 3 AND currency = upper(btrim(currency))),
    reason_code            TEXT        NOT NULL DEFAULT '',
    liable_party           TEXT        NOT NULL DEFAULT 'rider'
                                       CHECK (liable_party IN ('rider', 'driver', 'system', 'none', 'any')),
    fee_type               TEXT        NOT NULL CHECK (fee_type IN ('fixed_minor', 'percentage_bps')),
    fixed_minor            BIGINT      NOT NULL DEFAULT 0 CHECK (fixed_minor >= 0),
    rate_bps               INTEGER     NOT NULL DEFAULT 0 CHECK (rate_bps >= 0 AND rate_bps <= 10000),
    max_fee_minor          BIGINT      NOT NULL DEFAULT 0 CHECK (max_fee_minor >= 0),
    min_fare_minor         BIGINT      NOT NULL DEFAULT 0 CHECK (min_fare_minor >= 0),
    free_window_s          INTEGER     NOT NULL DEFAULT 0 CHECK (free_window_s >= 0),
    driver_arrived_wait_s  INTEGER     NOT NULL DEFAULT 0 CHECK (driver_arrived_wait_s >= 0),
    charge_on_statuses     TEXT[]      NOT NULL DEFAULT ARRAY['accepted','driver_arrived']::TEXT[]
                                       CHECK (cardinality(charge_on_statuses) > 0
                                              AND charge_on_statuses <@ ARRAY['pending','accepted','driver_arrived']::TEXT[]),
    effective_from         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    effective_to           TIMESTAMPTZ,
    created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT cancellation_fee_policies_rate_shape_check CHECK (
        (fee_type = 'fixed_minor' AND rate_bps = 0)
        OR (fee_type = 'percentage_bps' AND fixed_minor = 0)
    ),
    CONSTRAINT cancellation_fee_policies_effective_window_check CHECK (
        effective_to IS NULL OR effective_to > effective_from
    )
);

ALTER TABLE cancellation_fee_policies ADD COLUMN IF NOT EXISTS name TEXT NOT NULL DEFAULT '';
ALTER TABLE cancellation_fee_policies ADD COLUMN IF NOT EXISTS reason_code TEXT NOT NULL DEFAULT '';
ALTER TABLE cancellation_fee_policies ADD COLUMN IF NOT EXISTS liable_party TEXT NOT NULL DEFAULT 'rider';
ALTER TABLE cancellation_fee_policies ADD COLUMN IF NOT EXISTS max_fee_minor BIGINT NOT NULL DEFAULT 0;
ALTER TABLE cancellation_fee_policies ADD COLUMN IF NOT EXISTS min_fare_minor BIGINT NOT NULL DEFAULT 0;
ALTER TABLE cancellation_fee_policies ADD COLUMN IF NOT EXISTS free_window_s INTEGER NOT NULL DEFAULT 0;
ALTER TABLE cancellation_fee_policies ADD COLUMN IF NOT EXISTS driver_arrived_wait_s INTEGER NOT NULL DEFAULT 0;
ALTER TABLE cancellation_fee_policies ADD COLUMN IF NOT EXISTS charge_on_statuses TEXT[] NOT NULL
    DEFAULT ARRAY['accepted','driver_arrived']::TEXT[];
ALTER TABLE cancellation_fee_policies ADD COLUMN IF NOT EXISTS effective_from TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE cancellation_fee_policies ADD COLUMN IF NOT EXISTS effective_to TIMESTAMPTZ;
ALTER TABLE cancellation_fee_policies ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE cancellation_fee_policies ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE UNIQUE INDEX IF NOT EXISTS uq_cancellation_fee_policies_active
    ON cancellation_fee_policies(region_id, code, reason_code, liable_party)
    WHERE effective_to IS NULL;
CREATE INDEX IF NOT EXISTS idx_cancellation_fee_policies_region_effective
    ON cancellation_fee_policies(region_id, effective_from, effective_to);

-- Currency consistency fail-closed at the schema boundary, mirroring 043: a
-- policy's currency must equal its region's currency.
CREATE OR REPLACE FUNCTION cancellation_fee_policies_currency_matches_region()
RETURNS trigger AS $$
DECLARE
    region_currency TEXT;
BEGIN
    SELECT currency INTO region_currency
    FROM fare_regions
    WHERE region_id = NEW.region_id;
    IF NOT FOUND OR upper(btrim(region_currency)) <> upper(btrim(NEW.currency)) THEN
        RAISE EXCEPTION 'cancellation_fee_policies currency % does not match region % currency %',
            NEW.currency, NEW.region_id, COALESCE(region_currency, '');
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_cancellation_fee_policies_currency ON cancellation_fee_policies;
CREATE TRIGGER trg_cancellation_fee_policies_currency
    BEFORE INSERT OR UPDATE OF region_id, currency ON cancellation_fee_policies
    FOR EACH ROW EXECUTE FUNCTION cancellation_fee_policies_currency_matches_region();

-- Booked cancellation reason/fee snapshot on the ride (additive; existing
-- rows keep empty/zero defaults and continue to behave as legacy rows).
ALTER TABLE rides
    ADD COLUMN IF NOT EXISTS cancelled_by                      TEXT        NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS cancellation_reason_code          TEXT        NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS cancellation_reason_label         TEXT        NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS cancellation_note                 TEXT        NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS cancellation_fee_cents            BIGINT      NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS cancellation_currency             TEXT        NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS cancellation_fee_policy_id        UUID,
    ADD COLUMN IF NOT EXISTS cancellation_fee_policy_snapshot  JSONB,
    ADD COLUMN IF NOT EXISTS cancellation_fee_waiver_reason    TEXT        NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS cancellation_assessed_at          TIMESTAMPTZ;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'rides'::regclass
          AND conname = 'rides_cancellation_fee_check'
    ) THEN
        ALTER TABLE rides
            ADD CONSTRAINT rides_cancellation_fee_check CHECK (
                cancellation_fee_cents >= 0
                AND cancelled_by IN ('', 'rider', 'driver', 'system')
                AND (cancellation_fee_policy_snapshot IS NULL
                     OR jsonb_typeof(cancellation_fee_policy_snapshot) = 'object')
            );
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_rides_cancellation_reason
    ON rides(cancellation_reason_code) WHERE cancellation_reason_code <> '';

-- Canonical global reason catalog. Idempotent: only inserts when the global
-- default code is absent. No fee policies are seeded on purpose (free default).
INSERT INTO cancellation_reasons
    (code, region_id, label, actor, fault_party, applies_to_statuses, active, effective_from)
SELECT v.code, '', v.label, v.actor, v.fault_party, v.statuses, TRUE, '2020-01-01T00:00:00Z'::timestamptz
FROM (VALUES
    ('rider_changed_plan', 'Rider changed plans', 'rider', 'rider',
     ARRAY['pending','accepted','driver_arrived']::TEXT[]),
    ('driver_unavailable', 'Driver unavailable', 'driver', 'driver',
     ARRAY['accepted','driver_arrived']::TEXT[]),
    ('driver_no_show', 'Driver no-show', 'rider', 'driver',
     ARRAY['accepted','driver_arrived']::TEXT[]),
    ('rider_no_show', 'Rider no-show', 'driver', 'rider',
     ARRAY['accepted','driver_arrived']::TEXT[]),
    ('safety', 'Safety concern', 'any', 'none',
     ARRAY['pending','accepted','driver_arrived']::TEXT[]),
    ('payment', 'Payment issue', 'rider', 'none',
     ARRAY['pending','accepted','driver_arrived']::TEXT[]),
    ('other', 'Other', 'any', 'canceller',
     ARRAY['pending','accepted','driver_arrived']::TEXT[])
) AS v(code, label, actor, fault_party, statuses)
WHERE NOT EXISTS (
    SELECT 1 FROM cancellation_reasons r
    WHERE r.code = v.code AND r.region_id = '' AND r.active AND r.effective_to IS NULL
);
