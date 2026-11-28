import type { RouteRenderState } from '@poc/mapkit';
import type { LatLng } from '../../core/model';

export interface MapViewProps {
  readonly route: RouteRenderState;
  readonly pickup?: LatLng;
  readonly dropoff?: LatLng;
  readonly driver?: LatLng;
}

export const ROUTE_SOURCE_ID = 'poc-driver-route-source';
