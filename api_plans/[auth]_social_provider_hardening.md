---
tag: auth
status: open
depends_on: ["landed [errors] HTTP contract (api_plans/STATUS.md)", "landed auth token contract (api_plans/STATUS.md)", "[auth]_verification_and_social.md"]
---

# API: Social provider configuration and auth hardening

## Why this plan exists

The first implementation of `[auth]_verification_and_social.md` made
`POST /api/v1/auth/social` and the verification endpoints non-stubbed, but the current social
provider path is a development-oriented HMAC JWT verifier configured from `SOCIAL_*` environment
variables. It should not be treated as production Google/Apple sign-in without the changes below.

Findings from the 2026-12-28 review of `internal/config/config.go` and
`internal/service/auth.go`:

1. **Blocking — HMAC-only provider verification cannot validate real Google/Apple ID tokens.**
   `SocialProviderConfig` (`internal/config/config.go:143-150`) only carries `Issuer`, `Audience`,
   and a symmetric `Secret`; `verifySocialJWT`
   (`internal/service/auth.go:590-622`) only allows `HS256`/`HS384`/`HS512` and returns the shared
   secret from the key function. Google/Apple ID tokens are asymmetric (`RS256`/`ES256`) and must
   be verified against provider JWKS/public keys. The current `SOCIAL_<PROVIDER>_SECRET` path is
   only useful for local/test-issued tokens.
2. **High — audience validation is optional and can be omitted by misconfiguration.**
   `internal/service/auth.go:601-603` only calls `jwt.WithAudience` when the configured audience is
   non-empty; omitting `SOCIAL_<PROVIDER>_AUDIENCE` accepts tokens minted for another application
   under the same issuer/key.
3. **Medium — env values are unnormalized and silently collide.**
   `internal/config/config.go:429-447` lowercases provider names and maps every non-alphanumeric
   character to `_` for the env prefix, without rejecting duplicates
   (`apple-id` and `apple_id` both become `SOCIAL_APPLE_ID_*` and overwrite one another). Values
   are read raw with `os.Getenv`; whitespace in `Issuer`/`Audience`/`Secret` changes verification
   behavior.
4. **Medium — provider config is not validated at startup.**
   A misconfigured provider (missing issuer, audience, key material, unsupported algorithm) is only
   discovered when a rider calls `/auth/social`, producing a runtime 503. There is no startup
   validation or operator-facing summary of which providers are enabled.
5. **Medium — email linking can trust an unverified social email.**
   `internal/service/auth.go:461-471` links an existing rider account by email without checking
   `identity.EmailVerified`. An attacker-controlled social identity with an unverified email claim
   must not be allowed to attach to another rider's account.
6. **Medium — dev verification-code issuance is coupled to `DEBUG_LOGGING`.**
   `IssueVerificationCode` enables the Go-only issuance hook when either
   `AUTH_DEV_ISSUE_CODES=true` **or** `DEBUG_LOGGING=true` (`internal/service/auth.go:338-345`).
   Logging verbosity and auth test-code issuance should be separate capabilities.
7. **Low — no environment documentation.** `.env.example` and the README/API guide do not document
   `SOCIAL_PROVIDERS`, `SOCIAL_<PROVIDER>_*`, `AUTH_VERIFICATION_CODE_TTL`, or
   `AUTH_DEV_ISSUE_CODES`, including the `apple-id` -> `SOCIAL_APPLE_ID_*` key normalization.
8. **Verification endpoints need attempt throttling.** A six-digit code with only the general
   auth rate limit is brute-forceable within its TTL unless failed attempts are counted or capped;
   the code store/service currently has no per-user/channel attempt limit.

## Recommended design

### Provider config

Keep the comma-separated `SOCIAL_PROVIDERS` selector, but make each provider an explicit,
validated configuration rather than a generic secret:

```text
SOCIAL_PROVIDERS=google,apple
# Google ID tokens (RS256, provider JWKS)
SOCIAL_GOOGLE_ISSUER=https://accounts.google.com
SOCIAL_GOOGLE_AUDIENCE=<rider-web-client-or-app-client-id>
SOCIAL_GOOGLE_JWKS_URL=https://www.googleapis.com/oauth2/v3/certs
SOCIAL_GOOGLE_ALGORITHMS=RS256
# Apple Sign in (ES256, provider JWKS)
SOCIAL_APPLE_ISSUER=https://appleid.apple.com
SOCIAL_APPLE_AUDIENCE=<rider-bundle-id-or-service-id>
SOCIAL_APPLE_JWKS_URL=https://appleid.apple.com/auth/keys
SOCIAL_APPLE_ALGORITHMS=ES256
```

- Add `JWKSURL` and explicit allowed `Algorithms` to `SocialProviderConfig`; keep plain shared
  secrets only in a clearly named dev/test provider (for example `SOCIAL_DEV_HMAC_SECRET`) and do
  not accept them for named production providers.
- Normalize all values with `strings.TrimSpace` at load; reject empty/whitespace required fields,
  invalid URLs, unsupported algorithms, and duplicate normalized provider names. Validate at
  startup (`Config.Validate`/startup check) and make invalid configured providers fail closed with a
  clear startup error or log warning rather than a request-time surprise.
- Add an `AuthConfig.Validate()` helper (or equivalent startup check) and tests for valid, missing,
  whitespace, duplicate, and colliding entries. Add the documented variables to `.env.example`.

### Token verification

- Keep `SocialTokenVerifier` as the provider-agnostic seam, but implement a production OIDC
  verifier with a vetted JWKS library. Prefer `github.com/coreos/go-oidc/v3/oidc` for standard OIDC
  discovery/verification, or `github.com/MicahParks/keyfunc/v3` with `golang-jwt/jwt/v5` if we
  want a minimal JWKS-only adapter. Do not hand-roll JWK parsing or key rotation.
- Verify per provider: exact issuer, required audience, allowed asymmetric algorithm, `exp`/`nbf`
  (with small clock skew), non-empty `sub`, and `kid` lookup; refresh JWKS on unknown `kid` with a
  bounded cache and HTTP timeouts. Reject tokens whose `alg` is not in that provider's allowlist.
- Normalize provider-specific claims in the adapter (`email_verified` may be boolean or string for
  some providers) and surface only the fields in `SocialIdentity`.
- Keep the deterministic `SocialTokenVerifier` test seam; add tests with generated RSA/EC keys and
  a local JWKS server covering valid, expired, wrong issuer, wrong audience, wrong algorithm,
  unknown `kid`, and key-rotation cases.

### Account linking and verification codes

- Only link an existing rider by email when the verified provider identity says
  `EmailVerified == true`; otherwise do not attach to an existing account (create/require a
  verified email flow instead). Add a regression test using a fake verifier with
  `EmailVerified: false` and an existing rider email.
- Decouple dev code issuance from `DEBUG_LOGGING`: use an explicit dev flag/route/sender seam, never
  logging verbosity. Add a delivery `VerificationCodeSender` seam for a future email/SMS worker;
  production must not return or log raw codes.
- Add per-user/channel attempt limits (for example failed-attempt counter or consume-on-attempt
  policy) before verification succeeds, with tests for brute-force/wrong-code behavior.
- Make the verification code consume + user verified update atomic (or document and test the
  fail-closed recovery path); keep existing single-use/expiry guarantees.

## Required tests

- Config parsing/validation tests for all new fields, whitespace, missing audience/JWKS,
  duplicate/colliding provider names, and unsupported algorithms.
- JWKS verifier tests with local RSA/ES256 keys; token rotation and key refresh; every rejection
  reason returns `ErrInvalidSocialToken` / `ErrSocialProviderNotConfigured` as appropriate.
- Social-login tests for unverified-email account-linking prevention and race-safe identity
  creation.
- Verification-code rate-limit/attempt tests and an explicit test proving `DEBUG_LOGGING` alone
  does not enable raw-code issuance.
- Keep the existing `go test -count=1 ./...` and `make lint` green; no generated client changes
  unless the `/auth/social` request/response schema changes.

## Out of scope

- Implementing an email/SMS delivery provider (the sender seam is delivered here; worker/provider
  credentials are a follow-up).
- Exposing verification/social UI in the Expo apps; the rider `[auth]` plan remains blocked on this
  hardening plan landing.
- Replacing the existing app JWT access/refresh design.

## Verification

```bash
gofmt -w internal && go vet ./...
go test -count=1 ./...
make lint
```
