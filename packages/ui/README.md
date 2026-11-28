# @poc/ui — shared component library

Role-agnostic primitives for design language **C · Neutral Utility**. Every component is written with
`react-native` primitives; Storybook aliases `react-native` → `react-native-web`, so the exact same
source runs in the browser now and in Expo later.

## Contract

- Components live in `src/components`. Values come only from `src/theme/tokens.ts`, which maps the
  generated `@poc/tokens` sets into numeric react-native styles. No raw hex, px, or ms in a component.
- Variation is via `variant`, `density` and `mode` props. There is no `if (app === 'driver')`, no app
  import and no app literal. `mode` selects a **token set**, never an application.
- `TokenProvider` supplies the inherited token set; `useTheme(mode?)` lets a component accept a
  per-instance override. Storybook's `tokenMode` global drives the provider through a decorator.
- Route honesty is represented by `MapOverlay` tones (`ready` solid / `estimate` dashed caption /
  `error`) and by `ErrorRow`. Components do not draw or synthesize geometry; mapkit owns that.
- Money and currency are always caller-formatted from API data; no UI component hardcodes a symbol.

## Stories and visual gate

Every component has a story in `src/components/*.stories.tsx`. The decorator renders each story in
both token modes; the baseline script screenshots both modes of every story.

```bash
npm run storybook                # interactive, token-mode toolbar at the top
npm run storybook:build          # writes packages/ui/storybook-static (generated)
npm run visual:baselines         # build + serve + screenshot + compare
npm run visual:baselines:update  # accept new/changed PNGs after review
```

Baselines are committed PNGs under `packages/ui/baselines/`, plus a `manifest.json` describing the
story ids and renderer. A changed or missing story fails the script; `visual:baselines:update`
rewrites the accepted set. An existing baseline that differs fails with the exact relative path —
review the visual change before accepting it.

Playwright uses an installed Microsoft Edge channel where available and otherwise the bundled
Chromium. If neither is present:

```bash
npx playwright install chromium
```

The script never writes placeholder or blank baselines: it exits non-zero when a browser cannot be
launched.
