---
tag: push
status: open
depends_on: ["landed Expo rider thin loop (STATUS.md)"]
---

# Rider: Push notification device registration

## Goal

Register the rider's device token with the real platform device endpoints so the server's existing
push delivery can reach a backgrounded rider, and unregister it on sign-out.

## Definition of ready (implementation notes)

- The generated client has `postDevices` / `postDeviceTokens` with body
  `{ platform: 'ios' | 'android' | 'web', token: string }` and `deleteDevicesById` /
  `deleteDeviceTokensById` with path token (`packages/api-client/src/generated/operations.ts`).
- No `expo-notifications` (or equivalent) dependency is installed in `apps/rider/package.json`
  today; adding one is required for real token acquisition. Keep token acquisition behind a
  platform adapter (`apps/rider/src/services/push.ts` + `.web.ts` if needed) and do not add a fake
  token fallback. If adding the dependency is out of scope on this host, the plan is blocked on
  that decision — do not ship a stub registration.
- The API already persists device tokens and server push delivery is implemented; the rider hook
  should run after a successful login/session restore and sign-out unregister should be
  best-effort before clearing local state.

## Current state

The backend exposes `POST /api/v1/devices`, `POST /api/v1/device-tokens`,
`DELETE /api/v1/devices/:token`, and `DELETE /api/v1/device-tokens/:token` against persisted device
tokens and delivers ride status pushes. The Expo rider has no push dependency, permission flow, or
device-token registration code yet.

## Scope

- Add an Expo push-token acquisition path behind a platform adapter under
  `apps/rider/src/services/`; no token may be invented when the platform provider is unavailable.
- After login, request notification permission, obtain the device token, and call
  `POST /api/v1/devices` through the generated client. Registering the same token again is treated
  as idempotent by the backend contract.
- On sign-out, call `DELETE /api/v1/devices/:token` (best effort within the existing sign-out flow)
  before clearing local state; a failed unregister must not leave the rider signed in forever.
- Handle permission denied, token acquisition failure, and API failure with explicit non-blocking
  UI; never block login or the request-ride screen on push registration.
- Push notifications complement, not replace, the foreground WebSocket; no duplicate polling or
  duplicate ride state transitions may result.

## Selectors

Add `rider-notifications` (permission/status root) and `rider-notifications-error` to
`design/specs/e2e-contract.md` before implementation. The existing login/home/menu IDs stay
unchanged.

## Invariants

- No fake device tokens, no silent registration retry loop, and no token logging.
- Device token operations use the generated client boundary; the API's 5xx errors are retryable
  and never treated as 4xx.
- Sign-out always clears local session state even when unregistering the token fails.
- Background delivery behavior remains server-owned; this plan does not add a foreground location
  service (driver background tracking is stage 02).

## Verification

```bash
npm run lint && npm run test:unit && npm run design:parity
npm run build:apps && npm test
npm run test:android   # native Windows emulator host only
```
