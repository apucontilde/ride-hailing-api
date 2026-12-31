import type { LatLng } from '@poc/mapkit';

/**
 * Stable coordinate key for a list of map markers. Parent screens re-render
 * often (nearby-driver ticks, quote/loading flags) and may pass fresh point
 * arrays with identical coordinates; the web marker effect must key on these
 * coordinates so it does not tear down and recreate every marker on each
 * render.
 */
export function mapPointsCoordinateKey(
  points: readonly (LatLng | null | undefined)[] | null | undefined,
): string {
  return (points ?? [])
    .map((point) => (point ? `${point.lat},${point.lng}` : ''))
    .join(';');
}
