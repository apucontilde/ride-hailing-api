import { pxToNumber, type Theme } from '../theme.js';

export interface ThemeStyle {
  readonly [name: string]: string | number | undefined;
}

/**
 * Plain style objects usable with `StyleSheet.create` in React Native and in
 * react-native-web. No `react-native` import keeps this package bundle-agnostic.
 */
export function createThemeStyles(theme: Theme): {
  readonly screen: ThemeStyle;
  readonly surface: ThemeStyle;
  readonly primaryText: ThemeStyle;
  readonly secondaryText: ThemeStyle;
  readonly action: ThemeStyle;
  readonly actionText: ThemeStyle;
  readonly divider: ThemeStyle;
  readonly numericText: ThemeStyle;
  readonly microLabel: ThemeStyle;
} {
  return {
    screen: { backgroundColor: theme.color.bg },
    surface: {
      backgroundColor: theme.color.surface,
      borderRadius: theme.radius.md,
      borderWidth: pxToNumber(theme.border.width),
      borderColor: theme.color.line,
    },
    primaryText: { color: theme.color.fg, fontSize: theme.density.baseFont },
    secondaryText: { color: theme.color.muted, fontSize: theme.density.baseFont },
    action: {
      backgroundColor: theme.color.action,
      minHeight: theme.density.touchMin,
      borderRadius: theme.radius.md,
    },
    actionText: { color: theme.color.actionInk, fontSize: theme.density.baseFont },
    divider: { backgroundColor: theme.color.line, height: pxToNumber(theme.border.width) },
    numericText: {
      color: theme.color.fg,
      fontSize: theme.density.baseFont,
      fontWeight: theme.density.strongWeight,
      letterSpacing: Number.parseFloat(theme.density.numericTracking),
    },
    microLabel: {
      color: theme.color.muted,
      fontSize: theme.density.microFont,
      fontWeight: theme.density.strongWeight,
      letterSpacing: Number.parseFloat(theme.density.microTracking),
    },
  };
}
