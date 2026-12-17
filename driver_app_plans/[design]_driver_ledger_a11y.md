---
tag: design
status: open
depends_on: ["landed Expo driver thin loop (STATUS.md)", "landed shared theme/tokens packages (STATUS.md)"]
---

# Driver: Ledger, rating, and visual gates

## Goal

Present driver earnings and receipts as operational ledgers and cover visual/accessibility regressions.

## Implementation decisions

- Receipt uses one final-fare total and a compact breakdown, not nested cards or repeated totals.
- Earnings use Today/Available/This month language and integer cents formatted by shared money utilities.
- Remove implementation labels such as LEDGER / INTEGER CENTS from visible UI.
- Rating follows completion/receipt with one clear 1–5 control and optional comment.
- Driver remains 56 px target size in both appearances.

## Visual gates

- Add composed Storybook stories for login, online/waiting, offer, trip states, receipt, earnings, and rating.
- Capture 390x844 and 412x915 baselines in driver light and driver dark appearances.
- Capture countdown 100/50/0, ready/estimated/error route, and ETA-unavailable states.
- Capture safe-area, 200% text, keyboard, and small-screen states for web and Android.

## Accessibility gates

- Normal text 4.5:1 and large text 3:1 in both appearances.
- Trip, offer, earnings, and receipt values have semantic labels; countdown and status changes are announced.
- Earnings, fares, and countdown use tabular numerals and never rely on color alone.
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
