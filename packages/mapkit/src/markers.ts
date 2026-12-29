import type { MapKitTokenSource } from './contract.js';
import { markerColors } from './contract.js';

export const MARKER_KINDS = ['pickup', 'destination', 'stop', 'vehicle', 'rider'] as const;

export type MarkerKind = (typeof MARKER_KINDS)[number];

export type MarkerShape = 'ring' | 'dot' | 'badge' | 'car' | 'person';

/** Size roles resolve through the role token set (`size.marker` / `size.vehicle`). */
export type MarkerSizeRole = 'compact' | 'marker' | 'vehicle';

/** Semantic tone names; actual colors always come from role tokens. */
export type MarkerTone = 'action' | 'ink' | 'neutral' | 'route';

/** Strong outlines double the theme border width for primary pickup emphasis. */
export type MarkerOutlineRole = 'regular' | 'emphasized';

export type MarkerIcon = 'car' | 'person';

export interface MarkerSpecOptions {
  /** Only used by the vehicle kind; invalid/missing values mean no rotation. */
  readonly heading?: number;
  /** Zero-based stop position; renders the one-based `Stop N` label/badge. */
  readonly stopIndex?: number;
  readonly label?: string;
}

export interface MarkerSpec {
  readonly kind: MarkerKind;
  readonly shape: MarkerShape;
  readonly size: MarkerSizeRole;
  readonly tone: MarkerTone;
  readonly outline: MarkerOutlineRole;
  readonly fill: string;
  readonly border: string;
  readonly ink: string;
  readonly icon?: MarkerIcon;
  readonly badge?: string;
  readonly label: string;
  /** Whether this marker kind follows a heading (only vehicles do). */
  readonly rotatesWithHeading: boolean;
  /** Normalized heading in [0, 360), or null when absent/invalid. */
  readonly heading: number | null;
}

/** Role token subset with numeric values; `UiTheme` satisfies this structurally. */
export interface MarkerLayoutTokens {
  readonly border: { readonly width: number };
  readonly size: { readonly marker: number; readonly vehicle: number };
  readonly radius: { readonly sm: number; readonly md: number };
  readonly font: { readonly meta: number };
}

export interface MarkerLayout {
  readonly width: number;
  readonly height: number;
  readonly borderWidth: number;
  readonly borderRadius: number;
  readonly fontSize: number;
  readonly iconSize: number;
  readonly transformDegrees: number | null;
}

/**
 * Normalizes a real heading to degrees clockwise from north. Anything that is
 * not a finite number is not a heading at all — callers must not fabricate 0.
 */
export function normalizeMarkerHeading(heading: number | null | undefined): number | null {
  if (typeof heading !== 'number' || !Number.isFinite(heading)) return null;
  const normalized = ((heading % 360) + 360) % 360;
  return Object.is(normalized, -0) ? 0 : normalized;
}

function stopPosition(options: MarkerSpecOptions): { badge?: string; label: string } {
  const index = options.stopIndex;
  if (typeof index !== 'number' || !Number.isFinite(index) || index < 0) {
    return { label: options.label ?? 'Stop' };
  }
  const badge = String(Math.trunc(index) + 1);
  return { badge, label: options.label ?? `Stop ${badge}` };
}

/**
 * One marker descriptor for every adapter. Shape, size role, tone/outline,
 * rotation, icon, badge, and accessible label are decided here so rider and
 * driver web/native maps cannot drift apart.
 */
export function markerSpec(
  kind: MarkerKind,
  tokens: MapKitTokenSource,
  options: MarkerSpecOptions = {},
): MarkerSpec {
  const colors = markerColors(tokens);
  switch (kind) {
    case 'pickup':
      return {
        kind,
        shape: 'ring',
        size: 'marker',
        tone: 'action',
        outline: 'emphasized',
        fill: tokens.color.surface,
        border: colors.pickup,
        ink: colors.pickup,
        label: options.label ?? 'Pickup',
        rotatesWithHeading: false,
        heading: null,
      };
    case 'destination':
      return {
        kind,
        shape: 'dot',
        size: 'compact',
        tone: 'ink',
        outline: 'regular',
        fill: colors.destination,
        border: colors.outline,
        ink: tokens.color.actionInk,
        label: options.label ?? 'Destination',
        rotatesWithHeading: false,
        heading: null,
      };
    case 'stop': {
      const position = stopPosition(options);
      return {
        kind,
        shape: 'badge',
        size: 'marker',
        tone: 'neutral',
        outline: 'regular',
        fill: tokens.color.surface,
        border: colors.stop,
        ink: colors.stop,
        ...(position.badge === undefined ? {} : { badge: position.badge }),
        label: position.label,
        rotatesWithHeading: false,
        heading: null,
      };
    }
    case 'vehicle':
      return {
        kind,
        shape: 'car',
        size: 'vehicle',
        tone: 'route',
        outline: 'regular',
        fill: colors.vehicle,
        border: colors.outline,
        ink: tokens.color.actionInk,
        icon: 'car',
        label: options.label ?? 'Vehicle',
        rotatesWithHeading: true,
        heading: normalizeMarkerHeading(options.heading),
      };
    case 'rider':
      return {
        kind,
        shape: 'person',
        size: 'vehicle',
        tone: 'action',
        outline: 'regular',
        fill: colors.rider,
        border: colors.rider,
        ink: colors.rider,
        icon: 'person',
        label: options.label ?? 'Rider',
        rotatesWithHeading: false,
        heading: null,
      };
  }
}

/** Resolves a descriptor into concrete geometry from the role token set. */
export function markerLayout(spec: MarkerSpec, tokens: MarkerLayoutTokens): MarkerLayout {
  const box =
    spec.size === 'vehicle'
      ? tokens.size.vehicle
      : spec.size === 'compact'
        ? tokens.size.marker / 2
        : tokens.size.marker;
  const iconOnly = spec.shape === 'person' || spec.shape === 'car';
  const borderWidth = iconOnly
    ? 0
    : tokens.border.width * (spec.outline === 'emphasized' ? 2 : 1);
  const borderRadius = iconOnly
    ? 0
    : spec.shape === 'ring' || spec.shape === 'dot'
      ? box / 2
      : spec.shape === 'badge'
        ? tokens.radius.sm
        : tokens.radius.md;
  const transformDegrees =
    spec.rotatesWithHeading && spec.heading !== null ? spec.heading : null;
  return {
    width: box,
    height: box,
    borderWidth,
    borderRadius,
    fontSize: tokens.font.meta,
    iconSize: iconOnly ? box : tokens.size.marker,
    transformDegrees,
  };
}

/**
 * Little side-view car glyph from the supplied artwork: 120×84 canvas with a
 * roof/window cutout, body, and wheels. The silhouette is filled with the
 * caller's token color (the app accent for vehicle markers).
 */
export const CAR_GLYPH_VIEW_BOX = '0 0 120 84';
export const CAR_GLYPH_PATH = 'M22 40 L34 14 Q36 10 41 10 H77 Q82 10 85 14 L100 40 Z';
export const CAR_WINDOW_CUTOUT_PATH =
  'M60 18 H72 Q74.8 18 76.2 20.4 L84.3 34.6 Q86 37.5 82.6 37.5 H60 Q57 37.5 57 34.5 V21 Q57 18 60 18 Z';
export const CAR_BODY_RECT = { x: 6, y: 36, width: 108, height: 32, rx: 7 } as const;
export const CAR_WHEELS = [
  { cx: 33, cy: 66, r: 14 },
  { cx: 87, cy: 66, r: 14 },
] as const;
export const CAR_GLYPH_MASK_ID = 'poc-car-window-mask';

/** Inline SVG markup for the web adapter; the native icon system uses the same shapes. */
export function carGlyphMarkup(color: string, size: number): string {
  return (
    `<svg width="${size}" height="${size}" viewBox="${CAR_GLYPH_VIEW_BOX}" fill="none" aria-hidden="true">` +
    `<defs><mask id="${CAR_GLYPH_MASK_ID}" maskUnits="userSpaceOnUse" x="0" y="0" width="120" height="84">` +
    '<rect width="120" height="84" fill="white"/>' +
    `<path fill="black" d="${CAR_WINDOW_CUTOUT_PATH}"/>` +
    '</mask></defs>' +
    `<g fill="${color}" mask="url(#${CAR_GLYPH_MASK_ID})">` +
    `<path d="${CAR_GLYPH_PATH}"/>` +
    `<rect x="${CAR_BODY_RECT.x}" y="${CAR_BODY_RECT.y}" width="${CAR_BODY_RECT.width}" height="${CAR_BODY_RECT.height}" rx="${CAR_BODY_RECT.rx}"/>` +
    CAR_WHEELS.map((wheel) => `<circle cx="${wheel.cx}" cy="${wheel.cy}" r="${wheel.r}"/>`).join('') +
    '</g></svg>'
  );
}

/** Filled little-person silhouette on the shared 24×24 icon grid. */
export const PERSON_GLYPH_PATH =
  'M8.3 12.8 Q8.3 9 12 9 Q15.7 9 15.7 12.8 L15.88 17.2 Q15.8 18.2 14.4 18.2 H9.6 Q8.2 18.2 8.12 17.2 Z';

/**
 * Inline SVG markup for the rider person marker; filled with the role accent
 * color on a 24×24 canvas (source artwork scaled by 0.2 and centered).
 */
export function personGlyphMarkup(color: string, size: number): string {
  return (
    `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" aria-hidden="true">` +
    `<g fill="${color}" stroke="${color}" stroke-linecap="round">` +
    `<circle cx="12" cy="5.4" r="4.6" stroke="none"/>` +
    `<path stroke="none" d="${PERSON_GLYPH_PATH}"/>` +
    `<path fill="none" stroke-width="2.9" d="M9.6 11 L7.2 14.4 M14.4 11 L16.8 14.4"/>` +
    `<path fill="none" stroke-width="3.3" d="M9.8 17.2 V20.8 M14.2 17.2 V20.8"/>` +
    '</g></svg>'
  );
}
