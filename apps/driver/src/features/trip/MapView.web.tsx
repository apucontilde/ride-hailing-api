import { useCallback, useEffect, useMemo, useRef, useState, type Ref } from 'react';
import { Text, View } from 'react-native';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { MAP_ATTRIBUTION, markerColors } from '@poc/mapkit';
import { ROUTE_LAYER_ID, ROUTE_SOURCE_ID, webMapOptions, webRouteLine } from '@poc/mapkit/web';
import { useTheme } from '@poc/ui';
import { LocatorControl } from './LocatorControl';
import { mapKitTokens } from '../../theme/mapTokens';
import {
  hasLocatorItinerary,
  isValidLocation,
  locatorBounds,
  locatorCopy,
  locatorItineraryPoints,
  resolveLocatorPress,
  type LocatorFocus,
  type LocatorPoint,
  type LocatorPressResult,
} from './locator';
import type { MapViewProps } from './mapTypes';

const DEFAULT_ZOOM = 13;
const LOCATOR_ZOOM = 15;

/** MapLibre GL JS; only API geometry is ever added to the route source. */
export default function MapViewWeb({ route, pickup, dropoff, driver, locatorTestID }: MapViewProps) {
  const theme = useTheme();
  const tokens = useMemo(() => mapKitTokens(theme), [theme]);
  const markers = useMemo(() => markerColors(tokens), [tokens]);
  const options = useMemo(() => webMapOptions(tokens), [tokens]);
  const line = useMemo(() => webRouteLine(route, tokens), [route, tokens]);
  const hostRef = useRef<View | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markerRefs = useRef<maplibregl.Marker[]>([]);
  const [ready, setReady] = useState(false);
  const [locatorFocus, setLocatorFocusState] = useState<LocatorFocus>('idle');
  const locatorFocusRef = useRef<LocatorFocus>('idle');
  const setLocatorFocus = useCallback((next: LocatorFocus): void => {
    locatorFocusRef.current = next;
    setLocatorFocusState(next);
  }, []);
  const hasLocation = isValidLocation(driver);
  const currentPoint = hasLocation ? driver : undefined;
  const hasItinerary = hasLocatorItinerary(pickup, dropoff);
  const endpointKey = `${pickup?.lat ?? ''},${pickup?.lng ?? ''}|${dropoff?.lat ?? ''},${dropoff?.lng ?? ''}`;
  const lastEndpointKeyRef = useRef(endpointKey);

  const coordinateKey = route.status === 'error'
    ? 'error'
    : route.coordinates.map((point) => `${point.lat},${point.lng}`).join(';');

  useEffect(() => {
    const host = hostRef.current;
    if (!host || mapRef.current) return undefined;
    const first = driver ?? pickup ?? dropoff;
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
      return undefined;
    }

    // Refresh geometry in place while a route is live so location updates do
    // not remove/re-add the line (and fade it) on every response.
    if (source) {
      source.setData(line.feature as unknown as GeoJSON.Feature);
      if (map.getLayer(ROUTE_LAYER_ID)) {
        map.setPaintProperty(ROUTE_LAYER_ID, 'line-color', line.layer.paint['line-color']);
        map.setPaintProperty(ROUTE_LAYER_ID, 'line-width', line.layer.paint['line-width']);
        map.setPaintProperty(ROUTE_LAYER_ID, 'line-dasharray', line.layer.paint['line-dasharray'] ?? null);
      } else {
        map.addLayer(line.layer as maplibregl.LayerSpecification);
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

    const addMarker = (point: { lat: number; lng: number }, color: string, label: string): void => {
      const element = document.createElement('div');
      element.textContent = label;
      element.style.display = 'flex';
      element.style.alignItems = 'center';
      element.style.justifyContent = 'center';
      element.style.width = `${String(theme.size.touchMin)}px`;
      element.style.height = `${String(theme.size.touchMin)}px`;
      element.style.backgroundColor = color;
      element.style.color = theme.color.fg;
      element.style.borderColor = markers.outline;
      element.style.borderWidth = `${String(theme.border.width)}px`;
      element.style.borderStyle = 'solid';
      element.style.borderRadius = `${String(theme.radius.md)}px`;
      element.style.fontSize = `${String(theme.font.base)}px`;
      markerRefs.current.push(
        new maplibregl.Marker({ element }).setLngLat([point.lng, point.lat]).addTo(map),
      );
    };
    if (pickup) addMarker(pickup, markers.pickup, 'P');
    if (dropoff) addMarker(dropoff, markers.dropoff, 'D');
    if (driver) addMarker(driver, markers.driver, 'Y');
    return () => {
      markerRefs.current.forEach((marker) => marker.remove());
      markerRefs.current = [];
    };
  }, [ready, pickup?.lat, pickup?.lng, dropoff?.lat, dropoff?.lng, driver?.lat, driver?.lng, markers, theme]);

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
      const points = locatorItineraryPoints({
        pickup,
        dropoff,
        driver,
        route: route.status === 'error' ? [] : route.coordinates,
      });
      const bounds = locatorBounds(points);
      if (!bounds) return;
      map.fitBounds(
        new maplibregl.LngLatBounds(
          [bounds.west, bounds.south],
          [bounds.east, bounds.north],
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
