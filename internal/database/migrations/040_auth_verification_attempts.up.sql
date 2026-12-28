-- 040_auth_verification_attempts.up.sql
--
-- Per-code failed-attempt counter for email/phone verification codes
-- (api_plans/[auth]_social_provider_hardening.md). Reaching the configured cap
-- consumes the code atomically so a six-digit code cannot be brute-forced
-- within its TTL. Self-healing for schemas created before this migration.
ALTER TABLE verification_codes
    ADD COLUMN IF NOT EXISTS failed_attempts INTEGER NOT NULL DEFAULT 0;
