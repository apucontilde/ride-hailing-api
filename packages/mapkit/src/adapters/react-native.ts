import { demoStyleContract, type LatLng, type MapKitTokenSource } from '../contract.js';
import { polylineProps, type PolylineProps, type RouteRenderState } from '../route.js';

export interface NativeMapOptions {
  readonly styleURL: string;
  readonly attributionEnabled: true;
  readonly logoEnabled: true;
  readonly backgroundColor: string;
}

/** MapLibre RN options mirror the web contract, including visible attribution. */
export function nativeMapOptions(tokens: MapKitTokenSource): NativeMapOptions {
  const contract = demoStyleContract(tokens);
  return {
    styleURL: contract.styleUrl,
    attributionEnabled: true,
    logoEnabled: true,
    backgroundColor: contract.colors.background,
  };
}

export interface NativePolylineProps {
  readonly coordinates: readonly LatLng[];
  readonly lineColor: string;
  readonly lineWidth: number;
  readonly dashed: boolean;
  readonly dashArray?: readonly number[];
  readonly revealDurationMs: number;
  readonly easing: string;
}

export function toNativePolylineProps(props: PolylineProps): NativePolylineProps {
  return {
    coordinates: props.coordinates,
    lineColor: props.color,
    lineWidth: props.width,
    dashed: props.dashed,
    dashArray: props.dashArray,
    revealDurationMs: props.revealDurationMs,
    easing: props.easing,
  };
}

/** Null means no <Polyline> at all — never a client-synthesized straight line. */
export function nativePolylineProps(
  state: RouteRenderState,
  tokens: MapKitTokenSource,
): NativePolylineProps | null {
  const props = polylineProps(state, tokens);
  return props ? toNativePolylineProps(props) : null;
}
