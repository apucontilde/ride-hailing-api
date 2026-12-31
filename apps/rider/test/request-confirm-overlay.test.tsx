import { readFileSync } from 'node:fs';
import { URL as NodeURL, fileURLToPath } from 'node:url';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { TokenProvider } from '@poc/ui';
import { RequestConfirmOverlay } from '../src/features/home/RequestConfirmOverlay';
import { buildRequestConfirmationSnapshot } from '../src/features/home/requestConfirmation';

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

vi.mock('react-native', async () => {
  const React = await import('react');
  interface MockProps {
    children?: import('react').ReactNode;
    testID?: string;
    accessibilityLabel?: string;
    accessibilityLiveRegion?: string;
    accessibilityState?: { selected?: boolean; disabled?: boolean; busy?: boolean };
    disabled?: boolean;
  }
  const View = ({ children, testID, accessibilityLabel }: MockProps) =>
    React.createElement('div', { 'data-testid': testID, 'aria-label': accessibilityLabel }, children);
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
        'data-disabled': disabled || accessibilityState?.disabled ? 'true' : 'false',
        'data-busy': accessibilityState?.busy ? 'true' : 'false',
        disabled: Boolean(disabled),
      },
      children,
    );
  const ScrollView = ({ children, testID }: MockProps) =>
    React.createElement('div', { 'data-testid': testID, 'data-scroll': 'true' }, children);
  const KeyboardAvoidingView = ({ children, testID }: MockProps) =>
    React.createElement('div', { 'data-testid': testID }, children);
  return {
    View,
    Text,
    Pressable,
    ScrollView,
    KeyboardAvoidingView,
    Platform: { OS: 'web' },
    useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1, scale: 1 }),
    BackHandler: {
      addEventListener: () => ({ remove: () => undefined }),
    },
  };
});

function makeSnapshot() {
  return buildRequestConfirmationSnapshot({
    pickup: { lat: 40.7128, lng: -74.006, label: 'Pickup Plaza' },
    dropoff: { lat: 40.758, lng: -73.9855, label: 'Destination Plaza' },
    stops: [{ lat: 40.73, lng: -73.99, label: 'Transit Center' }],
    selectedTier: 'sedan',
    estimates: [
      {
        vehicle_type: 'sedan',
        base_fare: 2.5,
        distance_fare: 3.71,
        time_fare: 0.9,
        total: 7.11,
        currency: 'USD',
      },
    ],
    currency: 'USD',
    routeState: { status: 'ready', coordinates: [] },
    totalDistanceM: 2094,
    totalDurationS: 190,
    paymentMethods: [],
    paymentSelection: { kind: 'auto' },
    loading: false,
  })!;
}

function renderOverlay(overrides: Partial<React.ComponentProps<typeof RequestConfirmOverlay>> = {}) {
  const snapshot = makeSnapshot();
  return renderToStaticMarkup(
    <TokenProvider mode="rider" appearance="light">
      <RequestConfirmOverlay
        snapshot={snapshot}
        stale={false}
        busy={false}
        onConfirm={() => undefined}
        onDismiss={() => undefined}
        onRefresh={() => undefined}
        {...overrides}
      />
    </TokenProvider>,
  );
}

function openTag(html: string, testID: string): string {
  const match = new RegExp(`<button[^>]*data-testid="${testID}"[^>]*>`).exec(html);
  expect(match?.[0], `missing button ${testID}`).toBeDefined();
  return match?.[0] ?? '';
}

describe('rider RequestConfirmOverlay composition', () => {
  it('renders the locked review copy and contract selectors over the shared primitive', () => {
    const html = renderOverlay();
    for (const testID of [
      'rider-request-confirm',
      'rider-request-confirm-pickup',
      'rider-request-confirm-dropoff',
      'rider-request-confirm-stops',
      'rider-request-confirm-stop-0',
      'rider-request-confirm-tier',
      'rider-request-confirm-payment',
      'rider-request-confirm-total',
      'rider-request-confirm-submit',
      'rider-request-confirm-dismiss',
    ]) {
      expect(html, testID).toContain(`data-testid="${testID}"`);
    }
    expect(html).toContain('Review your ride');
    expect(html).toContain('CONFIRM REQUEST');
    expect(html).toContain('Request ride');
    expect(html).toContain('Back');
    expect(html).toContain('Pickup Plaza');
    expect(html).toContain('Destination Plaza');
    expect(html).toContain('Stop 1');
    expect(html).toContain('Transit Center');
    expect(html).toContain('sedan');
    expect(html).toContain('Price tier only — dispatch does not guarantee this vehicle class.');
    expect(html).toContain('Cash');
    expect(html).toContain(
      'Pay the driver directly. The app only records that payment was received.',
    );
    expect(html).not.toContain('No payment method');
    expect(html).toContain('$7.11');
    expect(html).toContain('2.1 km · 4 min');
  });

  it('disables submit when stale/busy and shows inline public errors', () => {
    const stale = renderOverlay({ stale: true });
    expect(stale).toContain('Refresh');
    expect(openTag(stale, 'rider-request-confirm-submit')).toContain('data-disabled="true"');

    const busy = renderOverlay({ busy: true });
    expect(busy).toContain('Requesting…');
    expect(openTag(busy, 'rider-request-confirm-submit')).toContain('data-disabled="true"');

    const failed = renderOverlay({ error: 'route unavailable' });
    expect(failed).toContain('data-testid="rider-request-confirm-error"');
    expect(failed).toContain('route unavailable');
  });

  it('renders saved method label/detail in the confirmation payment section', () => {
    const snapshot = buildRequestConfirmationSnapshot({
      pickup: { lat: 40.7128, lng: -74.006, label: 'Pickup Plaza' },
      dropoff: { lat: 40.758, lng: -73.9855, label: 'Destination Plaza' },
      stops: [],
      selectedTier: 'sedan',
      estimates: [
        {
          vehicle_type: 'sedan',
          total: 7.11,
          currency: 'USD',
        },
      ],
      currency: 'USD',
      routeState: { status: 'ready', coordinates: [] },
      totalDistanceM: 2094,
      totalDurationS: 190,
      paymentMethods: [{
        id: 'pm-1',
        methodType: 'card',
        brand: 'visa',
        last4: '4242',
        expMonth: 12,
        expYear: 2030,
        createdAt: 't',
        isDefault: true,
      }],
      paymentSelection: { kind: 'auto' },
      loading: false,
    });
    expect(snapshot).toBeDefined();
    const html = renderOverlay({ snapshot: snapshot! });
    expect(html).toContain('Visa ending in 4242');
    expect(html).toContain('Card · Expires 12/2030');
    expect(html).not.toContain('No payment method');
  });

  it('constrains the confirmation sheet through the KAV instead of full window height', () => {
    const source = readFileSync(
      fileURLToPath(new NodeURL('../src/features/home/RequestConfirmOverlay.tsx', import.meta.url)),
      'utf8',
    );
    expect(source).not.toContain('useWindowDimensions');
    expect(source).not.toContain('maxHeight={maxHeight}');
    expect(source).toContain("maxHeight: '94%'");
    expect(source).toContain('flexShrink: 1');
    expect(source).toContain('minHeight: 0');
  });
});
