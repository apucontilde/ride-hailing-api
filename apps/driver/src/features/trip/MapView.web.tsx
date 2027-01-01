import { useCallback, useEffect, useMemo, useRef, useState, type Ref } from 'react';
import { Text, View } from 'react-native';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import {
  MAP_ATTRIBUTION,
  firstValidLocation,
  hasLocatorItinerary,
  isValidLocation,
  locatorCopy,
  mapFraming,
  markerSpec,
  resolveLocatorPress,
  type LocatorFocus,
  type LocatorPoint,
  type LocatorPressResult,
  type MarkerKind,
  type MarkerSpecOptions,
} from '@poc/mapkit';
import {
  ROUTE_LAYER_ID,
  ROUTE_SOURCE_ID,
  createWebMarkerElement,
  webMapOptions,
  webRouteLine,
} from '@poc/mapkit/web';
import { LocatorControl, useTheme } from '@poc/ui';
import { mapKitTokens } from './tokens';
import {
  resolveMapDisplayPoints,
  resolveMapFramingPoints,
  type MapViewProps,
} from './mapTypes';

const DEFAULT_ZOOM = 13;
const LOCATOR_ZOOM = 15;

/** MapLibre GL JS; only API geometry is ever added to the route source. */
export default function MapViewWeb({ route, pickup, dropoff, stops, driver, locatorTestID }: MapViewProps) {
  const theme = useTheme();
  const tokens = useMemo(() => mapKitTokens(theme), [theme]);
  const options = useMemo(() => webMapOptions(tokens), [tokens]);
  const line = useMemo(() => webRouteLine(route, tokens), [route, tokens]);
  const hostRef = useRef<View | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markerRefs = useRef<maplibregl.Marker[]>([]);
  const appliedPaintKeysRef = useRef<string[]>([]);
  const [ready, setReady] = useState(false);
  const initialCameraSyncedRef = useRef(false);
  const userInteractedRef = useRef(false);
  const [locatorFocus, setLocatorFocusState] = useState<LocatorFocus>('idle');
  const locatorFocusRef = useRef<LocatorFocus>('idle');
  const setLocatorFocus = useCallback((next: LocatorFocus): void => {
    locatorFocusRef.current = next;
    setLocatorFocusState(next);
  }, []);
  const hasLocation = isValidLocation(driver);
  const currentPoint = hasLocation ? driver : undefined;
  const routeStatus = route.status;
  // Resolve display coordinates once per real input change: valid persisted
  // snapped fields on ready/error routes, raw coordinates for the whole
  // itinerary on a raw-pin estimate. Vehicle/driver stays the raw GPS fix.
  const display = useMemo(
    () => resolveMapDisplayPoints({ status: routeStatus }, pickup, dropoff, stops),
    [pickup, dropoff, stops, routeStatus],
  );
  const displayPickup = display.pickup;
  const displayDropoff = display.dropoff;
  const displayStops = display.stops;
  const hasItinerary = hasLocatorItinerary(displayPickup, displayDropoff);
  const initialPoint = firstValidLocation(driver, displayPickup, displayDropoff);
  const stopsKey = displayStops
    .map((stop) => `${stop.sequence}:${stop.lat},${stop.lng}`)
    .join(';');
  const endpointKey = `${displayPickup?.lat ?? ''},${displayPickup?.lng ?? ''}|${displayDropoff?.lat ?? ''},${displayDropoff?.lng ?? ''}|${stopsKey}`;
  const lastEndpointKeyRef = useRef(endpointKey);

  const coordinateKey = route.status === 'error'
    ? 'error'
    : route.coordinates.map((point) => `${point.lat},${point.lng}`).join(';');
  const framingPoints = useMemo(
    () => resolveMapFramingPoints(route, display),
    [route, display],
  );

  useEffect(() => {
    const host = hostRef.current;
    if (!host || mapRef.current) return undefined;
    const first = firstValidLocation(driver, displayPickup, displayDropoff);
    initialCameraSyncedRef.current = first !== undefined;
    const map = new maplibregl.Map({
      container: host as unknown as HTMLElement,
      style: options.style,
      ...(first ? { center: [first.lng, first.lat] as [number, number] } : {}),
      zoom: DEFAULT_ZOOM,
      attributionControl: false,
    });
    mapRef.current = map;
    if (options.attributionControl) {
      map.addControl(new maplibregl.AttributionControl({ compact: options.attributionCompact }), 'bottom-right');
    }
    const onLoad = (): void => setReady(true);
    map.on('load', onLoad);
    return () => {
      map.off('load', onLoad);
      markerRefs.current.forEach((marker) => marker.remove());
      markerRefs.current = [];
      map.remove();
      mapRef.current = null;
      setReady(false);
    };
  }, [options.style, options.backgroundColor, options.attributionControl, options.attributionCompact]);

  // The map mounts before the first fix/endpoint is available; center it once
  // when that real point arrives instead of leaving it on the (0, 0) placeholder.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || initialCameraSyncedRef.current || !initialPoint) return;
    if (locatorFocusRef.current !== 'idle' || userInteractedRef.current) {
      initialCameraSyncedRef.current = true;
      return;
    }
    initialCameraSyncedRef.current = true;
    map.jumpTo({ center: [initialPoint.lng, initialPoint.lat], zoom: DEFAULT_ZOOM });
  }, [initialPoint?.lat, initialPoint?.lng]);

  useEffect(() => {
    if (lastEndpointKeyRef.current === endpointKey) return;
    lastEndpointKeyRef.current = endpointKey;
    setLocatorFocus('idle');
  }, [endpointKey, setLocatorFocus]);

  useEffect(() => {
    if (hasLocation || locatorFocus === 'idle') return;
    setLocatorFocus('idle');
  }, [hasLocation, locatorFocus, setLocatorFocus]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const onUserGesture = (event: maplibregl.MapLibreEvent): void => {
      if (!event.originalEvent) return;
      userInteractedRef.current = true;
      setLocatorFocus('idle');
    };
    map.on('dragstart', onUserGesture);
    map.on('zoomstart', onUserGesture);
    map.on('rotatestart', onUserGesture);
    return () => {
      map.off('dragstart', onUserGesture);
      map.off('zoomstart', onUserGesture);
      map.off('rotatestart', onUserGesture);
    };
  }, [ready, setLocatorFocus]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || !map.isStyleLoaded()) return undefined;
    const source = map.getSource(ROUTE_SOURCE_ID) as maplibregl.GeoJSONSource | undefined;
    if (!line) {
      if (map.getLayer(ROUTE_LAYER_ID)) map.removeLayer(ROUTE_LAYER_ID);
      if (source) map.removeSource(ROUTE_SOURCE_ID);
      appliedPaintKeysRef.current = [];
      return undefined;
    }
    // The shared mapkit builder owns every route paint rule (color/width, dash
    // metrics, join/cap). Apply its paint wholistically and clear any key the
    // previous state set but the new shared paint omits (e.g. estimate dashes
    // when a ready route arrives), so no styling rule is duplicated here.
    const paint = line.layer.paint as unknown as Readonly<Record<string, unknown>>;
    const paintKeys = Object.keys(paint);
    const applyPaint = (): void => {
      for (const [property, value] of Object.entries(paint)) {
        map.setPaintProperty(ROUTE_LAYER_ID, property, value ?? null);
      }
      for (const property of appliedPaintKeysRef.current) {
        if (!(property in paint)) {
          map.setPaintProperty(ROUTE_LAYER_ID, property, null);
        }
      }
      appliedPaintKeysRef.current = paintKeys;
    };

    // Refresh geometry in place while a route is live so location updates do
    // not remove/re-add the line (and fade it) on every response.
    if (source) {
      source.setData(line.feature as unknown as GeoJSON.Feature);
      if (map.getLayer(ROUTE_LAYER_ID)) {
        applyPaint();
        for (const [property, value] of Object.entries(line.layer.layout)) {
          map.setLayoutProperty(ROUTE_LAYER_ID, property, value);
        }
      } else {
        map.addLayer(line.layer as maplibregl.LayerSpecification);
        appliedPaintKeysRef.current = paintKeys;
      }
      return undefined;
    }

    if (map.getLayer(ROUTE_LAYER_ID)) map.removeLayer(ROUTE_LAYER_ID);
    map.addSource(ROUTE_SOURCE_ID, { type: 'geojson', data: line.feature as unknown as GeoJSON.Feature });
    const layer = {
      ...line.layer,
      paint: {
        ...line.layer.paint,
        'line-opacity': 0,
        'line-opacity-transition': { duration: line.props.revealDurationMs, delay: 0 },
      },
    } as maplibregl.LayerSpecification;
    map.addLayer(layer);
    appliedPaintKeysRef.current = paintKeys;
    const frame = globalThis.requestAnimationFrame(() => {
      if (map.getLayer(ROUTE_LAYER_ID)) map.setPaintProperty(ROUTE_LAYER_ID, 'line-opacity', 1);
    });
    return () => globalThis.cancelAnimationFrame(frame);
  }, [ready, coordinateKey, line]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return undefined;
    markerRefs.current.forEach((marker) => marker.remove());
    markerRefs.current = [];

    const addMarker = (
      point: { lat: number; lng: number },
      kind: MarkerKind,
      markerOptions: MarkerSpecOptions,
      markerTestID?: string,
    ): void => {
      const spec = markerSpec(kind, tokens, markerOptions);
      const element = createWebMarkerElement(spec, theme, markerTestID);
      markerRefs.current.push(
        new maplibregl.Marker({ element }).setLngLat([point.lng, point.lat]).addTo(map),
      );
    };
    if (displayPickup) addMarker(displayPickup, 'pickup', {}, 'driver-map-marker-pickup');
    if (displayDropoff) addMarker(displayDropoff, 'destination', {}, 'driver-map-marker-destination');
    displayStops.forEach((stop, index) => {
      const stopIndex = Number.isFinite(stop.sequence) && stop.sequence > 0
        ? Math.trunc(stop.sequence) - 1
        : index;
      addMarker(
        stop,
        'stop',
        { stopIndex },
        `driver-map-marker-stop-${stop.sequence}`,
      );
    });
    if (driver) addMarker(driver, 'vehicle', { heading: driver.heading }, 'driver-map-marker-vehicle');
    return () => {
      markerRefs.current.forEach((marker) => marker.remove());
      markerRefs.current = [];
    };
  }, [
    ready,
    displayPickup?.lat,
    displayPickup?.lng,
    displayDropoff?.lat,
    displayDropoff?.lng,
    stopsKey,
    driver?.lat,
    driver?.lng,
    driver?.heading,
    theme,
    tokens,
  ]);

  const applyLocatorResult = (result: LocatorPressResult, point: LocatorPoint | undefined): void => {
    setLocatorFocus(result.focus);
    const map = mapRef.current;
    if (!map || !ready) return;
    if (result.action === 'center-current') {
      if (!isValidLocation(point)) return;
      map.flyTo({
        center: [point.lng, point.lat],
        zoom: LOCATOR_ZOOM,
        duration: 600,
        essential: true,
      });
      return;
    }
    if (result.action === 'fit-itinerary') {
      const points = [...framingPoints];
      if (isValidLocation(driver)) points.push({ lat: driver.lat, lng: driver.lng });
      const framing = mapFraming(points);
      if (!framing) return;
      if (framing.kind === 'center') {
        map.flyTo({
          center: [framing.center.lng, framing.center.lat],
          zoom: LOCATOR_ZOOM,
          duration: 600,
          essential: true,
        });
        return;
      }
      map.fitBounds(
        new maplibregl.LngLatBounds(
          [framing.bounds.west, framing.bounds.south],
          [framing.bounds.east, framing.bounds.north],
        ),
        { padding: theme.space[4], duration: 600, maxZoom: LOCATOR_ZOOM },
      );
    }
  };

  const handleLocatorPress = (): void => {
    const result = resolveLocatorPress(locatorFocusRef.current, {
      hasLocation,
      hasItinerary,
    });
    applyLocatorResult(result, currentPoint);
  };

  const copy = locatorCopy(
    locatorFocus,
    { hasLocation, hasItinerary },
    { locationStatus: hasLocation ? 'ready' : 'error' },
  );

  return (
    <View style={{ flex: 1, backgroundColor: options.backgroundColor }}>
      <View ref={hostRef as Ref<View>} style={{ flex: 1 }} />
      <View
        pointerEvents="none"
        style={{
          position: 'absolute',
          bottom: theme.space[1],
          left: theme.space[1],
          right: theme.space[1],
          alignItems: 'center',
        }}
      >
        <Text style={{ color: theme.color.fg, fontSize: theme.font.base, backgroundColor: theme.color.surface }}>
          {MAP_ATTRIBUTION}
        </Text>
      </View>
      {locatorTestID ? (
        <LocatorControl testID={locatorTestID} copy={copy} onPress={handleLocatorPress} />
      ) : null}
    </View>
  );
}
