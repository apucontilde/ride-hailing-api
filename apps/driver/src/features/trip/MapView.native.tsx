import { useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { Camera, GeoJSONSource, Layer, Map, Marker } from '@maplibre/maplibre-react-native';
import { MAP_ATTRIBUTION, markerColors } from '@poc/mapkit';
import { nativeMapOptions, nativePolylineProps } from '@poc/mapkit/react-native';
import { useTheme } from '@poc/ui';
import { mapKitTokens } from '../../theme/mapTokens';
import { routeLineFeature, routeLinePaint } from './routeGeoJson';
import type { MapViewProps } from './mapTypes';

const DEFAULT_ZOOM = 13;

/** MapLibre RN mirrors the web contract; no browser globals are imported here. */
export default function MapViewNative({ route, pickup, dropoff, driver }: MapViewProps) {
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

  const centerPoint = driver ?? pickup ?? dropoff;
  const center: [number, number] = [centerPoint?.lng ?? 0, centerPoint?.lat ?? 0];
  const endpointKey = `${pickup?.lat ?? ''},${pickup?.lng ?? ''}|${dropoff?.lat ?? ''},${dropoff?.lng ?? ''}`;
  const lastEndpointKey = useRef(endpointKey);
  if (lastEndpointKey.current !== endpointKey) {
    lastEndpointKey.current = endpointKey;
    if (cameraVersion < Number.MAX_SAFE_INTEGER) setCameraVersion((version) => version + 1);
  }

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

  return (
    <View style={{ flex: 1, backgroundColor: options.backgroundColor }}>
      <Map
        mapStyle={options.styleURL}
        attribution={options.attributionEnabled}
        logo={options.logoEnabled}
        style={{ flex: 1 }}
      >
        <Camera key={`camera-${cameraVersion}`} center={center} zoom={DEFAULT_ZOOM} />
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
    </View>
  );
}
