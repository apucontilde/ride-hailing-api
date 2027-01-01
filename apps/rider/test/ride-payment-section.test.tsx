import * as ReactRuntime from 'react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ModelRide } from '@ride-hailing/api-client';
import { TokenProvider } from '@poc/ui';
import { RidePaymentSection, type RidePaymentSectionProps } from '../src/features/payments/RidePaymentSection';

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

const NOOP = () => undefined;

type RideOverrides = Partial<Omit<ModelRide, 'payment_method_type'>> & {
  readonly payment_method_type?: unknown;
};

function ride(overrides: RideOverrides = {}): ModelRide {
  return {
    id: 'ride-1',
    status: 'completed',
    payment_status: 'pending',
    payment_method_type: 'cash',
    ...overrides,
  } as ModelRide;
}

function renderSection(overrides: Partial<RidePaymentSectionProps> = {}): string {
  const props: RidePaymentSectionProps = {
    ride: ride(),
    status: 'completed',
    methods: [],
    methodsLoading: false,
    methodsError: undefined,
    onRetryMethods: NOOP,
    busy: false,
    error: undefined,
    errorKind: undefined,
    retryNonRetryable: false,
    onChangePaymentMethod: NOOP,
    onRetryPayment: NOOP,
    ...overrides,
  };
  return renderToStaticMarkup(
    createElement(
      TokenProvider,
      {
        mode: 'rider',
        appearance: 'light',
        children: createElement(RidePaymentSection, props),
      },
    ),
  );
}

describe('rider RidePaymentSection Cash and completion states', () => {
  it('renders completed Cash pending with supporting copy, refresh and no retry/change action', () => {
    const html = renderSection({ onRefresh: NOOP });
    expect(html).toContain('Cash');
    expect(html).toContain('Payment pending');
    expect(html).toContain('Pay the driver directly. The driver confirms receipt in their app.');
    expect(html).toContain('data-testid="rider-ride-payment-refresh"');
    expect(html).not.toContain('data-testid="rider-ride-payment-retry"');
    expect(html).not.toContain('Attempt payment');
    expect(html).not.toContain('data-testid="rider-ride-payment-change"');
    expect(html).not.toContain('No payment method');
  });

  it('shows the honest reported line while completed Cash pending with cash_payment_reported_at', () => {
    const html = renderSection({
      ride: ride({ cash_payment_reported_at: '2027-01-01T10:00:00Z' }),
      status: 'completed',
      onRefresh: NOOP,
    });
    expect(html).toContain('Payment pending');
    expect(html).toContain('data-testid="rider-ride-payment-reported"');
    expect(html).toContain('You reported paying the driver — waiting for driver confirmation.');
    expect(html).not.toContain('Payment received');
    const paidHtml = renderSection({
      ride: ride({
        payment_status: 'paid',
        cash_payment_reported_at: '2027-01-01T10:00:00Z',
      }),
      status: 'completed',
    });
    expect(paidHtml).toContain('Payment received');
    expect(paidHtml).not.toContain('rider-ride-payment-reported');
  });

  it('renders completed Cash paid as Payment received', () => {
    const html = renderSection({
      ride: ride({ payment_status: 'paid' }),
      status: 'completed',
    });
    expect(html).toContain('Payment received');
    expect(html).not.toContain('Payment pending');
    expect(html).not.toContain('data-testid="rider-ride-payment-retry"');
    expect(html).not.toContain('data-testid="rider-ride-payment-change"');
  });

  it('keeps card labels/retry on completed non-paid card rides and hides Cash 503 retry copy', () => {
    const cardHtml = renderSection({
      ride: ride({
        payment_status: 'failed',
        payment_method_type: 'card',
        payment_method_id: 'pm-1',
        payment_failure_reason: 'card_declined',
      }),
      status: 'completed',
      methods: [{
        id: 'pm-1',
        methodType: 'card',
        brand: 'visa',
        last4: '4242',
        expMonth: 12,
        expYear: 2030,
        createdAt: 't',
        isDefault: true,
      }],
      errorKind: 'retry',
      retryNonRetryable: true,
      error: 'No payment processor is configured.',
    });
    expect(cardHtml).toContain('Visa ending in 4242');
    expect(cardHtml).toContain('Card declined');
    expect(cardHtml).toContain('data-testid="rider-ride-payment-retry"');
    expect(cardHtml).toContain('Retry payment');
    expect(cardHtml).toContain('data-testid="rider-ride-payment-unavailable"');
    expect(cardHtml).not.toContain('data-testid="rider-ride-payment-change"');

    const completedChangeConflict = renderSection({
      ride: ride({ payment_status: 'pending', payment_method_type: 'card', payment_method_id: 'pm-1' }),
      status: 'completed',
      errorKind: 'change',
      error: 'payment method can no longer be changed',
      onRetryChangePaymentMethod: NOOP,
    });
    expect(completedChangeConflict).not.toContain('data-testid="rider-ride-payment-change-retry"');

    const cashErrorHtml = renderSection({
      errorKind: 'retry',
      retryNonRetryable: true,
      error: 'No payment processor is configured.',
    });
    expect(cashErrorHtml).not.toContain('data-testid="rider-ride-payment-unavailable"');
    expect(cashErrorHtml).not.toContain('data-testid="rider-ride-payment-retry"');
    expect(cashErrorHtml).not.toContain('No payment processor is configured.');
  });

  it('keeps Cash selectable and visible in the ride picker while methods load or fail', () => {
    const loadingHtml = renderSection({
      ride: ride({
        status: 'in_progress',
        payment_status: 'pending',
        payment_method_type: 'card',
        payment_method_id: 'pm-1',
      }),
      status: 'in_progress',
      methodsLoading: true,
      initialPickerOpen: true,
    });
    expect(loadingHtml).toContain('data-testid="rider-ride-payment-option-cash"');
    expect(loadingHtml).toContain('Pay the driver directly. The app only records that payment was received.');
    expect(loadingHtml).toContain('Loading payment methods…');
    expect(loadingHtml).not.toContain('rider-ride-payment-option-none');
    expect(loadingHtml).not.toContain('No payment method');

    const errorHtml = renderSection({
      ride: ride({
        status: 'in_progress',
        payment_status: 'pending',
        payment_method_type: 'card',
        payment_method_id: 'pm-1',
      }),
      status: 'in_progress',
      methodsError: 'Payment methods unavailable.',
      initialPickerOpen: true,
    });
    expect(errorHtml).toContain('data-testid="rider-ride-payment-option-cash"');
    expect(errorHtml).toContain('Payment methods unavailable.');
    expect(errorHtml).toContain('Retry');
    expect(errorHtml).not.toContain('rider-ride-payment-option-none');
  });

  it('renders active Cash payment as one compact row and hides the long supporting sentence', () => {
    const html = renderSection({
      ride: ride({ status: 'in_progress', payment_status: 'pending', payment_method_type: 'cash' }),
      status: 'in_progress',
      onRefresh: NOOP,
    });
    expect(html).toContain('data-testid="rider-ride-payment-summary"');
    expect(html).toContain('data-testid="rider-ride-payment-method"');
    expect(html).toContain('aria-label="Payment method: Cash"');
    expect(html).toContain('data-testid="rider-ride-payment-status"');
    expect(html).toContain('aria-label="Payment status: Payment pending"');
    expect(html).toContain('Payment pending');
    expect(html).toContain('data-testid="rider-ride-payment-refresh"');
    expect(html).toContain('data-testid="rider-ride-payment-change"');
    expect(html).not.toContain('Payment method</span>');
    expect(html).not.toContain('Payment status</span>');
    expect(html).not.toContain('Pay the driver directly. The app only records that payment was received.');
  });

  it('keeps the long Cash supporting sentence on the completed receipt section', () => {
    const html = renderSection({ status: 'completed' });
    expect(html).toContain('Pay the driver directly. The driver confirms receipt in their app.');
    expect(html).toContain('Payment method');
    expect(html).toContain('Payment status');
  });

  it('uses unknown fallback for missing/malformed method type and never infers Cash', () => {
    const html = renderSection({
      ride: ride({ payment_status: 'paid', payment_method_type: 'CASH' }),
      status: 'completed',
    });
    expect(html).toContain('Payment method');
    expect(html).not.toContain('Payment received');
    expect(html).not.toContain('Cash');
  });
});
