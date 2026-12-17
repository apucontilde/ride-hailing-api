---
tag: design
status: open
depends_on: ["landed Expo rider thin loop (STATUS.md)"]
---

# Rider: Trip states and receipt

## Goal

Give matching, active-trip, completion, and receipt states one clear hierarchy per state.

## Copy matrix

| State | Primary copy | Supporting copy |
|---|---|---|
| Matching | Finding a driver | ETA unavailable uses the exact API fallback; never a fake countdown |
| Accepted | Driver on the way | Driver name/ETA/address only when API data exists |
| Arrived | Driver arrived | No action to confirm arrival |
| In progress | On the way | Destination and live status |
| Completed | Ride complete | Final charge only |
| Error | API public message | Retry action; no polyline |

## Implementation decisions

- Matching has one status rail and no progress-dashboard cards.
- Active trip has one status rail, destination, ETA, and available actions; remove repeated status text/chips.
- Receipt is a final-charge summary plus rating/done actions, not a financial grid.
- Keep an estimate banner once; estimated routes remain dashed API geometry.
- Route errors show no polyline and the API `error.message` verbatim with Retry.
- Unknown ETA sentinel 300 renders `ETA unavailable`, announced through the existing accessibility/live-region mechanism.
- Ride money uses API currency and major units; never compare or hard-code quote-versus-final currency.

## Acceptance

- Each state has a unique testID root and no duplicate primary status text.
- Light/dark, estimate, error, ETA-unavailable, receipt, and 200% text states retain the one-primary-action rule.
- Existing ride/route WebSocket behavior and server-owned state transitions remain unchanged.
