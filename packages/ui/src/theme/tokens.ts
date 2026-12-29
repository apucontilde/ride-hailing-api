/**
 * Token bridge: the generated rider/driver token sets are mapped to numeric
 * react-native styles here. Components consume only this semantic shape, so no
 * component ever contains a raw hex colour or a raw px/ms value.
 *
 * The generated sets are preferred. If Style Dictionary has emitted empty
 * objects (the current @poc/tokens config does), this bridge resolves the same
 * base + role sources directly so the library still renders from token truth.
 */
import generatedDriverDark from '@poc/tokens/driver-dark';
import generatedDriverLight from '@poc/tokens/driver-light';
import generatedRiderDark from '@poc/tokens/rider-dark';
import generatedRider from '@poc/tokens';
import baseSource from '../../../tokens/src/base.json';
import driverDarkSource from '../../../tokens/src/driver-dark.json';
import driverLightSource from '../../../tokens/src/driver-light.json';
import riderDarkSource from '../../../tokens/src/rider-dark.json';
import riderSource from '../../../tokens/src/rider.json';

export type TokenMode = 'rider' | 'driver';

type JsonValue = string | number | boolean | null | JsonValue[] | JsonObject;
interface JsonObject {
  [key: string]: JsonValue;
}

interface RawTokenSet {
  color: {
    bg: string;
    surface: string;
    fg: string;
    muted: string;
    action: string;
    actionInk: string;
    line: string;
    mapBg: string;
    mapGrid: string;
    route: string;
  };
  space: { '1': string; '2': string; '3': string; '4': string; '5': string };
  radius: { sm: string; md: string; lg: string };
  duration: { fast: string; normal: string };
  motion: { ease: string };
  border: { width: string; style: string };
  shadow: { surface: string };
  size: {
    routeWidth: string;
    touchMin: string;
    marker: string;
    vehicle: string;
    buttonMinWidth: string;
    buttonMaxWidth: string;
  };
  font: {
    size: {
      display: string;
      title: string;
      heading: string;
      body: string;
      meta: string;
      micro: string;
      base: string;
    };
    weight: { strong: number };
    tracking: { numeric: string; micro: string };
  };
  app: { mode: string };
}

function isObject(value: JsonValue): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function deepMerge(target: JsonObject, source: JsonObject): JsonObject {
  const result: JsonObject = { ...target };
  for (const [key, value] of Object.entries(source)) {
    const existing = result[key];
    result[key] =
      isObject(value) && existing !== undefined && isObject(existing)
        ? deepMerge(existing, value)
        : value;
  }
  return result;
}

function resolveAliases(value: JsonValue, root: JsonObject, seen = new Set<string>()): JsonValue {
  if (typeof value !== 'string') {
    if (Array.isArray(value)) return value.map((item) => resolveAliases(item, root, seen));
    if (isObject(value)) {
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [key, resolveAliases(item, root, seen)]),
      );
    }
    return value;
  }

  const alias = /^\{([^{}]+)\}$/.exec(value.trim());
  if (!alias) return value;
  const path = alias[1];
  if (!path) return value;
  if (seen.has(path)) throw new Error(`Circular token alias: ${path}`);

  const target = path.split('.').reduce<JsonValue | undefined>((node, segment) => {
    return node !== undefined && isObject(node) ? node[segment] : undefined;
  }, root as JsonValue);
  if (target === undefined) throw new Error(`Unresolved token alias: ${path}`);

  const nextSeen = new Set(seen);
  nextSeen.add(path);
  return resolveAliases(target, root, nextSeen);
}

function sourceSet(role: JsonObject): RawTokenSet {
  const merged = deepMerge(baseSource as JsonObject, role);
  return resolveAliases(merged, merged) as unknown as RawTokenSet;
}

function populated(value: unknown): value is RawTokenSet {
  return typeof value === 'object' && value !== null && Object.keys(value).length > 0;
}

const RAW: Record<TokenMode, Record<'light' | 'dark', RawTokenSet>> = {
  rider: {
    light: populated(generatedRider) ? generatedRider : sourceSet(riderSource as JsonObject),
    dark: populated(generatedRiderDark) ? generatedRiderDark : sourceSet(riderDarkSource as JsonObject),
  },
  driver: {
    light: populated(generatedDriverLight) ? generatedDriverLight : sourceSet(driverLightSource as JsonObject),
    dark: populated(generatedDriverDark) ? generatedDriverDark : sourceSet(driverDarkSource as JsonObject),
  },
};

export interface UiTheme {
  mode: TokenMode;
  appearance: 'light' | 'dark';
  color: RawTokenSet['color'];
  space: { '1': number; '2': number; '3': number; '4': number; '5': number };
  radius: { sm: number; md: number; lg: number };
  border: { width: number; style: string };
  shadow: { surface: string };
  size: {
    touchMin: number;
    routeWidth: number;
    marker: number;
    vehicle: number;
    buttonMinWidth: number;
    buttonMaxWidth: number;
  };
  font: {
    display: number;
    title: number;
    heading: number;
    body: number;
    meta: number;
    base: number;
    micro: number;
    strong: number;
    trackingNumeric: string;
    trackingMicro: string;
  };
  duration: { fast: string; normal: string };
  easing: string;
}

function px(value: string): number {
  const parsed = Number.parseFloat(value);
  if (!Number.isFinite(parsed)) throw new Error(`Expected a px token, got "${value}"`);
  return parsed;
}

function build(mode: TokenMode, appearance: 'light' | 'dark'): UiTheme {
  const raw = RAW[mode][appearance];
  return {
    mode,
    appearance: raw.app.mode === 'dark' ? 'dark' : 'light',
    color: raw.color,
    space: {
      '1': px(raw.space['1']),
      '2': px(raw.space['2']),
      '3': px(raw.space['3']),
      '4': px(raw.space['4']),
      '5': px(raw.space['5']),
    },
    radius: {
      sm: px(raw.radius.sm),
      md: px(raw.radius.md),
      lg: px(raw.radius.lg),
    },
    border: { width: px(raw.border.width), style: raw.border.style },
    shadow: raw.shadow,
    size: {
      touchMin: px(raw.size.touchMin),
      routeWidth: px(raw.size.routeWidth),
      marker: px(raw.size.marker),
      vehicle: px(raw.size.vehicle),
      buttonMinWidth: px(raw.size.buttonMinWidth),
      buttonMaxWidth: px(raw.size.buttonMaxWidth),
    },
    font: {
      display: px(raw.font.size.display),
      title: px(raw.font.size.title),
      heading: px(raw.font.size.heading),
      body: px(raw.font.size.body),
      meta: px(raw.font.size.meta),
      base: px(raw.font.size.base),
      micro: px(raw.font.size.micro),
      strong: raw.font.weight.strong,
      trackingNumeric: raw.font.tracking.numeric,
      trackingMicro: raw.font.tracking.micro,
    },
    duration: raw.duration,
    easing: raw.motion.ease,
  };
}

const THEMES: Record<TokenMode, Record<'light' | 'dark', UiTheme>> = {
  rider: { light: build('rider', 'light'), dark: build('rider', 'dark') },
  driver: { light: build('driver', 'light'), dark: build('driver', 'dark') },
};

export function themeFor(mode: TokenMode, appearance: 'light' | 'dark' = (mode === 'driver' ? 'dark' : 'light')): UiTheme {
  const theme = THEMES[mode]?.[appearance];
  if (!theme) throw new Error(`Unknown token mode: ${String(mode)}`);
  return theme;
}
