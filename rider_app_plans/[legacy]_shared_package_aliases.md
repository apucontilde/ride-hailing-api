---
tag: legacy
depends_on: []
status: open
---

# Shared packages: remove legacy compatibility aliases and token syntax

Covers owner-selected shared-package legacy items:
1. `packages/theme` `LEGACY_DRIVER_TOKENS` alias;
2. `packages/mapkit` backward-compatible marker aliases (`destination`/`vehicle` duplicates
   `dropoff`/`driver` or vice versa);
3. `packages/ui` `RatingSheet` `submittedScore` prop (actively used by rider receipt to lock an
   already-rated sheet);
4. token tooling legacy `value`/`type` syntax fallback for DTCG `$value`/`$type`.

## Scope / implementation

- **Theme:** remove `LEGACY_DRIVER_TOKENS` from `packages/theme/src/tokens.ts` and migrate all
  imports to canonical `driverTokens`/`TOKEN_SETS` (check rider/driver apps, Storybook, tests).
- **Mapkit:** remove the duplicate marker-color aliases from `packages/mapkit/src/contract.ts`
  (`dropoff` vs `destination`, `driver` vs `vehicle` — keep one canonical name per role after
  auditing map marker consumers) and update rider/driver map adapters and tests.
- **RatingSheet:** migrate rider `ReceiptScreen` from `submittedScore={ratedScore}` to
  `submitted={ratedScore !== undefined}`; remove `submittedScore` from `RatingSheetProps`, stories
  (`RatingSheet.stories.tsx`), rider/driver `types/poc-ui.d.ts`, unit tests, and any remaining
  consumers. Keep controlled locked-state behavior and `rider-rating-submitted` live-region tests.
- **Token tooling:** remove legacy `value`/`type` acceptance from
  `packages/tokens/scripts/token-utils.mjs` and `style-dictionary.config.mjs`; require DTCG
  `$value`/`$type` (including inherited group `$type`) and fail closed on legacy leaves; update
  token scripts/tests/docs (`check-parity`, `check-contrast`), ensure current token JSON already
  uses DTCG syntax.

## Acceptance / verification

- No `LEGACY_DRIVER_TOKENS`, duplicate mapkit marker aliases, `submittedScore`, or legacy token
  syntax fallback remains in code/tests/types.
- Rider/driver Storybook/composed states and visual baselines updated intentionally where prop or
  token changes affect rendering; accessibility selectors preserved.
- `npm run lint`, `npm run test:unit`, `npm run design:parity`, `npm run visual:baselines`,
  `npm run build:apps`, and Go tests if generated contract changes pass.
