import * as ReactRuntime from 'react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { TokenProvider } from '@poc/ui';
import type { RouteRenderState } from '@poc/mapkit';
import type { RideSnapshot, RideStopSnapshot } from '../src/core/model';
import { TripScreen } from '../src/features/trip/TripScreen';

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
  const View = ({ children, testID, accessibilityLabel }: MockProps) =>
    React.createElement('div', { 'data-testid': testID, 'aria-label': accessibilityLabel }, children);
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
    useWindowDimensions: () => ({ width: 390, height: 844 }),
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

const DRIVER = { lat: 9.93, lng: -84.08, heading: 45 };
const PICKUP = { lat: 9.94, lng: -84.07 };
const DROPOFF = { lat: 9.95, lng: -84.06 };
const STOP_1 = { lat: 9.945, lng: -84.075 };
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
    pickup: PICKUP,
    dropoff: DROPOFF,
    pickupAddress: 'Raw Pickup Address',
    dropoffAddress: 'Raw Destination Address',
    stops: [
      stop(1, STOP_1, { address: 'Raw Stop One' }),
      stop(2, DROPOFF, { kind: 'destination' }),
    ],
    ...overrides,
  };
}

function decodeAttr(value: string): string {
  return value
    .replaceAll('&quot;', '"')
    .replaceAll('&#x27;', "'")
    .replaceAll('&amp;', '&');
}

function renderTrip(
  stage: React.ComponentProps<typeof TripScreen>['stage'],
  route: RouteRenderState,
  overrides: Partial<React.ComponentProps<typeof TripScreen>> = {},
): { html: string; mapProps: Record<string, unknown> } {
  const html = renderToStaticMarkup(
    createElement(TokenProvider, {
      mode: 'driver',
      appearance: 'dark',
      children: createElement(TripScreen, {
        stage,
        ride: ride(),
        route,
        driver: DRIVER,
        nearPickup: false,
        arrivalGeofenceEnabled: false,
        busy: false,
        onStart: NOOP,
        onComplete: NOOP,
        onMarkArrived: NOOP,
        onLocationStatus: NOOP,
        onRetryRoute: NOOP,
        onPassStop: NOOP,
        ...overrides,
      }),
    }),
  );
  const match = /data-map-props="([^"]*)"/.exec(html);
  expect(match?.[1], 'missing captured MapView props').toBeDefined();
  return {
    html,
    mapProps: JSON.parse(decodeAttr(match?.[1] ?? '')) as Record<string, unknown>,
  };
}

describe('driver On the way map surface (enroute/arrived pickup-only vs in_progress)', () => {
  it('shows the raw driver marker and pickup-only approach geometry without stop previews while enroute', () => {
    const pickupRoute: RouteRenderState = {
      status: 'ready',
      coordinates: [DRIVER, PICKUP],
    };
    const { html, mapProps } = renderTrip('enroute', pickupRoute, {
      ride: ride({ status: 'accepted' }),
    });
    expect(mapProps.driver).toMatchObject(DRIVER);
    expect(mapProps.route).toEqual(pickupRoute);
    expect(mapProps.pickup).toMatchObject(PICKUP);
    expect(mapProps.stops).toEqual([]);
    expect(html).not.toContain('driver-trip-stops');
    expect(html).not.toContain('driver-trip-stop-1');
    expect(html).not.toContain('driver-map-marker-stop');
  });

  it('keeps the pickup-only approach at driver_arrived before Start trip', () => {
    const pickupRoute: RouteRenderState = {
      status: 'ready',
      coordinates: [DRIVER, PICKUP],
    };
    const { html, mapProps } = renderTrip('arrived', pickupRoute, {
      ride: ride({ status: 'driver_arrived' }),
    });
    expect(mapProps.driver).toMatchObject(DRIVER);
    expect(mapProps.route).toEqual(pickupRoute);
    expect(mapProps.stops).toEqual([]);
    expect(html).toContain('driver-trip-start');
    expect(html).not.toContain('driver-trip-stop-1');
  });

  it('switches to the full trip route and stop markers only in_progress', () => {
    const fullRoute: RouteRenderState = {
      status: 'ready',
      coordinates: [DRIVER, STOP_1, DROPOFF],
    };
    const { html, mapProps } = renderTrip('in_progress', fullRoute);
    expect(mapProps.driver).toMatchObject(DRIVER);
    expect(mapProps.route).toEqual(fullRoute);
    expect((mapProps.stops as Array<{ sequence: number }>).map((item) => item.sequence))
      .toEqual([1]);
    expect(html).toContain('driver-trip-stop-1');
    expect(html).toContain('Raw Stop One');
  });

  it('renders the driver marker even when the route failed (no line, no stale geometry)', () => {
    const { mapProps } = renderTrip('enroute', { status: 'error' });
    expect(mapProps.driver).toMatchObject(DRIVER);
    expect(mapProps.route).toEqual({ status: 'error' });
    expect(mapProps.stops).toEqual([]);
  });
});
