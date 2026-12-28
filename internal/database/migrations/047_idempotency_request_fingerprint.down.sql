-- 047_idempotency_request_fingerprint.down.sql
-- Documentation only (migrations are append-only).
ALTER TABLE idempotency_keys
    DROP COLUMN IF EXISTS request_fingerprint;
