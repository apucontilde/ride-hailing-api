import * as ReactRuntime from 'react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { TokenProvider } from '@poc/ui';
import MatchingScreen from '../src/features/ride/MatchingScreen';
import TripScreen from '../src/features/ride/TripScreen';

(globalThis as { React?: typeof ReactRuntime }).React = ReactRuntime;

vi.mock('react-native-svg', async () => {
  const React = await import('react');
  const Svg = ({ children }: { children?: React.ReactNode }) =>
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

vi.mock('react-native', async () => await import('./react-native-mock'));

vi.mock('../src/features/map/MapView', async () => {
  const React = await import('react');
  return {
    default: (props: Record<string, unknown>) => {
      const { testID } = props;
      return React.createElement('div', { 'data-testid': testID });
    },
  };
});

const NOOP = () => undefined;
const READY_ROUTE = { status: 'ready' as const, coordinates: [] };
const PICKUP = { lat: 9.93, lng: -84.08, label: 'Pickup Plaza' };
const DESTINATION = { lat: 9.94, lng: -84.09, label: 'Escazú' };

function activePayment(status: string, paymentStatus: 'pending' | 'paid' = 'pending') {
  return {
    ride: {
      id: 'ride-1',
      status,
      payment_status: paymentStatus,
      payment_method_type: 'cash',
    } as never,
    status,
    methods: [],
    methodsLoading: false,
    methodsError: undefined,
    busy: false,
    error: undefined,
    errorKind: undefined,
    retryNonRetryable: false,
    onRefresh: NOOP,
    onChangePaymentMethod: NOOP,
    onRetryPayment: NOOP,
  };
}

function renderTrip(status: string, etaSeconds: number | undefined): string {
  return renderToStaticMarkup(
    createElement(TokenProvider, {
      mode: 'rider',
      appearance: 'light',
      children: createElement(TripScreen, {
        pickup: PICKUP,
        dropoff: DESTINATION,
        markerStops: [],
        routeState: READY_ROUTE,
        rideId: 'ride-1',
        status,
        etaSeconds,
        error: undefined,
        cancelBusy: false,
        cancelError: undefined,
        onConfirmCancel: async () => ({ kind: 'stale' as const }),
        onChangeDestination: NOOP,
        onRetryRoute: NOOP,
        payment: activePayment(status),
      }),
    }),
  );
}

describe('rider active trip declutter', () => {
  it('matching shows only the primary status without an eyebrow', () => {
    const html = renderToStaticMarkup(
      createElement(TokenProvider, {
        mode: 'rider',
        appearance: 'light',
        children: createElement(MatchingScreen, {
          pickup: PICKUP,
          dropoff: DESTINATION,
          routeState: READY_ROUTE,
          rideId: 'ride-1',
          status: 'pending',
          etaSeconds: 240,
          error: undefined,
          cancelBusy: false,
          cancelError: undefined,
          onConfirmCancel: async () => ({ kind: 'stale' as const }),
          onRetryRoute: NOOP,
          payment: activePayment('pending'),
        }),
      }),
    );
    expect(html).toContain('data-testid="rider-matching-status"');
    expect(html).toContain('Finding a driver');
    expect(html).not.toContain('RIDE REQUESTED');
    expect(html).not.toContain('Payment method</span>');
    expect(html).not.toContain('Payment status</span>');
    expect(html).not.toContain('Pay the driver directly. The app only records that payment was received.');
  });

  it('accepted keeps known ETA supporting copy and drops the eyebrow', () => {
    const html = renderTrip('accepted', 240);
    expect(html).toContain('data-testid="rider-trip-status"');
    expect(html).toContain('Driver on the way');
    expect(html).toContain('ETA 4 min');
    expect(html).not.toContain('DRIVER ASSIGNED');
    expect(html).toContain('aria-label="Payment method: Cash"');
    expect(html).toContain('aria-label="Payment status: Payment pending"');
  });

  it('driver_arrived shows the primary line only with no pickup supporting copy', () => {
    const html = renderTrip('driver_arrived', 240);
    expect(html).toContain('Driver arrived');
    expect(html).not.toContain('PICKUP');
    expect(html).not.toContain('Waiting at pickup');
  });

  it('in_progress keeps the destination supporting line and drops the eyebrow', () => {
    const html = renderTrip('in_progress', 240);
    expect(html).toContain('On the way');
    expect(html).toContain('Destination · Escazú');
    expect(html).not.toContain('LIVE TRIP');
    expect(html).toContain('data-testid="rider-change-destination"');
    expect(html).not.toContain('data-testid="rider-cancel-ride"');
  });
});
