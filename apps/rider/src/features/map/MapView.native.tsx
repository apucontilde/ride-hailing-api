import { useCallback, useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { Camera, GeoJSONSource, Layer, Map, Marker, type CameraRef } from '@maplibre/maplibre-react-native';
import { MAP_ATTRIBUTION, markerColors } from '@poc/mapkit';
import { nativeMapOptions, nativePolylineProps } from '@poc/mapkit/react-native';
import { useTheme } from '@poc/ui';
import { LocatorControl } from './LocatorControl';
import { mapKitTokens } from './tokens';
import { routeLineFeature, routeLinePaint } from './routeGeoJson';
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
import { useRiderLocation } from './useRiderLocation';
import type { MapPoint, RiderMapProps } from './types';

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
}: RiderMapProps) {
  const theme = useTheme();
  const tokens = mapKitTokens(theme);
  const markers = markerColors(tokens);
  const nativeOptions = nativeMapOptions(tokens);
  const nativeLine = nativePolylineProps(route, tokens);
  const line = nativeLine
    ? {
        coordinates: nativeLine.coordinates,
        color: nativeLine.lineColor,
        width: nativeLine.lineWidth,
        dashed: nativeLine.dashed,
        dashArray: nativeLine.dashArray,
      }
    : null;
  const [cameraVersion, setCameraVersion] = useState(0);
  const cameraRef = useRef<CameraRef | null>(null);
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
  const hasItinerary = hasLocatorItinerary(pickup, dropoff);

  const centerPoint: MapPoint | undefined = pickup ?? dropoff ?? driver ?? currentPoint;
  const center: [number, number] = [
    centerPoint?.lng ?? 0,
    centerPoint?.lat ?? 0,
  ];
  // Changing the route endpoints is a deliberate camera move; location fixes
  // are not (the route reveal is the only map motion on a fresh fix).
  const endpointKey = `${pickup?.lat ?? ''},${pickup?.lng ?? ''}|${dropoff?.lat ?? ''},${dropoff?.lng ?? ''}`;
  const lastEndpointKey = useRef(endpointKey);
  useEffect(() => {
    if (lastEndpointKey.current === endpointKey) return;
    lastEndpointKey.current = endpointKey;
    setLocatorFocus('idle');
    setCameraVersion((version) => version + 1);
  }, [endpointKey, setLocatorFocus]);
  useEffect(() => {
    if (hasLocation || locatorFocus === 'idle') return;
    setLocatorFocus('idle');
  }, [hasLocation, locatorFocus, setLocatorFocus]);

  const markerView = (
    point: MapPoint,
    color: string,
    label: string,
    markerTestID: string | undefined,
    kind: 'pickup' | 'dropoff' | 'stop' | 'driver',
  ) => {
    if (kind === 'pickup') {
      return (
        <View
          testID={markerTestID}
          accessible
          accessibilityRole="image"
          accessibilityLabel="Pickup"
          style={{
            width: theme.size.marker,
            height: theme.size.marker,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: theme.color.surface,
            borderColor: color,
            borderWidth: theme.border.width * 2,
            borderRadius: theme.size.marker / 2,
          }}
        />
      );
    }
    if (kind === 'dropoff') {
      return (
        <View
          testID={markerTestID}
          accessible
          accessibilityRole="image"
          accessibilityLabel="Dropoff"
          style={{
            width: theme.size.marker / 2,
            height: theme.size.marker / 2,
            backgroundColor: color,
            borderColor: markers.outline,
            borderWidth: theme.border.width,
            borderRadius: theme.size.marker / 4,
          }}
        />
      );
    }
    if (kind === 'driver') {
      return (
        <View
          testID={markerTestID}
          accessible
          accessibilityRole="image"
          accessibilityLabel="Driver"
          style={{
            width: theme.size.vehicle,
            height: theme.size.vehicle,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: color,
            borderColor: markers.outline,
            borderWidth: theme.border.width,
            borderRadius: theme.radius.md,
            transform: [{ rotate: `${point.heading ?? 0}deg` }],
          }}
        >
          <Text style={{ color: theme.color.actionInk, fontSize: theme.font.heading }}>▲</Text>
        </View>
      );
    }
    return (
      <View
        testID={markerTestID}
        accessible
        accessibilityRole="image"
        accessibilityLabel={`Stop ${label}`}
        style={{
          width: theme.size.marker,
          height: theme.size.marker,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: theme.color.surface,
          borderColor: markers.outline,
          borderWidth: theme.border.width,
          borderRadius: theme.radius.sm,
        }}
      >
        <Text style={{ color: theme.color.fg, fontSize: theme.font.meta }}>{label}</Text>
      </View>
    );
  };

  const applyLocatorResult = (result: LocatorPressResult, point: LocatorPoint | undefined): void => {
    setLocatorFocus(result.focus);
    if (result.action === 'center-current') {
      if (!isValidLocation(point)) return;
      cameraRef.current?.flyTo({
        center: [point.lng, point.lat],
        zoom: LOCATOR_ZOOM,
        duration: 600,
      });
      return;
    }
    if (result.action === 'fit-itinerary') {
      const points = locatorItineraryPoints({
        pickup,
        stops,
        dropoff,
        driver,
        route: route.status === 'error' ? [] : route.coordinates,
      });
      const bounds = locatorBounds(points);
      if (!bounds) return;
      if (bounds.west === bounds.east && bounds.south === bounds.north) {
        cameraRef.current?.flyTo({
          center: [bounds.west, bounds.south],
          zoom: LOCATOR_ZOOM,
          duration: 600,
        });
        return;
      }
      cameraRef.current?.fitBounds(
        [bounds.west, bounds.south, bounds.east, bounds.north],
        {
          padding: {
            top: theme.space[4],
            right: theme.space[4],
            bottom: theme.space[4],
            left: theme.space[4],
          },
          duration: 600,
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
    <View testID={testID} style={{ flex: 1, backgroundColor: nativeOptions.backgroundColor }}>
      <Map
        mapStyle={nativeOptions.styleURL}
        attribution={nativeOptions.attributionEnabled}
        logo={nativeOptions.logoEnabled}
        style={{ flex: 1 }}
        onRegionWillChange={(event) => {
          if (event.nativeEvent.userInteraction) setLocatorFocus('idle');
        }}
      >
        <Camera key={`camera-${cameraVersion}`} ref={cameraRef} center={center} zoom={13} />
        {line ? (
          <GeoJSONSource id="rider-route-source" data={routeLineFeature(line)}>
            <Layer
              id="rider-route-line"
              source="rider-route-source"
              type="line"
              paint={routeLinePaint(line)}
            />
          </GeoJSONSource>
        ) : null}
        {pickup ? <Marker lngLat={[pickup.lng, pickup.lat]}>{markerView(pickup, markers.pickup, 'Pickup', undefined, 'pickup')}</Marker> : null}
        {dropoff ? <Marker lngLat={[dropoff.lng, dropoff.lat]}>{markerView(dropoff, markers.dropoff, 'Dropoff', undefined, 'dropoff')}</Marker> : null}
        {stops?.map((stop, index) => (
          <Marker key={`stop-${index}`} lngLat={[stop.lng, stop.lat]}>
            {markerView(stop, markers.outline, String(index + 1), undefined, 'stop')}
          </Marker>
        ))}
        {driver ? (
          <Marker lngLat={[driver.lng, driver.lat]}>
            {markerView(driver, markers.driver, 'Driver', driverMarkerTestID, 'driver')}
          </Marker>
        ) : null}
      </Map>
      {/* MapLibre renders <Marker> children into its own native layer, so their
          testIDs never reach Android's view hierarchy. Keep the semantic marker
          on the map and expose the same selector on a sibling accessibility
          anchor for Maestro (web puts the testID on the GL marker DOM element). */}
      {driver && driverMarkerTestID ? (
        <View
          testID={driverMarkerTestID}
          accessible
          accessibilityLabel="Driver"
          pointerEvents="none"
          style={{
            position: 'absolute',
            top: theme.space[1],
            left: theme.space[1],
            width: theme.size.touchMin,
            height: theme.size.touchMin,
            opacity: 0.01,
          }}
        />
      ) : null}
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
