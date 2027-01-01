---
tag: design
depends_on:
  - "landed rider trip-state copy hierarchy + active trip/receipt payment sections (rider_app_plans/STATUS.md [design], [payments])"
status: open
---

# Rider: declutter active waiting / on-the-way screens

## 1. Problem / current state

- **Matching and Trip screens stack redundant copy.** Both screens render `LiveStatusHeader`
  (`SectionHeader` with eyebrow + primary, plus an optional supporting line;
  `apps/rider/src/features/a11y/LiveStatusHeader.tsx`,
  `apps/rider/src/features/ride/state.ts` `riderStatusCopy`) and then a full `RidePaymentSection`
  with two labeled rows (`Payment method` / value, `Payment status` / chip), a long Cash supporting
  copy, `Refresh`, and `Change payment method` (`apps/rider/src/features/payments/RidePaymentSection.tsx:101-267`).
  Promotions and cancel controls add further stacked lines
  (`apps/rider/src/features/{ride/MatchingScreen.tsx,ride/TripScreen.tsx}`).
- Current active copy examples:
  - `pending`: eyebrow `RIDE REQUESTED`, primary `Finding a driver`.
  - `accepted`: eyebrow `DRIVER ASSIGNED`, primary `Driver on the way`, supporting `ETA N min`.
  - `driver_arrived`: eyebrow `PICKUP`, primary `Driver arrived`, supporting `Waiting at pickup`.
  - `in_progress`: eyebrow `LIVE TRIP`, primary `On the way`, supporting
    `Destination · <address>`.
  - Cash pending payment detail repeats
    `Pay the driver directly. The app only records that payment was received.` on every active
    stage.
- Result: while simply waiting for the driver or riding, the rider sees multiple micro-labels and
  explanatory sentences that repeat what the status already says, pushing the map and primary
  actions down.

## 2. Locked removal / compaction (owner signed off 2027-01-01: proposed cuts; in-progress destination line stays)

Applies only to rider **matching** and **trip** stages (`pending`, `accepted`, `driver_arrived`,
`in_progress`). Home, search, receipt, history, auth, and account screens stay unchanged.

| Screen / status | Today | Proposed |
| --- | --- | --- |
| Matching (`pending`) | eyebrow `RIDE REQUESTED` + primary `Finding a driver` | primary `Finding a driver` only (no eyebrow) |
| Accepted | eyebrow `DRIVER ASSIGNED` + `Driver on the way` + `ETA N min` | `Driver on the way` + `ETA N min` when a known ETA exists; no eyebrow |
| Driver arrived | eyebrow `PICKUP` + `Driver arrived` + `Waiting at pickup` | `Driver arrived` only (drop eyebrow and supporting line); keep capability gating so the line still follows the geofence flag if kept |
| In progress | eyebrow `LIVE TRIP` + `On the way` + `Destination · <address>` | `On the way` + keep one short destination line (`Destination · <address>`); drop only the eyebrow |
| Active payment section | `Payment method` label + `Cash`, `Payment status` label + chip, long Cash supporting copy, `Refresh`, `Change payment method` | one compact line/chip (`Cash · Payment pending`) with accessible labels; keep change/refresh actions but drop the two micro-labels and hide the long supporting sentence while the ride is active (keep it on receipt/confirm sheet) |

Keep `rider-matching-status` / `rider-trip-status` as the polite live-region headers (the
`LiveStatusHeader` component can take an optional/omitted eyebrow), keep `rider-route-banner`,
`rider-eta-unavailable`, `rider-cancel-open`, `rider-change-destination`, and the payment
testIDs/actions (`rider-ride-payment-method`, `rider-ride-payment-status`,
`rider-ride-payment-change`, `rider-ride-payment-refresh`) so E2E/accessibility contracts remain
selectable. Map/route honesty banners, nearby-driver line (Home only), stop markers, and error/retry
states are not removed.

## 3. Locked behavior

1. Active `riderStatusCopy` no longer emits the eyebrow micro-label; `LiveStatusHeader` renders one
   primary status line and only the supporting lines selected above (known ETA on `accepted`;
   `Destination · <address>` retained on `in_progress` per owner sign-off; no `Waiting at pickup`
   on `driver_arrived`). Live-region announcements collapse to the same visible text (no hidden
   duplicate).
2. Active Cash payment renders as one compact method/status row; the long
   `Pay the driver directly…` sentence is hidden on matching/trip and still shown on the
   completed receipt / confirmation surfaces where it explains settlement. Change/refresh controls
   remain reachable and their failure/copy behavior is unchanged.
3. Accessibility: the compact payment row keeps meaningful accessible names/roles and live-region
   error/failure announcements; touch targets remain ≥48 px; text scaling and dark mode unchanged.
4. All functional selectors and behaviors are preserved; only redundant visual text lines and
   labels are removed. No API/WS/generated-client change and no state-machine change.

## 4. Implementation map

| Area | Files / symbols |
| --- | --- |
| Copy model | `apps/rider/src/features/ride/state.ts` (`riderStatusCopy`: drop active eyebrows/extra supporting lines, update tests), `apps/rider/src/features/a11y/LiveStatusHeader.tsx` (optional/hidden eyebrow), `apps/rider/src/features/a11y/liveStatus.ts` announcements |
| Active screens | `apps/rider/src/features/ride/{MatchingScreen.tsx,TripScreen.tsx}` pass compact copy; `apps/rider/src/features/payments/RidePaymentSection.tsx` active-vs-receipt compact mode (single row/chip, hide supporting sentence only on active) |
| Design/docs | `design/specs/e2e-contract.md` + `flows.md` copy updates; storage/visual stories `packages/ui/src/components/Rider*States.stories.tsx`; rerun baselines intentionally; `rider_app_plans/STATUS.md` on landing |

## 5. Tests / verification

- Pure copy/state tests: updated `riderStatusCopy` expectations for `pending`/`accepted`/
  `driver_arrived`/`in_progress` (no eyebrow, selected supporting lines only); arrival-geofence and
  a11y live-region tests updated; receipt/confirm copy unchanged.
- Component/contract tests: matching/trip render only the agreed lines, payment row remains
  accessible with method/status/actions, long Cash sentence absent on active and present on
  receipt, 48px targets/dark/200% unchanged; E2E selectors still resolve.
- Visual baselines: intentionally regenerate affected `RiderActiveTripStates`/composition captures
  (and any `RiderHomeStates` only if shared components change) and review diffs.
- Gates: `npm run test:unit`, `npm run lint`, `npm run design:parity`, `npm run visual:baselines`,
  `npm run build:apps && npm test`, `npm run verify`; targeted Playwright active-trip copy smoke;
  Android Maestro on native Windows host; adversarial landing review before condensing into
  `rider_app_plans/STATUS.md` and deleting this plan file.
