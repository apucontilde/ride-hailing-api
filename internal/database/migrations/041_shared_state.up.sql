-- 041_shared_state.up.sql
--
-- Shared multi-instance coordination state (api_plans/[ops]_multi_instance_state.md).
-- Postgres is already the system of record, so the shared-state backend uses
-- tables + advisory locks + LISTEN/NOTIFY here instead of adding Redis or any
-- other service dependency. STATE_BACKEND=postgres opts a deployment into this
-- path; the default STATE_BACKEND=memory keeps single-instance behavior
-- unchanged. Redis remains intentionally absent (not_configured in health).
--
-- Append-only and self-healing: every object is IF NOT EXISTS so the migration
-- converges on reused volumes as well as fresh databases.

-- Distributed sliding-window rate limits. One row per admitted request; rows
-- older than the window are pruned per key on the next admission check (and by
-- an optional background sweep). Per-key transactions take a PostgreSQL
-- advisory lock so concurrent replicas cannot both admit past the limit.
CREATE TABLE IF NOT EXISTS rate_limit_hits (
    limit_key TEXT        NOT NULL CHECK (length(btrim(limit_key)) > 0),
    hit_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_rate_limit_hits_key_hit
    ON rate_limit_hits(limit_key, hit_at);
CREATE INDEX IF NOT EXISTS idx_rate_limit_hits_hit_at
    ON rate_limit_hits(hit_at);

-- Cross-replica leases (idempotency in-flight locks and future single-writer
-- jobs). A lease is owned by one owner until it is released or expires; an
-- expired lease is reclaimable by any replica (failover).
CREATE TABLE IF NOT EXISTS state_leases (
    lease_key  TEXT        PRIMARY KEY CHECK (length(btrim(lease_key)) > 0),
    owner      TEXT        NOT NULL CHECK (length(btrim(owner)) > 0),
    expires_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_state_leases_expires_at
    ON state_leases(expires_at);

-- Shared WebSocket presence registry. One row per connected user (the newest
-- connection owns the row, matching the single-instance hub's evict-on-reconnect
-- behavior). expires_at is refreshed by the owning instance's keepalive tick;
-- a half-open socket stops being refreshed and expires naturally. Push
-- suppression (notifyOffline) and dispatch liveness read this table so a user
-- connected to another replica is not treated as offline.
CREATE TABLE IF NOT EXISTS ws_presence (
    user_id       TEXT        PRIMARY KEY CHECK (length(btrim(user_id)) > 0),
    instance_id   TEXT        NOT NULL CHECK (length(btrim(instance_id)) > 0),
    connection_id TEXT        NOT NULL CHECK (length(btrim(connection_id)) > 0),
    last_seen     TIMESTAMPTZ NOT NULL,
    expires_at    TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ws_presence_expires_at
    ON ws_presence(expires_at);
