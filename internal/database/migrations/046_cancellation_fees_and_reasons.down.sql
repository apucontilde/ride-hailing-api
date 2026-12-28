-- 046_cancellation_fees_and_reasons.down.sql
--
-- Documentation only (the runner executes *.up.sql only). Cancellation reason
-- catalog and fee policy are append-only versioned history; destructive rollback
-- is not part of the migration runner's contract.

DROP TRIGGER IF EXISTS trg_cancellation_fee_policies_currency ON cancellation_fee_policies;
DROP FUNCTION IF EXISTS cancellation_fee_policies_currency_matches_region();
ALTER TABLE rides
    DROP CONSTRAINT IF EXISTS rides_cancellation_fee_check,
    DROP COLUMN IF EXISTS cancelled_by,
    DROP COLUMN IF EXISTS cancellation_reason_code,
    DROP COLUMN IF EXISTS cancellation_reason_label,
    DROP COLUMN IF EXISTS cancellation_note,
    DROP COLUMN IF EXISTS cancellation_fee_cents,
    DROP COLUMN IF EXISTS cancellation_currency,
    DROP COLUMN IF EXISTS cancellation_fee_policy_id,
    DROP COLUMN IF EXISTS cancellation_fee_policy_snapshot,
    DROP COLUMN IF EXISTS cancellation_fee_waiver_reason,
    DROP COLUMN IF EXISTS cancellation_assessed_at;
DROP TABLE IF EXISTS cancellation_fee_policies;
DROP TABLE IF EXISTS cancellation_reasons;
