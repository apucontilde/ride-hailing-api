-- 054_turn_restrictions.down.sql
--
-- Documentation only: the migration runner executes only *.up.sql files.
DROP INDEX IF EXISTS rn_turn_restrictions_from;
DROP INDEX IF EXISTS rn_turn_restrictions_via;
DROP TABLE IF EXISTS road_turn_restrictions;
