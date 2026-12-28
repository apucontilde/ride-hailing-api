import type { MapKitTokenSource } from './contract.js';
import { markerColors } from './contract.js';

export const MARKER_KINDS = ['pickup', 'destination', 'stop', 'vehicle'] as const;

export type MarkerKind = (typeof MARKER_KINDS)[number];

export type MarkerShape = 'ring' | 'dot' | 'badge' | 'car';

/** Size roles resolve through the role token set (`size.marker` / `size.vehicle`). */
export type MarkerSizeRole = 'compact' | 'marker' | 'vehicle';

/** Semantic tone names; actual colors always come from role tokens. */
export type MarkerTone = 'action' | 'ink' | 'neutral' | 'route';

/** Strong outlines double the theme border width for primary pickup emphasis. */
export type MarkerOutlineRole = 'regular' | 'emphasized';

export type MarkerIcon = 'car';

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
  const borderWidth = tokens.border.width * (spec.outline === 'emphasized' ? 2 : 1);
  const borderRadius =
    spec.shape === 'ring' || spec.shape === 'dot'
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
    iconSize: tokens.size.marker,
    transformDegrees,
  };
}

/** Simple top-down car glyph on the shared 24×24 icon grid, pointing north. */
export const CAR_GLYPH_PATH =
  'M7 2.5h10A2.5 2.5 0 0 1 19.5 5v14a2.5 2.5 0 0 1-2.5 2.5H7A2.5 2.5 0 0 1 4.5 19V5A2.5 2.5 0 0 1 7 2.5Z M8.5 8.5 10 5.5h4l1.5 3Z M8.5 16.5h7';

/** Inline SVG markup for the web adapter; the native icon system uses the same path. */
export function carGlyphMarkup(color: string, size: number): string {
  return (
    `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" aria-hidden="true">` +
    `<path d="${CAR_GLYPH_PATH}" stroke="${color}" stroke-width="2" ` +
    'stroke-linecap="round" stroke-linejoin="round"/></svg>'
  );
}
