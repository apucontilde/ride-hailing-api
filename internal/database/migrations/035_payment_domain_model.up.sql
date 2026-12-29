-- 035_payment_domain_model.up.sql
--
-- First-class payment domain, immutable integer-cent ledger, refunds /
-- disputes / chargebacks, verified webhook log and settlement reconciliation
-- (api_plans/[payments]_payment_domain_model.md, stage 05).
--
-- Append-only and self-healing: every table/index/column is IF NOT EXISTS.
-- All amounts in the payment-domain columns are integer minor units (cents);
-- fresh-start schema has no legacy payment backfill. Existing rides.payment_status
-- and payment_attempts lifecycle columns are preserved unchanged; payments.status
-- is the richer accounting state, while rides.payment_status remains the
-- rider-facing pending/paid/failed summary.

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
-- Payment-domain linkage columns on the existing attempt/tip tables.
ALTER TABLE payment_attempts
    ADD COLUMN IF NOT EXISTS payment_id UUID REFERENCES payments(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS provider TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS provider_event_id TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS method_type TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS method_brand TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS method_last4 TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_payment_attempts_payment
    ON payment_attempts(payment_id) WHERE payment_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_payment_attempts_provider_charge
    ON payment_attempts(provider, provider_charge_id) WHERE provider_charge_id <> '';

ALTER TABLE ride_tips
    ADD COLUMN IF NOT EXISTS payment_id UUID REFERENCES payments(id) ON DELETE SET NULL;