import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { TokenProvider } from '../src/theme/TokenProvider';
import { RideConfirmSheet } from '../src/components/RideConfirmSheet';
import type { RideConfirmSheetProps } from '../src/components/rideConfirm';

vi.mock('../src/icons/Icon', async () => {
  const React = await import('react');
  return {
    ICON_NAMES: ['alert-circle', 'check', 'refresh'],
    Icon: ({ name }: { name?: string }) =>
      React.createElement('span', { 'data-icon': name }),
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
  return { View, Text, Pressable, ScrollView, Platform: { OS: 'web' } };
});

const baseProps: RideConfirmSheetProps = {
  title: 'Review your ride',
  eyebrow: 'CONFIRM REQUEST',
  pickupLabel: 'Pickup',
  pickup: 'San José Central',
  dropoffLabel: 'Destination',
  dropoff: 'Escazú Village',
  stops: [
    { label: 'Stop 1', detail: 'E2E Transit Center' },
    { label: 'Stop 2' },
  ],
  stopsLabel: 'Stops',
  stopsEmptyLabel: 'No stops',
  routeSummary: '12.4 km · 18 min',
  routeSummaryLabel: 'Route summary',
  tierHeading: 'Vehicle',
  tierLabel: 'Standard',
  tierCaveat: 'Price tier only — dispatch does not guarantee this vehicle class.',
  breakdown: [
    { label: 'Base fare', value: '₡ 2,500' },
    { label: 'Total', value: '₡ 4,250' },
  ],
  totalLabel: 'Total',
  total: '₡ 4,250',
  totalNote: 'Quoted total from the server, not a charged final fare.',
  paymentHeading: 'Payment',
  paymentMethod: 'Visa ending in 4242',
  paymentDetail: 'Card · Expires 12/2030',
  submitLabel: 'Request ride',
  busyLabel: 'Requesting…',
  dismissLabel: 'Back',
  onConfirm: () => undefined,
  onDismiss: () => undefined,
  testIDPrefix: 'rider-request-confirm',
};

function renderSheet(overrides: Partial<RideConfirmSheetProps> = {}): string {
  return renderToStaticMarkup(
    <TokenProvider mode="rider" appearance="light">
      <RideConfirmSheet {...baseProps} {...overrides} />
    </TokenProvider>,
  );
}

function openTag(html: string, testID: string): string {
  const match = new RegExp(`<button[^>]*data-testid="${testID}"[^>]*>`).exec(html);
  expect(match?.[0], `missing button ${testID}`).toBeDefined();
  return match?.[0] ?? '';
}

describe('shared RideConfirmSheet', () => {
  it('renders all contract selectors, ordered stops, breakdown, tier caveat and total', () => {
    const html = renderSheet();
    for (const testID of [
      'rider-request-confirm',
      'rider-request-confirm-pickup',
      'rider-request-confirm-dropoff',
      'rider-request-confirm-stops',
      'rider-request-confirm-stop-0',
      'rider-request-confirm-stop-1',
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
    expect(html).toContain('Destination');
    expect(html).toContain('San José Central');
    expect(html).toContain('Escazú Village');
    expect(html).toContain('Stop 1');
    expect(html).toContain('E2E Transit Center');
    expect(html).toContain('Stop 2');
    expect(html).not.toContain('Stop 3');
    expect(html).toContain('12.4 km · 18 min');
    expect(html).toContain('Standard');
    expect(html).toContain('Price tier only — dispatch does not guarantee this vehicle class.');
    expect(html).toContain('Fare details');
    expect(html).toContain('₡ 4,250');
    expect(html).toContain('Visa ending in 4242');
    expect(html).toContain('Card · Expires 12/2030');
    expect(html).toContain('Request ride');
    expect(html).toContain('Back');
    expect(openTag(html, 'rider-request-confirm-submit')).toContain('data-disabled="false"');
  });

  it('collapses detailed fare rows until the rider expands Fare details', () => {
    const collapsed = renderSheet();
    expect(collapsed).toContain('Fare details');
    expect(collapsed).not.toContain('Base fare');

    const expanded = renderSheet({ breakdownExpanded: true });
    expect(expanded).toContain('Hide fare details');
    expect(expanded).toContain('Base fare');
    expect(expanded).toContain('₡ 2,500');
    expect(expanded).toContain('₡ 4,250');
  });

  it('shows explicit No stops and Cash payment copy', () => {
    const html = renderSheet({
      stops: [],
      routeSummary: undefined,
      paymentMethod: 'Cash',
      paymentDetail: 'Pay the driver directly. The app only records that payment was received.',
    });
    expect(html).toContain('No stops');
    expect(html).not.toContain('rider-request-confirm-stop-0');
    expect(html).not.toContain('Route summary');
    expect(html).toContain('Cash');
    expect(html).toContain('Pay the driver directly. The app only records that payment was received.');
    expect(html).not.toContain('No payment method');
  });

  it('keeps unknown prices honest instead of rendering a fabricated zero', () => {
    const html = renderSheet({
      breakdown: [{ label: 'Total', value: 'Price unavailable' }],
      total: 'Price unavailable',
    });
    expect(html).toContain('Price unavailable');
    expect(html).not.toContain('$0');
  });

  it('locks submit with stale/loading/busy states and exposes inline error', () => {
    const stale = renderSheet({ stale: true, onRefresh: () => undefined });
    expect(stale).toContain('Refresh');
    expect(openTag(stale, 'rider-request-confirm-submit')).toContain('data-disabled="true"');

    const busy = renderSheet({ busy: true });
    expect(busy).toContain('Requesting…');
    expect(openTag(busy, 'rider-request-confirm-submit')).toContain('data-disabled="true"');
    expect(openTag(busy, 'rider-request-confirm-submit')).toContain('data-busy="true"');
    expect(openTag(busy, 'rider-request-confirm-dismiss')).toContain('data-disabled="true"');

    const loading = renderSheet({ loading: true, loadingLabel: 'Loading quote…' });
    expect(loading).toContain('Loading quote…');
    expect(openTag(loading, 'rider-request-confirm-submit')).toContain('data-disabled="true"');

    const failed = renderSheet({ error: 'Route unavailable.' });
    expect(failed).toContain('data-testid="rider-request-confirm-error"');
    expect(failed).toContain('Route unavailable.');
  });

  it('supports explicit testID overrides without relying on a prefix', () => {
    const html = renderSheet({
      testIDPrefix: undefined,
      testIDs: {
        root: 'confirm-root',
        pickup: 'confirm-pickup',
        dropoff: 'confirm-dropoff',
        stops: 'confirm-stops',
        stopPrefix: 'confirm-stop-',
        tier: 'confirm-tier',
        payment: 'confirm-payment',
        total: 'confirm-total',
        submit: 'confirm-submit',
        dismiss: 'confirm-dismiss',
        error: 'confirm-error',
      },
      error: 'Try again.',
    });
    for (const testID of [
      'confirm-root',
      'confirm-pickup',
      'confirm-dropoff',
      'confirm-stops',
      'confirm-stop-0',
      'confirm-tier',
      'confirm-payment',
      'confirm-total',
      'confirm-submit',
      'confirm-dismiss',
      'confirm-error',
    ]) {
      expect(html, testID).toContain(`data-testid="${testID}"`);
    }
    expect(html).not.toContain('data-testid="undefined"');
  });
});
