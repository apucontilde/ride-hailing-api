---
tag: design
status: open
depends_on: ["landed Expo rider thin loop (STATUS.md)", "landed shared theme/tokens packages (STATUS.md)"]
---

# Rider: Visual and accessibility gates

## Goal

Make the refined rider UI testable across phones, themes, text scaling, and platform surfaces.

## Baselines

- Add composed Rider Storybook stories for login, home, place search, matching, active trip, and receipt.
- Capture 390x844 and 412x915 baselines in rider light and rider dark appearances.
- Use one baseline script that covers ready, estimated, failed-route, and ETA-unavailable route states.
- Add representative web baselines at the Playwright viewport and Android release snapshots on the existing emulator where available.

## Accessibility gates

- Minimum rider touch target 48 px; interactive spacing and hit slopes must not overlap.
- Normal text 4.5:1 contrast and large text 3:1 in both appearances.
- Preserve semantic labels and roles for controls, state text, map markers, and retry actions.
- Announce matching, accepted, arrived, in-progress, and completed status changes without repeating on location fixes.
- Verify 200% text scaling with no clipped primary actions, route controls, or keyboard fields.
- Verify safe areas and keyboard behavior on login, place search, rating/comment, and in-sheet forms.

## Regression gates

- No raw color literals or app-local theme shims.
- Existing route, ETA, `is_estimate`, retry, selector, and API-money contracts remain unchanged.
- New selectors are added to `design/specs/e2e-contract.md` before implementation.

## Verification

```bash
npm run design:parity
npm run lint
npm run test:unit
npm run visual:baselines
npm run verify
npm run test:android
```
