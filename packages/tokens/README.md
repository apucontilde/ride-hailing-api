# @poc/tokens

Design tokens for the Expo rider/driver POC, implementing the locked visual identity
**C · Neutral Utility** (`design/specs/design-language.md`). This package depends on nothing else
in the monorepo (`tokens → nothing`).

## Structure

| File | May contain |
| --- | --- |
| `src/base.json` | **All raw values.** Shared primitives: neutral/dark/green ramps, map dark background, spacing, radii, motion, border, shadow, type metrics. |
| `src/rider.json` | Semantic aliases into primitives + the rider density/mode overrides. |
| `src/driver.json` | Semantic aliases into primitives + the driver density/mode overrides. |
| `style-dictionary.config.mjs` | Injects one role file per platform and builds both output sets. |
| `scripts/token-utils.mjs` | Shared DTCG v5 leaf reader + alias resolver used by both gates. |
| `scripts/check-contrast.mjs` | WCAG AA and touch-target gate. |
| `scripts/check-parity.mjs` | One-primitive-truth gate. |

Every source leaf is a Style Dictionary v5 DTCG token: `{ "$value": ..., "$type": ... }`
(group-level `$type` is inherited). Plain primitives and legacy `value`/`type` leaves fail
closed: `tokens:build` rejects them before Style Dictionary can skip them, and both gates
(`check:parity`, `check:contrast`) reject them too.

Build output (generated, do not edit):

```text
dist/rider/tokens.css   dist/rider/tokens.ts
dist/driver/tokens.css  dist/driver/tokens.ts
```

CSS custom properties are kebab-cased paths (`color.mapBg` → `--color-map-bg`, `app.mode` →
`--app-mode`) and emitted under `:root` in each role file with **resolved literal values**
(not `{aliases}`). The TypeScript file exports `tokens` (`as const`), `Tokens`, and a default
export with the paths intact as a nested object of resolved literals — e.g.
`tokens.color.bg === '#FAFAF8'`, `tokens.size.routeWidth === '3.5px'`,
`tokens.font.weight.strong === 700`.

Shape caveats for consumers:

- Values are literals, not `var(--…)` references; aliases are resolved at build time.
- `$type` is build metadata only and never appears in the emitted objects/CSS.
- The two sets share identical paths; only the locked role deltas differ.
- A full-path `name` transform is registered so Style Dictionary's uniqueness check does not
  flag legitimate repeated leaf names (`0`, `surface`, `micro`).

## Usage

```bash
# from this package
npm run build           # style-dictionary build --config style-dictionary.config.mjs
npm run check           # parity first, then contrast
npm run check:parity
npm run check:contrast
```

From the npm workspace root, `npm run tokens:build`, `npm run design:check` and
`npm run design:parity` delegate to this package's `build`, `check` and `check:parity` scripts via
`scripts/verify.mjs`. All commands are cwd-independent: source and output paths are derived from
this config file's location.

Consumers:

```ts
import { tokens } from '@poc/tokens';          // rider set (default)
import { tokens } from '@poc/tokens/driver';   // driver set
```

```css
@import '@poc/tokens/rider.css';
/* or @import '@poc/tokens/driver.css'; */
```

`packages/theme` maps these tokens into the React Native / web theme; `packages/mapkit` reads
`color.mapBg`, `color.mapGrid`, `color.route` and `size.routeWidth` from them. No screen or
shared component may hardcode a color, spacing step, radius, duration or font size.

## The one-primitive-truth rule

`src/base.json` is the only file allowed to declare a raw design value. A role file may contain:

- **Aliases** of the form `"$value": "{palette.neutral.1}"` (with a matching `$type`), targeting a
  primitive leaf in `base.json`;
- **Only these raw overrides**, at their exact locked values:

  | Path | Rider | Driver |
  | --- | --- | --- |
  | `size.touchMin` | `48px` | `56px` |
  | `font.size.base` | `16px` | `18px` |
  | `app.mode` | `light` | `dark` |

`npm run check:parity` fails on any other raw value in a role file, on a role file shadowing a
primitive, on an alias that does not resolve to a base primitive, on any primitive whose resolved
value differs between the two built sets, on one-sided semantic paths, and on any semantic value
that does not resolve to the exact locked table above.

`npm run check:contrast` resolves both sets and checks `fg/bg`, `fg/surface`, `muted/bg`,
`muted/surface`, `actionInk/action`, `dangerInk/danger`, `danger/bg` and `danger/surface` at AA
4.5:1, plus `action/bg`, `action/surface`, `danger/bg` and `danger/surface` at 3:1 for non-text UI,
and enforces touch targets of at least 48 px (rider) / 56 px (driver).

## Locked primitive map

| Group | Values |
| --- | --- |
| `palette.neutral.0…5` | `#FFFFFF`, `#FAFAF8`, `#F1F2ED`, `#E0E2D9`, `#73736E`, `#1C1C1A` |
| `palette.dark.0…4` | `#171816`, `#22231F`, `#30322C`, `#A6A79F`, `#F4F4EF` |
| `palette.green.0…2` | `#2F6F4F`, `#7BC47F`, `#10240F` |
| `palette.red.0…1` | `#B42318`, `#F97066` |
| `palette.map.darkBg` | `#1B1C19` (locked driver `color.mapBg`) |
| `space.1…5` | `4px`, `8px`, `16px`, `24px`, `32px` |
| `radius.sm/md/lg` | `4px`, `10px`, `16px` (`md` is the default surface radius) |
| `duration.fast/normal`, `motion.ease` | `120ms`, `240ms`, `ease-out` |
| `border.width/style`, `shadow.surface`, `size.routeWidth` | `1px`, `solid`, `0 4px 16px rgba(28,28,26,.10)`, `3.5px` |
| `size.buttonMinWidth/maxWidth` | `128px`, `240px` |
| `font.size.micro`, `font.weight.strong`, `font.tracking.*` | `10px`, `700`, `-0.02em` tabular / `0.08em` micro-label |

Semantic aliases (`color.bg`, `color.surface`, `color.fg`, `color.muted`, `color.action`,
`color.actionInk`, `color.danger`, `color.dangerInk`, `color.mapBg`, `color.mapGrid`, `color.route`, plus `color.line` for the
documented `1px solid var(--line)` border contract) are declared once per role and point straight
into these ramps.

## Notes / assumptions

- The locked driver map background `#1B1C19` is not one of the five dark-ramp entries in the spec
  table. Because role files cannot hold raw values, it is declared once in `base.json` as
  `palette.map.darkBg` and aliased from `src/driver.json`; no ramp value was changed.
- `color.line` is a derived semantic alias (light: `palette.neutral.3`, dark: `palette.dark.2`)
  so the border contract has a token; it introduces no new primitive.
- Style Dictionary is pinned to `^5.8.0` (resolved 5.8.0), which requires Node >= 22 and detects
  DTCG syntax from `$value`/`$type`. The check scripts use only Node built-ins and can run before
  install.
