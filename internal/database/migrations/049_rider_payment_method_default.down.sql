-- 049_rider_payment_method_default.down.sql
--
-- Documentation-only rollback (the migration runner executes only .up.sql).
DROP INDEX IF EXISTS ux_rider_payment_methods_one_default;
ALTER TABLE rider_payment_methods DROP COLUMN IF EXISTS is_default;
