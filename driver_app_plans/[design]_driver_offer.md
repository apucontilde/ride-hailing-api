---
tag: design
status: open
depends_on: ["landed Expo driver thin loop (STATUS.md)"]
---

# Driver: Offer and countdown

## Goal

Make a ride offer the clearest, fastest decision surface in the driver app.

## Implementation decisions

- Use one shared offer surface from `packages/ui`; do not compose a parallel offer in app-only primitives.
- Hierarchy: countdown, pickup/dropoff, estimated fare, ETA/route honesty, then equal-priority Accept and Pass actions.
- Countdown uses tabular numerals and accessible text; announce expiry at milestones and on expiry, not every second by default.
- Provide explicit visual and accessibility states at 100%, 50%, and 0% of offer time.
- Accept and Pass are 56 px targets. Pass remains a neutral, visible button; no scrim/back/drag dismissal.
- The offer sheet is anchored to the map, not nested inside a dashboard card.
- API offer details remain authoritative; an ID-only offer may remain usable only with honest missing-detail state.

## Acceptance

- Storybook/composed states exist for 100/50/0 countdown, estimate, route error, ETA-unavailable, light, and dark.
- 390x844 and 412x915 screens keep countdown and both actions visible or reachable without hiding pickup/dropoff.
- VoiceOver/TalkBack exposes countdown milestones and announces accept/pass/expiry outcomes.
- No manual arrival behavior is introduced.
