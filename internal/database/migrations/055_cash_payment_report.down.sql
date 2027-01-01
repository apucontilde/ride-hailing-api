-- 055_cash_payment_report.down.sql (documentation only; migrations are up-only)
ALTER TABLE rides DROP COLUMN IF EXISTS cash_payment_reported_at;
