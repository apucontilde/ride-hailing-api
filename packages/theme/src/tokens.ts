import { tokens as riderTokens } from '@poc/tokens';
import { tokens as driverTokens } from '@poc/tokens/driver';

/** Semantic roles only — app identity is never an input to this package. */
export type TokenRole = 'rider' | 'driver';

export type ThemeMode = 'light' | 'dark';

/** Structural view of the built dist/{role}/tokens.ts output. */
export interface BuiltTokens {
  readonly color: {
    readonly bg: string;
    readonly surface: string;
    readonly fg: string;
    readonly muted: string;
    readonly action: string;
    readonly actionInk: string;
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
  readonly size: { readonly touchMin: string; readonly routeWidth: string };
  readonly font: {
    readonly size: { readonly micro: string; readonly base: string };
    readonly weight: { readonly strong: number };
    readonly tracking: { readonly numeric: string; readonly micro: string };
  };
  readonly app: { readonly mode: ThemeMode };
}

/** The two built sets; selection is explicit via prop/context. */
export const TOKEN_SETS: Readonly<Record<TokenRole, BuiltTokens>> = {
  rider: riderTokens,
  driver: driverTokens,
};

export function tokensForRole(role: TokenRole): BuiltTokens {
  return TOKEN_SETS[role];
}
