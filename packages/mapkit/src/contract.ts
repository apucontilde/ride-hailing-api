/** Token inputs only; app identity and design literals are not accepted here. */

export interface MapKitTokenSource {
  readonly color: {
    readonly route: string;
    readonly action: string;
    readonly actionInk: string;
    readonly surface: string;
    readonly mapBg: string;
    readonly mapGrid: string;
  };
  readonly size: { readonly routeWidth: string };
  readonly duration: { readonly normal: string };
  readonly motion: { readonly ease: string };
}

export interface LatLng {
  readonly lat: number;
  readonly lng: number;
}

/** Locked POC decision: MapLibre's demo vector style, not OSM raster tiles. */
export const MAPLIBRE_DEMO_STYLE_URL = 'https://demotiles.maplibre.org/style.json';

/** Legal notice kept in one place so both adapters show the same attribution. */
export const MAP_ATTRIBUTION = '© OpenStreetMap contributors · © MapLibre';

export interface MapStyleContract {
  readonly styleUrl: string;
  readonly attribution: { readonly visible: true; readonly notice: string };
  readonly colors: { readonly background: string; readonly roads: string };
}

export function demoStyleContract(tokens: MapKitTokenSource): MapStyleContract {
  return {
    styleUrl: MAPLIBRE_DEMO_STYLE_URL,
    attribution: { visible: true, notice: MAP_ATTRIBUTION },
    colors: { background: tokens.color.mapBg, roads: tokens.color.mapGrid },
  };
}

export interface MarkerColors {
  readonly pickup: string;
  readonly dropoff: string;
  readonly driver: string;
  readonly outline: string;
}

/** Every marker color is an alias into the built role token set. */
export function markerColors(tokens: MapKitTokenSource): MarkerColors {
  return {
    pickup: tokens.color.action,
    dropoff: tokens.color.actionInk,
    driver: tokens.color.route,
    outline: tokens.color.surface,
  };
}
