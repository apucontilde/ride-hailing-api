---
tag: design
status: open
depends_on: ["landed Expo rider thin loop (STATUS.md)", "landed shared theme/tokens packages (STATUS.md)"]
---

# Rider: Shell and map markers

## Goal

Create the rider's primary map-and-sheet composition without nested demo cards or letter markers.

## Implementation decisions

- Use an explicit 58% map / 42% operational sheet split on standard portrait layouts.
- The home sheet holds pickup/dropoff, place selection, tier quote, and one sticky confirm action only.
- Replace nested `Sheet` + bordered tier cards with separators; selected tiers use action color and a check state, never a second border-heavy card.
- Add tokenized type roles: display 32, title 24, heading 20, body 16, meta 14, micro 10; rider minimum touch target is 48 px.
- Replace `P`, `D`, and `Rider` markers with a green pickup ring, destination dot, and vehicle silhouette/arrow oriented by heading.
- Use one contextual micro-label per screen. Keep labels sentence case except the micro-label itself.
- Place search results use place glyph, name, and address; remove boxed row decoration and use separators.
- Preserve MapLibre attribution and put map controls away from bottom-sheet safe areas.

## Acceptance

- Default, small-phone, text-resized, light, and dark states keep the map and confirm action reachable.
- The active route remains visible; no route state is covered by nested cards.
- Marker and control labels meet accessible contrast and expose accessible roles.
- `packages/ui` owns primitives and token values; apps contain no raw colors or app-local shims.
