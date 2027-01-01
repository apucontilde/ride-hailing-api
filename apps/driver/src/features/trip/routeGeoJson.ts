import type { Feature, LineString } from 'geojson';
import type { NativePolylineProps } from '@poc/mapkit/react-native';

/**
 * MapLibre paint bridge for the shared native polyline props. Color, width,
 * dash metrics and (once the shared paint contract lands) join/cap semantics
 * all come from `@poc/mapkit`; this module only maps the shared prop names to
 * MapLibre's GeoJSON/Layer keys and never defines its own route styling rules.
 *
 * TODO(rider stage 01): replace with the shared `nativeRouteLine` /
 * `nativeLineFeature` / `nativePolylinePaint` builders once that contract
 * lands in `@poc/mapkit/react-native`; this bridge already forwards the shared
 * `lineJoin`/`lineCap` fields when present so no paint rule lives here.
 */
export function routeLineFeature(props: NativePolylineProps): Feature<LineString> {
  return {
    type: 'Feature',
    properties: { dashed: props.dashed },
    geometry: {
      type: 'LineString',
      coordinates: props.coordinates.map((point): [number, number] => [point.lng, point.lat]),
    },
  };
}

export interface NativeLinePaint {
  'line-color': string;
  'line-width': number;
  'line-dasharray'?: number[];
}

export interface NativeLineLayout {
  'line-join': NativePolylineProps['lineJoin'];
  'line-cap': NativePolylineProps['lineCap'];
}

export function routeLinePaint(props: NativePolylineProps): NativeLinePaint {
  const paint: NativeLinePaint = {
    'line-color': props.lineColor,
    'line-width': props.lineWidth,
  };
  if (props.dashed && props.dashArray) paint['line-dasharray'] = [...props.dashArray];
  return paint;
}

export function routeLineLayout(props: NativePolylineProps): NativeLineLayout {
  return {
    'line-join': props.lineJoin,
    'line-cap': props.lineCap,
  };
}
