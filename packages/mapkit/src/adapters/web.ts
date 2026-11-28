import { demoStyleContract, type MapKitTokenSource } from '../contract.js';
import { polylineProps, type PolylineProps, type RouteRenderState } from '../route.js';

export interface WebMapOptions {
  readonly style: string;
  readonly attributionControl: boolean;
  readonly attributionCompact: boolean;
  readonly backgroundColor: string;
}

/** MapLibre GL JS options; attribution is always on and never compacted away. */
export function webMapOptions(tokens: MapKitTokenSource): WebMapOptions {
  const contract = demoStyleContract(tokens);
  return {
    style: contract.styleUrl,
    attributionControl: contract.attribution.visible,
    attributionCompact: false,
    backgroundColor: contract.colors.background,
  };
}

export interface GeoJsonLineFeature {
  readonly type: 'Feature';
  readonly geometry: {
    readonly type: 'LineString';
    readonly coordinates: readonly (readonly [number, number])[];
  };
  readonly properties: Readonly<Record<string, string | number | boolean | readonly number[]>>;
}

/** MapLibre GL JS expects [lng, lat] pairs. */
export function toGeoJsonLine(props: PolylineProps): GeoJsonLineFeature {
  return {
    type: 'Feature',
    geometry: {
      type: 'LineString',
      coordinates: props.coordinates.map((point): readonly [number, number] => [point.lng, point.lat]),
    },
    properties: {
      color: props.color,
      width: props.width,
      dashed: props.dashed,
      revealDurationMs: props.revealDurationMs,
      easing: props.easing,
    },
  };
}

export interface WebLineLayer {
  readonly id: string;
  readonly type: 'line';
  /** MapLibre rejects addLayer without a source that was added first. */
  readonly source: string;
  readonly paint: {
    readonly 'line-color': string;
    readonly 'line-width': number;
    readonly 'line-dasharray'?: readonly number[];
  };
}

export const ROUTE_LAYER_ID = 'poc-route-line';
export const ROUTE_SOURCE_ID = 'poc-route-source';

export function webPolylineLayer(props: PolylineProps): WebLineLayer {
  const paint: {
    'line-color': string;
    'line-width': number;
    'line-dasharray'?: readonly number[];
  } = { 'line-color': props.color, 'line-width': props.width };
  if (props.dashed && props.dashArray) paint['line-dasharray'] = props.dashArray;
  return { id: ROUTE_LAYER_ID, type: 'line', source: ROUTE_SOURCE_ID, paint };
}

/** Single entry point for web screens: null means "draw nothing, show Retry". */
export function webRouteLine(
  state: RouteRenderState,
  tokens: MapKitTokenSource,
): { props: PolylineProps; feature: GeoJsonLineFeature; layer: WebLineLayer } | null {
  const props = polylineProps(state, tokens);
  if (!props) return null;
  return { props, feature: toGeoJsonLine(props), layer: webPolylineLayer(props) };
}
