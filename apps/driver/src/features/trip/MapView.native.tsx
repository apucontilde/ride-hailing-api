import { useCallback, useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { Camera, GeoJSONSource, Layer, Map, Marker, type CameraRef } from '@maplibre/maplibre-react-native';
import { MAP_ATTRIBUTION, markerColors } from '@poc/mapkit';
import { nativeMapOptions, nativePolylineProps } from '@poc/mapkit/react-native';
import { useTheme } from '@poc/ui';
import { LocatorControl } from './LocatorControl';
import { mapKitTokens } from '../../theme/mapTokens';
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
import type { MapViewProps } from './mapTypes';

const DEFAULT_ZOOM = 13;
const LOCATOR_ZOOM = 15;

/** MapLibre RN mirrors the web contract; no browser globals are imported here. */
export default function MapViewNative({ route, pickup, dropoff, driver, locatorTestID }: MapViewProps) {
  const theme = useTheme();
  const tokens = mapKitTokens(theme);
  const markers = markerColors(tokens);
  const options = nativeMapOptions(tokens);
  const nativeLine = nativePolylineProps(route, tokens);
  const line = nativeLine ? {
    coordinates: nativeLine.coordinates,
    color: nativeLine.lineColor,
    width: nativeLine.lineWidth,
    dashed: nativeLine.dashed,
    dashArray: nativeLine.dashArray,
  } : undefined;
  const [cameraVersion, setCameraVersion] = useState(0);
  const cameraRef = useRef<CameraRef | null>(null);
  const [locatorFocus, setLocatorFocusState] = useState<LocatorFocus>('idle');
  const locatorFocusRef = useRef<LocatorFocus>('idle');
  const setLocatorFocus = useCallback((next: LocatorFocus): void => {
    locatorFocusRef.current = next;
    setLocatorFocusState(next);
  }, []);
  const hasLocation = isValidLocation(driver);
  const currentPoint = hasLocation ? driver : undefined;
  const hasItinerary = hasLocatorItinerary(pickup, dropoff);

  const centerPoint = driver ?? pickup ?? dropoff;
  const center: [number, number] = [centerPoint?.lng ?? 0, centerPoint?.lat ?? 0];
  const endpointKey = `${pickup?.lat ?? ''},${pickup?.lng ?? ''}|${dropoff?.lat ?? ''},${dropoff?.lng ?? ''}`;
  const lastEndpointKey = useRef(endpointKey);
  useEffect(() => {
    if (lastEndpointKey.current === endpointKey) return;
    lastEndpointKey.current = endpointKey;
    setLocatorFocus('idle');
    setCameraVersion((version) => (version < Number.MAX_SAFE_INTEGER ? version + 1 : version));
  }, [endpointKey, setLocatorFocus]);
  useEffect(() => {
    if (hasLocation || locatorFocus === 'idle') return;
    setLocatorFocus('idle');
  }, [hasLocation, locatorFocus, setLocatorFocus]);

  const markerView = (point: { lat: number; lng: number }, color: string, label: string) => (
    <View
      style={{
        width: theme.size.touchMin,
        height: theme.size.touchMin,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: color,
        borderColor: markers.outline,
        borderWidth: theme.border.width,
        borderRadius: theme.radius.md,
      }}
    >
      <Text style={{ color: theme.color.fg, fontSize: theme.font.base }}>{label}</Text>
    </View>
  );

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
      <Map
        mapStyle={options.styleURL}
        attribution={options.attributionEnabled}
        logo={options.logoEnabled}
        style={{ flex: 1 }}
        onRegionWillChange={(event) => {
          if (event.nativeEvent.userInteraction) setLocatorFocus('idle');
        }}
      >
        <Camera key={`camera-${cameraVersion}`} ref={cameraRef} center={center} zoom={DEFAULT_ZOOM} />
        {line ? (
          <GeoJSONSource id="driver-route-source" data={routeLineFeature(line)}>
            <Layer id="driver-route-line" source="driver-route-source" type="line" paint={routeLinePaint(line)} />
          </GeoJSONSource>
        ) : null}
        {pickup ? <Marker lngLat={[pickup.lng, pickup.lat]}>{markerView(pickup, markers.pickup, 'P')}</Marker> : null}
        {dropoff ? <Marker lngLat={[dropoff.lng, dropoff.lat]}>{markerView(dropoff, markers.dropoff, 'D')}</Marker> : null}
        {driver ? <Marker lngLat={[driver.lng, driver.lat]}>{markerView(driver, markers.driver, 'Y')}</Marker> : null}
      </Map>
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
