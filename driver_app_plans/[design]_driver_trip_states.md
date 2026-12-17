---
tag: design
status: open
depends_on: ["landed Expo driver thin loop (STATUS.md)"]
---

# Driver: Trip state rail and actions

## Goal

Remove duplicated trip status and keep the next safe action dominant.

## Copy and state matrix

| State | Primary copy | Primary action |
|---|---|---|
| Accepted | En route to pickup | Continue/location status |
| Arrived | At pickup | Wait for rider |
| In progress | Ride in progress | Complete ride |
| Completed | Trip complete | View receipt/rate rider |

## Implementation decisions

- Use one status rail: no screen title plus trailing chip plus repeated status chip.
- Keep pickup/dropoff and route in the map/sheet hierarchy; supporting ETA is secondary.
- Preserve 56 px touch targets and one primary action where one exists.
- Arrival is server-owned; `near_pickup` is advisory and never changes UI stage.
- Estimated routes are dashed API geometry; failed routes render no line and a Retry action.
- Unknown ETA renders `ETA unavailable`, never 300 seconds.
- Ride completion loads receipt and earnings through existing API boundaries; no duplicate quote-versus-final display.

## Acceptance

- Each trip state has a unique, non-duplicated primary status and testID.
- 390x844 and 412x915 light/dark states preserve status, route, and action reachability.
- Server arrival/location WebSocket behavior remains unchanged.
- 200% text and safe areas do not clip the primary action or route controls.
