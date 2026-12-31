/**
 * Pure map-locator state machine shared by the rider and driver apps.
 *
 * The locator cycle is idle -> current -> itinerary -> current, with a safe
 * current-location no-op when there is no itinerary and an honest unavailable
 * no-op when there is no current-location fix. No role identity, API writes,
 * or fabricated coordinates belong in this module.
 */
import type { LatLng } from './contract.js';
import { snappedOrRaw, type SnapPair } from './snapped.js';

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
  readonly rider?: LocatorPoint | null;
  readonly route?: readonly (LocatorPoint | null | undefined)[] | null;
}

export interface MapCenterInput {
  readonly rider?: LocatorPoint | null;
  readonly driver?: LocatorPoint | null;
  readonly pickup?: LocatorPoint | null;
  readonly dropoff?: LocatorPoint | null;
  readonly current?: LocatorPoint | null;
}

export interface MapFramingInput {
  readonly pickup?: LocatorPoint | null;
  readonly dropoff?: LocatorPoint | null;
  readonly current?: LocatorPoint | null;
  readonly rider?: LocatorPoint | null;
}

export interface ItineraryFramingInput {
  readonly pickup?: LocatorPoint | null;
  readonly stops?: readonly (LocatorPoint | null | undefined)[] | null;
  readonly dropoff?: LocatorPoint | null;
  readonly route?: readonly (LocatorPoint | null | undefined)[] | null;
}

/** A map/framing point that may carry a flat normalized snapped pair. */
export type SnappedLocatorPoint = LocatorPoint & SnapPair;

export interface DisplayItineraryInput {
  readonly pickup?: SnappedLocatorPoint | null;
  readonly stops?: readonly (SnappedLocatorPoint | null | undefined)[] | null;
  readonly dropoff?: SnappedLocatorPoint | null;
  readonly route?: readonly (LocatorPoint | null | undefined)[] | null;
  readonly driver?: LocatorPoint | null;
  readonly rider?: LocatorPoint | null;
  /** True for a raw-pin estimate route: raw coords are used for the whole itinerary. */
  readonly forceRaw?: boolean;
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

/**
 * Single initial-camera priority shared by the rider web and native maps:
 * rider person marker, driver, pickup, dropoff, then the resolved current fix.
 * A rider-only login map therefore centers on its default-city marker instead
 * of leaving MapLibre at its own default camera.
 */
export function mapCenterPoint(input: MapCenterInput): LocatorPoint | undefined {
  return firstValidLocation(
    input.rider,
    input.driver,
    input.pickup,
    input.dropoff,
    input.current,
  );
}

/**
 * Points the rider map camera frames for a state/endpoint change: pickup and
 * dropoff win when present; otherwise the rider person marker, then a real
 * current fix, so a marker-bearing map never moves away from its marker.
 */
export function mapFramingPoints(input: MapFramingInput): LocatorPoint[] {
  const points: LocatorPoint[] = [];
  if (isValidLocation(input.pickup)) points.push({ lat: input.pickup.lat, lng: input.pickup.lng });
  if (isValidLocation(input.dropoff)) points.push({ lat: input.dropoff.lat, lng: input.dropoff.lng });
  if (points.length > 0) return points;
  const fallback = firstValidLocation(input.rider, input.current);
  if (fallback) points.push(fallback);
  return points;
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

/** Ordered itinerary points: pickup, stops, dropoff, route bounds, driver, rider. */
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
  add(input.rider);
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

function displayLocatorPoint(
  point: SnappedLocatorPoint | null | undefined,
  forceRaw: boolean,
): SnappedLocatorPoint | undefined {
  if (!point) return undefined;
  return forceRaw ? point : snappedOrRaw(point, point);
}

/**
 * Display itinerary framing points: pickup, ordered stops, dropoff, and route
 * geometry using valid snapped coords when present else raw. When a point is
 * snapped, only the snapped coordinate enters the set, so raw off-road
 * coordinates are excluded. `forceRaw` (raw-pin estimate route) uses raw
 * coords for the whole itinerary; stops outside endpoint bounds remain included.
 */
export function displayItineraryFramingPoints(input: DisplayItineraryInput): LatLng[] {
  const forceRaw = input.forceRaw === true;
  return itineraryFramingPoints({
    pickup: displayLocatorPoint(input.pickup, forceRaw),
    stops: input.stops?.map((stop) => displayLocatorPoint(stop, forceRaw)),
    dropoff: displayLocatorPoint(input.dropoff, forceRaw),
    route: input.route,
  });
}

/**
 * Display locator itinerary points (pickup, stops, dropoff, route bounds,
 * driver, rider) resolved to snapped coords when valid else raw, excluding raw
 * off-road coords when snapped exists. Driver/rider markers are never snapped.
 */
export function displayLocatorItineraryPoints(input: DisplayItineraryInput): LocatorPoint[] {
  const forceRaw = input.forceRaw === true;
  return locatorItineraryPoints({
    pickup: displayLocatorPoint(input.pickup, forceRaw),
    stops: input.stops?.map((stop) => displayLocatorPoint(stop, forceRaw)),
    dropoff: displayLocatorPoint(input.dropoff, forceRaw),
    route: input.route,
    driver: input.driver,
    rider: input.rider,
  });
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
