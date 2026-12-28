import { describe, expect, it } from 'vitest';
import {
  formatMultiplier,
  formatUpliftPct,
  receiptBreakdown,
} from '../src/features/ride/receiptBreakdown';

describe('receipt breakdown mapping', () => {
  it('maps every API fare field with the API currency in major units', () => {
    const breakdown = receiptBreakdown({
      base_fare: 2.5,
      currency: 'EUR',
      distance_fare: 6.4,
      grade_uplift_pct: 0.12,
      region_id: 'cr-san-jose',
      surge_multiplier: 1.25,
      time_fare: 1.8,
      total: 12.16,
    });

    expect(breakdown.total).toBe('€12.16');
    expect(breakdown.rows).toEqual([
      { testID: 'rider-receipt-base', label: 'Base fare', value: '€2.50' },
      { testID: 'rider-receipt-distance', label: 'Distance fare', value: '€6.40' },
      { testID: 'rider-receipt-time', label: 'Time fare', value: '€1.80' },
      { testID: 'rider-receipt-conditions', label: 'Conditions', value: '1.25×' },
      { testID: 'rider-receipt-uplift', label: 'Grade uplift', value: '+12%' },
    ]);
    expect(breakdown.context).toBe('Region cr-san-jose · EUR');
  });

  it('omits absent optional fields instead of fabricating zeros', () => {
    const breakdown = receiptBreakdown({
      currency: 'USD',
      total: 8,
    });

    expect(breakdown.total).toBe('$8.00');
    expect(breakdown.rows).toEqual([]);
    expect(breakdown.context).toBe('USD');
  });

  it('omits zero or absent upgrade/conditions values', () => {
    const breakdown = receiptBreakdown({
      base_fare: 2,
      currency: 'USD',
      grade_uplift_pct: 0,
      surge_multiplier: 0,
      total: 2,
    });

    expect(breakdown.rows.map((row) => row.testID)).toEqual(['rider-receipt-base']);
    expect(breakdown.context).toBe('USD');
  });

  it('does not invent a currency symbol when the API currency is missing or malformed', () => {
    const breakdown = receiptBreakdown({
      base_fare: 2,
      currency: '',
      total: 2,
    });

    expect(breakdown.total).toBe('Price unavailable');
    expect(breakdown.rows[0]?.value).toBe('Price unavailable');
    expect(breakdown.context).toBeUndefined();
  });

  it('handles an undefined receipt payload', () => {
    expect(receiptBreakdown(undefined)).toEqual({
      total: 'Price unavailable',
      rows: [],
      context: undefined,
    });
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
