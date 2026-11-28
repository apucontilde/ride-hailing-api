import type { LatLng, MapKitTokenSource } from './contract.js';

export type RouteRenderState =
  | { readonly status: 'error' }
  | { readonly status: 'ready'; readonly coordinates: readonly LatLng[] }
  | { readonly status: 'estimate'; readonly coordinates: readonly LatLng[] };

export interface PolylineProps {
  readonly coordinates: readonly LatLng[];
  readonly color: string;
  readonly width: number;
  readonly dashed: boolean;
  readonly dashArray?: readonly number[];
  readonly revealDurationMs: number;
  readonly easing: string;
}

function parsePx(value: string): number {
  const match = /^(\d+(?:\.\d+)?)px$/.exec(value.trim());
  const raw = match?.[1];
  if (raw === undefined) throw new Error(`Expected a px design token, received "${value}".`);
  return Number(raw);
}

function parseMs(value: string): number {
  const match = /^(\d+(?:\.\d+)?)ms$/.exec(value.trim());
  const raw = match?.[1];
  if (raw === undefined) throw new Error(`Expected a ms design token, received "${value}".`);
  return Number(raw);
}

/** Route color comes from the role's `color.route` token, never a literal. */
export function routeColor(tokens: MapKitTokenSource): string {
  return tokens.color.route;
}

/** Route width comes from the shared `size.routeWidth` primitive. */
export function routeWidth(tokens: MapKitTokenSource): number {
  return parsePx(tokens.size.routeWidth);
}

export interface RouteResponseLike {
  readonly polyline?: readonly LatLng[] | undefined;
  readonly is_estimate?: boolean | undefined;
}

/**
 * `failed` covers any non-2xx response. Error => no geometry at all: a client
 * must never synthesize a straight line on an outage or a failed leg.
 */
export function routeStateFromResponse(
  response: RouteResponseLike | null | undefined,
  options: { readonly failed?: boolean } = {},
): RouteRenderState {
  if (options.failed || !response || !response.polyline || response.polyline.length === 0) {
    return { status: 'error' };
  }
  return response.is_estimate === true
    ? { status: 'estimate', coordinates: response.polyline }
    : { status: 'ready', coordinates: response.polyline };
}

/** Returns null for the error state: "no polyline" is the only honest error render. */
export function polylineProps(
  state: RouteRenderState,
  tokens: MapKitTokenSource,
): PolylineProps | null {
  if (state.status === 'error') return null;
  const width = routeWidth(tokens);
  const dashed = state.status === 'estimate';
  return {
    coordinates: state.coordinates,
    color: routeColor(tokens),
    width,
    dashed,
    // Derived from the width token so no dash metric is hardcoded either.
    dashArray: dashed ? [width * 2, width] : undefined,
    revealDurationMs: parseMs(tokens.duration.normal),
    easing: tokens.motion.ease,
  };
}
