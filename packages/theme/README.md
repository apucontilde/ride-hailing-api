# @poc/theme

Maps the **built** `@poc/tokens` outputs (`dist/{rider,driver}/tokens.ts`) into semantic theme
values for React Native and react-native-web. Role selection is a prop/context value
(`TokenRole = 'rider' | 'driver'`); there is no app-name branching and no raw design value here.

## API surface

| Export | Purpose |
| --- | --- |
| `ThemeProvider`, `ThemeContext`, `useTheme`, `useTokenRole`, `useThemeColor`, `useThemeTokens` | Provider/hooks. `<ThemeProvider role={role}>…</ThemeProvider>`; a missing provider throws `ThemeError`. Optional `tokens` override supports visual tests. |
| `createTheme(role, tokens?)`, `Theme`, `SemanticColors` | Plain theme object: semantic colors, spacing, radii, density (touch target + type), motion, border, and the passthrough built token set. |
| `TOKEN_SETS`, `tokensForRole`, `BuiltTokens`, `TokenRole`, `ThemeMode` | The two built token sets, selected explicitly. |
| `pxToNumber`, `durationToNumber`, `cssVariableName`, `tokenCssVariables` | Token-unit helpers. CSS variable names match `tokens.css` exactly. |
| `@poc/theme/react-native` → `createThemeStyles`, `ThemeStyle` | Plain style objects for `StyleSheet.create` (works unchanged on react-native-web). |
| `@poc/theme/web` → `toWebTheme`, `cssVariableStyle`, `applyThemeVariables` | CSS custom-property contract for DOM roots. |

```tsx
import { ThemeProvider, useTheme } from '@poc/theme';
import { createThemeStyles } from '@poc/theme/react-native';

function Surface() {
  const theme = useTheme();
  const styles = createThemeStyles(theme);
  return null; // screens live in apps/, not here
}
```

## Invariants

- All values come from `@poc/tokens`; this package never declares a hex color, spacing step,
  radius, duration or font size.
- `theme.mode` is the token's `app.mode`; rider/driver differences are only the locked semantic
  deltas (light/dark, action color, density, base type size).
- `theme.tokens` is handed unchanged to `@poc/mapkit`, so map and UI colors cannot drift.
- `react` is a peer dependency; `react-native` / `react-native-web` are not imported, so the
  adapters work with either renderer.

## Prerequisites / verification

`npm run tokens:build` must have run first: `@poc/tokens` exports point at `dist/*/tokens.ts`.

```bash
npm test -w @poc/theme
```
