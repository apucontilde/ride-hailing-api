import type { RouteRenderState } from '@poc/mapkit';
import type { LatLng } from '../../core/model';

export interface MapViewPoint extends LatLng {
  readonly heading?: number;
}

export interface MapViewProps {
  readonly route: RouteRenderState;
  readonly pickup?: LatLng;
  readonly dropoff?: LatLng;
  readonly stops?: readonly LatLng[];
  readonly driver?: MapViewPoint;
  /** Shows the floating locator control with this stable testID when provided. */
  readonly locatorTestID?: string;
}

export const ROUTE_SOURCE_ID = 'poc-driver-route-source';
