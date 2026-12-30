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
 * in-range points. Any malformed point rejects the whole response instead of
 * silently filtering into a one-point or partial line.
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
 * Snaps a pickup pin to the nearest road vertex represented by a ready route.
 * The API pins the polyline endpoints to the raw request coordinates; the
 * interior vertices are the snapped road nodes. Estimate/error routes have no
 * road geometry, so the original pin is returned unchanged.
 */
export function snapPickupToRoad<T extends LatLng>(
  pickup: T,
  route: RouteRenderState,
): T {
  if (!isValidRoutePoint(pickup) || route.status !== 'ready') return pickup;
  const interior = route.coordinates.filter(isValidRoutePoint).slice(1, -1);
  if (interior.length === 0) return pickup;
  const cosLat = Math.cos((pickup.lat * Math.PI) / 180);
  let best = pickup;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const candidate of interior) {
    const dLat = candidate.lat - pickup.lat;
    const dLng = (candidate.lng - pickup.lng) * cosLat;
    const distance = dLat * dLat + dLng * dLng;
    if (distance < bestDistance) {
      bestDistance = distance;
      best = candidate;
    }
  }
  return { ...pickup, lat: best.lat, lng: best.lng };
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
