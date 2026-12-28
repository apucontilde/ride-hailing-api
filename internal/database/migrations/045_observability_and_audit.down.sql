-- 045_observability_and_audit.down.sql
--
-- Documentation-only rollback (migrations/*.down.sql are not executed by the
-- embedder). Dropping these objects re-opens UPDATE/DELETE on audit_logs and
-- removes outbox trace context propagation.

ALTER TABLE outbox_events DROP COLUMN IF EXISTS traceparent;
DROP TRIGGER IF EXISTS trg_audit_logs_append_only ON audit_logs;
DROP FUNCTION IF EXISTS audit_logs_reject_mutation();
DROP INDEX IF EXISTS idx_audit_logs_actor_created;
DROP INDEX IF EXISTS idx_audit_logs_outcome_created;
DROP INDEX IF EXISTS idx_audit_logs_action_created;
