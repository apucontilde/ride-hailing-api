import { describe, expect, it, vi } from 'vitest';
import { ApiFailure } from '@poc/core';
import type { HandlerRideReceiptResponse } from '@ride-hailing/api-client';
import {
  formatMultiplier,
  formatUpliftPct,
  receiptBreakdown,
  receiptPaymentStatusCopy,
  receiptPaymentSummary,
} from '../src/features/ride/receiptBreakdown';
import { loadReceipt } from '../src/features/ride/receiptFlow';

vi.mock('react-native', () => ({
  Platform: { OS: 'web' },
  View: () => null,
  Text: () => null,
  Pressable: () => null,
  TextInput: () => null,
  ScrollView: () => null,
  SafeAreaView: () => null,
}));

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

type ReceiptPayload = NonNullable<HandlerRideReceiptResponse['receipt']>;
type BreakdownPayload = NonNullable<ReceiptPayload['breakdown']>;
type ChargeLinePayload = BreakdownPayload['lines'][number];
type PaymentPayload = NonNullable<ReceiptPayload['payment']>;

function breakdown(overrides: Partial<BreakdownPayload> = {}): BreakdownPayload {
  return {
    currency: 'USD',
    minor_unit_exponent: 2,
    base_fare_minor: 200,
    distance_fare_minor: 0,
    time_fare_minor: 0,
    subtotal_minor: 200,
    tax_minor: 0,
    tax_added_minor: 0,
    tax_included_minor: 0,
    fees_minor: 0,
    discount_minor: 0,
    total_minor: 200,
    tip_minor: 0,
    grand_total_minor: 200,
    lines: [],
    ...overrides,
  };
}

function chargeLine(overrides: Partial<ChargeLinePayload> = {}): ChargeLinePayload {
  return {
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
    amount_minor: 71,
    ...overrides,
  };
}

function payment(overrides: Partial<PaymentPayload> = {}): PaymentPayload {
  return {
    payment_id: 'payment-1',
    status: 'paid',
    amount_cents: 807,
    captured_cents: 807,
    refunded_cents: 0,
    chargeback_cents: 0,
    adjustment_cents: 0,
    net_cents: 807,
    currency: 'USD',
    ...overrides,
  };
}

describe('receipt breakdown mapping', () => {
  it('maps integer-minor breakdown fields with the declared currency/exponent', () => {
    const result = receiptBreakdown({
      breakdown: breakdown({
        currency: 'EUR',
        base_fare_minor: 250,
        distance_fare_minor: 640,
        time_fare_minor: 180,
        subtotal_minor: 1070,
        tax_minor: 146,
        tax_added_minor: 146,
        total_minor: 1216,
        grand_total_minor: 1216,
      }),
      grade_uplift_pct: 0.12,
      region_id: 'cr-san-jose',
      surge_multiplier: 1.25,
    });

    expect(result.total).toBe('€12.16');
    expect(result.rows).toEqual([
      { testID: 'rider-receipt-base', label: 'Base fare', value: '€2.50' },
      { testID: 'rider-receipt-distance', label: 'Distance fare', value: '€6.40' },
      { testID: 'rider-receipt-time', label: 'Time fare', value: '€1.80' },
      { testID: 'rider-receipt-conditions', label: 'Conditions', value: '1.25×' },
      { testID: 'rider-receipt-uplift', label: 'Grade uplift', value: '+12%' },
      { testID: 'rider-receipt-subtotal', label: 'Subtotal', value: '€10.70' },
      {
        testID: 'rider-receipt-tax',
        label: 'Tax',
        detail: 'Added €1.46 · Included €0.00',
        value: '€1.46',
      },
      { testID: 'rider-receipt-fees', label: 'Fees', value: '€0.00' },
      { testID: 'rider-receipt-discount', label: 'Discount', value: '€0.00' },
      { testID: 'rider-receipt-tip', label: 'Tip', value: '€0.00' },
      { testID: 'rider-receipt-fare-total', label: 'Total', value: '€12.16' },
      { testID: 'rider-receipt-grand-total', label: 'Grand total', value: '€12.16' },
    ]);
    expect(result.context).toBe('Region cr-san-jose · EUR');
    expect(result.payment).toBeUndefined();
  });

  it('maps complete tax/fee lines, discount, tip, total and grand total from the server values', () => {
    const result = receiptBreakdown({
      breakdown: breakdown({
        base_fare_minor: 500,
        distance_fare_minor: 750,
        time_fare_minor: 378,
        subtotal_minor: 1628,
        tax_minor: 265,
        tax_added_minor: 163,
        tax_included_minor: 102,
        fees_minor: 50,
        discount_minor: 125,
        total_minor: 1716,
        tip_minor: 250,
        grand_total_minor: 1966,
        lines: [
          chargeLine({ code: 'vat', name: 'VAT', kind: 'tax', inclusive: false, amount_minor: 163 }),
          chargeLine({
            code: 'sales_tax',
            name: 'Sales tax',
            kind: 'tax',
            inclusive: true,
            amount_minor: 102,
          }),
          chargeLine({
            code: 'platform_fee',
            name: 'Platform fee',
            kind: 'fee',
            rate_type: 'fixed_minor',
            rate_bps: 0,
            fixed_minor: 50,
            amount_minor: 50,
          }),
        ],
      }),
    });

    expect(result.rows).toEqual(expect.arrayContaining([
      { testID: 'rider-receipt-subtotal', label: 'Subtotal', value: '$16.28' },
      {
        testID: 'rider-receipt-tax-vat',
        label: 'VAT',
        detail: 'Added to total · CR',
        value: '$1.63',
      },
      {
        testID: 'rider-receipt-tax-sales_tax',
        label: 'Sales tax',
        detail: 'Included in subtotal · CR',
        value: '$1.02',
      },
      {
        testID: 'rider-receipt-fee-platform_fee',
        label: 'Platform fee',
        detail: 'CR',
        value: '$0.50',
      },
      { testID: 'rider-receipt-discount', label: 'Discount', value: '$1.25' },
      { testID: 'rider-receipt-tip', label: 'Tip', value: '$2.50' },
      { testID: 'rider-receipt-fare-total', label: 'Total', value: '$17.16' },
      { testID: 'rider-receipt-grand-total', label: 'Grand total', value: '$19.66' },
    ]));
    expect(result.total).toBe('$19.66');
  });

  it('uses the breakdown grand_total as the final charge and honors minor_unit_exponent', () => {
    const result = receiptBreakdown({
      breakdown: breakdown({
        currency: 'JPY',
        minor_unit_exponent: 0,
        base_fare_minor: 500,
        distance_fare_minor: 750,
        time_fare_minor: 378,
        subtotal_minor: 1628,
        total_minor: 1628,
        tip_minor: 100,
        grand_total_minor: 1728,
      }),
    });

    expect(result.total).toContain('1,728');
    expect(result.rows[0]?.value).toContain('500');
    expect(result.rows.find((row) => row.testID === 'rider-receipt-grand-total')?.value).toContain('1,728');
    expect(result.context).toBe('JPY');
  });

  it('omits absent optional breakdown rows instead of fabricating zeros', () => {
    const result = receiptBreakdown({
      breakdown: { currency: 'USD', minor_unit_exponent: 2, grand_total_minor: 800 } as never,
    });

    expect(result.total).toBe('$8.00');
    expect(result.rows).toEqual([
      { testID: 'rider-receipt-grand-total', label: 'Grand total', value: '$8.00' },
    ]);
    expect(result.context).toBe('USD');
    expect(result.payment).toBeUndefined();
  });

  it('omits zero or absent upgrade/conditions values', () => {
    const result = receiptBreakdown({
      breakdown: breakdown(),
      grade_uplift_pct: 0,
      surge_multiplier: 0,
    });

    expect(result.rows.map((row) => row.testID)).toEqual([
      'rider-receipt-base',
      'rider-receipt-distance',
      'rider-receipt-time',
      'rider-receipt-subtotal',
      'rider-receipt-tax',
      'rider-receipt-fees',
      'rider-receipt-discount',
      'rider-receipt-tip',
      'rider-receipt-fare-total',
      'rider-receipt-grand-total',
    ]);
    expect(result.context).toBe('USD');
  });

  it('does not invent a currency symbol when the breakdown currency is missing or malformed', () => {
    const result = receiptBreakdown({
      breakdown: breakdown({ currency: '', base_fare_minor: 200, grand_total_minor: 200 }),
    });

    expect(result.total).toBe('Price unavailable');
    expect(result.rows[0]?.value).toBe('Price unavailable');
    expect(result.context).toBeUndefined();
  });

  it('fails closed when minor fields are not integers or exposure is missing', () => {
    const result = receiptBreakdown({
      breakdown: breakdown({
        minor_unit_exponent: -1,
        base_fare_minor: 2.5,
        grand_total_minor: 250,
      }),
    });

    expect(result.total).toBe('Price unavailable');
    expect(result.rows[0]?.value).toBe('Price unavailable');
  });

  it('ignores removed legacy float receipt fields', () => {
    const legacy = {
      breakdown: breakdown({ base_fare_minor: 250, subtotal_minor: 250, total_minor: 250, grand_total_minor: 250 }),
      base_fare: 999,
      total: 1.25,
      tip_amount: 5,
    } as unknown as ReceiptPayload;
    const result = receiptBreakdown(legacy);

    expect(result.total).toBe('$2.50');
    expect(result.rows[0]).toEqual({
      testID: 'rider-receipt-base',
      label: 'Base fare',
      value: '$2.50',
    });
  });

  it('skips malformed charge lines and malformed payment sections safely', () => {
    const result = receiptBreakdown({
      breakdown: breakdown({
        lines: [
          null as never,
          'nope' as never,
          chargeLine({ code: 'vat', amount_minor: 71 }),
          chargeLine({ code: 'missing_amount', amount_minor: undefined as never }),
        ],
      }),
      payment: 'nope' as never,
    });

    expect(result.rows.some((row) => row.testID === 'rider-receipt-tax-vat')).toBe(true);
    expect(result.rows.some((row) => row.testID === 'rider-receipt-tax-missing_amount')).toBe(false);
    expect(result.payment).toBeUndefined();
  });

  it('handles an undefined receipt payload', () => {
    expect(receiptBreakdown(undefined)).toEqual({
      total: 'Price unavailable',
      rows: [],
      context: undefined,
      payment: undefined,
    });
  });
});

describe('receipt payment summary mapping', () => {
  it('maps every known ledger status to honest copy and never infers paid', () => {
    const expected: ReadonlyArray<readonly [string, string]> = [
      ['pending', 'Payment pending'],
      ['processing', 'Payment processing'],
      ['authorized', 'Payment authorized'],
      ['paid', 'Paid'],
      ['failed', 'Payment failed'],
      ['partially_refunded', 'Partially refunded'],
      ['refunded', 'Refunded'],
      ['disputed', 'Payment disputed'],
      ['chargeback', 'Chargeback'],
      ['cancelled', 'Payment cancelled'],
    ];
    for (const [status, label] of expected) {
      expect(receiptPaymentStatusCopy(status)).toEqual({ key: status, label });
    }
    expect(receiptPaymentStatusCopy('settled')).toEqual({ key: 'unknown', label: 'Not reported' });
    expect(receiptPaymentStatusCopy(undefined)).toEqual({ key: 'unknown', label: 'Not reported' });
  });

  it('formats owner-rider ledger totals with the receipt currency/exponent and API values only', () => {
    const result = receiptBreakdown({
      breakdown: breakdown({
        currency: 'JPY',
        minor_unit_exponent: 0,
        base_fare_minor: 500,
        subtotal_minor: 500,
        total_minor: 500,
        grand_total_minor: 500,
      }),
      payment: payment({
        status: 'partially_refunded',
        amount_cents: 500,
        captured_cents: 500,
        refunded_cents: 125,
        chargeback_cents: 0,
        adjustment_cents: 0,
        net_cents: 375,
        currency: 'JPY',
      }),
    });

    expect(result.payment).toEqual({
      methodType: 'unknown',
      methodLabel: 'Payment method',
      statusKey: 'partially_refunded',
      statusLabel: 'Partially refunded',
      rows: [
        { testID: 'rider-receipt-payment-amount', label: 'Amount', value: '¥500' },
        { testID: 'rider-receipt-payment-captured', label: 'Captured', value: '¥500' },
        { testID: 'rider-receipt-payment-refunded', label: 'Refunded', value: '¥125' },
        { testID: 'rider-receipt-payment-chargeback', label: 'Chargeback', value: '¥0' },
        { testID: 'rider-receipt-payment-adjustment', label: 'Adjustment', value: '¥0' },
        { testID: 'rider-receipt-payment-net', label: 'Net', value: '¥375' },
      ],
    });
  });

  it('omits missing payment fields instead of inventing zeros', () => {
    const summary = receiptPaymentSummary(
      { status: 'pending', captured_cents: 250 } as PaymentPayload,
      breakdown({ currency: 'USD', minor_unit_exponent: 2 }),
    );
    expect(summary).toEqual({
      methodType: 'unknown',
      methodLabel: 'Payment method',
      statusKey: 'pending',
      statusLabel: 'Payment pending',
      rows: [{ testID: 'rider-receipt-payment-captured', label: 'Captured', value: '$2.50' }],
    });
  });

  it('derives Cash receipt method/status from strict receipt.payment payment_method_type', () => {
    const cashPaid = receiptBreakdown({
      breakdown: breakdown({ grand_total_minor: 500, total_minor: 500 }),
      payment: payment({
        status: 'paid',
        payment_method_type: 'cash',
        amount_cents: 500,
        captured_cents: 500,
        net_cents: 500,
      } as PaymentPayload & { payment_method_type: string }),
    });
    expect(cashPaid.payment).toMatchObject({
      methodType: 'cash',
      methodLabel: 'Cash',
      statusKey: 'paid',
      statusLabel: 'Payment received',
    });
    expect(cashPaid.payment?.rows).toContainEqual({
      testID: 'rider-receipt-payment-captured',
      label: 'Captured',
      value: '$5.00',
    });
    expect(cashPaid.payment?.rows).toContainEqual({
      testID: 'rider-receipt-payment-net',
      label: 'Net',
      value: '$5.00',
    });

    const cashPending = receiptBreakdown({
      breakdown: breakdown({ grand_total_minor: 500, total_minor: 500 }),
      payment: payment({
        status: 'pending',
        payment_method_type: 'cash',
        amount_cents: 500,
        captured_cents: 0,
        net_cents: 0,
      } as PaymentPayload & { payment_method_type: string }),
    });
    expect(cashPending.payment).toMatchObject({
      methodType: 'cash',
      methodLabel: 'Cash',
      statusKey: 'pending',
      statusLabel: 'Payment pending',
    });

    for (const invalid of ['CASH', ' cash', '', null, 7, {}]) {
      const parsed = receiptBreakdown({
        breakdown: breakdown(),
        payment: {
          ...payment({ status: 'paid' }),
          payment_method_type: invalid,
        } as never,
      });
      expect(parsed.payment).toMatchObject({
        methodType: 'unknown',
        methodLabel: 'Payment method',
        statusLabel: 'Paid',
      });
    }
  });

  it('disables cancellation-fee card retry for a Cash-marked cancellation payment', () => {
    const cashCancellation = receiptBreakdown({
      cancellation: {
        fee_cents: 500,
        currency: 'USD',
        reason_code: 'rider_changed_plan',
        payment: {
          status: 'failed',
          amount_cents: 500,
          currency: 'USD',
          payment_method_type: 'cash',
        },
      },
    }).cancellation;
    expect(cashCancellation?.canRetryPayment).toBe(false);
    expect(cashCancellation?.payment).toMatchObject({
      methodType: 'cash',
      methodLabel: 'Cash',
      statusLabel: 'Payment failed',
    });
  });

  it('omits the payment section when absent (driver-safe projection)', () => {
    const driverSafe = receiptBreakdown({
      breakdown: breakdown({ tip_minor: 0, grand_total_minor: 200 }),
    });
    expect(driverSafe.payment).toBeUndefined();
  });
});

describe('completion receipt retry loading', () => {
  const receipt: HandlerRideReceiptResponse = {
    receipt: { currency: 'USD', breakdown: breakdown({ base_fare_minor: 200, grand_total_minor: 200 }) },
  };

  it('re-fetches after an API error and keeps the public error message verbatim', async () => {
    const fetchReceipt = vi.fn()
      .mockRejectedValueOnce(new ApiFailure({
        status: 500,
        code: 'INTERNAL',
        message: 'failed to load receipt',
        retryable: true,
      }))
      .mockResolvedValueOnce(receipt);

    const failed = await loadReceipt({
      rideId: 'ride-1',
      fetchReceipt,
      isCurrent: () => true,
      messageForError: (cause) => (cause as ApiFailure).message,
    });
    expect(failed).toEqual({ kind: 'error', message: 'failed to load receipt' });

    const retried = await loadReceipt({
      rideId: 'ride-1',
      fetchReceipt,
      isCurrent: () => true,
      messageForError: (cause) => (cause as ApiFailure).message,
    });
    expect(retried).toEqual({ kind: 'loaded', receipt });
    expect(fetchReceipt).toHaveBeenCalledTimes(2);
    expect(fetchReceipt).toHaveBeenNthCalledWith(2, 'ride-1');
  });

  it('treats late success and failure from a stale guard as stale', async () => {
    let current = true;
    const staleSuccess = await loadReceipt({
      rideId: 'ride-1',
      fetchReceipt: async () => {
        current = false;
        return receipt;
      },
      isCurrent: () => current,
      messageForError: () => 'unused',
    });
    expect(staleSuccess).toEqual({ kind: 'stale' });

    const staleFailure = await loadReceipt({
      rideId: 'ride-1',
      fetchReceipt: async () => {
        current = false;
        throw new ApiFailure({
          status: 500,
          code: 'INTERNAL',
          message: 'failed to load receipt',
          retryable: true,
        });
      },
      isCurrent: () => current,
      messageForError: () => 'unused',
    });
    expect(staleFailure).toEqual({ kind: 'stale' });
  });

  it('does not fetch when the ride is already stale before retry', async () => {
    const fetchReceipt = vi.fn(async () => receipt);
    const outcome = await loadReceipt({
      rideId: 'ride-1',
      fetchReceipt,
      isCurrent: () => false,
      messageForError: () => 'unused',
    });
    expect(outcome).toEqual({ kind: 'stale' });
    expect(fetchReceipt).not.toHaveBeenCalled();
  });
});

describe('receipt multipliers and uplift formatting', () => {
  it('formats conditions as a display multiplier', () => {
    expect(formatMultiplier(1)).toBe('1×');
    expect(formatMultiplier(1.2)).toBe('1.2×');
    expect(formatMultiplier(1.25)).toBe('1.25×');
    expect(formatMultiplier(undefined)).toBeUndefined();
    expect(formatMultiplier(0)).toBeUndefined();
  });

  it('formats grade uplift from a fraction to a percent', () => {
    expect(formatUpliftPct(0.12)).toBe('+12%');
    expect(formatUpliftPct(0.0567)).toBe('+5.67%');
    expect(formatUpliftPct(0)).toBeUndefined();
    expect(formatUpliftPct(undefined)).toBeUndefined();
  });
});
