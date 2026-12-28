---
tag: auth
status: open
depends_on: ["landed [errors] HTTP contract (api_plans/STATUS.md)", "landed auth token contract (api_plans/STATUS.md)"]
---

# API: Email/phone verification and social login

## Goal

Make `POST /api/v1/auth/verify-email`, `POST /api/v1/auth/verify-phone`, and
`POST /api/v1/auth/social` real instead of ignoring codes or returning a placeholder. The mobile
apps must not expose verification/social UI until this backend is real.

## Verification codes

- Add a `verification_codes` table (migration 025/026) with `id`, `user_id`, `channel`
  (`email`/`phone`), `code_hash`, `expires_at`, `consumed_at`, `created_at`, and an index on
  `(user_id, channel, consumed_at)`.
- A code is single-use, expires (default 10 minutes), is stored only as a hash (reuse the auth
  token hashing helper), and `VerifyEmail`/`VerifyPhone` must:
  - require a non-empty code (`422 VALIDATION_ERROR` when missing);
  - validate against the latest unconsumed, unexpired code for that user/channel;
  - reject wrong/expired/reused codes with `400 BAD_REQUEST` and leave the user unverified;
  - consume the code and set `email_verified`/`phone_verified = true` on success, with a failed
    write returning `500 INTERNAL` and a failed write never answering success.
- Do not return or log raw codes in production responses. The existing test/dev code issuance path
  must be explicit and safe; if no delivery path exists, expose a documented dev-only issuance
  route/hook only under the existing development configuration, never a hardcoded universal code.

## Social login

- `POST /api/v1/auth/social` body `{provider, token}` must verifies the token through a real
  provider/config seam (no placeholder success). On a valid provider identity, find-or-create the
  rider user (role `rider`) by provider subject/email, reject non-rider escalation, and return the
  same access/refresh token pair envelope as `POST /auth/login` plus user summary.
- If provider configuration is missing, answer `500`/`503`/`422` as appropriate for a
  configuration/validation failure — never a fake 200. Keep provider secrets env-driven, not in
  source or logs.
- Do not break existing `login`, `register`, `refresh`, `logout`, `forgot-password`, or
  `reset-password` behavior or error contracts.

## Findings after first implementation (2026-12-28)

The first implementation added real verification-code handling and a social-login seam, but the
social provider env configuration is **not production-ready** for Google/Apple. See
`[auth]_social_provider_hardening.md` for the full review and required follow-up plan. The blocking
findings are:

- `SocialProviderConfig` only supports HMAC shared secrets (`HS256`/`HS384`/`HS512`), while real
  Google/Apple ID tokens are asymmetric JWKS-signed tokens (`RS256`/`ES256`).
- `Audience` is optional, so a missing env var allows tokens for another application to pass.
- Env parsing does not trim values, rejects nothing, and lets normalized provider names collide
  (`apple-id` vs `apple_id`); provider config is only validated at request time.
- Social login links an existing rider by email without requiring `identity.EmailVerified`.
- Dev verification-code issuance is enabled by `DEBUG_LOGGING` as well as
  `AUTH_DEV_ISSUE_CODES`; keep logging independent from auth test capabilities.
- Verification code issuance has no delivery path and no attempt throttling.

Do not expose verification/social UI in the rider app until the hardening plan lands. Keep the
existing login, register, forgot/reset password, refresh, and logout behavior stable.

## Verification

```bash
gofmt -w internal && go vet ./...
go test -count=1 ./...
make lint
```
