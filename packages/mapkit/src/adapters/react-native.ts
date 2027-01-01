import { mapStyleContract, type LatLng, type MapKitTokenSource } from '../contract.js';
import {
  polylineProps,
  routeLineLayout,
  routeLinePaint,
  toGeoJsonLine,
  type GeoJsonLineFeature,
  type PolylineProps,
  type RouteLineCap,
  type RouteLineJoin,
  type RouteLineLayout,
  type RouteLinePaint,
  type RouteRenderState,
} from '../route.js';

export interface NativeMapOptions {
  readonly styleURL: string;
  readonly attributionEnabled: true;
  readonly logoEnabled: true;
  readonly backgroundColor: string;
}

/** MapLibre RN options mirror the web contract, including visible attribution. */
export function nativeMapOptions(tokens: MapKitTokenSource): NativeMapOptions {
  const contract = mapStyleContract(tokens);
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
  readonly lineJoin: RouteLineJoin;
  readonly lineCap: RouteLineCap;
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
    lineJoin: props.lineJoin,
    lineCap: props.lineCap,
    dashed: props.dashed,
    dashArray: props.dashArray,
    revealDurationMs: props.revealDurationMs,
    easing: props.easing,
  };
}

/** Shared GeoJSON feature for MapLibre RN <GeoJSONSource> from native line props. */
export function nativeLineFeature(props: NativePolylineProps): GeoJsonLineFeature {
  return toGeoJsonLine({
    coordinates: props.coordinates,
    color: props.lineColor,
    width: props.lineWidth,
    dashed: props.dashed,
    lineJoin: props.lineJoin,
    lineCap: props.lineCap,
    dashArray: props.dashArray,
    revealDurationMs: props.revealDurationMs,
    easing: props.easing,
  });
}

/** Shared MapLibre paint contract for MapLibre RN <Layer type="line">. */
export function nativePolylinePaint(props: NativePolylineProps): RouteLinePaint {
  return routeLinePaint({
    color: props.lineColor,
    width: props.lineWidth,
    dashed: props.dashed,
    dashArray: props.dashArray,
  });
}

/** Shared MapLibre layout contract (line-join/line-cap) for `<Layer type="line">`. */
export function nativePolylineLayout(props: NativePolylineProps): RouteLineLayout {
  return routeLineLayout({ lineJoin: props.lineJoin, lineCap: props.lineCap });
}

/** Null means no <Polyline> at all — never a client-synthesized straight line. */
export function nativePolylineProps(
  state: RouteRenderState,
  tokens: MapKitTokenSource,
): NativePolylineProps | null {
  const props = polylineProps(state, tokens);
  return props ? toNativePolylineProps(props) : null;
}

export interface NativeRouteLine {
  readonly props: NativePolylineProps;
  readonly feature: GeoJsonLineFeature;
  readonly paint: RouteLinePaint;
  readonly layout: RouteLineLayout;
}

/** Single entry point for native screens: null means "draw nothing, show Retry". */
export function nativeRouteLine(
  state: RouteRenderState,
  tokens: MapKitTokenSource,
): NativeRouteLine | null {
  const props = nativePolylineProps(state, tokens);
  if (!props) return null;
  return {
    props,
    feature: nativeLineFeature(props),
    paint: nativePolylinePaint(props),
    layout: nativePolylineLayout(props),
  };
}
