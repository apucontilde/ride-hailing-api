import type { LatLng, MapKitTokenSource } from './contract.js';

export type RouteLineJoin = 'bevel' | 'miter' | 'round';
export type RouteLineCap = 'butt' | 'round' | 'square';

/** Shared line-join/cap contract: round joins everywhere, round solid caps, butt estimate caps. */
export const ROUTE_LINE_JOIN: RouteLineJoin = 'round';
export const ROUTE_LINE_CAP_SOLID: RouteLineCap = 'round';
export const ROUTE_LINE_CAP_ESTIMATE: RouteLineCap = 'butt';

export type RouteRenderState =
  | { readonly status: 'error' }
  | { readonly status: 'ready'; readonly coordinates: readonly LatLng[] }
  | { readonly status: 'estimate'; readonly coordinates: readonly LatLng[] };

export interface PolylineProps {
  readonly coordinates: readonly LatLng[];
  readonly color: string;
  readonly width: number;
  readonly dashed: boolean;
  readonly lineJoin: RouteLineJoin;
  readonly lineCap: RouteLineCap;
  readonly dashArray?: readonly number[];
  readonly revealDurationMs: number;
  readonly easing: string;
}

export interface GeoJsonLineFeature {
  readonly type: 'Feature';
  readonly geometry: {
    readonly type: 'LineString';
    readonly coordinates: readonly (readonly [number, number])[];
  };
  readonly properties: Readonly<Record<string, string | number | boolean | readonly number[]>>;
}

/** MapLibre line paint contract shared by the web layer and native <Layer>. */
export interface RouteLinePaint {
  readonly 'line-color': string;
  readonly 'line-width': number;
  readonly 'line-dasharray'?: number[];
}

/** MapLibre line layout contract shared by the web layer and native <Layer>. */
export interface RouteLineLayout {
  readonly 'line-join': RouteLineJoin;
  readonly 'line-cap': RouteLineCap;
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

function isValidRoutePoint(point: unknown): point is LatLng {
  if (typeof point !== 'object' || point === null) return false;
  const { lat, lng } = point as { readonly lat?: unknown; readonly lng?: unknown };
  if (typeof lat !== 'number' || typeof lng !== 'number') return false;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
}

/**
 * `failed` covers any non-2xx response. Error => no geometry at all: a client
 * must never synthesize a straight line on an outage or a failed leg.
 *
 * A response is accepted only when its polyline has at least two finite,
 * in-range points. The API represents a zero-length route (identical pins or
 * repeated waypoints) as a degenerate two-point polyline `[p, p]` with
 * `total_distance_m: 0`, never as a one-point line; mapkit renders that geometry
 * as-is without synthesizing a client-side line. Any malformed point rejects
 * the whole response instead of silently filtering into a one-point or partial
 * line.
 */
export function routeStateFromResponse(
  response: RouteResponseLike | null | undefined,
  options: { readonly failed?: boolean } = {},
): RouteRenderState {
  if (options.failed || !response) return { status: 'error' };
  const polyline = response.polyline;
  if (!Array.isArray(polyline) || polyline.length < 2) return { status: 'error' };
  for (const point of polyline) {
    if (!isValidRoutePoint(point)) return { status: 'error' };
  }
  return response.is_estimate === true
    ? { status: 'estimate', coordinates: polyline }
    : { status: 'ready', coordinates: polyline };
}

/**
 * Returns null for the error state: "no polyline" is the only honest error render.
 * Route geometry is consumed as-is from the API (snapped road-edge endpoints on
 * ready routes, raw request pins on estimates); mapkit never invents a client
 * road snap or off-road connector.
 */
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
    lineJoin: ROUTE_LINE_JOIN,
    lineCap: dashed ? ROUTE_LINE_CAP_ESTIMATE : ROUTE_LINE_CAP_SOLID,
    // Derived from the width token so no dash metric is hardcoded either.
    dashArray: dashed ? [width * 2, width] : undefined,
    revealDurationMs: parseMs(tokens.duration.normal),
    easing: tokens.motion.ease,
  };
}

/** MapLibre GL JS expects [lng, lat] pairs; coordinates are preserved verbatim. */
export function toGeoJsonLine(props: PolylineProps): GeoJsonLineFeature {
  return {
    type: 'Feature',
    geometry: {
      type: 'LineString',
      coordinates: props.coordinates.map((point): readonly [number, number] => [point.lng, point.lat]),
    },
    properties: {
      color: props.color,
      width: props.width,
      dashed: props.dashed,
      lineJoin: props.lineJoin,
      lineCap: props.lineCap,
      revealDurationMs: props.revealDurationMs,
      easing: props.easing,
    },
  };
}

/**
 * Shared MapLibre line paint: token color/width/dash. Line join/cap are
 * MapLibre LAYOUT properties and live in routeLineLayout (putting them in paint
 * makes MapLibre reject the layer with `unknown property "line-join"`).
 */
export function routeLinePaint(
  props: Pick<PolylineProps, 'color' | 'width' | 'dashed' | 'dashArray'>,
): RouteLinePaint {
  const paint: {
    'line-color': string;
    'line-width': number;
    'line-dasharray'?: number[];
  } = {
    'line-color': props.color,
    'line-width': props.width,
  };
  if (props.dashed && props.dashArray) paint['line-dasharray'] = [...props.dashArray];
  return paint;
}

/** Shared MapLibre line layout: round joins everywhere, solid-round/estimate-butt caps. */
export function routeLineLayout(
  props: Pick<PolylineProps, 'lineJoin' | 'lineCap'>,
): RouteLineLayout {
  return {
    'line-join': props.lineJoin,
    'line-cap': props.lineCap,
  };
}
