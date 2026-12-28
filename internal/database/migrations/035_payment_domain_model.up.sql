-- 035_payment_domain_model.up.sql
--
-- First-class payment domain, immutable integer-cent ledger, refunds /
-- disputes / chargebacks, verified webhook log and settlement reconciliation
-- (api_plans/[payments]_payment_domain_model.md, stage 05).
--
-- Append-only and self-healing: every table/index/column is IF NOT EXISTS and
-- legacy ride payment columns/attempts/tips are backfilled before they become
-- historical metadata. All amounts in new columns are integer minor units
-- (cents); legacy float fares are converted once here with numeric half-up
-- rounding (Go MajorToCents mirrors the same decimal rule for new writes).
--
-- Existing rides.payment_status and payment_attempts lifecycle columns are
-- preserved unchanged; payments.status is the richer accounting state, while
-- rides.payment_status remains the rider-facing pending/paid/failed summary.

CREATE TABLE IF NOT EXISTS payments (
    id                  UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    ride_id             UUID        NOT NULL REFERENCES rides(id) ON DELETE CASCADE,
    rider_id            UUID        NOT NULL REFERENCES users(id),
    driver_id           UUID,
    kind                TEXT        NOT NULL CHECK (kind IN ('ride_fare','cancellation_fee','tip')),
    amount_cents        BIGINT      NOT NULL CHECK (amount_cents > 0),
    currency            TEXT        NOT NULL CHECK (length(btrim(currency)) > 0),
    status              TEXT        NOT NULL DEFAULT 'pending'
                                    CHECK (status IN ('pending','processing','authorized','paid','failed',
                                                      'partially_refunded','refunded','disputed','chargeback','cancelled')),
    failure_reason      TEXT        NOT NULL DEFAULT ''
                                    CHECK (failure_reason IN ('', 'card_declined', 'expired_card',
                                                              'insufficient_funds', 'processing_error', 'payment_failed')),
    payment_method_id   UUID        REFERENCES rider_payment_methods(id) ON DELETE SET NULL,
    method_type         TEXT        NOT NULL DEFAULT '',
    method_brand        TEXT        NOT NULL DEFAULT '',
    method_last4        TEXT        NOT NULL DEFAULT '',
    provider            TEXT        NOT NULL DEFAULT '',
    provider_payment_id TEXT        NOT NULL DEFAULT '',
    authorized_at       TIMESTAMPTZ,
    paid_at             TIMESTAMPTZ,
    failed_at           TIMESTAMPTZ,
    cancelled_at        TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (ride_id, kind)
);
CREATE INDEX IF NOT EXISTS idx_payments_rider ON payments(rider_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payments_status ON payments(status, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_payments_provider_payment
    ON payments(provider, provider_payment_id) WHERE provider_payment_id <> '';

CREATE TABLE IF NOT EXISTS payment_ledger_entries (
    id                 UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    payment_id         UUID        NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
    ride_id            UUID        REFERENCES rides(id) ON DELETE SET NULL,
    entry_type         TEXT        NOT NULL CHECK (entry_type IN ('authorization','capture','refund','chargeback','fee','tip','adjustment')),
    amount_cents       BIGINT      NOT NULL CHECK (amount_cents <> 0),
    currency           TEXT        NOT NULL CHECK (length(btrim(currency)) > 0),
    provider_reference TEXT        NOT NULL DEFAULT '',
    idempotency_key    TEXT        NOT NULL DEFAULT '',
    actor              TEXT        NOT NULL DEFAULT '',
    created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_payment_ledger_idempotency
    ON payment_ledger_entries(idempotency_key) WHERE idempotency_key <> '';
CREATE INDEX IF NOT EXISTS idx_payment_ledger_payment
    ON payment_ledger_entries(payment_id, created_at, id);
CREATE INDEX IF NOT EXISTS idx_payment_ledger_ride
    ON payment_ledger_entries(ride_id) WHERE ride_id IS NOT NULL;

-- Ledger rows are append-only immutable accounting facts: corrections are
-- compensating entries, never UPDATE/DELETE. The trigger enforces this even
-- for direct SQL callers.
CREATE OR REPLACE FUNCTION payment_ledger_entries_immutable()
RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'payment_ledger_entries is append-only; corrections must be compensating entries';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_payment_ledger_entries_immutable ON payment_ledger_entries;
CREATE TRIGGER trg_payment_ledger_entries_immutable
    BEFORE UPDATE OR DELETE ON payment_ledger_entries
    FOR EACH ROW EXECUTE FUNCTION payment_ledger_entries_immutable();

-- The obligation amount/currency/kind/ride are immutable once recorded; a
-- change in the final charge is a new ledger adjustment, never an in-place
-- mutation of the original obligation.
CREATE OR REPLACE FUNCTION payments_immutable_obligation()
RETURNS trigger AS $$
BEGIN
    IF NEW.ride_id IS DISTINCT FROM OLD.ride_id
       OR NEW.rider_id IS DISTINCT FROM OLD.rider_id
       OR NEW.kind IS DISTINCT FROM OLD.kind
       OR NEW.amount_cents IS DISTINCT FROM OLD.amount_cents
       OR NEW.currency IS DISTINCT FROM OLD.currency THEN
        RAISE EXCEPTION 'payment obligation identity/amount is immutable; record a compensating ledger adjustment';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_payments_immutable_obligation ON payments;
CREATE TRIGGER trg_payments_immutable_obligation
    BEFORE UPDATE ON payments
    FOR EACH ROW EXECUTE FUNCTION payments_immutable_obligation();

CREATE TABLE IF NOT EXISTS payment_refunds (
    id                 UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    payment_id         UUID        NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
    amount_cents       BIGINT      NOT NULL CHECK (amount_cents > 0),
    currency           TEXT        NOT NULL CHECK (length(btrim(currency)) > 0),
    status             TEXT        NOT NULL DEFAULT 'succeeded'
                                   CHECK (status IN ('pending','succeeded','failed','cancelled')),
    reason             TEXT        NOT NULL DEFAULT '',
    provider_refund_id TEXT        NOT NULL DEFAULT '',
    idempotency_key    TEXT        NOT NULL DEFAULT '',
    actor              TEXT        NOT NULL DEFAULT '',
    created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_payment_refunds_idempotency
    ON payment_refunds(idempotency_key) WHERE idempotency_key <> '';
CREATE INDEX IF NOT EXISTS idx_payment_refunds_payment
    ON payment_refunds(payment_id, created_at DESC);

CREATE TABLE IF NOT EXISTS payment_disputes (
    id                  UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    payment_id          UUID        NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
    kind                TEXT        NOT NULL CHECK (kind IN ('dispute','chargeback')),
    provider_dispute_id TEXT        NOT NULL DEFAULT '',
    provider_event_id   TEXT        NOT NULL DEFAULT '',
    amount_cents        BIGINT      NOT NULL CHECK (amount_cents > 0),
    currency            TEXT        NOT NULL CHECK (length(btrim(currency)) > 0),
    status              TEXT        NOT NULL DEFAULT 'open'
                                    CHECK (status IN ('open','won','lost','accepted','closed')),
    reason              TEXT        NOT NULL DEFAULT '',
    idempotency_key     TEXT        NOT NULL DEFAULT '',
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    resolved_at         TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_payment_disputes_idempotency
    ON payment_disputes(idempotency_key) WHERE idempotency_key <> '';
CREATE UNIQUE INDEX IF NOT EXISTS uq_payment_disputes_provider
    ON payment_disputes(provider_dispute_id) WHERE provider_dispute_id <> '';
CREATE INDEX IF NOT EXISTS idx_payment_disputes_payment
    ON payment_disputes(payment_id, created_at DESC);

CREATE TABLE IF NOT EXISTS payment_webhook_events (
    id                  UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    provider            TEXT        NOT NULL CHECK (length(btrim(provider)) > 0),
    provider_event_id   TEXT        NOT NULL CHECK (length(btrim(provider_event_id)) > 0),
    event_type          TEXT        NOT NULL DEFAULT '',
    payload_hash        TEXT        NOT NULL DEFAULT '',
    signature           TEXT        NOT NULL DEFAULT '',
    signature_timestamp BIGINT      NOT NULL DEFAULT 0,
    payload             JSONB       NOT NULL DEFAULT '{}'::jsonb
                                    CHECK (jsonb_typeof(payload) = 'object'),
    status              TEXT        NOT NULL DEFAULT 'received'
                                    CHECK (status IN ('received','processed','failed','ignored')),
    error               TEXT        NOT NULL DEFAULT '',
    attempts            INTEGER     NOT NULL DEFAULT 1 CHECK (attempts >= 0),
    received_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    processed_at        TIMESTAMPTZ,
    UNIQUE (provider, provider_event_id)
);
CREATE INDEX IF NOT EXISTS idx_payment_webhooks_status
    ON payment_webhook_events(status, received_at DESC);

CREATE TABLE IF NOT EXISTS payment_reconciliation_records (
    id                    UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    provider              TEXT        NOT NULL CHECK (length(btrim(provider)) > 0),
    batch_id              TEXT        NOT NULL CHECK (length(btrim(batch_id)) > 0),
    line_id               TEXT        NOT NULL CHECK (length(btrim(line_id)) > 0),
    provider_charge_id    TEXT        NOT NULL DEFAULT '',
    payment_id            UUID        REFERENCES payments(id) ON DELETE SET NULL,
    attempt_id            UUID,
    amount_cents          BIGINT      NOT NULL,
    currency              TEXT        NOT NULL,
    expected_amount_cents BIGINT      NOT NULL DEFAULT 0,
    outcome               TEXT        NOT NULL CHECK (outcome IN ('matched','mismatched','unmatched')),
    detail                TEXT        NOT NULL DEFAULT '',
    created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (provider, batch_id, line_id)
);
CREATE INDEX IF NOT EXISTS idx_payment_reconciliation_outcome
    ON payment_reconciliation_records(outcome, created_at DESC);

-- Backfill existing ride obligations and attempts BEFORE the legacy fields are
-- considered historical. The DO blocks tolerate reduced test schemas that omit
-- some ride/tip/attempt tables or columns while keeping production parity.
DO $$
DECLARE
    has_ride_fare_cols BOOLEAN;
    has_cancel_col BOOLEAN;
    has_attempts BOOLEAN;
    has_tips BOOLEAN;
BEGIN
    SELECT COUNT(*) = 8 INTO has_ride_fare_cols
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'rides'
      AND column_name IN ('total_fare','fare_currency','payment_status','payment_method_id',
                          'payment_paid_at','payment_failed_at','payment_failure_reason',
                          'driver_id');

    IF has_ride_fare_cols THEN
        EXECUTE $sql$
            INSERT INTO payments
                (ride_id, rider_id, driver_id, kind, amount_cents, currency, status,
                 failure_reason, payment_method_id, method_type, method_brand, method_last4,
                 paid_at, failed_at, created_at, updated_at)
            SELECT r.id, r.rider_id, r.driver_id, 'ride_fare',
                   GREATEST(1, round((r.total_fare::numeric) * 100)::bigint),
                   COALESCE(NULLIF(btrim(r.fare_currency), ''), 'USD'),
                   CASE r.payment_status WHEN 'paid' THEN 'paid' WHEN 'failed' THEN 'failed' ELSE 'pending' END,
                   CASE WHEN r.payment_status = 'failed' THEN
                       CASE WHEN r.payment_failure_reason IN ('card_declined','expired_card','insufficient_funds','processing_error','payment_failed')
                            THEN r.payment_failure_reason ELSE 'payment_failed' END
                   ELSE '' END,
                   r.payment_method_id,
                   COALESCE(pm.method_type, ''), COALESCE(pm.brand, ''), COALESCE(pm.last4, ''),
                   CASE WHEN r.payment_status = 'paid' THEN r.payment_paid_at ELSE NULL END,
                   CASE WHEN r.payment_status = 'failed' THEN r.payment_failed_at ELSE NULL END,
                   r.created_at, r.updated_at
            FROM rides r
            LEFT JOIN rider_payment_methods pm ON pm.id = r.payment_method_id
            WHERE r.total_fare > 0 AND round((r.total_fare::numeric) * 100) > 0
            ON CONFLICT (ride_id, kind) DO NOTHING
        $sql$;
    END IF;

    SELECT COUNT(*) = 1 INTO has_cancel_col
    FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'rides' AND column_name = 'cancellation_fee';

    IF has_cancel_col AND has_ride_fare_cols THEN
        EXECUTE $sql$
            INSERT INTO payments (ride_id, rider_id, driver_id, kind, amount_cents, currency, status,
                                  payment_method_id, method_type, method_brand, method_last4, created_at, updated_at)
            SELECT r.id, r.rider_id, r.driver_id, 'cancellation_fee',
                   GREATEST(1, round((r.cancellation_fee::numeric) * 100)::bigint),
                   COALESCE(NULLIF(btrim(r.fare_currency), ''), 'USD'), 'pending',
                   r.payment_method_id,
                   COALESCE(pm.method_type, ''), COALESCE(pm.brand, ''), COALESCE(pm.last4, ''),
                   r.created_at, r.updated_at
            FROM rides r
            LEFT JOIN rider_payment_methods pm ON pm.id = r.payment_method_id
            WHERE r.cancellation_fee > 0 AND round((r.cancellation_fee::numeric) * 100) > 0
            ON CONFLICT (ride_id, kind) DO NOTHING
        $sql$;
    END IF;

    SELECT to_regclass(quote_ident(current_schema()) || '.payment_attempts') IS NOT NULL INTO has_attempts;
    IF has_attempts THEN
        EXECUTE $sql$
            ALTER TABLE payment_attempts
                ADD COLUMN IF NOT EXISTS payment_id UUID REFERENCES payments(id) ON DELETE SET NULL,
                ADD COLUMN IF NOT EXISTS provider TEXT NOT NULL DEFAULT '',
                ADD COLUMN IF NOT EXISTS provider_event_id TEXT NOT NULL DEFAULT '',
                ADD COLUMN IF NOT EXISTS method_type TEXT NOT NULL DEFAULT '',
                ADD COLUMN IF NOT EXISTS method_brand TEXT NOT NULL DEFAULT '',
                ADD COLUMN IF NOT EXISTS method_last4 TEXT NOT NULL DEFAULT ''
        $sql$;
        EXECUTE $sql$
            UPDATE payment_attempts a
            SET payment_id = p.id
            FROM payments p
            WHERE a.payment_id IS NULL AND p.ride_id = a.ride_id AND p.kind = 'ride_fare'
        $sql$;
        EXECUTE $sql$
            UPDATE payment_attempts a
            SET method_type = COALESCE(pm.method_type, ''),
                method_brand = COALESCE(pm.brand, ''),
                method_last4 = COALESCE(pm.last4, '')
            FROM rider_payment_methods pm
            WHERE pm.id = a.payment_method_id
              AND a.method_type = '' AND a.method_brand = '' AND a.method_last4 = ''
        $sql$;
        EXECUTE $sql$
            CREATE INDEX IF NOT EXISTS idx_payment_attempts_payment
                ON payment_attempts(payment_id) WHERE payment_id IS NOT NULL
        $sql$;
        EXECUTE $sql$
            CREATE INDEX IF NOT EXISTS idx_payment_attempts_provider_charge
                ON payment_attempts(provider, provider_charge_id) WHERE provider_charge_id <> ''
        $sql$;
    END IF;

    SELECT to_regclass(quote_ident(current_schema()) || '.ride_tips') IS NOT NULL INTO has_tips;
    IF has_tips THEN
        EXECUTE $sql$
            ALTER TABLE ride_tips
                ADD COLUMN IF NOT EXISTS amount_cents BIGINT,
                ADD COLUMN IF NOT EXISTS payment_id UUID REFERENCES payments(id) ON DELETE SET NULL
        $sql$;
        EXECUTE $sql$
            UPDATE ride_tips
            SET amount_cents = GREATEST(1, round((amount::numeric) * 100)::bigint)
            WHERE amount_cents IS NULL AND amount > 0
        $sql$;
        EXECUTE $sql$
            INSERT INTO payments (ride_id, rider_id, kind, amount_cents, currency, status,
                                  payment_method_id, method_type, method_brand, method_last4, created_at, updated_at)
            SELECT t.ride_id, t.rider_id, 'tip', t.amount_cents, COALESCE(NULLIF(btrim(t.currency), ''), 'USD'),
                   'pending', t.payment_method_id,
                   COALESCE(pm.method_type, ''), COALESCE(pm.brand, ''), COALESCE(pm.last4, ''),
                   t.created_at, t.created_at
            FROM ride_tips t
            LEFT JOIN rider_payment_methods pm ON pm.id = t.payment_method_id
            WHERE t.amount_cents IS NOT NULL AND t.amount_cents > 0
            ON CONFLICT (ride_id, kind) DO NOTHING
        $sql$;
        EXECUTE $sql$
            UPDATE ride_tips t
            SET payment_id = p.id
            FROM payments p
            WHERE t.payment_id IS NULL AND p.ride_id = t.ride_id AND p.kind = 'tip'
        $sql$;
    END IF;

    -- Backfill capture ledger entries ONLY for rides already marked paid: a
    -- pending/failed ride never receives fake capture evidence.
    IF has_attempts THEN
        EXECUTE $sql$
            INSERT INTO payment_ledger_entries
                (payment_id, ride_id, entry_type, amount_cents, currency, provider_reference, idempotency_key, actor, created_at)
            SELECT p.id, p.ride_id, 'capture', p.amount_cents, p.currency,
                   COALESCE((SELECT a.provider_charge_id
                             FROM payment_attempts a
                             WHERE a.ride_id = p.ride_id AND a.status = 'paid' AND a.provider_charge_id <> ''
                             ORDER BY COALESCE(a.finished_at, a.created_at) DESC, a.id DESC
                             LIMIT 1), ''),
                   'legacy:capture:' || p.id::text, 'system:backfill',
                   COALESCE(p.paid_at, p.created_at)
            FROM payments p
            WHERE p.kind = 'ride_fare' AND p.status = 'paid'
            ON CONFLICT (idempotency_key) WHERE idempotency_key <> '' DO NOTHING
        $sql$;
    ELSE
        EXECUTE $sql$
            INSERT INTO payment_ledger_entries
                (payment_id, ride_id, entry_type, amount_cents, currency, provider_reference, idempotency_key, actor, created_at)
            SELECT p.id, p.ride_id, 'capture', p.amount_cents, p.currency, '',
                   'legacy:capture:' || p.id::text, 'system:backfill',
                   COALESCE(p.paid_at, p.created_at)
            FROM payments p
            WHERE p.kind = 'ride_fare' AND p.status = 'paid'
            ON CONFLICT (idempotency_key) WHERE idempotency_key <> '' DO NOTHING
        $sql$;
    END IF;

    IF has_ride_fare_cols AND has_cancel_col THEN
        EXECUTE $sql$
            INSERT INTO payment_ledger_entries
                (payment_id, ride_id, entry_type, amount_cents, currency, idempotency_key, actor, created_at)
            SELECT p.id, p.ride_id, 'fee', p.amount_cents, p.currency,
                   'legacy:fee:' || p.ride_id::text, 'system:backfill', p.created_at
            FROM payments p
            WHERE p.kind = 'cancellation_fee' AND p.status = 'pending'
            ON CONFLICT (idempotency_key) WHERE idempotency_key <> '' DO NOTHING
        $sql$;
    END IF;

    IF has_tips THEN
        EXECUTE $sql$
            INSERT INTO payment_ledger_entries
                (payment_id, ride_id, entry_type, amount_cents, currency, idempotency_key, actor, created_at)
            SELECT p.id, p.ride_id, 'tip', p.amount_cents, p.currency,
                   'legacy:tip:' || p.ride_id::text, 'system:backfill', p.created_at
            FROM payments p
            WHERE p.kind = 'tip'
            ON CONFLICT (idempotency_key) WHERE idempotency_key <> '' DO NOTHING
        $sql$;
    END IF;
END $$;
