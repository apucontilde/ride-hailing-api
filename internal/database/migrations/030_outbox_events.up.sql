-- 030_outbox_events.up.sql
--
-- Transactional outbox for reliable at-least-once domain event delivery
-- (api_plans/[consistency]_conditional_transitions_and_outbox.md).
--
-- Rows are inserted in the same transaction as the authoritative state change
-- (EnqueueTx), then claimed and dispatched by relays with leasing, retry
-- backoff and a dead-letter terminal state. Delivery is at-least-once: a
-- worker may crash after dispatch and before finalizing, so a lease can expire
-- and the same event can be dispatched again. Consumers must be idempotent;
-- dedup_key lets producers suppress duplicate logical events and relays use
-- the event id as the stable delivery key.
--
-- payload is restricted to a JSON object so consumers can rely on a map-shaped
-- envelope and malformed scalar/array payloads cannot be stored.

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

-- Relay claim order: pending rows that are due, oldest available first.
-- Also used by the lease-expiry reclaim predicate's ordering companion.
CREATE INDEX IF NOT EXISTS idx_outbox_events_claimable
    ON outbox_events(available_at, created_at, id)
    WHERE status = 'pending';

-- Lease expiry sweep / reclaim of abandoned processing rows.
CREATE INDEX IF NOT EXISTS idx_outbox_events_lease_expiry
    ON outbox_events(lease_until)
    WHERE status = 'processing' AND lease_until IS NOT NULL;

-- Unprocessed scan (lag monitoring, pending/processing operational queries).
CREATE INDEX IF NOT EXISTS idx_outbox_events_unprocessed
    ON outbox_events(created_at, id)
    WHERE processed_at IS NULL;

-- Processed-history scan (retention, audit/ops queries).
CREATE INDEX IF NOT EXISTS idx_outbox_events_processed
    ON outbox_events(processed_at DESC)
    WHERE processed_at IS NOT NULL;

-- Idempotent producer enqueue: NULL dedup keys never collide; non-NULL keys
-- are unique across the outbox.
CREATE UNIQUE INDEX IF NOT EXISTS uq_outbox_events_dedup_key
    ON outbox_events(dedup_key)
    WHERE dedup_key IS NOT NULL;

-- Aggregate history lookup, e.g. all events emitted for ride/payment X.
CREATE INDEX IF NOT EXISTS idx_outbox_events_aggregate
    ON outbox_events(aggregate_type, aggregate_id, created_at DESC);
