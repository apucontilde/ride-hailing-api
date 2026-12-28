import { useEffect, useRef, useState, type Ref } from 'react';
import { Text, View } from 'react-native';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { MAP_ATTRIBUTION, markerColors } from '@poc/mapkit';
import { ROUTE_LAYER_ID, ROUTE_SOURCE_ID, webMapOptions, webRouteLine } from '@poc/mapkit/web';
import { useTheme } from '@poc/ui';
import { mapKitTokens } from './tokens';
import { routeLineFeature } from './routeGeoJson';
import type { MapPoint, RiderMapProps } from './types';

export default function MapView({
  route,
  pickup,
  dropoff,
  driver,
  stops,
  testID,
  driverMarkerTestID,
}: RiderMapProps) {
  const theme = useTheme();
  const tokens = mapKitTokens(theme);
  const markers = markerColors(tokens);
  const webOptions = webMapOptions(tokens);
  const routeLine = webRouteLine(route, tokens);
  const hostRef = useRef<HTMLElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markerRefs = useRef<maplibregl.Marker[]>([]);
  const [ready, setReady] = useState(false);

  const styleUrl = webOptions.style;
  const backgroundColor = webOptions.backgroundColor;
  const attributionControl = webOptions.attributionControl;
  const attributionCompact = webOptions.attributionCompact;
  const coordinateKey = route.status === 'error'
    ? 'error'
    : route.coordinates.map((point) => `${point.lat},${point.lng}`).join(';');

  useEffect(() => {
    const host = hostRef.current;
    if (!host || mapRef.current) return;
    const first = driver ?? pickup ?? dropoff;
    let map: maplibregl.Map;
    try {
      map = new maplibregl.Map({
        container: host,
        style: styleUrl,
        center: [first?.lng ?? 0, first?.lat ?? 0],
        zoom: 13,
        attributionControl: false,
      });
    } catch {
      // WebGL may be unavailable in a headless browser; attribution and the
      // honesty banners still render, and no client line is invented.
      return;
    }
    mapRef.current = map;
    if (attributionControl) {
      map.addControl(new maplibregl.AttributionControl({ compact: attributionCompact }), 'bottom-right');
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
  }, [styleUrl, backgroundColor, attributionControl, attributionCompact]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const points: MapPoint[] = [];
    if (pickup) points.push(pickup);
    if (dropoff) points.push(dropoff);
    if (points.length === 0) return;
    const first = points[0];
    if (!first) return;
    const bounds = points.reduce(
      (current, point) => current.extend([point.lng, point.lat]),
      new maplibregl.LngLatBounds([first.lng, first.lat], [first.lng, first.lat]),
    );
    map.fitBounds(bounds, {
      padding: theme.space[4],
      duration: routeLine?.props.revealDurationMs ?? 0,
    });
  }, [ready, pickup?.lat, pickup?.lng, dropoff?.lat, dropoff?.lng, coordinateKey]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || !map.isStyleLoaded()) return;
    if (map.getLayer(ROUTE_LAYER_ID)) map.removeLayer(ROUTE_LAYER_ID);
    if (map.getSource(ROUTE_SOURCE_ID)) map.removeSource(ROUTE_SOURCE_ID);
    if (!routeLine) return;

    map.addSource(ROUTE_SOURCE_ID, { type: 'geojson', data: routeLineFeature(routeLine.props) });
    const layer = {
      ...routeLine.layer,
      paint: {
        ...routeLine.layer.paint,
        'line-opacity': 0,
        'line-opacity-transition': {
          duration: routeLine.props.revealDurationMs,
          delay: 0,
        },
      },
    } as maplibregl.AddLayerObject;
    map.addLayer(layer);
    const frame = globalThis.requestAnimationFrame(() => {
      if (map.getLayer(ROUTE_LAYER_ID)) map.setPaintProperty(ROUTE_LAYER_ID, 'line-opacity', 1);
    });
    return () => globalThis.cancelAnimationFrame(frame);
  }, [ready, coordinateKey, tokens.color.route, tokens.size.routeWidth, tokens.duration.normal, tokens.motion.ease]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    markerRefs.current.forEach((marker) => marker.remove());
    markerRefs.current = [];

    const addMarker = (
      point: MapPoint,
      color: string,
      label: string,
      markerTestID: string | undefined,
      kind: 'pickup' | 'dropoff' | 'stop' | 'driver',
    ): void => {
      const element = document.createElement('div');
      element.setAttribute('role', 'img');
      element.setAttribute('aria-label', label);
      if (markerTestID !== undefined) element.setAttribute('data-testid', markerTestID);
      element.style.display = 'flex';
      element.style.alignItems = 'center';
      element.style.justifyContent = 'center';
      element.style.borderStyle = 'solid';
      element.style.borderColor = markers.outline;
      element.style.borderWidth = `${theme.border.width}px`;

      if (kind === 'pickup') {
        element.style.width = `${theme.size.marker}px`;
        element.style.height = `${theme.size.marker}px`;
        element.style.backgroundColor = theme.color.surface;
        element.style.borderColor = color;
        element.style.borderWidth = `${theme.border.width * 2}px`;
        element.style.borderRadius = '50%';
      } else if (kind === 'dropoff') {
        element.style.width = `${theme.size.marker / 2}px`;
        element.style.height = `${theme.size.marker / 2}px`;
        element.style.backgroundColor = color;
        element.style.borderColor = markers.outline;
        element.style.borderRadius = '50%';
      } else if (kind === 'driver') {
        element.style.width = `${theme.size.vehicle}px`;
        element.style.height = `${theme.size.vehicle}px`;
        element.style.backgroundColor = color;
        element.style.borderColor = markers.outline;
        element.style.borderRadius = `${theme.radius.md}px`;
        element.style.color = theme.color.actionInk;
        element.style.fontSize = `${theme.font.heading}px`;
        element.style.lineHeight = '1';
        element.textContent = '▲';
        element.style.transform = `rotate(${point.heading ?? 0}deg)`;
      } else {
        element.style.width = `${theme.size.marker}px`;
        element.style.height = `${theme.size.marker}px`;
        element.style.backgroundColor = theme.color.surface;
        element.style.color = theme.color.fg;
        element.style.borderRadius = `${theme.radius.sm}px`;
        element.style.fontSize = `${theme.font.meta}px`;
        element.textContent = label;
      }

      const marker = new maplibregl.Marker({ element }).setLngLat([point.lng, point.lat]).addTo(map);
      markerRefs.current.push(marker);
    };

    if (pickup) addMarker(pickup, markers.pickup, 'Pickup', undefined, 'pickup');
    if (dropoff) addMarker(dropoff, markers.dropoff, 'Dropoff', undefined, 'dropoff');
    stops?.forEach((stop, index) => addMarker(stop, markers.outline, String(index + 1), undefined, 'stop'));
    if (driver) addMarker(driver, markers.driver, 'Driver', driverMarkerTestID, 'driver');

    return () => {
      markerRefs.current.forEach((marker) => marker.remove());
      markerRefs.current = [];
    };
  }, [
    ready,
    pickup?.lat,
    pickup?.lng,
    dropoff?.lat,
    dropoff?.lng,
    driver?.lat,
    driver?.lng,
    driver?.heading,
    stops,
    driverMarkerTestID,
    markers.pickup,
    markers.dropoff,
    markers.driver,
    markers.outline,
  ]);

  return (
    <View testID={testID} style={{ flex: 1, backgroundColor: backgroundColor }}>
      <View ref={hostRef as unknown as Ref<View>} style={{ flex: 1 }} />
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
    </View>
  );
}
