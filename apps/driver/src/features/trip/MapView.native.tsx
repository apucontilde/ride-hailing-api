import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { Camera, GeoJSONSource, Layer, Map, Marker, type CameraRef } from '@maplibre/maplibre-react-native';
import {
  MAP_ATTRIBUTION,
  firstValidLocation,
  hasLocatorItinerary,
  isValidLocation,
  locatorBounds,
  locatorCopy,
  markerLayout,
  markerSpec,
  resolveLocatorPress,
  type LocatorFocus,
  type LocatorPoint,
  type LocatorPressResult,
  type MarkerKind,
  type MarkerSpecOptions,
} from '@poc/mapkit';
import { nativeMapOptions, nativePolylineProps } from '@poc/mapkit/react-native';
import { Icon, LocatorControl, useTheme } from '@poc/ui';
import { mapKitTokens } from './tokens';
import { routeLineFeature, routeLinePaint } from './routeGeoJson';
import {
  resolveMapDisplayPoints,
  resolveMapFramingPoints,
  type MapViewProps,
} from './mapTypes';

const DEFAULT_ZOOM = 13;
const LOCATOR_ZOOM = 15;

/** MapLibre RN mirrors the web contract; no browser globals are imported here. */
export default function MapViewNative({ route, pickup, dropoff, stops, driver, locatorTestID }: MapViewProps) {
  const theme = useTheme();
  const tokens = useMemo(() => mapKitTokens(theme), [theme]);
  const options = useMemo(() => nativeMapOptions(tokens), [tokens]);
  const routeStatus = route.status;
  // Valid snapped fields on ready/error routes, raw coordinates for the whole
  // itinerary on a raw-pin estimate; driver/vehicle stays the raw GPS fix.
  const display = useMemo(
    () => resolveMapDisplayPoints({ status: routeStatus }, pickup, dropoff, stops),
    [pickup, dropoff, stops, routeStatus],
  );
  const displayPickup = display.pickup;
  const displayDropoff = display.dropoff;
  const displayStops = display.stops;
  const framingPoints = useMemo(
    () => resolveMapFramingPoints(route, display),
    [route, display],
  );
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
  const hasItinerary = hasLocatorItinerary(displayPickup, displayDropoff);

  const centerPoint = firstValidLocation(driver, displayPickup, displayDropoff);
  const center: [number, number] = [centerPoint?.lng ?? 0, centerPoint?.lat ?? 0];
  const stopsKey = displayStops
    .map((stop) => `${stop.sequence}:${stop.lat},${stop.lng}`)
    .join(';');
  const endpointKey = `${displayPickup?.lat ?? ''},${displayPickup?.lng ?? ''}|${displayDropoff?.lat ?? ''},${displayDropoff?.lng ?? ''}|${stopsKey}`;
  const lastEndpointKey = useRef(endpointKey);
  const initialCameraSyncedRef = useRef(centerPoint !== undefined);
  useEffect(() => {
    if (lastEndpointKey.current === endpointKey) return;
    lastEndpointKey.current = endpointKey;
    setLocatorFocus('idle');
    setCameraVersion((version) => (version < Number.MAX_SAFE_INTEGER ? version + 1 : version));
  }, [endpointKey, setLocatorFocus]);
  // The map mounts before the first fix resolves; recreate the camera at it
  // once available so the map does not stay on the (0, 0) placeholder.
  useEffect(() => {
    if (initialCameraSyncedRef.current || !centerPoint) return;
    initialCameraSyncedRef.current = true;
    setCameraVersion((version) => (version < Number.MAX_SAFE_INTEGER ? version + 1 : version));
  }, [centerPoint?.lat, centerPoint?.lng]);
  useEffect(() => {
    if (hasLocation || locatorFocus === 'idle') return;
    setLocatorFocus('idle');
  }, [hasLocation, locatorFocus, setLocatorFocus]);

  const markerView = (kind: MarkerKind, markerOptions: MarkerSpecOptions, testID?: string) => {
    const spec = markerSpec(kind, tokens, markerOptions);
    const layout = markerLayout(spec, theme);
    const rotation = layout.transformDegrees === null
      ? {}
      : { transform: [{ rotate: `${layout.transformDegrees}deg` }] };
    const iconOnly = spec.shape === 'person' || spec.shape === 'car';
    return (
      <View
        testID={testID}
        accessible
        accessibilityRole="image"
        accessibilityLabel={spec.label}
        style={{
          width: layout.width,
          height: layout.height,
          alignItems: 'center',
          justifyContent: 'center',
          ...(iconOnly ? {} : { backgroundColor: spec.fill }),
          borderColor: spec.border,
          borderWidth: layout.borderWidth,
          borderRadius: layout.borderRadius,
          ...rotation,
        }}
      >
        {spec.icon === 'car' ? (
          <Icon
            name="car"
            width={layout.iconWidth}
            height={layout.iconHeight}
            color={spec.fill}
          />
        ) : null}
        {spec.icon === 'person' ? (
          <Icon name="person" size={layout.iconWidth} color={spec.fill} />
        ) : null}
        {spec.badge !== undefined ? (
          <Text style={{ color: spec.ink, fontSize: layout.fontSize }}>{spec.badge}</Text>
        ) : null}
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
      const points = [...framingPoints];
      if (isValidLocation(driver)) points.push({ lat: driver.lat, lng: driver.lng });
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
        {displayPickup ? (
          <Marker lngLat={[displayPickup.lng, displayPickup.lat]}>
            {markerView('pickup', {}, 'driver-map-marker-pickup')}
          </Marker>
        ) : null}
        {displayDropoff ? (
          <Marker lngLat={[displayDropoff.lng, displayDropoff.lat]}>
            {markerView('destination', {}, 'driver-map-marker-destination')}
          </Marker>
        ) : null}
        {displayStops.map((stop, index) => {
          const stopIndex = Number.isFinite(stop.sequence) && stop.sequence > 0
            ? Math.trunc(stop.sequence) - 1
            : index;
          return (
            <Marker key={`stop-${stop.sequence}-${index}`} lngLat={[stop.lng, stop.lat]}>
              {markerView(
                'stop',
                { stopIndex },
                `driver-map-marker-stop-${stop.sequence}`,
              )}
            </Marker>
          );
        })}
        {driver ? (
          <Marker lngLat={[driver.lng, driver.lat]}>
            {markerView('vehicle', { heading: driver.heading }, 'driver-map-marker-vehicle')}
          </Marker>
        ) : null}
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
