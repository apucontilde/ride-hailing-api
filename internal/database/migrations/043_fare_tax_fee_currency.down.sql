-- 043_fare_tax_fee_currency.down.sql
-- Documentation only: migrations run up.sql only (internal/database/migrate.go).
-- The additive ride breakdown columns are left in place on rollback so booked
-- historical breakdowns are never destroyed.

DROP TRIGGER IF EXISTS trg_fare_tax_fee_rules_currency ON fare_tax_fee_rules;
DROP FUNCTION IF EXISTS fare_tax_fee_rules_currency_matches_region();
DROP TABLE IF EXISTS fare_tax_fee_rules;
