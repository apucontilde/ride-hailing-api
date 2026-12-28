-- 035_payment_domain_model.down.sql
--
-- Documentation-only rollback for local development. The migration runner
-- never executes down files; production rollbacks must preserve accounting
-- history and are intentionally out of scope.

DROP TRIGGER IF EXISTS trg_payments_immutable_obligation ON payments;
DROP TRIGGER IF EXISTS trg_payment_ledger_entries_immutable ON payment_ledger_entries;
DROP FUNCTION IF EXISTS payments_immutable_obligation();
DROP FUNCTION IF EXISTS payment_ledger_entries_immutable();
DROP TABLE IF EXISTS payment_reconciliation_records;
DROP TABLE IF EXISTS payment_webhook_events;
DROP TABLE IF EXISTS payment_disputes;
DROP TABLE IF EXISTS payment_refunds;
DROP TABLE IF EXISTS payment_ledger_entries;
DROP TABLE IF EXISTS payments;
