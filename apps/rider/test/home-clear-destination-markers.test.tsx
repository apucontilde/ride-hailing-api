import * as ReactRuntime from 'react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { TokenProvider } from '@poc/ui';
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
      const { testID, ...rest } = props;
      return React.createElement('div', {
        'data-testid': testID,
        'data-map-props': JSON.stringify(rest),
      });
    },
  };
});

const NOOP = () => undefined;
const READY_ROUTE = { status: 'ready' as const, coordinates: [] };
const PICKUP = { lat: 40.7128, lng: -74.006, label: 'Pickup Plaza' };
const DESTINATION = { lat: 40.758, lng: -73.9855, label: 'Destination Plaza' };
const STOP_ONE = { lat: 40.73, lng: -73.99, label: 'Transit Center' };
const STOP_TWO = { lat: 40.74, lng: -73.98, label: 'Museum' };

function renderHome(overrides: Partial<Parameters<typeof HomeScreen>[0]> = {}): string {
  return renderToStaticMarkup(
    createElement(TokenProvider, {
      mode: 'rider',
      appearance: 'light',
      children: createElement(HomeScreen, {
        pickup: PICKUP,
        dropoff: DESTINATION,
        stops: [],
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
        onClearDropoff: NOOP,
        onSelectTier: NOOP,
        onRetryQuote: NOOP,
        onReview: NOOP,
        ...overrides,
      }),
    }),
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

describe('HomeScreen clear-destination stop markers', () => {
  it('hides map stop markers while destination is missing and restores them with preserved stops', () => {
    const cleared = renderHome({ dropoff: null, stops: [STOP_ONE, STOP_TWO] });
    expect(mapProps(cleared).stops).toEqual([]);
    expect(mapProps(cleared).dropoff).toBeUndefined();
    expect(cleared).not.toContain('data-testid="rider-stops"');
    expect(cleared).not.toContain('Transit Center');

    const restored = renderHome({ dropoff: DESTINATION, stops: [STOP_ONE, STOP_TWO] });
    expect(mapProps(restored).stops).toEqual([STOP_ONE, STOP_TWO]);
    expect(restored).toContain('data-testid="rider-stops"');
    expect(restored).toContain('Transit Center');
    expect(restored).toContain('Museum');
  });

  it('shows map stop markers while destination is set', () => {
    const withDestination = renderHome({ stops: [STOP_ONE] });
    expect(mapProps(withDestination).stops).toEqual([STOP_ONE]);
    expect(withDestination).toContain('Transit Center');
  });
});
