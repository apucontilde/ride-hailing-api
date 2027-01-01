import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { CancellationPreviewView } from '@poc/ui';
import { receiptFrom } from '../src/core/receipt';
import type { RideSnapshot } from '../src/core/model';
import {
  CancellationSummary,
  DriverCancellationSuccessNotice,
  DriverRiderCancelledNotice,
} from '../src/features/cancel/CancellationSummary';
import { DriverCancelSheet } from '../src/features/cancel/DriverCancelSheet';
import { OnlineScreen } from '../src/features/online/OnlineScreen';
import { ReceiptScreen } from '../src/features/payment/ReceiptScreen';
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
    accessibilityLiveRegion?: string;
    accessibilityHint?: string;
    accessibilityRole?: string;
    accessibilityState?: Record<string, unknown>;
    disabled?: boolean;
    editable?: boolean;
    value?: string;
    placeholder?: string;
    helperText?: string;
  }
  const View = ({ children, testID, accessibilityLiveRegion }: MockProps) =>
    React.createElement('div', { 'data-testid': testID, 'aria-live': accessibilityLiveRegion }, children);
  const Text = ({ children, testID, accessibilityLiveRegion }: MockProps) =>
    React.createElement('span', { 'data-testid': testID, 'aria-live': accessibilityLiveRegion }, children);
  const Pressable = ({
    children,
    testID,
    accessibilityLabel,
    accessibilityHint,
    accessibilityRole,
    accessibilityState,
    disabled,
  }: MockProps) =>
    React.createElement(
      'button',
      {
        'data-testid': testID,
        'aria-label': accessibilityLabel,
        'aria-description': accessibilityHint,
        'role': accessibilityRole,
        'aria-checked': accessibilityState?.checked,
        'data-selected': accessibilityState?.selected ? 'true' : 'false',
        'data-disabled': disabled ? 'true' : 'false',
        disabled: Boolean(disabled),
      },
      children,
    );
  const TextInput = ({
    testID,
    accessibilityLabel,
    placeholder,
    value,
    editable,
  }: MockProps) =>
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

const PREVIEW: CancellationPreviewView = {
  rideId: 'ride-1',
  status: 'accepted',
  actor: 'driver',
  cancellable: true,
  options: [
    {
      reasonCode: 'driver_unavailable',
      label: 'Driver unavailable',
      faultParty: 'driver',
      chargeable: true,
      feeCents: 500,
      currency: 'USD',
      waiverReason: '',
    },
    {
      reasonCode: 'rider_no_show',
      label: 'Rider no-show',
      faultParty: 'rider',
      chargeable: false,
      feeCents: 0,
      currency: 'USD',
      waiverReason: 'free_window',
    },
  ],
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

describe('driver cancellation entry and sheet UI', () => {
  it('shows driver-cancel-open only on accepted/enroute and arrived trip stages', () => {
    const enroute = renderTrip({ onOpenCancel: () => undefined });
    expect(enroute).toContain('data-testid="driver-cancel-open"');
    expect(enroute).toContain('data-testid="driver-trip"');
    expect(enroute).toContain('data-testid="driver-trip-stage-enroute"');

    const arrived = renderTrip({ stage: 'arrived', onOpenCancel: () => undefined });
    expect(arrived).toContain('data-testid="driver-cancel-open"');
    expect(arrived).toContain('data-testid="driver-trip-start"');

    const inProgress = renderTrip({
      stage: 'in_progress',
      ride: { ...RIDE, status: 'in_progress' },
      onOpenCancel: () => undefined,
    });
    expect(inProgress).not.toContain('data-testid="driver-cancel-open"');
    expect(inProgress).toContain('data-testid="driver-trip-complete"');

    const noHandler = renderTrip();
    expect(noHandler).not.toContain('data-testid="driver-cancel-open"');
  });

  it('renders loading, preview-error, fee disclosure and selectors from the shared sheet', () => {
    const loading = renderToStaticMarkup(
      <DriverCancelSheet
        preview={undefined}
        loading
        selectedReasonCode={undefined}
        note=""
        submitting={false}
        nowMs={Date.parse('2026-12-28T15:00:00Z')}
        onRetryPreview={() => undefined}
        onSelectReason={() => undefined}
        onNoteChange={() => undefined}
        onConfirm={() => undefined}
        onDismiss={() => undefined}
      />,
    );
    expect(loading).toContain('data-testid="driver-cancel-sheet"');
    expect(loading).toContain('data-testid="driver-cancel-loading"');
    expect(loading).toContain('data-testid="driver-cancel-note"');
    expect(loading).not.toContain('data-testid="driver-cancel-fee"');
    expect(loading).toContain('data-testid="driver-cancel-confirm"');
    expect(loading).toContain('data-testid="driver-cancel-dismiss"');
    expect(loading).toContain('0/500');

    const previewError = renderToStaticMarkup(
      <DriverCancelSheet
        preview={undefined}
        loading={false}
        previewError="Could not load cancellation options"
        selectedReasonCode={undefined}
        note=""
        submitting={false}
        nowMs={0}
        onRetryPreview={() => undefined}
        onSelectReason={() => undefined}
        onNoteChange={() => undefined}
        onConfirm={() => undefined}
        onDismiss={() => undefined}
      />,
    );
    expect(previewError).toContain('data-testid="driver-cancel-error"');
    expect(previewError).toContain('Could not load cancellation options');

    const ready = renderToStaticMarkup(
      <DriverCancelSheet
        preview={PREVIEW}
        loading={false}
        selectedReasonCode="driver_unavailable"
        note="Flat tyre"
        submitting={false}
        submitError="ride can no longer be cancelled"
        nowMs={Date.parse('2026-12-28T15:00:00Z')}
        onRetryPreview={() => undefined}
        onSelectReason={() => undefined}
        onNoteChange={() => undefined}
        onConfirm={() => undefined}
        onDismiss={() => undefined}
      />,
    );
    expect(ready).toContain('data-testid="driver-cancel-reason-driver_unavailable"');
    expect(ready).toContain('data-testid="driver-cancel-reason-rider_no_show"');
    expect(ready).toContain('$5.00');
    expect(ready).toContain('Driver-fault fee may be assessed to your account.');
    expect(ready).toContain('data-testid="driver-cancel-error"');
    expect(ready).toContain('ride can no longer be cancelled');
    expect(ready).toContain('Flat tyre');
    expect(ready).not.toMatch(/rider will be charged/i);
  });

  it('renders success/waiver notice with server reason and fee copy', () => {
    const html = renderToStaticMarkup(
      <DriverCancellationSuccessNotice
        success={{
          rideId: 'ride-1',
          reasonCode: 'driver_unavailable',
          reasonLabel: 'Driver unavailable',
          feeCents: 500,
          currency: 'USD',
          faultParty: 'driver',
        }}
      />,
    );
    expect(html).toContain('data-testid="driver-cancel-success"');
    expect(html).toContain('Driver unavailable');
    expect(html).toContain('$5.00');
    expect(html).toContain('Fault: Driver');

    const waived = renderToStaticMarkup(
      <DriverCancellationSuccessNotice
        success={{
          rideId: 'ride-2',
          reasonLabel: 'Rider cancelled',
          feeCents: 0,
          currency: 'USD',
          waiverReason: 'free_window',
        }}
      />,
    );
    expect(waived).toContain('Free cancellation window');
    expect(waived).not.toContain('$');
  });
});

describe('driver receipt and history cancellation rendering', () => {
  it('renders a driver-safe cancellation section on the receipt without payment/tip leaks', () => {
    const receipt = receiptFrom({
      receipt: {
        payment: {
          payment_id: 'ride-payment-secret',
          status: 'paid',
          amount_cents: 0,
          net_cents: 0,
          currency: 'USD',
        },
        breakdown: {
          currency: 'USD',
          minor_unit_exponent: 2,
          base_fare_minor: 0,
          distance_fare_minor: 0,
          time_fare_minor: 0,
          subtotal_minor: 0,
          tax_minor: 0,
          fees_minor: 0,
          discount_minor: 0,
          total_minor: 0,
          tip_minor: 0,
          grand_total_minor: 0,
          lines: [],
        },
        cancellation: {
          cancelled_by: 'driver',
          reason_code: 'driver_unavailable',
          reason_label: 'Driver unavailable',
          note: 'Flat tyre',
          fee_cents: 500,
          currency: 'USD',
          waiver_reason: '',
          fault_party: 'driver',
          payment: {
            payment_id: 'cancel-payment-secret',
            status: 'captured',
            amount_cents: 500,
          },
          tip_cents: 777,
          payment_method_id: 'pm-secret',
        },
      },
    });
    const html = renderToStaticMarkup(
      <ReceiptScreen
        receipt={receipt}
        earnings={null}
        paymentStatus={null}
        busy={false}
        ratingBusy={false}
        onRetry={() => undefined}
        onSubmitRating={() => Promise.resolve(true)}
        onDone={() => undefined}
      />,
    );
    expect(html).toContain('data-testid="driver-receipt-cancellation"');
    expect(html).toContain('data-testid="driver-receipt-cancel-fee"');
    expect(html).toContain('Driver unavailable');
    expect(html).toContain('$5.00');
    expect(html).toContain('Flat tyre');
    expect(html).toContain('Fault');
    expect(html).not.toContain('ride-payment-secret');
    expect(html).not.toContain('cancel-payment-secret');
    expect(html).not.toContain('pm-secret');
    expect(html).not.toContain('777');
  });

  it('renders the rider-cancelled notice on Online & offers with actor, reason and Continue only', () => {
    const html = renderToStaticMarkup(
      <OnlineScreen
        online
        busy={false}
        connection="open"
        route={{ status: 'ready', polyline: [] } as never}
        nearPickup={false}
        riderCancelledNotice={{
          rideId: 'ride-1',
          reasonLabel: 'Rider changed plans',
          createdAtMs: 1_000,
        }}
        onContinueAfterRiderCancelled={() => undefined}
        onToggle={() => undefined}
        onRetryRoute={() => undefined}
      />,
    );
    expect(html).toContain('data-testid="driver-rider-cancelled-notice"');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('Rider cancelled the ride');
    expect(html).toContain('data-testid="driver-rider-cancelled-reason"');
    expect(html).toContain('Rider changed plans');
    expect(html).toContain('data-testid="driver-rider-cancelled-continue"');
    expect(html).toContain('Continue');
    // The notice is non-blocking: the online toggle and offers surface stay rendered.
    expect(html).toContain('data-testid="driver-online-toggle"');
    expect(html).not.toMatch(/payment|tip|fee|personal note/i);

    const generic = renderToStaticMarkup(
      <DriverRiderCancelledNotice
        notice={{}}
        onContinue={() => undefined}
      />,
    );
    expect(generic).toContain('Rider cancelled the ride');
    expect(generic).not.toContain('data-testid="driver-rider-cancelled-reason"');
    expect(generic).toContain('data-testid="driver-rider-cancelled-continue"');

    // Driver-initiated success keeps its own unchanged notice.
    const success = renderToStaticMarkup(
      <DriverCancellationSuccessNotice
        success={{ rideId: 'ride-1', reasonLabel: 'Driver unavailable' }}
      />,
    );
    expect(success).toContain('data-testid="driver-cancel-success"');
    expect(success).not.toContain('driver-rider-cancelled-notice');
  });

  it('renders the history cancellation section with driver-history-cancel-fee', () => {
    const html = renderToStaticMarkup(
      <CancellationSummary
        snapshot={{
          cancelledBy: 'driver',
          reasonCode: 'driver_unavailable',
          reasonLabel: 'Driver unavailable',
          feeCents: 500,
          currency: 'USD',
          waiverReason: '',
          faultParty: 'driver',
          note: 'Flat tyre',
        }}
        currency="USD"
        exponent={2}
        testID="driver-history-cancellation"
        feeTestID="driver-history-cancel-fee"
      />,
    );
    expect(html).toContain('data-testid="driver-history-cancellation"');
    expect(html).toContain('data-testid="driver-history-cancel-fee"');
    expect(html).toContain('Driver unavailable');
    expect(html).toContain('$5.00');
    expect(html).toContain('Fault');
    expect(html).toContain('Flat tyre');
    expect(html).not.toMatch(/payment summary|payment-method|rider tip/i);
  });
});
