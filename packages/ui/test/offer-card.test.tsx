import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { TokenProvider } from '../src/theme/TokenProvider';
import { OfferCard } from '../src/components/OfferCard';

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
  return {
    View,
    Text,
    Pressable,
    Platform: { OS: 'web' },
  };
});

function renderCard(
  props: React.ComponentProps<typeof OfferCard>,
  mode: 'rider' | 'driver' = 'driver',
): string {
  return renderToStaticMarkup(
    <TokenProvider mode={mode} appearance={mode === 'driver' ? 'dark' : 'light'}>
      <OfferCard {...props} />
    </TokenProvider>,
  );
}

function openingTag(html: string, testID: string): string {
  const match = new RegExp(`<[^>]*data-testid="${testID}"[^>]*>`).exec(html);
  expect(match?.[0], `missing tag for ${testID}`).toBeDefined();
  return match?.[0] ?? '';
}

const TEST_IDS = {
  testID: 'shared-offer',
  countdownTestID: 'shared-offer-countdown',
  expiryTestID: 'shared-offer-expiry',
  pickupAreaTestID: 'shared-offer-pickup-area',
  pickupDistanceTestID: 'shared-offer-pickup-distance',
  pickupEtaTestID: 'shared-offer-pickup-eta',
  dropoffAreaTestID: 'shared-offer-dropoff-area',
  tripDistanceTestID: 'shared-offer-trip-distance',
  tripEtaTestID: 'shared-offer-trip-eta',
  stopsTestID: 'shared-offer-stops',
  payoutTestID: 'shared-offer-payout',
  passTestID: 'shared-offer-pass',
  acceptTestID: 'shared-offer-accept',
  dismissTestID: 'shared-offer-dismiss',
};

const UNAVAILABLE_COPY = [
  'Offer expiry unavailable',
  'Pickup details unavailable',
  'Dropoff details unavailable',
  'ETA unavailable',
  'Amount unavailable',
];

const FULL_ARGS: React.ComponentProps<typeof OfferCard> = {
  ...TEST_IDS,
  pickupArea: 'Escazú area',
  pickupDistance: '0.8 km away',
  pickupEta: '3 min',
  dropoffArea: 'San José centro',
  tripDistance: '5.4 km',
  tripEta: '13 min',
  stopsLabel: '2 stops',
  payout: '$10.54',
  countdownLabel: '00:24',
  secondsRemaining: 24,
  totalSeconds: 30,
};

describe('shared OfferCard primitive', () => {
  it('renders optional snapshot rows and collapses absent ones without placeholders', () => {
    const html = renderCard(FULL_ARGS);
    for (const id of Object.values(TEST_IDS)) {
      if (id === TEST_IDS.dismissTestID) continue;
      expect(html).toContain(`data-testid="${id}"`);
    }
    expect(html).toContain('Escazú area');
    expect(html).toContain('Pickup ETA 3 min');
    expect(html).toContain('Trip 5.4 km');
    expect(html).toContain('Trip ETA 13 min');
    expect(html).toContain('2 stops');
    expect(html).toContain('Estimated earnings');
    expect(html).toContain('$10.54');
    expect(html).not.toContain('driver-offer');

    const minimal = renderCard({ ...TEST_IDS, loading: false });
    expect(minimal).toContain('data-testid="shared-offer"');
    for (const id of [
      TEST_IDS.countdownTestID,
      TEST_IDS.expiryTestID,
      TEST_IDS.pickupAreaTestID,
      TEST_IDS.dropoffAreaTestID,
      TEST_IDS.stopsTestID,
      TEST_IDS.payoutTestID,
    ]) {
      expect(minimal).not.toContain(`data-testid="${id}"`);
    }
    for (const copy of UNAVAILABLE_COPY) expect(minimal).not.toContain(copy);
    expect(minimal).toContain('data-testid="shared-offer-accept"');
    expect(minimal).toContain('data-testid="shared-offer-pass"');
  });

  it('hides the expiry row when no valid server expiry exists and shows Dismiss-only at 0', () => {
    const noExpiryArgs = { ...FULL_ARGS, secondsRemaining: undefined, totalSeconds: undefined };
    const hidden = renderCard(noExpiryArgs);
    expect(hidden).not.toContain('data-testid="shared-offer-expiry"');
    expect(hidden).not.toContain('data-testid="shared-offer-countdown"');

    const expired = renderCard({ ...FULL_ARGS, secondsRemaining: 0, countdownLabel: '00:00' });
    expect(expired).toContain('data-testid="shared-offer-dismiss"');
    expect(expired).not.toContain('data-testid="shared-offer-accept"');
    expect(expired).not.toContain('data-testid="shared-offer-pass"');
    expect(expired).toContain('Offer expired');
    expect(openingTag(expired, 'shared-offer-dismiss')).toContain('aria-label="Dismiss"');
  });

  it('shows an accessible skeleton while loading and nothing unavailable', () => {
    const html = renderCard({ ...FULL_ARGS, loading: true });
    expect(html).toContain('aria-label="Loading offer details"');
    for (const id of [
      TEST_IDS.expiryTestID,
      TEST_IDS.countdownTestID,
      TEST_IDS.pickupAreaTestID,
      TEST_IDS.dropoffAreaTestID,
      TEST_IDS.payoutTestID,
    ]) {
      expect(html).not.toContain(`data-testid="${id}"`);
    }
    expect(openingTag(html, 'shared-offer-accept')).toContain('data-disabled="true"');
    expect(openingTag(html, 'shared-offer-pass')).toContain('data-disabled="true"');
    for (const copy of UNAVAILABLE_COPY) expect(html).not.toContain(copy);
  });

  it('keeps accessible actions and 48px rider / 56px driver targets', () => {
    for (const [mode, minTarget] of [['rider', 48], ['driver', 56]] as const) {
      const html = renderCard(FULL_ARGS, mode);
      for (const [id, label] of [
        ['shared-offer-accept', 'Accept'],
        ['shared-offer-pass', 'Pass'],
      ] as const) {
        const tag = openingTag(html, id);
        expect(tag).toContain(`aria-label="${label}"`);
        expect(tag).toContain('role="button"');
        expect(Number(tag.match(/data-style-min-height="([0-9.]+)"/)?.[1] ?? 0)).toBeGreaterThanOrEqual(minTarget);
      }

      const expired = renderCard({ ...FULL_ARGS, secondsRemaining: 0 }, mode);
      const dismiss = openingTag(expired, 'shared-offer-dismiss');
      expect(dismiss).toContain('aria-label="Dismiss"');
      expect(Number(dismiss.match(/data-style-min-height="([0-9.]+)"/)?.[1] ?? 0)).toBeGreaterThanOrEqual(minTarget);
    }
  });
});
