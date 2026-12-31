import { useCallback, useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { Camera, GeoJSONSource, Layer, Map, Marker, type CameraRef } from '@maplibre/maplibre-react-native';
import {
  MAP_ATTRIBUTION,
  displayLocatorItineraryPoints,
  displayPointForRoute,
  hasLocatorItinerary,
  isRawEstimateRoute,
  isValidLocation,
  locatorBounds,
  locatorCopy,
  mapCenterPoint,
  markerLayout,
  markerSpec,
  resolveLocatorPress,
  type LocatorFocus,
  type LocatorPoint,
  type LocatorPressResult,
  type MapFraming,
  type MarkerKind,
  type MarkerSpecOptions,
} from '@poc/mapkit';
import { nativeMapOptions, nativePolylineProps } from '@poc/mapkit/react-native';
import { Icon, LocatorControl, useTheme } from '@poc/ui';
import { useTextScale } from '../a11y/textScale';
import { mapKitTokens } from './tokens';
import { routeLineFeature, routeLinePaint } from './routeGeoJson';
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
  const tokens = mapKitTokens(theme);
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
  // Markers render at resolved display coordinates: valid flat snap pairs
  // when the route is road-snapped, raw coordinates on a raw-pin estimate.
  // Driver/person/current-location markers are never snapped.
  const pickupMarker = pickup ? displayPointForRoute(pickup, pickup, route) : undefined;
  const dropoffMarker = dropoff ? displayPointForRoute(dropoff, dropoff, route) : undefined;
  const stopMarkers = stops?.map((stop) => displayPointForRoute(stop, stop, route));
  const hasItinerary = hasLocatorItinerary(pickupMarker, dropoffMarker);

  const centerPoint: MapPoint | undefined = mapCenterPoint({
    rider,
    driver,
    pickup: pickupMarker,
    dropoff: dropoffMarker,
    current: currentPoint,
  });
  const center: [number, number] = [
    centerPoint?.lng ?? 0,
    centerPoint?.lat ?? 0,
  ];
  // Changing the itinerary endpoints/pending stops or resolving the initial
  // rider marker is a deliberate camera move; route coordinate updates and
  // driver/location fixes are not (the route reveal is the only map motion on
  // a fresh fix).
  const itineraryKey = riderItineraryKey({ pickup, stops, dropoff, route });
  const framingItinerary = hasRiderFramingItinerary({ pickup, stops, dropoff, route });
  const fallbackKey = framingItinerary
    ? ''
    : `${rider?.lat ?? ''},${rider?.lng ?? ''}|${currentPoint?.lat ?? ''},${currentPoint?.lng ?? ''}`;
  const latestFramingRef = useRef({ pickup, stops, dropoff, rider, current: currentPoint, route });
  latestFramingRef.current = { pickup, stops, dropoff, rider, current: currentPoint, route };
  const computeFraming = useCallback(
    (): MapFraming | null => riderMapFraming(latestFramingRef.current),
    [],
  );
  const [cameraFraming, setCameraFraming] = useState<MapFraming | null>(() => computeFraming());
  const cameraBounds = cameraFraming?.kind === 'bounds'
    ? [
        cameraFraming.bounds.west,
        cameraFraming.bounds.south,
        cameraFraming.bounds.east,
        cameraFraming.bounds.north,
      ] as [number, number, number, number]
    : undefined;
  const cameraCenter: [number, number] = cameraFraming?.kind === 'center'
    ? [cameraFraming.center.lng, cameraFraming.center.lat]
    : center;
  const lastItineraryKeyRef = useRef(itineraryKey);
  useEffect(() => {
    if (lastItineraryKeyRef.current === itineraryKey) return;
    lastItineraryKeyRef.current = itineraryKey;
    setLocatorFocus('idle');
    setCameraFraming(computeFraming());
    setCameraVersion((version) => (version < Number.MAX_SAFE_INTEGER ? version + 1 : version));
  }, [itineraryKey, computeFraming, setLocatorFocus]);
  const lastFallbackKeyRef = useRef(fallbackKey);
  useEffect(() => {
    if (lastFallbackKeyRef.current === fallbackKey) return;
    lastFallbackKeyRef.current = fallbackKey;
    if (framingItinerary || locatorFocusRef.current !== 'idle') return;
    setCameraFraming(computeFraming());
    setCameraVersion((version) => (version < Number.MAX_SAFE_INTEGER ? version + 1 : version));
  }, [fallbackKey, framingItinerary, computeFraming]);
  const initialCameraSyncedRef = useRef(centerPoint !== undefined);
  // The map mounts before the first fix resolves; once a real point arrives
  // (including a rider-only login marker), recreate the camera at it so the
  // map does not stay on the (0, 0) placeholder.
  useEffect(() => {
    if (initialCameraSyncedRef.current || !centerPoint) return;
    initialCameraSyncedRef.current = true;
    setCameraFraming(computeFraming());
    setCameraVersion((version) => (version < Number.MAX_SAFE_INTEGER ? version + 1 : version));
  }, [centerPoint?.lat, centerPoint?.lng, computeFraming]);
  useEffect(() => {
    if (hasLocation || locatorFocus === 'idle') return;
    setLocatorFocus('idle');
  }, [hasLocation, locatorFocus, setLocatorFocus]);

  const markerView = (
    kind: MarkerKind,
    options: MarkerSpecOptions,
    markerTestID?: string,
  ) => {
    const spec = markerSpec(kind, tokens, options);
    const layout = markerLayout(spec, theme);
    const rotation = layout.transformDegrees === null
      ? {}
      : { transform: [{ rotate: `${layout.transformDegrees}deg` }] };
    const iconOnly = spec.shape === 'person' || spec.shape === 'car';
    const pickupShadow = spec.kind === 'pickup'
      ? {
          shadowColor: theme.color.fg,
          shadowOffset: { width: 0, height: theme.border.width },
          shadowOpacity: 0.35,
          shadowRadius: theme.border.width * 3,
          elevation: 3,
        }
      : {};
    return (
      <View
        testID={markerTestID}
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
          ...pickupShadow,
          ...rotation,
        }}
        collapsable={false}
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
      const points = displayLocatorItineraryPoints({
        pickup,
        stops,
        dropoff,
        driver,
        rider,
        route: route.status === 'error' ? [] : route.coordinates,
        forceRaw: isRawEstimateRoute(route),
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
        {cameraBounds ? (
          <Camera
            key={`camera-${cameraVersion}`}
            ref={cameraRef}
            bounds={cameraBounds}
            padding={{
              top: theme.space[4],
              right: theme.space[4],
              bottom: theme.space[4],
              left: theme.space[4],
            }}
          />
        ) : (
          <Camera
            key={`camera-${cameraVersion}`}
            ref={cameraRef}
            center={cameraCenter}
            zoom={cameraFraming === null ? DEFAULT_ZOOM : LOCATOR_ZOOM}
          />
        )}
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
        {pickupMarker ? <Marker lngLat={[pickupMarker.lng, pickupMarker.lat]}>{markerView('pickup', {})}</Marker> : null}
        {dropoffMarker ? <Marker lngLat={[dropoffMarker.lng, dropoffMarker.lat]}>{markerView('destination', {})}</Marker> : null}
        {stopMarkers?.map((stop, index) => (
          <Marker key={`stop-${index}`} lngLat={[stop.lng, stop.lat]}>
            {markerView('stop', { stopIndex: index })}
          </Marker>
        ))}
        {driver ? (
          <Marker lngLat={[driver.lng, driver.lat]}>
            {markerView('vehicle', { heading: driver.heading }, driverMarkerTestID)}
          </Marker>
        ) : null}
        {rider ? (
          <Marker lngLat={[rider.lng, rider.lat]}>
            {markerView('rider', { label: rider.label }, riderMarkerTestID)}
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
          accessibilityLabel={markerSpec('vehicle', tokens).label}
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
      {rider && riderMarkerTestID ? (
        <View
          testID={riderMarkerTestID}
          accessible
          accessibilityLabel={markerSpec('rider', tokens, { label: rider.label }).label}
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
