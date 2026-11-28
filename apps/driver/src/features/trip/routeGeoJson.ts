import type { Feature, LineString } from 'geojson';
import type { LatLng } from '@poc/mapkit';

export interface RouteLineLike {
  readonly coordinates: readonly LatLng[];
  readonly color: string;
  readonly width: number;
  readonly dashed: boolean;
  readonly dashArray?: readonly number[];
}

/** Mapkit props to MapLibre GeoJSON. Coordinates come only from the API. */
export function routeLineFeature(props: RouteLineLike): Feature<LineString> {
  return {
    type: 'Feature',
    properties: { dashed: props.dashed },
    geometry: {
      type: 'LineString',
      coordinates: props.coordinates.map((point): [number, number] => [point.lng, point.lat]),
    },
  };
}

export function routeLinePaint(props: RouteLineLike): {
  'line-color': string;
  'line-width': number;
  'line-dasharray'?: number[];
} {
  const paint: {
    'line-color': string;
    'line-width': number;
    'line-dasharray'?: number[];
  } = { 'line-color': props.color, 'line-width': props.width };
  if (props.dashed && props.dashArray) paint['line-dasharray'] = [...props.dashArray];
  return paint;
}
