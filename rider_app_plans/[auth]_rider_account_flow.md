---
tag: auth
status: open
depends_on: ["landed Expo rider thin loop (STATUS.md)"]
---

# Rider: Account flow (register, reset, verify, social, refresh)

## Goal

Complete the rider account lifecycle around the login screen: registration, password reset,
email/phone verification, social sign-in, and real token refresh/logout, using only endpoints that
are not stubs.

## Definition of ready (implementation notes)

- `apps/rider/src/services/api.ts` exposes only `login`, `me`, and no refresh/logout/register
  methods today; add generated-client methods for `postAuthRegister`, `postAuthForgotPassword`,
  `postAuthResetPassword`, `postAuthRefresh`, and `postAuthLogout`. Keep all requests through the
  generated client and public `ApiFailure` mapping.
- Implement single-flight 401 refresh inside `RiderApi`/session integration: two concurrent 401s
  share one `POST /auth/refresh`; on success `session.save` the rotated pair and retry the original
  request once; on failure clear the session and return `UNAUTHORIZED`. Never refresh the refresh
  request itself and never log tokens.
- `LoginScreen`/new auth screens under `apps/rider/src/features/auth/` should use shared
  `TextField`, `Button`, `ErrorRow`, and `ThemeProvider` styling. Registration posts only the real
  fields accepted by the backend (`email`, `phone`, `password`) and routes to the normal login/ride
  flow on success.
- Sign-out in `App.tsx` calls `POST /api/v1/auth/logout` with the current refresh token before
  clearing local state; clear local storage in a `finally`-style path if the server call fails.
- Verify-email/phone must remain unexposed or disabled until the backend validates the code
  (`handler/auth.go:274-325` currently ignores it). Social login stays disabled until
  `POST /api/v1/auth/social` is implemented; both need a separate backend `api_plans` plan first.
- Add unit tests for any extracted refresh single-flight/token-rotation helpers. Selectors are
  already listed in `design/specs/e2e-contract.md`.

## Current state

- `LoginScreen.tsx` only supports email/password sign-in; there is no register, forgot/reset
  password, verification, or social path.
- `apps/rider/App.tsx` saves tokens on login, but there is no refresh-on-401 flow and sign-out only
  clears local storage instead of calling `POST /api/v1/auth/logout`.
- Backend: register, forgot-password, and reset-password are real; verify-email/verify-phone ignore
  the submitted code (`handler/auth.go:274-325`); social login is a stub.

## Scope

- Add register and forgot/reset-password screens using `POST /api/v1/auth/register`,
  `POST /api/v1/auth/forgot-password`, and `POST /api/v1/auth/reset-password`, with validation
  errors rendered from `error.message` and a successful reset returning to login. Registration must
  create a rider account only.
- Wire single-flight refresh-token rotation on a 401 using `POST /api/v1/auth/refresh`; concurrent
  requests share one refresh attempt, replay of a rotated token logs out safely, and refresh failure
  clears the session.
- Call `POST /api/v1/auth/logout` with the refresh token before clearing local state on sign-out;
  clear locally even if the network call fails, then return to login.
- Add verify-email / verify-phone entry only after the backend actually validates the submitted
  code; until then show no fake verification success. Add social sign-in only after
  `POST /api/v1/auth/social` is implemented and hardened per
  `api_plans/[auth]_social_provider_hardening.md` (OIDC/JWKS provider config, verified-email
  linking, attempt limits); keep both flows hidden until that plan lands.
- Deep-link/cold-start routing must use the same restored-session check and never skip the rider
  role check.

## Selectors

Add `rider-register`, `rider-register-email`, `rider-register-phone`, `rider-register-password`,
`rider-register-submit`, `rider-forgot-password`, `rider-forgot-email`, `rider-forgot-submit`,
`rider-reset-token`, `rider-reset-password`, `rider-reset-submit`, and any future verify/social IDs
to `design/specs/e2e-contract.md` before implementation.

## Invariants

- The API owns roles; a self-registration always becomes `rider`, and non-rider accounts are signed
  out with the shared `NOT_A_RIDER` copy.
- Tokens stay in the existing secure session store; never log tokens or expose them in UI errors.
- Refresh is single-flight and never infinite-loops; 401 login errors use `INVALID_CREDENTIALS_MESSAGE`.
- No registration of a verification/social flow against a stub endpoint.

## Verification

```bash
npm run lint && npm run test:unit && npm run design:parity
npm run build:apps && npm test
npm run test:android   # native Windows emulator host only
```
