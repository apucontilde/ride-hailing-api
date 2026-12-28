import { Platform, type TextStyle } from 'react-native';
import type { UiTheme } from './tokens';

/**
 * Tracking tokens are `em` strings for the web baseline. Native Text needs a
 * numeric dp value, so resolve the em against the matching font size there.
 */
function tracking(em: string, fontPx: number): string | number {
  if (Platform.OS === 'web') return em;
  const match = /^(-?\d+(?:\.\d+)?)em$/.exec(em.trim());
  const raw = match?.[1];
  if (raw === undefined) throw new Error(`Expected an em tracking token, got "${em}"`);
  return Number(raw) * fontPx;
}

/** Signature #1: tabular figures for every fare, ETA, distance and countdown. */
export function numericText(theme: UiTheme): TextStyle {
  return {
    fontWeight: theme.font.strong,
    letterSpacing: tracking(theme.font.trackingNumeric, theme.font.base),
    fontVariant: ['tabular-nums'],
  } as unknown as TextStyle;
}

/** Shared display hierarchy: typography roles, all sourced from UI tokens. */
export function displayText(theme: UiTheme): TextStyle {
  return { fontSize: theme.font.display, fontWeight: theme.font.strong };
}

export function titleText(theme: UiTheme): TextStyle {
  return { fontSize: theme.font.title, fontWeight: theme.font.strong };
}

export function headingText(theme: UiTheme): TextStyle {
  return { fontSize: theme.font.heading, fontWeight: theme.font.strong };
}

export function bodyText(theme: UiTheme): TextStyle {
  return { fontSize: theme.font.body };
}

export function metaText(theme: UiTheme): TextStyle {
  return { fontSize: theme.font.meta };
}

/** Signature #2: the single sparse micro-label, used by SectionHeader only. */
export function microLabelText(theme: UiTheme): TextStyle {
  return {
    fontSize: theme.font.micro,
    fontWeight: theme.font.strong,
    letterSpacing: tracking(theme.font.trackingMicro, theme.font.micro),
    textTransform: 'uppercase',
  } as unknown as TextStyle;
}
