-- 044_optimistic_concurrency_and_outbox.up.sql
--
-- Optimistic concurrency for rider/driver-editable records and an idempotent
-- self-healing pass over the transactional outbox
-- (api_plans/[consistency]_conditional_transitions_and_outbox.md).
--
-- Every edited aggregate carries an explicit version integer. Writers provide
-- the version they read (or the server supplies the version it just loaded)
-- and the UPDATE is guarded by `WHERE id = $1 AND version = $expected`; a zero
-- row update is a typed stale-version conflict (409 CONFLICT). status CAS
-- remains the guard for ride lifecycle transitions; versioning additionally
-- protects data mutations (destination, preferences, profile, ride payment
-- method) where lost updates are possible.

ALTER TABLE rides
    ADD COLUMN IF NOT EXISTS version BIGINT NOT NULL DEFAULT 1;
ALTER TABLE riders
    ADD COLUMN IF NOT EXISTS version BIGINT NOT NULL DEFAULT 1;
ALTER TABLE drivers
    ADD COLUMN IF NOT EXISTS version BIGINT NOT NULL DEFAULT 1;
ALTER TABLE users
    ADD COLUMN IF NOT EXISTS version BIGINT NOT NULL DEFAULT 1;
ALTER TABLE rider_preferences
    ADD COLUMN IF NOT EXISTS version BIGINT NOT NULL DEFAULT 1;
ALTER TABLE rider_payment_methods
    ADD COLUMN IF NOT EXISTS version BIGINT NOT NULL DEFAULT 1;

-- Self-healing outbox schema (migration 030 is the original owner). Keeping
-- the ensure block here makes a partially-evolved database converge and gives
-- the relay/consumer tables a single modern shape.
CREATE TABLE IF NOT EXISTS outbox_events (
    id             UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    aggregate_type TEXT        NOT NULL CHECK (length(btrim(aggregate_type)) > 0),
    aggregate_id   TEXT        NOT NULL CHECK (length(btrim(aggregate_id)) > 0),
    event_type     TEXT        NOT NULL CHECK (length(btrim(event_type)) > 0),
    payload        JSONB       NOT NULL DEFAULT '{}'::jsonb
                               CHECK (jsonb_typeof(payload) = 'object'),
    dedup_key      TEXT,
    status         TEXT        NOT NULL DEFAULT 'pending'
                               CHECK (status IN ('pending','processing','processed','dead')),
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    available_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    attempts       INTEGER     NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    max_attempts   INTEGER     NOT NULL DEFAULT 5 CHECK (max_attempts > 0),
    last_error     TEXT        NOT NULL DEFAULT '',
    claimed_by     TEXT,
    claimed_at     TIMESTAMPTZ,
    lease_until    TIMESTAMPTZ,
    processed_at   TIMESTAMPTZ,
    CHECK (dedup_key IS NULL OR length(btrim(dedup_key)) > 0),
    CHECK (status <> 'processing' OR (claimed_by IS NOT NULL AND lease_until IS NOT NULL))
);

ALTER TABLE outbox_events ADD COLUMN IF NOT EXISTS payload JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE outbox_events ADD COLUMN IF NOT EXISTS dedup_key TEXT;
ALTER TABLE outbox_events ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'pending';
ALTER TABLE outbox_events ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE outbox_events ADD COLUMN IF NOT EXISTS available_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE outbox_events ADD COLUMN IF NOT EXISTS attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE outbox_events ADD COLUMN IF NOT EXISTS max_attempts INTEGER NOT NULL DEFAULT 5;
ALTER TABLE outbox_events ADD COLUMN IF NOT EXISTS last_error TEXT NOT NULL DEFAULT '';
ALTER TABLE outbox_events ADD COLUMN IF NOT EXISTS claimed_by TEXT;
ALTER TABLE outbox_events ADD COLUMN IF NOT EXISTS claimed_at TIMESTAMPTZ;
ALTER TABLE outbox_events ADD COLUMN IF NOT EXISTS lease_until TIMESTAMPTZ;
ALTER TABLE outbox_events ADD COLUMN IF NOT EXISTS processed_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_outbox_events_claimable
    ON outbox_events(available_at, created_at, id)
    WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_outbox_events_lease_expiry
    ON outbox_events(lease_until)
    WHERE status = 'processing' AND lease_until IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_outbox_events_unprocessed
    ON outbox_events(created_at, id)
    WHERE processed_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_outbox_events_processed
    ON outbox_events(processed_at DESC)
    WHERE processed_at IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_outbox_events_dedup_key
    ON outbox_events(dedup_key)
    WHERE dedup_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_outbox_events_aggregate
    ON outbox_events(aggregate_type, aggregate_id, created_at DESC);

-- Consumer-side idempotency receipts: at-least-once delivery may dispatch the
-- same event id more than once (crash between side effect and finalize); a
-- consumer records its (consumer, event_id) receipt in the same local unit of
-- work so a replay is a no-op.
CREATE TABLE IF NOT EXISTS outbox_consumer_receipts (
    consumer    TEXT        NOT NULL CHECK (length(btrim(consumer)) > 0),
    event_id    UUID        NOT NULL REFERENCES outbox_events(id) ON DELETE CASCADE,
    outcome     TEXT        NOT NULL DEFAULT 'processed',
    processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (consumer, event_id)
);
