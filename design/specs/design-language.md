# Design language — C · Neutral Utility (selected 2026-11-28)

> Owner pick 2026-11-28 (option-exploration artifact retired). This is the visual identity for the Expo rider/driver
> POC. It is a **hard gate artifact**: no screen code before this file and the token/component gates
> pass. Source decision: `design/specs/design-decision.json`.

## Direction

**Map-first restraint.** The route is the hero. One green accent, thin borders, quiet neutral surfaces.
Rider is quiet light; driver is quiet dark with larger targets and compact density. The recorded
risk for C was “may read as generic” — the fix below is a **signature type + motion system**, not more
decoration.

## Shared primitives (identical in both apps — `packages/tokens/src/base.json`)

| Primitive | Value |
| --- | --- |
| Neutral ramp | `#FFFFFF`, `#FAFAF8`, `#F1F2ED`, `#E0E2D9`, `#73736E`, `#1C1C1A` |
| Dark ramp | `#171816`, `#22231F`, `#30322C`, `#A6A79F`, `#F4F4EF` |
| Green ramp | `#2F6F4F`, `#7BC47F`, `#10240F` |
| Red ramp | `#B42318`, `#F97066` |
| Spacing | `4 / 8 / 16 / 24 / 32` px |
| Radius | `4 / 10 / 16` px (default surface = 10) |
| Motion | `fast 120ms`, `normal 240ms`, easing `ease-out` |
| Shadow | `0 4px 16px rgba(28,28,26,.10)` |
| Border | 1px solid `var(--line)`; never a second hairline weight |
| Button width | min `128px`, max `240px`; content-sized and centered when alone in a column |

## Per-role semantic deltas (only these differ — `src/{rider,driver}.json`)

| Token | Rider | Driver | Why |
| --- | --- | --- | --- |
| `color.bg` | `#FAFAF8` | `#171816` | light/dark mode |
| `color.surface` | `#FFFFFF` | `#22231F` | sheets/cards |
| `color.fg` | `#1C1C1A` | `#F4F4EF` | primary text |
| `color.muted` | `#73736E` | `#A6A79F` | secondary text |
| `color.action` | `#2F6F4F` | `#7BC47F` | CTAs, active tier |
| `color.actionInk` | `#FFFFFF` | `#10240F` | text on action |
| `color.danger` | `#B42318` | `#F97066` | destructive actions (e.g. go offline) |
| `color.dangerInk` | `#FFFFFF` | `#171816` | text on danger |
| `color.mapBg` | `#F1F2ED` | `#1B1C19` | map style background |
| `color.mapGrid` | `#E0E2D9` | `#30322C` | road casings |
| `color.route` | `#2F6F4F` | `#7BC47F` | server polyline / estimate |
| `size.touchMin` | `48px` | `56px` | driver glanceability with gloves |
| `font.size.base` | `16px` | `18px` | driver long-session legibility |
| `app.mode` | `light` | `dark` | theme provider switch |

`src/{rider,driver}.json` may **alias primitives only**. A new raw hex/spacing/radius/duration in a role
file fails `npm run design:parity`.

## Signature system (the fix for “generic”)

1. **Tabular numeric type.** Every fare, ETA, distance and countdown uses tabular figures,
   weight 700, `letter-spacing: -0.02em`. Numbers must line up in the tier list and the offer card.
2. **Sparse micro-labels.** 10px / 700 / `0.08em` uppercase labels are allowed **once per screen** —
   the section header only. Buttons and body copy stay sentence case. This keeps B's glanceability
   without B's all-caps fatigue.
3. **Route-draw motion.** The server polyline reveals over `240ms ease-out` on arrival and on refresh;
   it never animates on every location fix. Bottom sheets slide `240ms`; the offer countdown bar is
   linear. No parallax, no spring overshoot (driver distraction).
4. **Map dominance.** Map ≈ 58% of the screen, sheet capped at 42%; controls float over the map;
   attribution is always visible. The map is never a background thumbnail for a form.

## Route honesty (visual contract)

- `ready` → solid `color.route`, width 3.5px, round line joins/caps; render the API road-following
  polyline verbatim with no client simplification or smoothing.
- `is_estimate` → same geometry, dashed, round joins with butt caps (visible dash gaps), behind an
  explicit “Estimated · not fully road-routed” label.
- Any error / failed leg → **no polyline**, API message + Retry. Never a client straight line.
- `eta_seconds = 300` renders “ETA unavailable”, never a number.

## Component sharing contract

- `packages/ui` owns `Button`, `TextField`, `Sheet`, `TierRow`, `StatusChip`, `MapOverlay`,
  `OfferCard`, `EmptyState`, `ErrorRow`, `SectionHeader`, `BackButton`, `MenuButton`,
  `SidebarMenu`, `TopBar`.
- Components take `variant` / `density` / `mode` props; they never branch on app name.
- Rider and driver compose the same components into different screens in `apps/*/features`.
  If the same composition is needed twice, promote it to `packages/ui` in that change.
- Every Storybook story is screenshotted in both rider and driver token modes; both baselines must be
  approved. Map markers, route color and style come from `packages/mapkit` fed by tokens — no app
  hardcodes a marker color or route width.

## Open follow-ups (not gates for this direction)

- Contrast values are computed by `npm run design:check`; if `color.muted` on `color.surface` fails
  AA, darken the muted ramp token rather than introducing a per-screen override.
- The map uses OpenFreeMap Positron vector tiles for detailed roads and labels, with visible
  OpenFreeMap, OpenMapTiles, and OpenStreetMap attribution. It requires network access; self-hosting
  remains a separate decision. Do not silently switch to OSM raster tiles.
