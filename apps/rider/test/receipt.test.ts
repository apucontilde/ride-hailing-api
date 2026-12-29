import { describe, expect, it, vi } from 'vitest';
import { ApiFailure } from '@poc/core';
import type { HandlerRideReceiptResponse } from '@ride-hailing/api-client';
import {
  formatMultiplier,
  formatUpliftPct,
  receiptBreakdown,
} from '../src/features/ride/receiptBreakdown';
import { loadReceipt } from '../src/features/ride/receiptFlow';

type ReceiptPayload = NonNullable<HandlerRideReceiptResponse['receipt']>;
type BreakdownPayload = NonNullable<ReceiptPayload['breakdown']>;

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
    ]);
    expect(result.context).toBe('Region cr-san-jose · EUR');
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
    expect(result.context).toBe('JPY');
  });

  it('omits absent optional breakdown rows instead of fabricating zeros', () => {
    const result = receiptBreakdown({
      breakdown: { currency: 'USD', minor_unit_exponent: 2, grand_total_minor: 800 } as never,
    });

    expect(result.total).toBe('$8.00');
    expect(result.rows).toEqual([]);
    expect(result.context).toBe('USD');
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

  it('handles an undefined receipt payload', () => {
    expect(receiptBreakdown(undefined)).toEqual({
      total: 'Price unavailable',
      rows: [],
      context: undefined,
    });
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
