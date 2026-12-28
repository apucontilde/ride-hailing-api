-- 029_audit_logs.up.sql
--
-- Append-only audit log stream for security-sensitive actions
-- (api_plans/[ops]_observability_and_audit.md). Rows record WHO did WHAT to
-- WHICH resource, when, with the request correlation id and a safe metadata
-- object. There is intentionally no UPDATE/DELETE repository API: rows are
-- append-only records and deletions are governed by a separate retention/
-- redaction policy.
--
-- actor_id is nullable for system/background actions and is deliberately not a
-- foreign key to users: an audit record must survive account deletion and must
-- also be able to name non-user service principals.
--
-- No secrets, provider credentials, PANs or CVVs belong in metadata. The
-- application boundary sanitizes metadata before insert (see
-- internal/model/audit_log.go); the table still constrains it to a JSON object
-- so a malformed payload cannot be stored as an array/scalar.

CREATE TABLE IF NOT EXISTS audit_logs (
    id            UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    actor_id      TEXT,
    actor_role    TEXT        NOT NULL DEFAULT '',
    actor_scope   TEXT        NOT NULL DEFAULT '',
    action        TEXT        NOT NULL CHECK (length(btrim(action)) > 0),
    resource_type TEXT        NOT NULL CHECK (length(btrim(resource_type)) > 0),
    resource_id   TEXT        NOT NULL CHECK (length(btrim(resource_id)) > 0),
    request_id    TEXT        NOT NULL DEFAULT '',
    outcome       TEXT        NOT NULL CHECK (outcome IN ('success','denied','failure','system')),
    metadata      JSONB       NOT NULL DEFAULT '{}'::jsonb
                              CHECK (jsonb_typeof(metadata) = 'object'),
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Resource history lookup (newest first), e.g. all audits for payment/ride X.
CREATE INDEX IF NOT EXISTS idx_audit_logs_resource
    ON audit_logs(resource_type, resource_id, created_at DESC);

-- Actor lookup (newest first), e.g. an admin/support user's activity.
CREATE INDEX IF NOT EXISTS idx_audit_logs_actor
    ON audit_logs(actor_id, created_at DESC);

-- Global chronological cursor pagination and time-window queries.
CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at
    ON audit_logs(created_at DESC, id DESC);

-- Request correlation lookup for incident/support investigations.
CREATE INDEX IF NOT EXISTS idx_audit_logs_request_id
    ON audit_logs(request_id) WHERE request_id <> '';
