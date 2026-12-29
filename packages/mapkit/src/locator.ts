/**
 * Pure map-locator state machine shared by the rider and driver apps.
 *
 * The locator cycle is idle -> current -> itinerary -> current, with a safe
 * current-location no-op when there is no itinerary and an honest unavailable
 * no-op when there is no current-location fix. No role identity, API writes,
 * or fabricated coordinates belong in this module.
 */
import type { LatLng } from './contract.js';

export type LocatorFocus = 'idle' | 'current' | 'itinerary';

export type LocatorAction = 'center-current' | 'fit-itinerary' | 'unavailable';

export type LocatorLocationStatus = 'idle' | 'loading' | 'ready' | 'denied' | 'error';

export interface LocatorPoint {
  readonly lat: number;
  readonly lng: number;
}

export interface LocatorTargets {
  readonly hasLocation: boolean;
  readonly hasItinerary: boolean;
}

export interface LocatorPressResult {
  readonly focus: LocatorFocus;
  readonly action: LocatorAction;
}

export interface LocatorCopy {
  readonly label: string;
  readonly hint: string;
  readonly icon: 'map-pin' | 'route' | 'alert-circle' | 'refresh';
  readonly selected: boolean;
  readonly busy: boolean;
  readonly unavailable: boolean;
}

export interface LocatorCopyState {
  readonly locationStatus: LocatorLocationStatus;
  readonly pending?: boolean;
}

export interface LocatorBounds {
  readonly west: number;
  readonly south: number;
  readonly east: number;
  readonly north: number;
}

export interface LocatorItineraryInput {
  readonly pickup?: LocatorPoint | null;
  readonly dropoff?: LocatorPoint | null;
  readonly stops?: readonly (LocatorPoint | null | undefined)[] | null;
  readonly driver?: LocatorPoint | null;
  readonly route?: readonly (LocatorPoint | null | undefined)[] | null;
}

export interface ItineraryFramingInput {
  readonly pickup?: LocatorPoint | null;
  readonly stops?: readonly (LocatorPoint | null | undefined)[] | null;
  readonly dropoff?: LocatorPoint | null;
  readonly route?: readonly (LocatorPoint | null | undefined)[] | null;
}

/** A fix must be finite, in range, and never the placeholder (0, 0). */
export function isValidLocation(point: LocatorPoint | null | undefined): point is LocatorPoint {
  if (!point) return false;
  if (!Number.isFinite(point.lat) || !Number.isFinite(point.lng)) return false;
  if (Math.abs(point.lat) > 90 || Math.abs(point.lng) > 180) return false;
  return !(point.lat === 0 && point.lng === 0);
}

/** First real coordinate in priority order; placeholder/invalid candidates are skipped. */
export function firstValidLocation(
  ...candidates: ReadonlyArray<LocatorPoint | null | undefined>
): LocatorPoint | undefined {
  for (const candidate of candidates) {
    if (isValidLocation(candidate)) return { lat: candidate.lat, lng: candidate.lng };
  }
  return undefined;
}

export function hasLocatorItinerary(
  pickup: LocatorPoint | null | undefined,
  dropoff: LocatorPoint | null | undefined,
): boolean {
  return isValidLocation(pickup) && isValidLocation(dropoff);
}

/**
 * The one locator cycle: idle -> current -> itinerary -> current, with a safe
 * current-location no-op when there is no itinerary and an unavailable no-op
 * when there is no current-location fix.
 */
export function resolveLocatorPress(focus: LocatorFocus, targets: LocatorTargets): LocatorPressResult {
  if (!targets.hasLocation) return { focus: 'idle', action: 'unavailable' };
  if (focus === 'current' && targets.hasItinerary) {
    return { focus: 'itinerary', action: 'fit-itinerary' };
  }
  return { focus: 'current', action: 'center-current' };
}

export function locatorCopy(
  focus: LocatorFocus,
  targets: LocatorTargets,
  state: LocatorCopyState,
): LocatorCopy {
  const busy = state.pending === true;
  if (busy) {
    return {
      label: 'Locating current location…',
      hint: 'Waiting for location permission and a current fix.',
      icon: 'refresh',
      selected: false,
      busy: true,
      unavailable: false,
    };
  }
  if (!targets.hasLocation) {
    if (state.locationStatus === 'loading') {
      return {
        label: 'Center on current location',
        hint: 'Resolving your current location.',
        icon: 'map-pin',
        selected: focus !== 'idle',
        busy: false,
        unavailable: false,
      };
    }
    const denied = state.locationStatus === 'denied';
    return {
      label: denied ? 'Location permission denied' : 'Location unavailable',
      hint: denied
        ? 'Allow location access to use the map locator.'
        : 'No current location is available.',
      icon: 'alert-circle',
      selected: false,
      busy: false,
      unavailable: true,
    };
  }
  const next = resolveLocatorPress(focus, targets);
  if (next.action === 'fit-itinerary') {
    return {
      label: 'Show whole trip',
      hint: 'Frames the whole trip on the map.',
      icon: 'route',
      selected: focus !== 'idle',
      busy: false,
      unavailable: false,
    };
  }
  return {
    label: 'Center on current location',
    hint: 'Centers the map on your current location.',
    icon: 'map-pin',
    selected: focus !== 'idle',
    busy: false,
    unavailable: false,
  };
}

/** Ordered itinerary points: pickup, stops, dropoff, route bounds, driver. */
export function locatorItineraryPoints(input: LocatorItineraryInput): LocatorPoint[] {
  const points: LocatorPoint[] = [];
  const add = (point: LocatorPoint | null | undefined): void => {
    if (isValidLocation(point)) points.push({ lat: point.lat, lng: point.lng });
  };
  add(input.pickup);
  input.stops?.forEach(add);
  add(input.dropoff);
  input.route?.forEach(add);
  add(input.driver);
  return points;
}

/**
 * Unique valid framing points for an itinerary: pickup, intermediate stops,
 * dropoff, and route geometry when present. Duplicate coordinates are collapsed
 * so callers can feed this straight into `locatorBounds`/`mapFraming`.
 */
export function itineraryFramingPoints(input: ItineraryFramingInput): LatLng[] {
  const seen = new Set<string>();
  const points: LatLng[] = [];
  for (const point of locatorItineraryPoints({
    pickup: input.pickup,
    stops: input.stops,
    dropoff: input.dropoff,
    route: input.route,
  })) {
    const key = `${point.lat}:${point.lng}`;
    if (seen.has(key)) continue;
    seen.add(key);
    points.push({ lat: point.lat, lng: point.lng });
  }
  return points;
}

export function locatorBounds(points: readonly LocatorPoint[]): LocatorBounds | null {
  const valid = points.filter(isValidLocation);
  const first = valid[0];
  if (!first) return null;
  let west = first.lng;
  let east = first.lng;
  let south = first.lat;
  let north = first.lat;
  for (const point of valid) {
    west = Math.min(west, point.lng);
    east = Math.max(east, point.lng);
    south = Math.min(south, point.lat);
    north = Math.max(north, point.lat);
  }
  return { west, south, east, north };
}

/**
 * Camera framing for a point set. A collapsed (single-point) box is centered
 * explicitly because fitBounds would zoom to the map's maximum zoom level.
 */
export type MapFraming =
  | { readonly kind: 'center'; readonly center: LocatorPoint }
  | { readonly kind: 'bounds'; readonly bounds: LocatorBounds };

export function mapFraming(points: readonly LocatorPoint[]): MapFraming | null {
  const bounds = locatorBounds(points);
  if (!bounds) return null;
  if (bounds.west === bounds.east && bounds.south === bounds.north) {
    return { kind: 'center', center: { lat: bounds.south, lng: bounds.west } };
  }
  return { kind: 'bounds', bounds };
}
