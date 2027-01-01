import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { HandlerRideReceiptResponse } from '@ride-hailing/api-client';
import { TokenProvider } from '@poc/ui';
import ReceiptScreen from '../src/features/ride/ReceiptScreen';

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
    accessibilityState?: { selected?: boolean; disabled?: boolean };
    disabled?: boolean;
    editable?: boolean;
    value?: string;
    placeholder?: string;
  }
  const View = ({ children, testID }: MockProps) =>
    React.createElement('div', { 'data-testid': testID }, children);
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
    accessibilityHint,
    accessibilityState,
    disabled,
  }: MockProps) =>
    React.createElement(
      'button',
      {
        'data-testid': testID,
        'aria-label': accessibilityLabel,
        'aria-description': accessibilityHint,
        'data-selected': accessibilityState?.selected ? 'true' : 'false',
        'data-disabled': disabled ? 'true' : 'false',
        disabled: Boolean(disabled),
      },
      children,
    );
  const TextInput = ({ testID, accessibilityLabel, placeholder, value, editable }: MockProps) =>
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
    useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1, scale: 1 }),
  };
});

function receipt(overrides: Partial<NonNullable<HandlerRideReceiptResponse['receipt']>> = {}): HandlerRideReceiptResponse {
  return {
    receipt: {
      currency: 'USD',
      region_id: 'cr-sj',
      surge_multiplier: 1.1,
      grade_uplift_pct: 0.05,
      breakdown: {
        currency: 'USD',
        minor_unit_exponent: 2,
        base_fare_minor: 500,
        distance_fare_minor: 750,
        time_fare_minor: 378,
        subtotal_minor: 1628,
        tax_minor: 163,
        tax_added_minor: 163,
        tax_included_minor: 0,
        fees_minor: 50,
        discount_minor: 100,
        total_minor: 1741,
        tip_minor: 250,
        grand_total_minor: 1991,
        lines: [
          {
            code: 'vat',
            name: 'VAT',
            kind: 'tax',
            jurisdiction: 'CR',
            currency: 'USD',
            rate_type: 'percentage_bps',
            rate_bps: 1000,
            fixed_minor: 0,
            taxable_base: 'subtotal',
            inclusive: false,
            rounding_mode: 'half_up',
            amount_minor: 163,
          },
          {
            code: 'platform_fee',
            name: 'Platform fee',
            kind: 'fee',
            jurisdiction: 'CR',
            currency: 'USD',
            rate_type: 'fixed_minor',
            rate_bps: 0,
            fixed_minor: 50,
            taxable_base: 'subtotal',
            inclusive: false,
            rounding_mode: 'half_up',
            amount_minor: 50,
          },
        ],
      },
      payment: {
        payment_id: 'payment-1',
        status: 'partially_refunded',
        amount_cents: 1991,
        captured_cents: 1991,
        refunded_cents: 500,
        chargeback_cents: 0,
        adjustment_cents: 0,
        net_cents: 1491,
        currency: 'USD',
      },
      ...overrides,
    },
  };
}

function renderReceipt(element: React.ReactElement): string {
  return renderToStaticMarkup(
    <TokenProvider mode="rider" appearance="light">
      {element}
    </TokenProvider>,
  );
}

const baseProps = {
  rideId: 'ride-1',
  receiptError: undefined,
  ratingOpen: false,
  ratingBusy: false,
  ratingError: undefined,
  ratedScore: undefined,
  onRate: () => undefined,
  onSubmitRating: () => Promise.resolve(true),
  onDone: () => undefined,
};

describe('rider ReceiptScreen', () => {
  it('renders the expanded breakdown rows and owner-rider payment summary', () => {
    const html = renderReceipt(<ReceiptScreen {...baseProps} receipt={receipt()} />);

    for (const testID of [
      'rider-receipt',
      'rider-receipt-total',
      'rider-receipt-base',
      'rider-receipt-distance',
      'rider-receipt-time',
      'rider-receipt-subtotal',
      'rider-receipt-tax',
      'rider-receipt-tax-vat',
      'rider-receipt-fees',
      'rider-receipt-fee-platform_fee',
      'rider-receipt-discount',
      'rider-receipt-tip',
      'rider-receipt-fare-total',
      'rider-receipt-grand-total',
      'rider-receipt-payment-summary',
      'rider-receipt-payment-method',
      'rider-receipt-payment-status',
      'rider-receipt-payment-amount',
      'rider-receipt-payment-captured',
      'rider-receipt-payment-refunded',
      'rider-receipt-payment-chargeback',
      'rider-receipt-payment-adjustment',
      'rider-receipt-payment-net',
      'rider-receipt-rate',
      'rider-receipt-done',
    ]) {
      expect(html, `missing ${testID}`).toContain(`data-testid="${testID}"`);
    }
    expect(html).toContain('$19.91');
    expect(html).toContain('$17.41');
    expect(html).toContain('Partially refunded');
    expect(html).toContain('$5.00');
    expect(html).toContain('$14.91');
    expect(html).toContain('Added to total');
  });

  it('renders Cash payment received/pending copy from receipt.payment method type and refresh', () => {
    const cashPaid = renderReceipt(
      <ReceiptScreen
        {...baseProps}
        receipt={receipt({
          payment: {
            payment_id: 'payment-cash',
            status: 'paid',
            payment_method_type: 'cash',
            amount_cents: 1991,
            captured_cents: 1991,
            refunded_cents: 0,
            chargeback_cents: 0,
            adjustment_cents: 0,
            net_cents: 1991,
            currency: 'USD',
          } as never,
        })}
        onRefreshPayment={() => undefined}
      />,
    );
    expect(cashPaid).toContain('Cash');
    expect(cashPaid).toContain('Payment received');
    expect(cashPaid).toContain('data-testid="rider-receipt-payment-method"');
    expect(cashPaid).toContain('data-testid="rider-receipt-payment-refresh"');
    expect(cashPaid).not.toContain('>Paid<');

    const cashPending = renderReceipt(
      <ReceiptScreen
        {...baseProps}
        receipt={receipt({
          payment: {
            payment_id: 'payment-cash',
            status: 'pending',
            payment_method_type: 'cash',
            amount_cents: 1991,
            captured_cents: 0,
            refunded_cents: 0,
            chargeback_cents: 0,
            adjustment_cents: 0,
            net_cents: 0,
            currency: 'USD',
          } as never,
        })}
      />,
    );
    expect(cashPending).toContain('Cash');
    expect(cashPending).toContain('Payment pending');

    const invalidType = renderReceipt(
      <ReceiptScreen
        {...baseProps}
        receipt={receipt({
          payment: {
            payment_id: 'payment-legacy',
            status: 'paid',
            payment_method_type: 'CASH',
            amount_cents: 1991,
            captured_cents: 1991,
            refunded_cents: 0,
            chargeback_cents: 0,
            adjustment_cents: 0,
            net_cents: 1991,
            currency: 'USD',
          } as never,
        })}
      />,
    );
    expect(invalidType).toContain('Payment method');
    expect(invalidType).not.toContain('Payment received');
  });

  it('omits the payment summary when receipt.payment is absent', () => {
    const withoutPayment = receipt();
    delete withoutPayment.receipt?.payment;
    const html = renderReceipt(<ReceiptScreen {...baseProps} receipt={withoutPayment} />);

    expect(html).not.toContain('rider-receipt-payment-summary');
    expect(html).toContain('data-testid="rider-receipt-subtotal"');
    expect(html).toContain('data-testid="rider-receipt-grand-total"');
  });

  it('renders the owner-rider cancellation section and fee retry CTA separately from fare receipt retry', () => {
    const failedHtml = renderReceipt(
      <ReceiptScreen
        {...baseProps}
        receipt={receipt({
          cancellation: {
            cancelled_by: 'rider',
            reason_code: 'rider_changed_plan',
            reason_label: 'Rider changed plans',
            note: 'Plans changed',
            fee_cents: 500,
            currency: 'USD',
            waiver_reason: '',
            payment: {
              payment_id: 'pay-cancel-1',
              status: 'failed',
              amount_cents: 500,
              captured_cents: 0,
              refunded_cents: 0,
              chargeback_cents: 0,
              adjustment_cents: 0,
              net_cents: 0,
              currency: 'USD',
            },
          },
        })}
        receiptError="Fare receipt unavailable."
        onRetryReceipt={() => undefined}
      />,
    );
    expect(failedHtml).toContain('data-testid="rider-receipt-cancellation"');
    expect(failedHtml).toContain('data-testid="rider-cancel-fee-retry"');
    expect(failedHtml).toContain('Rider changed plans');
    expect(failedHtml).toContain('$5.00');
    expect(failedHtml).toContain('Payment failed');
    expect(failedHtml).toContain('data-testid="rider-receipt-error"');
    expect(failedHtml).toContain('data-testid="rider-receipt-retry"');

    const paidHtml = renderReceipt(
      <ReceiptScreen
        {...baseProps}
        receipt={receipt({
          cancellation: {
            cancelled_by: 'rider',
            reason_code: 'rider_changed_plan',
            reason_label: 'Rider changed plans',
            fee_cents: 500,
            currency: 'USD',
            payment: {
              payment_id: 'pay-cancel-1',
              status: 'paid',
              amount_cents: 500,
              captured_cents: 500,
              refunded_cents: 0,
              chargeback_cents: 0,
              adjustment_cents: 0,
              net_cents: 500,
              currency: 'USD',
            },
          },
        })}
      />,
    );
    expect(paidHtml).toContain('data-testid="rider-receipt-cancellation"');
    expect(paidHtml).not.toContain('rider-cancel-fee-retry');
    expect(paidHtml).toContain('Paid');

    const freeHtml = renderReceipt(
      <ReceiptScreen
        {...baseProps}
        receipt={receipt({
          cancellation: {
            cancelled_by: 'system',
            reason_code: 'driver_unavailable',
            reason_label: 'Driver unavailable',
            fee_cents: 0,
            currency: 'USD',
            waiver_reason: 'not_liable',
          },
        })}
      />,
    );
    expect(freeHtml).toContain('data-testid="rider-receipt-cancellation"');
    expect(freeHtml).toContain('No cancellation fee for you');
    expect(freeHtml).not.toContain('rider-cancel-fee-retry');
  });

  it('renders the manual Did you pay the driver? action only when enabled', () => {
    const enabled = renderReceipt(
      <ReceiptScreen
        {...baseProps}
        receipt={receipt()}
        onOpenCashPaymentConfirmation={() => undefined}
        canOpenCashPaymentConfirmation
      />,
    );
    expect(enabled).toContain('data-testid="rider-cash-payment-confirm"');
    expect(enabled).toContain('Did you pay the driver?');
    const disabled = renderReceipt(<ReceiptScreen {...baseProps} receipt={receipt()} />);
    expect(disabled).not.toContain('data-testid="rider-cash-payment-confirm"');
  });

  it('keeps error/retry, rating and done actions without claiming paid', () => {
    const failedHtml = renderReceipt(
      <ReceiptScreen
        {...baseProps}
        receipt={receipt({
          payment: {
            status: 'failed',
            amount_cents: 1991,
            captured_cents: 0,
            net_cents: 0,
            currency: 'USD',
          },
        })}
        receiptError="Receipt unavailable."
        onRetryReceipt={() => undefined}
      />,
    );
    expect(failedHtml).toContain('data-testid="rider-receipt-error"');
    expect(failedHtml).toContain('Receipt unavailable.');
    expect(failedHtml).toContain('data-testid="rider-receipt-retry"');
    expect(failedHtml).toContain('Payment failed');
    expect(failedHtml).not.toContain('>Paid<');
    expect(failedHtml).toContain('data-testid="rider-receipt-rate"');
    expect(failedHtml).toContain('data-testid="rider-receipt-done"');

    const ratingHtml = renderReceipt(
      <ReceiptScreen {...baseProps} receipt={receipt()} ratingOpen />,
    );
    expect(ratingHtml).toContain('data-testid="rider-rating"');
    expect(ratingHtml).toContain('data-testid="rider-receipt-done"');
  });
});
