---
tag: support
status: open
depends_on: ["landed sidebar menu scaffold (STATUS.md)", "landed Expo rider thin loop (STATUS.md)"]
---

# Rider: Feedback

## Goal

Replace the `Planned` `rider-menu-item-feedback` drawer row with a feedback form.

## Scope

- Add a `feedback` stage to `apps/rider/src/features/ride/state.ts` and a `FeedbackScreen`
  under `apps/rider/src/features/support/`; mount it from `apps/rider/App.tsx` via the menu.
- Provide a feedback type and optional message plus optional current ride ID, then submit via
  `POST /api/v1/platform/feedback` through the generated client.
- Show a success confirmation and a retryable error state using the API `error.message` verbatim;
  clear the draft only after a successful response.

## Selectors

Add `rider-feedback`, `rider-feedback-type`, `rider-feedback-message`, `rider-feedback-submit`,
`rider-feedback-error`, and `rider-feedback-sent` to `design/specs/e2e-contract.md` before
implementation. `rider-menu-open` remains visible on this stage.

## Invariants

- Feedback is side-effect free with respect to ride state, quote state, and route geometry.
- The submit button is disabled while in flight; a failed write is never announced as sent.
- No raw design literals or app-local shims; shared `TextField`/`Button` only.

## Verification

```bash
npm run lint && npm run test:unit && npm run design:parity
npm run build:apps && npm test
npm run test:android   # native Windows emulator host only
```
