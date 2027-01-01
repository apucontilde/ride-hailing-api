import * as React from 'react';
import * as ReactRuntime from 'react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { TokenProvider } from '@poc/ui';
import { DriverCancelledNotice } from '../src/features/ride/DriverCancelledNotice';
import HomeScreen from '../src/features/home/HomeScreen';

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

function renderNotice(notice: { rideId: string; reasonLabel?: string }): string {
  return renderToStaticMarkup(
    createElement(
      TokenProvider,
      {
        mode: 'rider',
        appearance: 'light',
        children: createElement(DriverCancelledNotice, {
          notice,
          onDismiss: () => undefined,
        }),
      },
    ),
  );
}

describe('DriverCancelledNotice card', () => {
  it('renders actor + server reason label, polite live region, stable testIDs and Continue', () => {
    const html = renderNotice({ rideId: 'ride-1', reasonLabel: 'Driver had an emergency' });
    expect(html).toContain('data-testid="rider-driver-cancelled-notice"');
    expect(html).toContain('data-testid="rider-driver-cancelled-actor"');
    expect(html).toContain('data-testid="rider-driver-cancelled-reason"');
    expect(html).toContain('data-testid="rider-driver-cancelled-continue"');
    expect(html).toContain('Cancelled by driver');
    expect(html).toContain('Driver had an emergency');
    expect(html).not.toContain('Driver cancelled the ride');
    expect(html).toMatch(/aria-live="polite"/);
    expect(html).toContain('Continue');
  });

  it('falls back to the generic line when the reason is missing', () => {
    const html = renderNotice({ rideId: 'ride-1' });
    expect(html).toContain('Cancelled by driver');
    expect(html).toContain('Driver cancelled the ride');
  });

  it('renders inline on Home without replacing the Confirm ride action', () => {
    const NOOP = () => undefined;
    const html = renderToStaticMarkup(
      createElement(
        TokenProvider,
        {
          mode: 'rider',
          appearance: 'light',
          children: createElement(HomeScreen, {
            pickup: { lat: 9.93, lng: -84.08, label: 'Pickup' },
            dropoff: { lat: 9.94, lng: -84.09, label: 'Destination' },
            stops: [],
            routeState: { status: 'ready' as const, coordinates: [] },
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
            driverCancelledNotice: createElement(DriverCancelledNotice, {
              notice: { rideId: 'ride-1', reasonLabel: 'Driver unavailable' },
              onDismiss: NOOP,
            }),
          } as never),
        },
      ),
    );
    expect(html).toContain('data-testid="rider-home"');
    expect(html).toContain('data-testid="rider-driver-cancelled-notice"');
    expect(html).toContain('Driver unavailable');
    expect(html).toContain('data-testid="rider-request"');
  });
});
