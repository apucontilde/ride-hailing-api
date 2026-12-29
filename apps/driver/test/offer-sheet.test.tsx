import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { TokenProvider } from '@poc/ui';
import { offerFromMessage } from '../src/core/offer';
import type { OfferDetails } from '../src/core/model';
import { OfferSheet } from '../src/features/offer/OfferSheet';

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
  type StyleValue =
    | Record<string, unknown>
    | readonly unknown[]
    | ((state: { pressed: boolean }) => unknown)
    | undefined;

  function flattenStyle(style: StyleValue): Record<string, unknown> {
    if (Array.isArray(style)) {
      return style.reduce<Record<string, unknown>>(
        (acc, item) => ({ ...acc, ...flattenStyle(item as StyleValue) }),
        {},
      );
    }
    if (typeof style === 'function') return flattenStyle(style({ pressed: false }) as StyleValue);
    if (style && typeof style === 'object') return style as Record<string, unknown>;
    return {};
  }

  function styleAttrs(style: StyleValue): Record<string, string> {
    const attrs: Record<string, string> = {};
    for (const [key, value] of Object.entries(flattenStyle(style))) {
      if (typeof value === 'number' || typeof value === 'string') {
        const kebab = key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
        attrs[`data-style-${kebab}`] = String(value);
      }
    }
    return attrs;
  }

  interface MockProps {
    children?: import('react').ReactNode;
    testID?: string;
    accessibilityLabel?: string;
    accessibilityRole?: string;
    accessibilityLiveRegion?: string;
    accessibilityState?: { disabled?: boolean };
    disabled?: boolean;
    style?: StyleValue;
    [key: string]: unknown;
  }

  const baseAttrs = (props: MockProps): Record<string, unknown> => ({
    ...styleAttrs(props.style),
    ...(props.testID ? { 'data-testid': props.testID } : {}),
    ...(props.accessibilityLabel ? { 'aria-label': props.accessibilityLabel } : {}),
    ...(props.accessibilityRole ? { role: props.accessibilityRole } : {}),
    ...(props.accessibilityLiveRegion ? { 'aria-live': props.accessibilityLiveRegion } : {}),
    ...(props.disabled !== undefined ? { 'data-disabled': String(Boolean(props.disabled)) } : {}),
  });

  const View = ({ children, ...props }: MockProps) =>
    React.createElement('div', baseAttrs(props), children);
  const Text = ({ children, ...props }: MockProps) =>
    React.createElement('span', baseAttrs(props), children);
  const Pressable = ({ children, ...props }: MockProps) =>
    React.createElement('button', {
      ...baseAttrs(props),
      'data-interactive': 'true',
      disabled: Boolean(props.disabled),
    }, children);
  const ScrollView = ({ children, ...props }: MockProps) =>
    React.createElement('div', baseAttrs(props), children);
  const SafeAreaView = ({ children, ...props }: MockProps) =>
    React.createElement('div', baseAttrs(props), children);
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

const NOW = Date.parse('2026-12-29T18:00:00.000Z');
const FULL_SNAPSHOT = {
  ride_id: 'ride-1',
  expires_at: '2026-12-29T18:00:30.000Z',
  offer_timeout_seconds: 30,
  pickup_area_label: 'Escazú',
  dropoff_area_label: 'San José centro',
  pickup_distance_m: 820,
  pickup_eta_seconds: 165,
  trip_distance_m: 5400,
  trip_eta_seconds: 780,
  stops_count: 2,
  payout_amount_minor: 1054,
  currency: 'USD',
  minor_unit_exponent: 2,
};

function offerFrom(source: Record<string, unknown>): OfferDetails {
  const parsed = offerFromMessage(source, NOW);
  return { ...parsed, rideId: parsed.rideId ?? 'ride-1' };
}

function renderSheet(options: {
  offer: OfferDetails;
  secondsRemaining?: number;
  busy?: boolean;
  loading?: boolean;
}): string {
  return renderToStaticMarkup(
    <TokenProvider mode="driver" appearance="dark">
      <OfferSheet
        offer={options.offer}
        secondsRemaining={options.secondsRemaining}
        busy={options.busy ?? false}
        loading={options.loading}
        onAccept={() => undefined}
        onPass={() => undefined}
        onDismiss={() => undefined}
      />
    </TokenProvider>,
  );
}

function hasTestID(html: string, testID: string): boolean {
  return html.includes(`data-testid="${testID}"`);
}

function openingTag(html: string, testID: string): string {
  const match = new RegExp(`<[^>]*data-testid="${testID}"[^>]*>`).exec(html);
  expect(match?.[0], `missing tag for ${testID}`).toBeDefined();
  return match?.[0] ?? '';
}

const UNAVAILABLE_COPY = [
  'Offer expiry unavailable',
  'Pickup details unavailable',
  'Dropoff details unavailable',
  'ETA unavailable',
  'Amount unavailable',
];

describe('driver offer sheet snapshot rendering', () => {
  it('renders the full decision-ready offer with server fields and stable selectors', () => {
    const html = renderSheet({ offer: offerFrom(FULL_SNAPSHOT), secondsRemaining: 24 });
    for (const id of [
      'driver-offer',
      'driver-offer-countdown',
      'driver-offer-expiry',
      'driver-offer-pickup-area',
      'driver-offer-pickup-distance',
      'driver-offer-pickup-eta',
      'driver-offer-dropoff-area',
      'driver-offer-trip-distance',
      'driver-offer-trip-eta',
      'driver-offer-stops',
      'driver-offer-payout',
      'driver-offer-accept',
      'driver-offer-pass',
    ]) {
      expect(hasTestID(html, id), `missing ${id}`).toBe(true);
    }
    expect(html).toContain('Escazú area');
    expect(html).toContain('0.8 km away');
    expect(html).toContain('Pickup ETA 3 min');
    expect(html).toContain('San José centro area');
    expect(html).toContain('Trip 5.4 km');
    expect(html).toContain('Trip ETA 13 min');
    expect(html).toContain('2 stops');
    expect(html).toContain('Estimated earnings');
    expect(html).toContain('$10.54');
    expect(html).toContain('00:24');
    expect(html).toContain('100%');
    expect(html).not.toContain('driver-eta-unavailable');
    for (const copy of UNAVAILABLE_COPY) expect(html).not.toContain(copy);
    expect(html).not.toContain('driver-offer-dismiss');
  });

  it('keeps Accept/Pass accessible, enabled and 56px tall on the driver card', () => {
    const html = renderSheet({ offer: offerFrom(FULL_SNAPSHOT), secondsRemaining: 24 });
    const accept = openingTag(html, 'driver-offer-accept');
    const pass = openingTag(html, 'driver-offer-pass');
    expect(accept).toContain('aria-label="Accept"');
    expect(pass).toContain('aria-label="Pass"');
    expect(accept).toContain('role="button"');
    expect(pass).toContain('role="button"');
    expect(accept).toContain('data-disabled="false"');
    expect(pass).toContain('data-disabled="false"');
    expect(Number(accept.match(/data-style-min-height="([0-9.]+)"/)?.[1] ?? 0)).toBeGreaterThanOrEqual(56);
    expect(Number(pass.match(/data-style-min-height="([0-9.]+)"/)?.[1] ?? 0)).toBeGreaterThanOrEqual(56);
  });

  it('hides absent rows and never renders unavailable placeholders', () => {
    const html = renderSheet({ offer: offerFrom({ ride_id: 'ride-minimal' }) });
    expect(hasTestID(html, 'driver-offer')).toBe(true);
    for (const id of [
      'driver-offer-countdown',
      'driver-offer-expiry',
      'driver-offer-pickup-area',
      'driver-offer-pickup-distance',
      'driver-offer-pickup-eta',
      'driver-offer-dropoff-area',
      'driver-offer-trip-distance',
      'driver-offer-trip-eta',
      'driver-offer-stops',
      'driver-offer-payout',
    ]) {
      expect(hasTestID(html, id), `unexpected ${id}`).toBe(false);
    }
    for (const copy of UNAVAILABLE_COPY) expect(html).not.toContain(copy);
    expect(hasTestID(html, 'driver-offer-accept')).toBe(true);
    expect(hasTestID(html, 'driver-offer-pass')).toBe(true);
  });

  it('hides zero stops and a payout missing currency/exponent', () => {
    const html = renderSheet({
      offer: offerFrom({
        ...FULL_SNAPSHOT,
        stops_count: 0,
        payout_amount_minor: 1054,
        currency: undefined,
        minor_unit_exponent: 2,
      }),
    });
    expect(hasTestID(html, 'driver-offer-stops')).toBe(false);
    expect(hasTestID(html, 'driver-offer-payout')).toBe(false);
    expect(html).not.toContain('Amount unavailable');
  });

  it('renders an explicit Dismiss-only expired state', () => {
    const html = renderSheet({ offer: offerFrom(FULL_SNAPSHOT), secondsRemaining: 0 });
    expect(hasTestID(html, 'driver-offer-dismiss')).toBe(true);
    expect(openingTag(html, 'driver-offer-dismiss')).toContain('aria-label="Dismiss"');
    expect(hasTestID(html, 'driver-offer-accept')).toBe(false);
    expect(hasTestID(html, 'driver-offer-pass')).toBe(false);
    expect(html).toContain('Offer expired');
    expect(html).toContain('Ride offer expired.');
  });

  it('shows a loading skeleton without field rows or unavailable copy while initialising', () => {
    const html = renderSheet({
      offer: offerFrom(FULL_SNAPSHOT),
      secondsRemaining: 24,
      loading: true,
    });
    expect(html).toContain('aria-label="Loading offer details"');
    for (const id of [
      'driver-offer-expiry',
      'driver-offer-countdown',
      'driver-offer-pickup-area',
      'driver-offer-dropoff-area',
      'driver-offer-payout',
    ]) {
      expect(hasTestID(html, id)).toBe(false);
    }
    expect(openingTag(html, 'driver-offer-accept')).toContain('data-disabled="true"');
    expect(openingTag(html, 'driver-offer-pass')).toContain('data-disabled="true"');
    for (const copy of UNAVAILABLE_COPY) expect(html).not.toContain(copy);
  });

  it('marks busy actions disabled while retaining accessible labels', () => {
    const html = renderSheet({ offer: offerFrom(FULL_SNAPSHOT), secondsRemaining: 24, busy: true });
    const accept = openingTag(html, 'driver-offer-accept');
    expect(accept).toContain('aria-label="Accepting…"');
    expect(accept).toContain('data-disabled="true"');
  });

  it('never renders exact addresses, coordinates or a route preview before accept', () => {
    const offer = offerFrom({
      ...FULL_SNAPSHOT,
      pickup_address: 'Exact Pickup Street 123',
      dropoff_address: 'Exact Dropoff Avenue 456',
      pickup_lat: 9.9333,
      pickup_lng: -84.0833,
      dropoff_lat: 9.95,
      dropoff_lng: -84.05,
      pickup: { lat: 9.9333, lng: -84.0833 },
      dropoff: { lat: 9.95, lng: -84.05 },
      polyline: [{ lat: 9.9333, lng: -84.0833 }],
      stops: [
        {
          sequence: 1,
          kind: 'stop',
          lat: 9.94,
          lng: -84.06,
          address: 'Exact Hidden Stop',
          status: 'pending',
        },
      ],
    });
    const html = renderSheet({ offer, secondsRemaining: 24 });
    expect(html).not.toContain('Exact Pickup Street');
    expect(html).not.toContain('Exact Dropoff Avenue');
    expect(html).not.toContain('Exact Hidden Stop');
    expect(html).not.toContain('9.9333');
    expect(html).not.toContain('84.0833');
    expect(html).not.toContain('9.94');
    expect(html).not.toContain('route-source');
    expect(hasTestID(html, 'driver-route-retry')).toBe(false);
    expect(hasTestID(html, 'driver-route-banner')).toBe(false);
  });
});
