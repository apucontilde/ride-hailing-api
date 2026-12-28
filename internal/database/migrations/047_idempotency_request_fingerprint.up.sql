-- 047_idempotency_request_fingerprint.up.sql
-- Idempotency replay must be bound to one logical request. Every stored row
-- carries a canonical request fingerprint (method + route + concrete path +
-- canonical query + normalized JSON body), and reusing the same user/key for a
-- different request answers 409 IDEMPOTENCY_KEY_REUSED.
--
-- Legacy rows were recorded before fingerprints existed and cannot be proven
-- equivalent to any retry. Invalidate them rather than replaying them under a
-- new payload; clients must use a fresh Idempotency-Key.
--
-- Append-only and self-healing (migrate.go is non-atomic): rerunning the
-- guarded column add and idempotent delete is safe. Do NOT wrap in BEGIN.

ALTER TABLE idempotency_keys
    ADD COLUMN IF NOT EXISTS request_fingerprint TEXT;

DELETE FROM idempotency_keys
 WHERE request_fingerprint IS NULL
    OR btrim(request_fingerprint) = '';

COMMENT ON COLUMN idempotency_keys.request_fingerprint IS
    'Canonical SHA-256 fingerprint (v1:<hex>) of method, route, concrete path, query and normalized JSON body; NULL/empty legacy rows are invalidated and never replayed.';
