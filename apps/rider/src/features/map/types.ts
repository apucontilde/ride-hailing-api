import type { LatLng, RouteRenderState } from '@poc/mapkit';

export interface MapPoint extends LatLng {
  readonly label?: string;
  readonly heading?: number;
}

export interface RiderMapProps {
  readonly route: RouteRenderState;
  readonly pickup?: MapPoint;
  readonly dropoff?: MapPoint;
  readonly driver?: MapPoint;
  readonly stops?: readonly MapPoint[];
  /** Mounted on the host View so every screen keeps its stable testID in errors too. */
  readonly testID?: string;
  /** Mounted on the driver marker view only when a real fix has arrived. */
  readonly driverMarkerTestID?: string;
}
