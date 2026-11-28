import type { Theme } from '../theme.js';

export interface WebThemeContract {
  readonly mode: Theme['mode'];
  readonly cssVariables: Readonly<Record<string, string>>;
}

export function toWebTheme(theme: Theme): WebThemeContract {
  return { mode: theme.mode, cssVariables: theme.cssVariables };
}

/** Inline style for a web root element; names match the built tokens.css. */
export function cssVariableStyle(theme: Theme): Record<string, string> {
  return { ...theme.cssVariables };
}

/** Apply the role's variables to a document root (react-native-web / DOM). */
export function applyThemeVariables(
  theme: Theme,
  root: HTMLElement = document.documentElement,
): void {
  for (const [name, value] of Object.entries(theme.cssVariables)) {
    root.style.setProperty(name, value);
  }
}
