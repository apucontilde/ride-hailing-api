-- 055_cash_payment_report.up.sql
--
-- Rider-reported Cash payment (api_plans/[payments]_rider_cash_payment_report.md).
-- Advisory signal only: records when the rider reported paying the driver
-- directly; never payment settlement evidence (payment_status stays accounting
-- truth and only the assigned driver's confirm-received endpoint may mark Cash
-- paid). Fresh-start additive nullable column, no backfill.

ALTER TABLE rides
    ADD COLUMN IF NOT EXISTS cash_payment_reported_at TIMESTAMPTZ;
