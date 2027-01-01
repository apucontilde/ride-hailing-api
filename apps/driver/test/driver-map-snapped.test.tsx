import * as ReactRuntime from 'react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { TokenProvider } from '@poc/ui';
import type { RouteRenderState } from '@poc/mapkit';
import type { RideSnapshot, RideStopSnapshot } from '../src/core/model';
import { TripScreen } from '../src/features/trip/TripScreen';
import { OnlineScreen } from '../src/features/online/OnlineScreen';
import {
  resolveMapDisplayPoints,
  resolveMapFramingPoints,
} from '../src/features/trip/mapTypes';
import MapViewNative from '../src/features/trip/MapView.native';

(globalThis as { React?: typeof ReactRuntime }).React = ReactRuntime;

vi.mock('react-native-svg', async () => {
  const React = await import('react');
  const Svg = ({ children }: { children?: import('react').ReactNode }) =>
    React.createElement('svg', null, children);
  const shape = (name: string) => (props: Record<string, unknown>) =>
    React.createElement(name, props);
  return {
    default: Svg,
    Circle: shape('circle'),
    Line: shape('line'),
    Path: shape('path'),
    Polygon: shape('polygon'),
    Polyline: shape('polyline'),
    Rect: shape('rect'),
  };
});

vi.mock('react-native', async () => {
  const React = await import('react');
  interface MockProps {
    children?: import('react').ReactNode;
    testID?: string;
    accessibilityLabel?: string;
    accessibilityRole?: string;
    accessibilityLiveRegion?: string;
    accessibilityState?: Record<string, unknown>;
    disabled?: boolean;
    style?: unknown;
  }
  const View = ({ children, testID, accessibilityLabel, accessibilityRole }: MockProps) =>
    React.createElement(
      'div',
      { 'data-testid': testID, 'aria-label': accessibilityLabel, role: accessibilityRole },
      children,
    );
  const Text = ({ children, testID }: MockProps) =>
    React.createElement('span', { 'data-testid': testID }, children);
  const Pressable = ({ children, testID, accessibilityLabel, disabled }: MockProps) =>
    React.createElement(
      'button',
      { 'data-testid': testID, 'aria-label': accessibilityLabel, disabled: Boolean(disabled) },
      children,
    );
  const ScrollView = ({ children, testID }: MockProps) =>
    React.createElement('div', { 'data-testid': testID }, children);
  const SafeAreaView = ({ children, testID }: MockProps) =>
    React.createElement('div', { 'data-testid': testID }, children);
  return {
    View,
    Text,
    Pressable,
    ScrollView,
    SafeAreaView,
    Platform: { OS: 'web' },
    PixelRatio: { getFontScale: () => 1 },
    useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1, scale: 1 }),
  };
});

vi.mock('../src/features/trip/MapView', async () => {
  const React = await import('react');
  return {
    default: (props: Record<string, unknown>) =>
      React.createElement('div', {
        'data-testid': 'driver-map-capture',
        'data-map-props': JSON.stringify(props),
      }),
  };
});

vi.mock('@maplibre/maplibre-react-native', async () => {
  const React = await import('react');
  interface MockProps {
    children?: import('react').ReactNode;
    center?: [number, number];
    bounds?: [number, number, number, number];
    padding?: Record<string, number>;
    lngLat?: [number, number];
    zoom?: number;
    data?: unknown;
    id?: string;
    type?: string;
    source?: string;
    paint?: unknown;
    layout?: unknown;
  }
  const Container = ({ children }: MockProps) =>
    React.createElement('div', { 'data-maplibre': 'true' }, children);
  const Camera = React.forwardRef(
    ({ center, bounds, padding, zoom }: MockProps, ref: unknown) => {
      void ref;
      return React.createElement('div', {
        'data-testid': 'mock-camera',
        ...(center !== undefined ? { 'data-center': JSON.stringify(center) } : {}),
        ...(bounds !== undefined ? { 'data-bounds': JSON.stringify(bounds) } : {}),
        ...(padding !== undefined ? { 'data-padding': JSON.stringify(padding) } : {}),
        ...(zoom !== undefined ? { 'data-zoom': String(zoom) } : {}),
      });
    },
  );
  Camera.displayName = 'MockCamera';
  const Marker = ({ children, lngLat }: MockProps) =>
    React.createElement(
      'div',
      { 'data-testid': 'mock-marker', 'data-lnglat': JSON.stringify(lngLat) },
      children,
    );
  const GeoJSONSource = ({ children, data }: MockProps) =>
    React.createElement(
      'div',
      { 'data-testid': 'mock-geojson-source', 'data-geo-data': JSON.stringify(data) },
      children,
    );
  const Layer = ({ paint, layout, id }: MockProps) =>
    React.createElement('div', {
      'data-testid': 'mock-line-layer',
      'data-layer-id': id,
      'data-paint': JSON.stringify(paint),
      'data-layout': JSON.stringify(layout),
    });
  return {
    Map: Container,
    Camera,
    Marker,
    GeoJSONSource,
    Layer,
  };
});

const PICKUP = { lat: 9.94, lng: -84.07 };
const DROPOFF = { lat: 9.95, lng: -84.06 };
const STOP_1 = { lat: 9.945, lng: -84.075 };
const PICKUP_SNAP = { snappedLat: 9.9401, snappedLng: -84.0701 };
const DROPOFF_SNAP = { snappedLat: 9.9501, snappedLng: -84.0601 };
const STOP_1_SNAP = { snappedLat: 9.9451, snappedLng: -84.0751 };
const DRIVER = { lat: 9.93, lng: -84.08, heading: 45 };

const NOOP = () => undefined;

function stop(
  sequence: number,
  at: { lat: number; lng: number },
  overrides: Partial<RideStopSnapshot> = {},
): RideStopSnapshot {
  return {
    id: `stop-${sequence}`,
    sequence,
    kind: 'stop',
    ...at,
    status: 'pending',
    passed_at: null,
    ...overrides,
  };
}

function ride(overrides: Partial<RideSnapshot> = {}): RideSnapshot {
  return {
    id: 'ride-1',
    status: 'in_progress',
    pickup: { ...PICKUP, ...PICKUP_SNAP },
    dropoff: { ...DROPOFF, ...DROPOFF_SNAP },
    pickupAddress: 'Raw Pickup Address',
    dropoffAddress: 'Raw Destination Address',
    stops: [
      stop(1, STOP_1, { ...STOP_1_SNAP, address: 'Raw Stop One' }),
      stop(2, DROPOFF, { kind: 'destination', ...DROPOFF_SNAP, address: 'Sentinel' }),
    ],
    ...overrides,
  };
}

function render(node: React.ReactNode): string {
  return renderToStaticMarkup(
    createElement(TokenProvider, { mode: 'driver', appearance: 'dark', children: node }),
  );
}

function decodeAttr(value: string): string {
  return value
    .replaceAll('&quot;', '"')
    .replaceAll('&#x27;', "'")
    .replaceAll('&amp;', '&');
}

function mapProps(html: string): Record<string, unknown> {
  const match = /data-map-props="([^"]*)"/.exec(html);
  expect(match?.[1], 'missing captured MapView props').toBeDefined();
  return JSON.parse(decodeAttr(match?.[1] ?? '')) as Record<string, unknown>;
}

function renderTrip(
  route: RouteRenderState,
  overrides: Partial<React.ComponentProps<typeof TripScreen>> = {},
): string {
  return render(
    createElement(TripScreen, {
      stage: 'in_progress',
      ride: ride(),
      route,
      nearPickup: false,
      arrivalGeofenceEnabled: false,
      busy: false,
      driver: DRIVER,
      onStart: NOOP,
      onComplete: NOOP,
      onMarkArrived: NOOP,
      onLocationStatus: NOOP,
      onRetryRoute: NOOP,
      onPassStop: NOOP,
      ...overrides,
    }),
  );
}

describe('driver TripScreen snapped marker wiring', () => {
  const readyRoute: RouteRenderState = {
    status: 'ready',
    coordinates: [{ lat: 9.9401, lng: -84.0701 }, { lat: 9.9501, lng: -84.0601 }],
  };
  const estimateRoute: RouteRenderState = {
    status: 'estimate',
    coordinates: [PICKUP, DROPOFF],
  };

  it('passes resolved snapped pickup/dropoff/stops to MapView on a ready route with raw stop metadata', () => {
    const html = renderTrip(readyRoute);
    const props = mapProps(html);
    expect(props.pickup).toMatchObject(PICKUP_SNAP);
    expect(props.dropoff).toMatchObject(DROPOFF_SNAP);
    expect(props.stops).toEqual([
      expect.objectContaining({
        sequence: 1,
        ...STOP_1_SNAP,
        address: 'Raw Stop One',
        status: 'pending',
      }),
    ]);
    expect(props.stops).not.toContainEqual(
      expect.objectContaining({ kind: 'destination' }),
    );
    // Raw rows/labels stay untouched in the trip card.
    expect(html).toContain('Raw Pickup Address');
    expect(html).toContain('Raw Destination Address');
    expect(html).toContain('Raw Stop One');
    // Vehicle GPS marker is forwarded unsnapped.
    expect(props.driver).toEqual(DRIVER);
  });

  it('forces raw coordinates for the whole itinerary when the route is an estimate', () => {
    const html = renderTrip(estimateRoute);
    const props = mapProps(html);
    expect(props.pickup).toMatchObject(PICKUP);
    expect(props.dropoff).toMatchObject(DROPOFF);
    const stops = props.stops as Array<Record<string, unknown>>;
    expect(stops).toEqual([
      expect.objectContaining({
        sequence: 1,
        ...STOP_1,
        address: 'Raw Stop One',
      }),
    ]);
    // Raw coordinates drive display while the persisted snap metadata stays on
    // the resolved point for any non-estimate route transition.
    expect((props.pickup as { lat: number }).lat).toBe(PICKUP.lat);
    expect((props.dropoff as { lat: number }).lat).toBe(DROPOFF.lat);
    expect((stops[0] as { lat: number }).lat).toBe(STOP_1.lat);
    expect((stops[0] as { lng: number }).lng).toBe(STOP_1.lng);
  });

  it('never exposes intermediate stop markers before in_progress', () => {
    for (const stage of ['enroute', 'arrived'] as const) {
      const html = renderTrip(readyRoute, { stage });
      const props = mapProps(html);
      expect(props.stops).toEqual([]);
      expect(props.pickup).toMatchObject(PICKUP_SNAP);
    }
  });

  it('keeps OnlineScreen compatible and resolves snapped passthrough points', () => {
    const html = render(
      createElement(OnlineScreen, {
        online: true,
        busy: false,
        connection: 'open',
        route: readyRoute,
        pickup: { ...PICKUP, ...PICKUP_SNAP },
        dropoff: { ...DROPOFF, ...DROPOFF_SNAP },
        driver: DRIVER,
        nearPickup: false,
        onToggle: NOOP,
        onRetryRoute: NOOP,
      }),
    );
    const props = mapProps(html);
    expect(props.pickup).toMatchObject(PICKUP_SNAP);
    expect(props.dropoff).toMatchObject(DROPOFF_SNAP);
    expect(props.driver).toEqual({ lat: DRIVER.lat, lng: DRIVER.lng, heading: DRIVER.heading });
  });
});

describe('driver map display resolution and framing', () => {
  it('frames resolved snapped markers, route geometry, and stops outside endpoint bounds', () => {
    const outsideStop = stop(1, { lat: 9.99, lng: -84.2 }, {
      ...STOP_1_SNAP,
      snappedLat: 9.991,
      snappedLng: -84.201,
    });
    const display = resolveMapDisplayPoints(
      { status: 'ready' },
      { ...PICKUP, ...PICKUP_SNAP },
      { ...DROPOFF, ...DROPOFF_SNAP },
      [outsideStop],
    );
    const framing = resolveMapFramingPoints(
      {
        status: 'ready',
        coordinates: [
          { lat: PICKUP_SNAP.snappedLat, lng: PICKUP_SNAP.snappedLng },
          { lat: DROPOFF_SNAP.snappedLat, lng: DROPOFF_SNAP.snappedLng },
        ],
      },
      display,
    );
    expect(framing).toContainEqual({
      lat: outsideStop.snappedLat,
      lng: outsideStop.snappedLng,
    });
    expect(framing).toContainEqual({
      lat: PICKUP_SNAP.snappedLat,
      lng: PICKUP_SNAP.snappedLng,
    });
    expect(framing).not.toContainEqual(PICKUP);
    expect(framing).not.toContainEqual(STOP_1);
  });

  it('forces raw whole-itinerary markers and framing on an estimate route', () => {
    const display = resolveMapDisplayPoints(
      { status: 'estimate' },
      { ...PICKUP, ...PICKUP_SNAP },
      { ...DROPOFF, ...DROPOFF_SNAP },
      [stop(1, STOP_1, STOP_1_SNAP)],
    );
    const framing = resolveMapFramingPoints(
      { status: 'estimate', coordinates: [PICKUP, DROPOFF] },
      display,
    );
    expect(framing).toContainEqual(PICKUP);
    expect(framing).toContainEqual(DROPOFF);
    expect(framing).toContainEqual(STOP_1);
    expect(framing).not.toContainEqual({
      lat: PICKUP_SNAP.snappedLat,
      lng: PICKUP_SNAP.snappedLng,
    });
    expect(framing).not.toContainEqual({
      lat: STOP_1_SNAP.snappedLat,
      lng: STOP_1_SNAP.snappedLng,
    });
  });
});

describe('driver native MapView snapped markers and camera', () => {
  it('renders snapped pickup/destination/stop markers with raw labels and unsnapped vehicle', () => {
    const html = render(
      createElement(MapViewNative, {
        route: {
          status: 'ready',
          coordinates: [
            { lat: PICKUP_SNAP.snappedLat, lng: PICKUP_SNAP.snappedLng },
            { lat: DROPOFF_SNAP.snappedLat, lng: DROPOFF_SNAP.snappedLng },
          ],
        },
        pickup: { ...PICKUP, ...PICKUP_SNAP },
        dropoff: { ...DROPOFF, ...DROPOFF_SNAP },
        stops: [stop(1, STOP_1, { ...STOP_1_SNAP, address: 'Raw Stop One' })],
        driver: DRIVER,
      }),
    );
    expect(html).toContain(`data-lnglat="[${PICKUP_SNAP.snappedLng},${PICKUP_SNAP.snappedLat}]"`);
    expect(html).toContain(`data-lnglat="[${DROPOFF_SNAP.snappedLng},${DROPOFF_SNAP.snappedLat}]"`);
    expect(html).toContain(`data-lnglat="[${STOP_1_SNAP.snappedLng},${STOP_1_SNAP.snappedLat}]"`);
    expect(html).toContain(`data-lnglat="[${DRIVER.lng},${DRIVER.lat}]"`);
    expect(html).toContain('aria-label="Pickup"');
    expect(html).toContain('aria-label="Destination"');
    expect(html).toContain('aria-label="Stop 1"');
    expect(html).toContain('data-testid="driver-map-marker-pickup"');
    expect(html).toContain('data-testid="driver-map-marker-destination"');
    expect(html).toContain('data-testid="driver-map-marker-stop-1"');
    expect(html).toContain('data-testid="driver-map-marker-vehicle"');
    // Driver fix wins the initial camera and stays unsnapped.
    expect(html).toContain(`data-center="[${DRIVER.lng},${DRIVER.lat}]"`);
  });

  it('renders raw markers and raw camera on an estimate route', () => {
    const html = render(
      createElement(MapViewNative, {
        route: { status: 'estimate', coordinates: [PICKUP, DROPOFF] },
        pickup: { ...PICKUP, ...PICKUP_SNAP },
        dropoff: { ...DROPOFF, ...DROPOFF_SNAP },
        stops: [stop(1, STOP_1, STOP_1_SNAP)],
      }),
    );
    expect(html).toContain(`data-lnglat="[${PICKUP.lng},${PICKUP.lat}]"`);
    expect(html).toContain(`data-lnglat="[${DROPOFF.lng},${DROPOFF.lat}]"`);
    expect(html).toContain(`data-lnglat="[${STOP_1.lng},${STOP_1.lat}]"`);
    expect(html).toContain(`data-center="[${PICKUP.lng},${PICKUP.lat}]"`);
    expect(html).not.toContain(`data-center="[${PICKUP_SNAP.snappedLng},${PICKUP_SNAP.snappedLat}]"`);
  });

  it('centers on snapped pickup when no driver fix exists and the route is ready', () => {
    const html = render(
      createElement(MapViewNative, {
        route: { status: 'ready', coordinates: [PICKUP, DROPOFF] },
        pickup: { ...PICKUP, ...PICKUP_SNAP },
        dropoff: { ...DROPOFF, ...DROPOFF_SNAP },
      }),
    );
    expect(html).toContain(
      `data-center="[${PICKUP_SNAP.snappedLng},${PICKUP_SNAP.snappedLat}]"`,
    );
  });

  it('renders dense curved route geometry verbatim with shared paint on the native line layer', () => {
    const denseCurved = [
      PICKUP,
      { lat: 9.9405, lng: -84.0692 },
      { lat: 9.941, lng: -84.0683 },
      { lat: 9.9425, lng: -84.067 },
      { lat: 9.945, lng: -84.064 },
      { lat: 9.948, lng: -84.061 },
      DROPOFF,
    ];
    const extractJson = (name: string, html: string): unknown => {
      const match = new RegExp(`${name}="([^"]*)"`).exec(html);
      expect(match?.[1], `missing ${name}`).toBeDefined();
      return JSON.parse(decodeAttr(match?.[1] ?? ''));
    };
    const readyHtml = render(
      createElement(MapViewNative, {
        route: { status: 'ready', coordinates: denseCurved },
        pickup: PICKUP,
        dropoff: DROPOFF,
      }),
    );
    const readyFeature = extractJson('data-geo-data', readyHtml) as {
      geometry: { coordinates: number[][] };
      properties: { dashed: boolean };
    };
    expect(readyFeature.geometry.coordinates).toEqual(
      denseCurved.map((point) => [point.lng, point.lat]),
    );
    expect(readyFeature.geometry.coordinates).toHaveLength(denseCurved.length);
    expect(readyFeature.properties.dashed).toBe(false);
    const readyPaint = extractJson('data-paint', readyHtml) as Record<string, unknown>;
    const readyLayout = extractJson('data-layout', readyHtml) as Record<string, unknown>;
    expect(readyPaint['line-color']).toBeTruthy();
    expect(typeof readyPaint['line-width']).toBe('number');
    expect(readyPaint).not.toHaveProperty('line-join');
    expect(readyPaint).not.toHaveProperty('line-cap');
    expect(readyLayout['line-join']).toBe('round');
    expect(readyLayout['line-cap']).toBe('round');
    expect(readyPaint['line-dasharray']).toBeUndefined();

    const estimateHtml = render(
      createElement(MapViewNative, {
        route: { status: 'estimate', coordinates: denseCurved },
        pickup: PICKUP,
        dropoff: DROPOFF,
      }),
    );
    const estimateFeature = extractJson('data-geo-data', estimateHtml) as {
      geometry: { coordinates: number[][] };
      properties: { dashed: boolean };
    };
    expect(estimateFeature.geometry.coordinates).toEqual(
      denseCurved.map((point) => [point.lng, point.lat]),
    );
    expect(estimateFeature.properties.dashed).toBe(true);
    const estimatePaint = extractJson('data-paint', estimateHtml) as Record<string, unknown>;
    expect(estimatePaint['line-dasharray']).toHaveLength(2);
    expect(estimatePaint['line-color']).toBe(readyPaint['line-color']);
    expect(estimatePaint['line-width']).toBe(readyPaint['line-width']);
  });

  it('renders no native route source or line layer for an error route', () => {
    const html = render(
      createElement(MapViewNative, {
        route: { status: 'error' },
        pickup: PICKUP,
        dropoff: DROPOFF,
      }),
    );
    expect(html).not.toContain('data-testid="mock-geojson-source"');
    expect(html).not.toContain('data-testid="mock-line-layer"');
  });
});
