import {
  tokensForRole,
  type AppearancePreference,
  type BuiltTokens,
  type ThemeMode,
  type TokenRole,
} from './tokens.js';

export class ThemeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ThemeError';
  }
}

/** Parse a token's px value for native styles; no numeric design values live here. */
export function pxToNumber(value: string): number {
  const match = /^(-?\d+(?:\.\d+)?)px$/.exec(value.trim());
  const raw = match?.[1];
  if (raw === undefined) throw new ThemeError(`Expected a px token, received "${value}".`);
  return Number(raw);
}

/** Parse a token's ms value (duration.fast / duration.normal). */
export function durationToNumber(value: string): number {
  const match = /^(\d+(?:\.\d+)?)ms$/.exec(value.trim());
  const raw = match?.[1];
  if (raw === undefined) throw new ThemeError(`Expected a ms token, received "${value}".`);
  return Number(raw);
}

/** Mirrors the kebab-casing used by @poc/tokens when it emits CSS variables. */
export function cssVariableName(path: readonly string[]): string {
  return `--${path.join('-').replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase()}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function tokenCssVariables(tokens: BuiltTokens): Readonly<Record<string, string>> {
  const output: Record<string, string> = {};
  const walk = (value: unknown, path: string[]): void => {
    if (typeof value === 'string') {
      output[cssVariableName(path)] = value;
    } else if (typeof value === 'number') {
      output[cssVariableName(path)] = String(value);
    } else if (isRecord(value)) {
      for (const [key, child] of Object.entries(value)) walk(child, [...path, key]);
    }
  };
  walk(tokens, []);
  return output;
}

export interface SemanticColors {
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
}

export interface Theme {
  readonly role: TokenRole;
  readonly mode: ThemeMode;
  readonly appearancePreference: AppearancePreference;
  /** Built token set, passed through unchanged to @poc/mapkit. */
  readonly tokens: BuiltTokens;
  readonly color: SemanticColors;
  readonly spacing: {
    readonly x1: number;
    readonly x2: number;
    readonly x3: number;
    readonly x4: number;
    readonly x5: number;
  };
  readonly radius: { readonly sm: number; readonly md: number; readonly lg: number };
  readonly density: {
    readonly touchMin: number;
    readonly baseFont: number;
    readonly microFont: number;
    readonly strongWeight: number;
    readonly numericTracking: string;
    readonly microTracking: string;
  };
  readonly motion: {
    readonly fastMs: number;
    readonly normalMs: number;
    readonly ease: string;
  };
  readonly border: { readonly width: string; readonly style: string; readonly surfaceShadow: string };
  /** CSS custom properties, identical in name to the built tokens.css files. */
  readonly cssVariables: Readonly<Record<string, string>>;
}

/** Build a theme from a token set. Role is a prop, never derived from app identity. */
export function createTheme(
  role: TokenRole,
  tokens: BuiltTokens = tokensForRole(role),
  appearancePreference: AppearancePreference = 'system',
): Theme {
  return {
    role,
    mode: tokens.app.mode,
    appearancePreference,
    tokens,
    color: {
      bg: tokens.color.bg,
      surface: tokens.color.surface,
      fg: tokens.color.fg,
      muted: tokens.color.muted,
      action: tokens.color.action,
      actionInk: tokens.color.actionInk,
      danger: tokens.color.danger,
      dangerInk: tokens.color.dangerInk,
      line: tokens.color.line,
      mapBg: tokens.color.mapBg,
      mapGrid: tokens.color.mapGrid,
      route: tokens.color.route,
    },
    spacing: {
      x1: pxToNumber(tokens.space['1']),
      x2: pxToNumber(tokens.space['2']),
      x3: pxToNumber(tokens.space['3']),
      x4: pxToNumber(tokens.space['4']),
      x5: pxToNumber(tokens.space['5']),
    },
    radius: {
      sm: pxToNumber(tokens.radius.sm),
      md: pxToNumber(tokens.radius.md),
      lg: pxToNumber(tokens.radius.lg),
    },
    density: {
      touchMin: pxToNumber(tokens.size.touchMin),
      baseFont: pxToNumber(tokens.font.size.base),
      microFont: pxToNumber(tokens.font.size.micro),
      strongWeight: tokens.font.weight.strong,
      numericTracking: tokens.font.tracking.numeric,
      microTracking: tokens.font.tracking.micro,
    },
    motion: {
      fastMs: durationToNumber(tokens.duration.fast),
      normalMs: durationToNumber(tokens.duration.normal),
      ease: tokens.motion.ease,
    },
    border: {
      width: tokens.border.width,
      style: tokens.border.style,
      surfaceShadow: tokens.shadow.surface,
    },
    cssVariables: tokenCssVariables(tokens),
  };
}
