import { tokens as riderTokens } from '@poc/tokens';
import { tokens as riderDarkTokens } from '@poc/tokens/rider-dark';
import { tokens as driverLightTokens } from '@poc/tokens/driver-light';
import { tokens as driverDarkTokens } from '@poc/tokens/driver-dark';

/** Semantic roles only — app identity is never an input to this package. */
export type TokenRole = 'rider' | 'driver';

export type Appearance = 'light' | 'dark';
export type AppearancePreference = 'system' | Appearance;
export type ThemeMode = Appearance;

/** Structural view of the built dist/{role}/tokens.ts output. */
export interface BuiltTokens {
  readonly color: {
    readonly bg: string;
    readonly surface: string;
    readonly fg: string;
    readonly muted: string;
    readonly action: string;
    readonly actionInk: string;
    readonly danger: string;
    readonly dangerInk: string;
    readonly line: string;
    readonly mapBg: string;
    readonly mapGrid: string;
    readonly route: string;
  };
  readonly space: Readonly<Record<'1' | '2' | '3' | '4' | '5', string>>;
  readonly radius: { readonly sm: string; readonly md: string; readonly lg: string };
  readonly duration: { readonly fast: string; readonly normal: string };
  readonly motion: { readonly ease: string };
  readonly border: { readonly width: string; readonly style: string };
  readonly shadow: { readonly surface: string };
  readonly size: {
    readonly touchMin: string;
    readonly routeWidth: string;
    readonly marker: string;
    readonly vehicle: string;
    readonly buttonMinWidth: string;
    readonly buttonMaxWidth: string;
  };
  readonly font: {
    readonly size: { readonly micro: string; readonly base: string };
    readonly weight: { readonly strong: number };
    readonly tracking: { readonly numeric: string; readonly micro: string };
  };
  readonly app: { readonly mode: ThemeMode };
}

/** Built sets; selection is explicit via role and resolved appearance. */
export const TOKEN_SETS: Readonly<Record<TokenRole, Readonly<Record<ThemeMode, BuiltTokens>>>> = {
  rider: { light: riderTokens, dark: riderDarkTokens },
  driver: { light: driverLightTokens, dark: driverDarkTokens },
};

export function tokensForRole(role: TokenRole, mode: ThemeMode = (role === 'rider' ? 'light' : 'dark')): BuiltTokens {
  return TOKEN_SETS[role][mode];
}

export function resolveAppearance(preference: AppearancePreference, device: Appearance): Appearance {
  return preference === 'system' ? device : preference;
}

export function normalizeAppearancePreference(value: unknown): AppearancePreference {
  return value === 'light' || value === 'dark' ? value : 'system';
}
