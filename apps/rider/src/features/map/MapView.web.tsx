import { useCallback, useEffect, useMemo, useRef, useState, type Ref } from 'react';
import { Text, View } from 'react-native';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import {
  MAP_ATTRIBUTION,
  displayLocatorItineraryPoints,
  displayPointForRoute,
  hasLocatorItinerary,
  isRawEstimateRoute,
  isValidLocation,
  locatorCopy,
  mapCenterPoint,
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
import { useTextScale } from '../a11y/textScale';
import { mapKitTokens } from './tokens';
import { mapPointsCoordinateKey } from './markerKeys';
import {
  hasRiderFramingItinerary,
  riderItineraryKey,
  riderMapFraming,
} from './framing';
import { useRiderLocation } from './useRiderLocation';
import type { MapPoint, RiderMapProps } from './types';

const DEFAULT_ZOOM = 13;
const LOCATOR_ZOOM = 15;

export default function MapView({
  route,
  pickup,
  dropoff,
  driver,
  stops,
  currentLocation,
  locatorTestID,
  testID,
  driverMarkerTestID,
  riderMarkerTestID,
  rider,
}: RiderMapProps) {
  const theme = useTheme();
  const textScale = useTextScale();
  const tokens = useMemo(() => mapKitTokens(theme), [theme]);
  const webOptions = webMapOptions(tokens);
  const routeLine = webRouteLine(route, tokens);
  const hostRef = useRef<HTMLElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markerRefs = useRef<maplibregl.Marker[]>([]);
  const [ready, setReady] = useState(false);
  const riderLocation = useRiderLocation(currentLocation);
  const [locatorFocus, setLocatorFocusState] = useState<LocatorFocus>('idle');
  const locatorFocusRef = useRef<LocatorFocus>('idle');
  const resolvingRef = useRef(false);
  const setLocatorFocus = useCallback((next: LocatorFocus): void => {
    locatorFocusRef.current = next;
    setLocatorFocusState(next);
  }, []);
  const hasLocation = isValidLocation(riderLocation.location);
  const currentPoint = hasLocation ? riderLocation.location : undefined;
  // Markers render at resolved display coordinates: valid flat snap pairs
  // when the route is road-snapped, raw coordinates on a raw-pin estimate.
  // Driver/person/current-location markers are never snapped.
  const pickupMarker = useMemo(
    () => (pickup ? displayPointForRoute(pickup, pickup, route) : undefined),
    [pickup, route.status],
  );
  const dropoffMarker = useMemo(
    () => (dropoff ? displayPointForRoute(dropoff, dropoff, route) : undefined),
    [dropoff, route.status],
  );
  const stopMarkers = useMemo(
    () => stops?.map((stop) => displayPointForRoute(stop, stop, route)),
    [stops, route.status],
  );
  const stopsKey = mapPointsCoordinateKey(stopMarkers);
  const hasItinerary = hasLocatorItinerary(pickupMarker, dropoffMarker);
  const itineraryKey = riderItineraryKey({ pickup, stops, dropoff, route });
  const fallbackKey = hasRiderFramingItinerary({ pickup, stops, dropoff, route })
    ? ''
    : `${rider?.lat ?? ''},${rider?.lng ?? ''}|${currentPoint?.lat ?? ''},${currentPoint?.lng ?? ''}`;
  const framingKey = `${itineraryKey}|${fallbackKey}`;
  const lastItineraryKeyRef = useRef(itineraryKey);
  const framingInputRef = useRef({ pickup, stops, dropoff, rider, current: currentPoint, route });
  framingInputRef.current = { pickup, stops, dropoff, rider, current: currentPoint, route };

  const styleUrl = webOptions.style;
  const backgroundColor = webOptions.backgroundColor;
  const attributionControl = webOptions.attributionControl;
  const attributionCompact = webOptions.attributionCompact;
  const coordinateKey = route.status === 'error'
    ? 'error'
    : route.coordinates.map((point) => `${point.lat},${point.lng}`).join(';');
  const paintKey = routeLine
    ? `${routeLine.props.dashed}|${routeLine.props.lineJoin}|${routeLine.props.lineCap}|${routeLine.props.dashArray?.join(',') ?? ''}`
    : 'none';
  const revealDurationRef = useRef(0);
  revealDurationRef.current = routeLine?.props.revealDurationMs ?? 0;

  useEffect(() => {
    const host = hostRef.current;
    if (!host || mapRef.current) return;
    const first = mapCenterPoint({
      rider,
      driver,
      pickup: pickupMarker,
      dropoff: dropoffMarker,
      current: currentPoint,
    });
    let map: maplibregl.Map;
    try {
      map = new maplibregl.Map({
        container: host,
        style: styleUrl,
        ...(first ? { center: [first.lng, first.lat] as [number, number] } : {}),
        zoom: DEFAULT_ZOOM,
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
    if (lastItineraryKeyRef.current === itineraryKey) return;
    lastItineraryKeyRef.current = itineraryKey;
    setLocatorFocus('idle');
  }, [itineraryKey, setLocatorFocus]);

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
    if (!map || !ready) return;
    // Route/endpoint auto-fit must not pull the camera away from an intentional
    // locator focus; the next locator press or itinerary change re-enables it.
    // Only itinerary identity triggers a fit: route coordinate updates and
    // driver/location fixes must not yank the camera.
    if (locatorFocusRef.current !== 'idle') return;
    const latest = framingInputRef.current;
    const framing = riderMapFraming({
      pickup: latest.pickup,
      stops: latest.stops,
      dropoff: latest.dropoff,
      rider: latest.rider,
      current: latest.current,
      route: latest.route,
    });
    if (!framing) return;
    const duration = revealDurationRef.current;
    if (framing.kind === 'center') {
      map.flyTo({
        center: [framing.center.lng, framing.center.lat],
        zoom: LOCATOR_ZOOM,
        duration,
        essential: true,
      });
      return;
    }
    map.fitBounds(
      new maplibregl.LngLatBounds(
        [framing.bounds.west, framing.bounds.south],
        [framing.bounds.east, framing.bounds.north],
      ),
      {
        padding: theme.space[4],
        duration,
        maxZoom: LOCATOR_ZOOM,
      },
    );
  }, [ready, framingKey, theme.space]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || !map.isStyleLoaded()) return;
    if (map.getLayer(ROUTE_LAYER_ID)) map.removeLayer(ROUTE_LAYER_ID);
    if (map.getSource(ROUTE_SOURCE_ID)) map.removeSource(ROUTE_SOURCE_ID);
    if (!routeLine) return;

    map.addSource(ROUTE_SOURCE_ID, {
      type: 'geojson',
      data: routeLine.feature as unknown as GeoJSON.Feature,
    });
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
  }, [
    ready,
    coordinateKey,
    paintKey,
    tokens.color.route,
    tokens.size.routeWidth,
    tokens.duration.normal,
    tokens.motion.ease,
  ]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    markerRefs.current.forEach((marker) => marker.remove());
    markerRefs.current = [];

    const addMarker = (
      point: MapPoint,
      kind: MarkerKind,
      options: MarkerSpecOptions,
      markerTestID?: string,
    ): void => {
      const spec = markerSpec(kind, tokens, options);
      const element = createWebMarkerElement(spec, theme, markerTestID);
      const marker = new maplibregl.Marker({ element }).setLngLat([point.lng, point.lat]).addTo(map);
      markerRefs.current.push(marker);
    };

    if (pickupMarker) addMarker(pickupMarker, 'pickup', {});
    if (dropoffMarker) addMarker(dropoffMarker, 'destination', {});
    stopMarkers?.forEach((stop, index) => addMarker(stop, 'stop', { stopIndex: index }));
    if (driver) addMarker(driver, 'vehicle', { heading: driver.heading }, driverMarkerTestID);
    if (rider) addMarker(rider, 'rider', { label: rider.label }, riderMarkerTestID);

    return () => {
      markerRefs.current.forEach((marker) => marker.remove());
      markerRefs.current = [];
    };
  }, [
    ready,
    pickupMarker?.lat,
    pickupMarker?.lng,
    dropoffMarker?.lat,
    dropoffMarker?.lng,
    driver?.lat,
    driver?.lng,
    driver?.heading,
    rider?.lat,
    rider?.lng,
    rider?.label,
    stopsKey,
    driverMarkerTestID,
    riderMarkerTestID,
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
      const points = displayLocatorItineraryPoints({
        pickup,
        stops,
        dropoff,
        driver,
        rider,
        route: route.status === 'error' ? [] : route.coordinates,
        forceRaw: isRawEstimateRoute(route),
      });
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
        {
          padding: theme.space[4],
          duration: 600,
          maxZoom: LOCATOR_ZOOM,
        },
      );
    }
  };

  const handleLocatorPress = (): void => {
    if (riderLocation.pending || resolvingRef.current) return;
    if (!hasLocation) {
      resolvingRef.current = true;
      void riderLocation.resolve(true)
        .then((fix) => {
          if (!fix) return;
          const result = resolveLocatorPress(locatorFocusRef.current, {
            hasLocation: true,
            hasItinerary,
          });
          applyLocatorResult(result, fix);
        })
        .finally(() => {
          resolvingRef.current = false;
        });
      return;
    }
    const result = resolveLocatorPress(locatorFocusRef.current, {
      hasLocation: true,
      hasItinerary,
    });
    applyLocatorResult(result, currentPoint);
  };

  const copy = locatorCopy(
    locatorFocus,
    { hasLocation, hasItinerary },
    { locationStatus: riderLocation.status, pending: riderLocation.pending },
  );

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
        <Text
          style={{
            color: theme.color.fg,
            fontSize: theme.font.base * textScale,
            backgroundColor: theme.color.surface,
          }}
        >
          {MAP_ATTRIBUTION}
        </Text>
      </View>
      {locatorTestID ? (
        <LocatorControl testID={locatorTestID} copy={copy} onPress={handleLocatorPress} />
      ) : null}
    </View>
  );
}
