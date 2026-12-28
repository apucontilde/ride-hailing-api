-- 045_observability_and_audit.up.sql
--
-- Observability + audit completion (api_plans/[ops]_observability_and_audit.md):
--   1. Enforce the append-only contract of the audit log stream (migration 029)
--      at the database level; retention/deletion is a privileged operator
--      action, never an application query.
--   2. Carry W3C traceparent context across the transactional outbox so a
--      relay worker continues the producing request's trace
--      (HTTP -> service -> outbox producer -> relay worker -> dispatcher).

CREATE OR REPLACE FUNCTION audit_logs_reject_mutation()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'audit_logs is append-only: % is not permitted', TG_OP
        USING ERRCODE = 'insufficient_privilege';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_audit_logs_append_only ON audit_logs;
CREATE TRIGGER trg_audit_logs_append_only
    BEFORE UPDATE OR DELETE ON audit_logs
    FOR EACH ROW
    EXECUTE FUNCTION audit_logs_reject_mutation();

-- Filter indexes for the admin/audit query API (action/outcome + keyset page).
CREATE INDEX IF NOT EXISTS idx_audit_logs_action_created
    ON audit_logs(action, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_outcome_created
    ON audit_logs(outcome, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_actor_created
    ON audit_logs(actor_id, created_at DESC, id DESC);

-- Trace context propagation into the outbox relay. Empty string means no
-- active trace; a non-empty value is a validated W3C traceparent header value.
ALTER TABLE outbox_events
    ADD COLUMN IF NOT EXISTS traceparent TEXT NOT NULL DEFAULT '';
