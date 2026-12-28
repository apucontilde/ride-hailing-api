---
tag: support
status: open
depends_on: ["landed sidebar menu scaffold (STATUS.md)", "landed Expo driver thin loop (STATUS.md)"]
---

# Driver: Feedback

## Goal

Replace the `Planned` `driver-menu-item-feedback` drawer row with a feedback form.

## Scope

- Add a `feedback` section under `apps/driver/src/features/support/` reached from the sidebar;
  do not dismiss an active offer or change online status or trip stage.
- Provide a feedback type, optional message, and optional current ride ID, then submit via
  `POST /api/v1/platform/feedback` through the generated client.
- Show a success confirmation and a retryable API-error state using `error.message` verbatim;
  clear the draft only after a successful write.

## Selectors

Add `driver-feedback`, `driver-feedback-type`, `driver-feedback-message`,
`driver-feedback-submit`, `driver-feedback-error`, and `driver-feedback-sent` to
`design/specs/e2e-contract.md` before implementation. `driver-menu-open` remains visible on
this stage.

## Invariants

- No scrim/back dismissal of an active offer; feedback is an additive section only.
- Submit is disabled while in flight; a failed write is never announced as sent.
- 56 px touch targets, token-only styles, and server-owned arrival remain intact.

## Verification

```bash
npm run lint && npm run test:unit && npm run design:parity
npm run build:apps && npm test
npm run test:android   # native Windows emulator host only
```
