-- 044_optimistic_concurrency_and_outbox.down.sql
--
-- Documentation-only rollback (the migration runner executes only .up.sql).
DROP TABLE IF EXISTS outbox_consumer_receipts;

ALTER TABLE rider_payment_methods DROP COLUMN IF EXISTS version;
ALTER TABLE rider_preferences DROP COLUMN IF EXISTS version;
ALTER TABLE users DROP COLUMN IF EXISTS version;
ALTER TABLE drivers DROP COLUMN IF EXISTS version;
ALTER TABLE riders DROP COLUMN IF EXISTS version;
ALTER TABLE rides DROP COLUMN IF EXISTS version;
