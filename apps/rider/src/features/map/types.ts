import type { LatLng, RouteRenderState, SnapPair } from '@poc/mapkit';

export interface MapPoint extends LatLng, SnapPair {
  readonly label?: string;
  readonly heading?: number;
}

export interface RiderMapProps {
  readonly route: RouteRenderState;
  readonly pickup?: MapPoint;
  readonly dropoff?: MapPoint;
  readonly driver?: MapPoint;
  /** The rider's own position/person marker (e.g. login "You"). */
  readonly rider?: MapPoint;
  readonly stops?: readonly MapPoint[];
  /** Optional real current-location fix; when absent the map resolves it via location.ts. */
  readonly currentLocation?: MapPoint | null;
  /** Shows the floating locator control with this stable testID when provided. */
  readonly locatorTestID?: string;
  /** Mounted on the host View so every screen keeps its stable testID in errors too. */
  readonly testID?: string;
  /** Mounted on the driver marker view only when a real fix has arrived. */
  readonly driverMarkerTestID?: string;
  /** Stable selector for the rider person marker (login/Home only). */
  readonly riderMarkerTestID?: string;
}
