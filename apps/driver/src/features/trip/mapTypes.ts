import type { RouteRenderState } from '@poc/mapkit';
import type { LatLng } from '../../core/model';

export interface MapViewProps {
  readonly route: RouteRenderState;
  readonly pickup?: LatLng;
  readonly dropoff?: LatLng;
  readonly driver?: LatLng;
  /** Shows the floating locator control with this stable testID when provided. */
  readonly locatorTestID?: string;
}

export const ROUTE_SOURCE_ID = 'poc-driver-route-source';
