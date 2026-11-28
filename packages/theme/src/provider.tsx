import { createContext, useContext, useMemo, type ReactElement, type ReactNode } from 'react';
import { createTheme, ThemeError, type Theme } from './theme.js';
import { tokensForRole, type BuiltTokens, type TokenRole } from './tokens.js';

export const ThemeContext = createContext<Theme | undefined>(undefined);

export interface ThemeProviderProps {
  /** The only selection input: a semantic role, not an app name. */
  readonly role: TokenRole;
  readonly children?: ReactNode;
  /** Optional built token set override (useful for visual tests). */
  readonly tokens?: BuiltTokens;
  readonly override?: Partial<Theme>;
}

export function ThemeProvider({ role, children, tokens, override }: ThemeProviderProps): ReactElement {
  const tokensValue = tokens ?? tokensForRole(role);
  const base = useMemo(() => createTheme(role, tokensValue), [role, tokensValue]);
  const value = useMemo(() => (override ? { ...base, ...override } : base), [base, override]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): Theme {
  const theme = useContext(ThemeContext);
  if (!theme) throw new ThemeError('No ThemeProvider is mounted above this component.');
  return theme;
}

export function useTokenRole(): TokenRole {
  return useTheme().role;
}

export function useThemeColor(name: keyof Theme['color']): string {
  return useTheme().color[name];
}

export function useThemeTokens(): BuiltTokens {
  return useTheme().tokens;
}
