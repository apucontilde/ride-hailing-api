import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { TripScreen } from '../src/features/trip/TripScreen';
import { OnlineScreen } from '../src/features/online/OnlineScreen';
import type { DriverStage, RideSnapshot } from '../src/core/model';

// Source components rely on the Expo automatic JSX runtime; Vitest's classic
// transform resolves bare JSX through the global React binding.
(globalThis as { React?: typeof React }).React = React;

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
    accessibilityHint?: string;
    accessibilityState?: Record<string, unknown>;
    disabled?: boolean;
    style?: unknown;
  }
  const View = ({ children, testID }: MockProps) =>
    React.createElement('div', { 'data-testid': testID }, children);
  const Text = ({ children, testID }: MockProps) =>
    React.createElement('span', { 'data-testid': testID }, children);
  const Pressable = ({ children, testID, accessibilityLabel, disabled }: MockProps) =>
    React.createElement(
      'button',
      {
        'data-testid': testID,
        'aria-label': accessibilityLabel,
        disabled: Boolean(disabled),
      },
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

vi.mock('../src/features/trip/MapView', () => ({
  default: () => React.createElement('div', { 'data-testid': 'driver-map-mock' }),
}));

const RIDE: RideSnapshot = {
  id: 'ride-1',
  status: 'accepted',
  pickup: { lat: 40.7128, lng: -74.006 },
  dropoff: { lat: 40.758, lng: -73.9855 },
  pickupAddress: 'E2E Pickup',
  dropoffAddress: 'E2E Destination Plaza',
  stops: [],
};

function renderTrip(overrides: Partial<React.ComponentProps<typeof TripScreen>> = {}): string {
  return renderToStaticMarkup(
    <TripScreen
      stage="enroute"
      ride={RIDE}
      route={{ status: 'ready', polyline: [] } as never}
      nearPickup={false}
      arrivalGeofenceEnabled={false}
      busy={false}
      onStart={() => undefined}
      onComplete={() => undefined}
      onMarkArrived={() => undefined}
      onLocationStatus={() => undefined}
      onRetryRoute={() => undefined}
      {...overrides}
    />,
  );
}

describe('driver trip manual arrival fallback', () => {
  it('shows the explicit Mark arrived action and hides near-pickup copy when capability is off', () => {
    const html = renderTrip({ arrivalGeofenceEnabled: false, nearPickup: true });
    expect(html).toContain('data-testid="driver-trip-mark-arrived"');
    expect(html).toContain('Mark arrived');
    expect(html).not.toContain('driver-trip-near-pickup');
    expect(html).not.toContain('driver-trip-start');
  });

  it('keeps the server-owned arrival flow without a manual button when capability is on', () => {
    const html = renderTrip({ arrivalGeofenceEnabled: true, nearPickup: true });
    expect(html).not.toContain('driver-trip-mark-arrived');
    expect(html).toContain('data-testid="driver-trip-near-pickup"');
    expect(html).toContain('Near pickup');
  });

  it('shows Start trip after authoritative arrival regardless of capability', () => {
    const stages: readonly DriverStage[] = ['arrived'];
    for (const stage of stages) {
      const html = renderTrip({
        stage: stage as Exclude<DriverStage, 'none' | 'completed'>,
        arrivalGeofenceEnabled: false,
      });
      expect(html).toContain('data-testid="driver-trip-start"');
      expect(html).not.toContain('driver-trip-mark-arrived');
    }
  });

  it('hides the advisory near-pickup chip on the online screen unless capability is on', () => {
    const base = {
      online: true,
      busy: false,
      connection: 'open',
      route: { status: 'ready', polyline: [] } as never,
      nearPickup: true,
      onToggle: () => undefined,
      onRetryRoute: () => undefined,
    };
    const disabled = renderToStaticMarkup(
      <OnlineScreen {...base} arrivalGeofenceEnabled={false} />,
    );
    expect(disabled).not.toContain('Near pickup · advisory');
    const enabled = renderToStaticMarkup(
      <OnlineScreen {...base} arrivalGeofenceEnabled />,
    );
    expect(enabled).toContain('Near pickup · advisory');
  });
});
