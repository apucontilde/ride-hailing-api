/** Token inputs only; app identity and design literals are not accepted here. */

export interface MapKitTokenSource {
  readonly color: {
    readonly route: string;
    readonly action: string;
    readonly actionInk: string;
    readonly surface: string;
    readonly mapBg: string;
    readonly mapGrid: string;
    /** Optional for existing route-only token fixtures; full role themes supply these. */
    readonly fg?: string;
    readonly muted?: string;
    readonly line?: string;
  };
  readonly size: { readonly routeWidth: string };
  readonly duration: { readonly normal: string };
  readonly motion: { readonly ease: string };
}

export interface LatLng {
  readonly lat: number;
  readonly lng: number;
}

/** OpenFreeMap Positron provides detailed OSM roads and labels without an API key. */
export const MAP_STYLE_URL = 'https://tiles.openfreemap.org/styles/positron';

/** Legal notice kept in one place so both adapters show the same attribution. */
export const MAP_ATTRIBUTION = '© OpenFreeMap · © OpenMapTiles · © OpenStreetMap contributors';

export interface MapStyleContract {
  readonly styleUrl: string;
  readonly attribution: { readonly visible: true; readonly notice: string };
  readonly colors: { readonly background: string; readonly roads: string };
}

export function mapStyleContract(tokens: MapKitTokenSource): MapStyleContract {
  return {
    styleUrl: MAP_STYLE_URL,
    attribution: { visible: true, notice: MAP_ATTRIBUTION },
    colors: { background: tokens.color.mapBg, roads: tokens.color.mapGrid },
  };
}

export interface MarkerColors {
  readonly pickup: string;
  readonly destination: string;
  /** Backwards-compatible alias for destination. */
  readonly dropoff: string;
  readonly stop: string;
  readonly vehicle: string;
  /** Backwards-compatible alias for vehicle. */
  readonly driver: string;
  readonly outline: string;
}

/** Every marker color is an alias into the built role token set. */
export function markerColors(tokens: MapKitTokenSource): MarkerColors {
  const destination = tokens.color.fg ?? tokens.color.route;
  const vehicle = tokens.color.route;
  return {
    pickup: tokens.color.action,
    destination,
    dropoff: destination,
    stop: tokens.color.fg ?? tokens.color.route,
    vehicle,
    driver: vehicle,
    outline: tokens.color.surface,
  };
}
