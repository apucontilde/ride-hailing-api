-- 041_shared_state.down.sql
-- Documentation only: the migration runner executes *.up.sql exclusively and
-- migrations are append-only. Shared-state tables are safe to drop only after
-- every API replica has been stopped and reverted to STATE_BACKEND=memory.
DROP TABLE IF EXISTS ws_presence;
DROP TABLE IF EXISTS state_leases;
DROP TABLE IF EXISTS rate_limit_hits;
