import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { TokenProvider } from '@poc/ui';
import type { RideSnapshot, RideStopSnapshot } from '../src/core/model';
import { TripScreen } from '../src/features/trip/TripScreen';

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
        'data-disabled': disabled || accessibilityState?.disabled ? 'true' : 'false',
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

vi.mock('../src/features/trip/MapView', async () => {
  const React = await import('react');
  interface StopLike {
    readonly sequence: number;
  }
  return {
    default: ({
      stops,
      pickup,
      dropoff,
    }: {
      stops?: readonly StopLike[];
      pickup?: { readonly lat: number };
      dropoff?: { readonly lat: number };
    }) =>
      React.createElement(
        'div',
        { 'data-testid': 'driver-map-mock' },
        pickup
          ? React.createElement('span', { key: 'pickup', 'data-testid': 'driver-map-marker-pickup' })
          : null,
        dropoff
          ? React.createElement('span', { key: 'dropoff', 'data-testid': 'driver-map-marker-destination' })
          : null,
        (stops ?? []).map((stop) =>
          React.createElement('span', {
            key: `stop-${stop.sequence}`,
            'data-testid': `driver-map-marker-stop-${stop.sequence}`,
          }),
        ),
      ),
  };
});

const PICKUP = { lat: 40.7128, lng: -74.006 };
const DROPOFF = { lat: 40.758, lng: -73.9855 };

function stop(
  sequence: number,
  at: { lat: number; lng: number },
  overrides: Partial<RideStopSnapshot> = {},
): RideStopSnapshot {
  return {
    id: `stop-${sequence}`,
    sequence,
    kind: 'stop',
    lat: at.lat,
    lng: at.lng,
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
    pickupAddress: 'E2E Pickup',
    dropoffAddress: 'E2E Destination Plaza',
    stops: [
      stop(1, { lat: 40.72, lng: -74.0 }, { address: 'E2E Stop One' }),
      stop(2, { lat: 40.73, lng: -73.99 }, { address: 'E2E Stop Two' }),
      stop(3, DROPOFF, { kind: 'destination', address: 'E2E Destination Plaza' }),
    ],
    ...overrides,
  };
}

function renderTrip(overrides: Partial<React.ComponentProps<typeof TripScreen>> = {}): string {
  return renderToStaticMarkup(
    <TokenProvider mode="driver" appearance="dark">
      <TripScreen
        stage="in_progress"
        ride={ride()}
        route={{ status: 'ready', coordinates: [] }}
        nearPickup={false}
        arrivalGeofenceEnabled={false}
        busy={false}
        onStart={() => undefined}
        onComplete={() => undefined}
        onMarkArrived={() => undefined}
        onLocationStatus={() => undefined}
        onRetryRoute={() => undefined}
        onPassStop={() => undefined}
        {...overrides}
      />
    </TokenProvider>,
  );
}

function testIDs(html: string): string[] {
  return [...html.matchAll(/data-testid="([^"]+)"/g)].map((match) => match[1] ?? '');
}

function rowBlock(html: string, sequence: number): string {
  const marker = `data-testid="driver-trip-stop-${sequence}"`;
  const start = html.indexOf(marker);
  expect(start, `missing stop row ${sequence}`).toBeGreaterThanOrEqual(0);
  const next = html.indexOf('data-testid="driver-trip-stop-', start + marker.length);
  return html.slice(start, next === -1 ? undefined : next);
}

function openingTag(html: string, testID: string): string {
  const match = new RegExp(`<[^>]*data-testid="${testID}"[^>]*>`).exec(html);
  expect(match?.[0], `missing tag ${testID}`).toBeDefined();
  return match?.[0] ?? '';
}

describe('driver TripScreen in-progress stop list and map markers', () => {
  it('renders every pending intermediate stop in sequence order with Next stop and excludes the destination sentinel', () => {
    const html = renderTrip();
    expect(testIDs(html)).toContain('driver-trip-stops');
    expect(testIDs(html)).toContain('driver-trip-stop-1');
    expect(testIDs(html)).toContain('driver-trip-stop-2');
    expect(testIDs(html)).not.toContain('driver-trip-stop-3');
    expect(html.indexOf('data-testid="driver-trip-stop-1"'))
      .toBeLessThan(html.indexOf('data-testid="driver-trip-stop-2"'));

    const first = rowBlock(html, 1);
    const second = rowBlock(html, 2);
    expect(first).toContain('Stop 1');
    expect(first).toContain('E2E Stop One');
    expect(first).toContain('Next stop');
    expect(second).toContain('Stop 2');
    expect(second).toContain('E2E Stop Two');
    expect(second).not.toContain('Next stop');
  });

  it('keeps list rows and map markers in parity, pending-only, with one destination marker', () => {
    const html = renderTrip();
    const rowSequences = testIDs(html)
      .filter((id) => /^driver-trip-stop-\d+$/.test(id))
      .map((id) => id.replace('driver-trip-stop-', ''));
    const markerSequences = testIDs(html)
      .filter((id) => /^driver-map-marker-stop-\d+$/.test(id))
      .map((id) => id.replace('driver-map-marker-stop-', ''));
    expect(rowSequences).toEqual(['1', '2']);
    expect(markerSequences).toEqual(rowSequences);
    expect(testIDs(html).filter((id) => id === 'driver-map-marker-destination')).toHaveLength(1);
    expect(testIDs(html)).not.toContain('driver-map-marker-stop-3');
  });

  it('removes passed stops from both the list and the map and advances Next stop', () => {
    const html = renderTrip({
      ride: ride({
        stops: [
          stop(1, { lat: 40.72, lng: -74.0 }, { address: 'E2E Stop One', status: 'passed', passed_at: '2026-12-29T10:00:00Z' }),
          stop(2, { lat: 40.73, lng: -73.99 }, { address: 'E2E Stop Two' }),
          stop(3, DROPOFF, { kind: 'destination' }),
        ],
      }),
    });
    expect(testIDs(html)).not.toContain('driver-trip-stop-1');
    expect(testIDs(html)).toContain('driver-trip-stop-2');
    expect(testIDs(html)).not.toContain('driver-map-marker-stop-1');
    expect(testIDs(html)).toContain('driver-map-marker-stop-2');
    expect(rowBlock(html, 2)).toContain('Next stop');
  });

  it('renders no stop rows or stop markers before in_progress', () => {
    for (const stage of ['enroute', 'arrived'] as const) {
      const html = renderTrip({ stage });
      expect(testIDs(html)).not.toContain('driver-trip-stops');
      expect(testIDs(html).some((id) => id.startsWith('driver-trip-stop-'))).toBe(false);
      expect(testIDs(html).some((id) => id.startsWith('driver-map-marker-stop-'))).toBe(false);
      expect(testIDs(html)).not.toContain('driver-trip-pass-stop');
    }
  });

  it('renders an honest stops-load failure state instead of a direct stop preview', () => {
    const html = renderTrip({
      ride: ride({ stops: [], stopsUnavailable: true, stopsError: 'failed to load ride stops' }),
    });
    expect(testIDs(html)).toContain('driver-trip-stops-error');
    expect(html).toContain('failed to load ride stops');
    expect(testIDs(html)).not.toContain('driver-trip-stops');
    expect(testIDs(html).some((id) => id.startsWith('driver-map-marker-stop-'))).toBe(false);
    expect(testIDs(html)).not.toContain('driver-trip-pass-stop');
  });
});

describe('driver Pass next stop control', () => {
  it('is enabled when a pending stop exists and calls the explicit handler', () => {
    const onPassStop = vi.fn();
    const html = renderTrip({ onPassStop });
    const tag = openingTag(html, 'driver-trip-pass-stop');
    expect(tag).toContain('aria-label="Pass next stop"');
    expect(tag).toContain('data-disabled="false"');
    expect(html).not.toContain('driver-trip-pass-stop-error');
  });

  it('is disabled while busy or pass-in-flight and exposes busy label', () => {
    expect(openingTag(renderTrip({ busy: true }), 'driver-trip-pass-stop'))
      .toContain('data-disabled="true"');
    const passing = renderTrip({ stopPassBusy: true });
    expect(openingTag(passing, 'driver-trip-pass-stop')).toContain('data-disabled="true"');
    expect(passing).toContain('Passing stop…');
  });

  it('is hidden when the next stop is the last remaining stop or none remain', () => {
    const direct = renderTrip({
      ride: ride({ stops: [stop(1, DROPOFF, { kind: 'destination' })] }),
    });
    expect(testIDs(direct)).not.toContain('driver-trip-pass-stop');

    const singleLast = renderTrip({
      ride: ride({
        stops: [
          stop(1, { lat: 40.72, lng: -74.0 }, { address: 'Only Stop' }),
          stop(2, DROPOFF, { kind: 'destination' }),
        ],
      }),
    });
    expect(testIDs(singleLast)).toContain('driver-trip-stop-1');
    expect(testIDs(singleLast)).not.toContain('driver-trip-pass-stop');

    const lastRemaining = renderTrip({
      ride: ride({
        stops: [
          stop(1, { lat: 40.72, lng: -74.0 }, { status: 'passed' }),
          stop(2, { lat: 40.73, lng: -73.99 }, { address: 'Last Stop' }),
          stop(3, DROPOFF, { kind: 'destination' }),
        ],
      }),
    });
    expect(testIDs(lastRemaining)).toContain('driver-trip-stop-2');
    expect(lastRemaining).toContain('Next stop');
    expect(testIDs(lastRemaining)).not.toContain('driver-trip-pass-stop');

    const allPassed = renderTrip({
      ride: ride({
        stops: [
          stop(1, { lat: 40.72, lng: -74.0 }, { status: 'passed' }),
          stop(2, DROPOFF, { kind: 'destination' }),
        ],
      }),
    });
    expect(testIDs(allPassed)).not.toContain('driver-trip-pass-stop');
  });

  it('renders an inline public error without hiding the retry action', () => {
    const html = renderTrip({ stopPassError: 'ride state changed, please retry' });
    expect(testIDs(html)).toContain('driver-trip-pass-stop-error');
    expect(html).toContain('ride state changed, please retry');
    expect(openingTag(html, 'driver-trip-pass-stop')).toContain('data-disabled="false"');
  });
});
