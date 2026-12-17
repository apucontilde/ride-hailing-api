import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactElement, type ReactNode } from 'react';
import { createTheme, ThemeError, type Theme } from './theme.js';
import {
  tokensForRole,
  type AppearancePreference,
  type BuiltTokens,
  type ThemeMode,
  type TokenRole,
} from './tokens.js';

export interface AppearanceStorage {
  readonly getItem: (key: string) => Promise<string | null>;
  readonly setItem: (key: string, value: string) => Promise<void>;
  readonly removeItem: (key: string) => Promise<void>;
}

export interface ThemeState {
  readonly theme: Theme;
  readonly appearancePreference: AppearancePreference;
  readonly appearance: ThemeMode;
  readonly setAppearancePreference: (preference: AppearancePreference) => void;
}

export const ThemeContext = createContext<ThemeState | undefined>(undefined);

export interface ThemeProviderProps {
  /** The only selection input: a semantic role, not an app name. */
  readonly role: TokenRole;
  readonly children?: ReactNode;
  /** Optional built token set override (useful for visual tests). */
  readonly tokens?: BuiltTokens;
  readonly override?: Partial<Theme>;
  readonly systemAppearance?: ThemeMode;
  readonly initialPreference?: AppearancePreference;
  readonly storage?: AppearanceStorage;
  readonly storageKey?: string;
}

function parsePreference(value: string | null): AppearancePreference | undefined {
  if (value === 'system' || value === 'light' || value === 'dark') return value;
  return undefined;
}

export function ThemeProvider({
  role,
  children,
  tokens,
  override,
  systemAppearance = 'light',
  initialPreference = 'system',
  storage,
  storageKey = 'ridehailing.appearance',
}: ThemeProviderProps): ReactElement {
  const [appearancePreference, setPreference] = useState<AppearancePreference>(initialPreference);

  useEffect(() => {
    if (!storage) return;
    let active = true;
    void storage.getItem(storageKey).then((value) => {
      const restored = parsePreference(value);
      if (active && restored) setPreference(restored);
    }).catch(() => {
      // Storage best-effort: keep the default device appearance.
    });
    return () => {
      active = false;
    };
  }, [storage, storageKey]);

  const setAppearancePreference = useCallback((preference: AppearancePreference): void => {
    setPreference(preference);
    if (!storage) return;
    void (preference === 'system'
      ? storage.removeItem(storageKey)
      : storage.setItem(storageKey, preference)).catch(() => {
      // Persistence is best-effort; the resolved appearance stays in memory.
    });
  }, [storage, storageKey]);

  const appearance: ThemeMode = appearancePreference === 'system'
    ? systemAppearance
    : appearancePreference;
  const tokensValue = tokens ?? tokensForRole(role, appearance);
  const base = useMemo(
    () => createTheme(role, tokensValue, appearancePreference),
    [role, tokensValue, appearancePreference],
  );
  const theme = useMemo(() => (override ? { ...base, ...override } : base), [base, override]);
  const value = useMemo<ThemeState>(() => ({
    theme,
    appearancePreference,
    appearance,
    setAppearancePreference,
  }), [theme, appearancePreference, appearance, setAppearancePreference]);

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useThemeState(): ThemeState {
  const state = useContext(ThemeContext);
  if (!state) throw new ThemeError('No ThemeProvider is mounted above this component.');
  return state;
}

export function useTheme(): Theme {
  return useThemeState().theme;
}

export function useAppearance(): ThemeState {
  return useThemeState();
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
