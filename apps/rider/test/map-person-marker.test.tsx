import * as ReactRuntime from 'react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { TokenProvider } from '@poc/ui';
import MapViewNative from '../src/features/map/MapView.native';
import LoginScreen from '../src/features/auth/LoginScreen';
import HomeScreen from '../src/features/home/HomeScreen';
import MatchingScreen from '../src/features/ride/MatchingScreen';
import TripScreen from '../src/features/ride/TripScreen';

// Vite's classic JSX transform in this suite expects a React binding in scope
// for screens that only import React types; expose it like the app runtime does.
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
    accessibilityState?: { selected?: boolean; disabled?: boolean };
    disabled?: boolean;
    editable?: boolean;
    value?: string;
    placeholder?: string;
  }
  const View = ({ children, testID, accessibilityLabel, accessibilityRole }: MockProps) =>
    React.createElement(
      'div',
      {
        'data-testid': testID,
        'aria-label': accessibilityLabel,
        role: accessibilityRole,
      },
      children,
    );
  const Text = ({ children, testID, accessibilityLiveRegion }: MockProps) =>
    React.createElement(
      'span',
      { 'data-testid': testID, 'aria-live': accessibilityLiveRegion },
      children,
    );
  const Pressable = ({
    children,
    testID,
    accessibilityLabel,
    accessibilityState,
    disabled,
  }: MockProps) =>
    React.createElement(
      'button',
      {
        'data-testid': testID,
        'aria-label': accessibilityLabel,
        'data-selected': accessibilityState?.selected ? 'true' : 'false',
        'data-disabled': disabled || accessibilityState?.disabled ? 'true' : 'false',
        disabled: Boolean(disabled),
      },
      children,
    );
  const TextInput = ({ testID, accessibilityLabel, placeholder, value, editable }: MockProps) =>
    React.createElement('input', {
      'data-testid': testID,
      'aria-label': accessibilityLabel,
      placeholder,
      value,
      readOnly: true,
      disabled: editable === false,
    });
  const ScrollView = ({ children, testID }: MockProps) =>
    React.createElement('div', { 'data-testid': testID }, children);
  const SafeAreaView = ({ children, testID }: MockProps) =>
    React.createElement('div', { 'data-testid': testID }, children);
  const KeyboardAvoidingView = ({ children, testID }: MockProps) =>
    React.createElement('div', { 'data-testid': testID }, children);
  return {
    View,
    Text,
    Pressable,
    TextInput,
    ScrollView,
    SafeAreaView,
    KeyboardAvoidingView,
    Platform: { OS: 'web' },
    PixelRatio: { getFontScale: () => 1 },
    useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1, scale: 1 }),
  };
});

vi.mock('../src/features/map/MapView', async () => {
  const React = await import('react');
  return {
    default: (props: Record<string, unknown>) => {
      const { testID, ...rest } = props;
      return React.createElement('div', {
        'data-testid': testID,
        'data-map-props': JSON.stringify(rest),
      });
    },
  };
});

vi.mock('../src/services/location', () => ({
  ensurePermission: async () => false,
  currentPosition: async () => null,
}));

vi.mock('@maplibre/maplibre-react-native', async () => {
  const React = await import('react');
  interface MockProps {
    children?: import('react').ReactNode;
    center?: [number, number];
    lngLat?: [number, number];
    zoom?: number;
  }
  const Container = ({ children }: MockProps) =>
    React.createElement('div', { 'data-maplibre': 'true' }, children);
  const Camera = React.forwardRef(({ center, zoom }: MockProps, ref: unknown) => {
    void ref;
    return React.createElement('div', {
      'data-testid': 'mock-camera',
      'data-center': JSON.stringify(center),
      'data-zoom': String(zoom),
    });
  });
  Camera.displayName = 'MockCamera';
  const Marker = ({ children, lngLat }: MockProps) =>
    React.createElement(
      'div',
      {
        'data-testid': 'mock-marker',
        'data-lnglat': JSON.stringify(lngLat),
      },
      children,
    );
  return {
    Map: Container,
    Camera,
    Marker,
    GeoJSONSource: ({ children }: MockProps) =>
      React.createElement('div', null, children),
    Layer: () => null,
    LocationManager: {
      requestPermissions: async () => false,
      getCurrentPosition: async () => null,
    },
  };
});

function render(node: import('react').ReactNode): string {
  return renderToStaticMarkup(
    createElement(TokenProvider, { mode: 'rider', appearance: 'light', children: node }),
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

const NOOP = () => undefined;
const READY_ROUTE = { status: 'ready' as const, coordinates: [] };
const NO_ROUTE = { status: 'error' as const };

function renderHome(overrides: Partial<Parameters<typeof HomeScreen>[0]> = {}): string {
  return render(
    createElement(HomeScreen, {
      pickup: { lat: 40.7128, lng: -74.006, label: 'Pickup Plaza' },
      dropoff: { lat: 40.758, lng: -73.9855, label: 'Destination Plaza' },
      stops: [{ lat: 40.73, lng: -73.99, label: 'Stop One' }],
      riderLocation: { lat: 40.7128, lng: -74.006 },
      routeState: READY_ROUTE,
      estimates: [],
      currency: 'USD',
      etaSeconds: undefined,
      selectedTier: undefined,
      loading: false,
      quoteError: undefined,
      requestBusy: false,
      onPickupPress: NOOP,
      onDropoffPress: NOOP,
      onSelectTier: NOOP,
      onRetryQuote: NOOP,
      onReview: NOOP,
      ...overrides,
    }),
  );
}

describe('rider person marker composition scope', () => {
  it('login passes the default-city rider marker as You with the login marker selector', () => {
    const html = render(
      createElement(LoginScreen, {
        onLogin: NOOP,
        onErrorDismiss: NOOP,
        appearancePreference: 'system',
        onAppearanceChange: NOOP,
      }),
    );
    const props = mapProps(html);
    expect(props.rider).toMatchObject({ label: 'You' });
    expect(typeof (props.rider as { lat?: unknown }).lat).toBe('number');
    expect(typeof (props.rider as { lng?: unknown }).lng).toBe('number');
    expect(props.riderMarkerTestID).toBe('rider-login-marker');
  });

  it('Home renders the rider own-position marker without replacing pickup, dropoff, stops or locator', () => {
    const html = renderHome();
    const props = mapProps(html);
    expect(props.rider).toEqual({ lat: 40.7128, lng: -74.006, label: 'You' });
    expect(props.riderMarkerTestID).toBe('rider-home-marker');
    expect(props.pickup).toEqual({ lat: 40.7128, lng: -74.006, label: 'Pickup Plaza' });
    expect(props.dropoff).toEqual({ lat: 40.758, lng: -73.9855, label: 'Destination Plaza' });
    expect(props.stops).toEqual([{ lat: 40.73, lng: -73.99, label: 'Stop One' }]);
    expect(props.locatorTestID).toBe('rider-map-locator');
    expect(props.currentLocation).toEqual({ lat: 40.7128, lng: -74.006 });
    expect(html).toContain('data-testid="rider-home-map"');
  });

  it('Home tracks the rider own position separately from a manually chosen pickup', () => {
    const html = renderHome({
      pickup: { lat: 40.7, lng: -74.1, label: 'Manual pickup' },
      riderLocation: { lat: 40.7128, lng: -74.006 },
    });
    const props = mapProps(html);
    expect(props.rider).toEqual({ lat: 40.7128, lng: -74.006, label: 'You' });
    expect(props.pickup).toEqual({ lat: 40.7, lng: -74.1, label: 'Manual pickup' });
  });

  it('Home omits the person marker when no own-location fix exists', () => {
    const html = renderHome({ riderLocation: null });
    const props = mapProps(html);
    expect(props.rider).toBeUndefined();
    expect(props.riderMarkerTestID).toBeUndefined();
    expect(props.pickup).toBeDefined();
  });

  it('matching and active-trip maps do not receive the rider person marker prop', () => {
    const matchingHtml = render(
      createElement(MatchingScreen, {
        pickup: { lat: 40.7128, lng: -74.006, label: 'Pickup Plaza' },
        dropoff: { lat: 40.758, lng: -73.9855, label: 'Destination Plaza' },
        routeState: READY_ROUTE,
        rideId: 'ride-1',
        status: 'pending',
        etaSeconds: 240,
        error: undefined,
        cancelBusy: false,
        cancelError: undefined,
        onConfirmCancel: async () => ({} as never),
        onRetryRoute: NOOP,
      }),
    );
    const matchingProps = mapProps(matchingHtml);
    expect(matchingProps.rider).toBeUndefined();
    expect(matchingProps.riderMarkerTestID).toBeUndefined();
    expect(matchingProps.pickup).toBeDefined();
    expect(matchingProps.dropoff).toBeDefined();

    const tripHtml = render(
      createElement(TripScreen, {
        pickup: { lat: 40.7128, lng: -74.006, label: 'Pickup Plaza' },
        dropoff: { lat: 40.758, lng: -73.9855, label: 'Destination Plaza' },
        stops: [],
        driver: { lat: 40.713, lng: -74.006, label: 'Driver', heading: 45 },
        routeState: READY_ROUTE,
        rideId: 'ride-1',
        status: 'in_progress',
        etaSeconds: 180,
        error: undefined,
        cancelBusy: false,
        cancelError: undefined,
        onConfirmCancel: async () => ({} as never),
        onChangeDestination: NOOP,
        onRetryRoute: NOOP,
      }),
    );
    const tripProps = mapProps(tripHtml);
    expect(tripProps.rider).toBeUndefined();
    expect(tripProps.riderMarkerTestID).toBeUndefined();
    expect(tripProps.driver).toBeDefined();
    expect(tripProps.driverMarkerTestID).toBe('rider-driver-marker');
  });
});

describe('native MapView rider marker camera and rendering', () => {
  it('centers on a rider-only login marker instead of the (0, 0) placeholder', () => {
    const html = render(
      createElement(MapViewNative, {
        route: NO_ROUTE,
        rider: { lat: 37.7749, lng: -122.4194, label: 'You' },
        riderMarkerTestID: 'rider-login-marker',
      }),
    );
    expect(html).toContain('data-testid="mock-camera"');
    expect(html).toContain('data-center="[-122.4194,37.7749]"');
    expect(html).not.toContain('data-center="[0,0]"');
    expect(html).toContain('data-testid="mock-marker"');
    expect(html).toContain('data-lnglat="[-122.4194,37.7749]"');
    expect(html).toContain('aria-label="You"');
    expect(html).toContain('data-testid="rider-login-marker"');
  });

  it('keeps pickup, destination, driver and rider markers together on Home', () => {
    const html = render(
      createElement(MapViewNative, {
        route: READY_ROUTE,
        pickup: { lat: 40.7128, lng: -74.006, label: 'Pickup' },
        dropoff: { lat: 40.758, lng: -73.9855, label: 'Dropoff' },
        driver: { lat: 40.713, lng: -74.006, label: 'Vehicle', heading: 90 },
        rider: { lat: 40.72, lng: -74.0, label: 'You' },
        driverMarkerTestID: 'rider-driver-marker',
        riderMarkerTestID: 'rider-home-marker',
      }),
    );
    for (const coord of [
      '[-74.006,40.7128]',
      '[-73.9855,40.758]',
      '[-74.006,40.713]',
      '[-74,40.72]',
    ]) {
      expect(html).toContain(`data-lnglat="${coord}"`);
    }
    expect(html).toContain('aria-label="Pickup"');
    expect(html).toContain('aria-label="Destination"');
    expect(html).toContain('aria-label="Vehicle"');
    expect(html).toContain('aria-label="You"');
    expect(html).toContain('data-testid="rider-driver-marker"');
    expect(html).toContain('data-testid="rider-home-marker"');
  });
});
