import type { TextStyle } from 'react-native';
import type { UiTheme } from './tokens';

/** Signature #1: tabular figures for every fare, ETA, distance and countdown. */
export function numericText(theme: UiTheme): TextStyle {
  return {
    fontWeight: theme.font.strong,
    letterSpacing: theme.font.trackingNumeric,
    fontVariant: ['tabular-nums'],
  } as unknown as TextStyle;
}

/** Signature #2: the single sparse micro-label, used by SectionHeader only. */
export function microLabelText(theme: UiTheme): TextStyle {
  return {
    fontSize: theme.font.micro,
    fontWeight: theme.font.strong,
    letterSpacing: theme.font.trackingMicro,
    textTransform: 'uppercase',
  } as unknown as TextStyle;
}
