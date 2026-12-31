import { describe, expect, it } from 'vitest';
import { polylineProps } from '@poc/mapkit';
import { webRouteLine } from '@poc/mapkit/web';
import {
  ESTIMATE_ROUTE_CAPTION,
  UNKNOWN_ETA_LABEL,
  etaLabel,
  etaSecondsWithFallback,
  driverReceiptRows,
  formatEarningAmount,
  formatRideAmount,
  formatRideMinor,
  isUnknownEta,
  routeState,
} from '../src/core/honesty';
import { parseRideResponse } from '../src/core/model';
import { earningsFrom, receiptFrom } from '../src/core/receipt';

const tokens = {
  color: { route: '#7BC47F', action: '#7BC47F', actionInk: '#10240F', surface: '#22231F', mapBg: '#1B1C19', mapGrid: '#30322C' },
  size: { routeWidth: '3.5px' },
  duration: { normal: '240ms' },
  motion: { ease: 'ease-out' },
};

const geometry = [{ lat: 9.93, lng: -84.08 }, { lat: 9.94, lng: -84.07 }];

describe('money units', () => {
  it('formats ledger cents, not major-unit dollars', () => {
    expect(formatEarningAmount(4500, 'USD', 'en-US')).toBe('$45.00');
    expect(formatEarningAmount(1255, 'USD', 'en-US')).toBe('$12.55');
  });

  it('formats ride/estimate amounts already in major units', () => {
    expect(formatRideAmount(7.11, 'USD', 'en-US')).toBe('$7.11');
  });

  it('formats receipt integer minor units with the declared currency exponent', () => {
    expect(formatRideMinor(711, 'USD', 2, 'en-US')).toBe('$7.11');
    expect(formatRideMinor(1628, 'JPY', 0, 'en-US')).toContain('1,628');
    expect(formatRideMinor(12345, 'KWD', 3, 'en-US')).toContain('12.345');
  });

  it('keeps missing totals operational and never exposes unit internals', () => {
    expect(formatRideAmount(undefined, 'USD', 'en-US')).toBe('Amount unavailable');
    expect(formatRideMinor(undefined, 'USD', 2, 'en-US')).toBe('Amount unavailable');
    expect(formatRideMinor(711, 'USD', undefined, 'en-US')).toBe('Amount unavailable');
    expect(formatRideMinor(711.5, 'USD', 2, 'en-US')).toBe('Amount unavailable');
    expect(formatEarningAmount(undefined, 'USD', 'en-US')).toBe('Amount unavailable');
  });

  it('parses complete receipt breakdown minor units and charge lines, ignoring removed legacy floats', () => {
    const snapshot = receiptFrom({
      receipt: {
        currency: 'USD',
        surge_multiplier: 1.1,
        grade_uplift_pct: 0.05,
        payment: {
          payment_id: 'payment-1',
          status: 'paid',
          amount_cents: 1831,
          captured_cents: 1831,
          net_cents: 1831,
          currency: 'USD',
        },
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
          discount_minor: 10,
          total_minor: 1831,
          tip_minor: 0,
          grand_total_minor: 1831,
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
              kind: 'fee',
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
      },
    });
    expect(snapshot).toEqual({
      currency: 'USD',
      minorUnitExponent: 2,
      totalMinor: 1831,
      subtotalMinor: 1628,
      baseMinor: 500,
      distanceMinor: 750,
      timeMinor: 378,
      taxMinor: 163,
      taxAddedMinor: 163,
      taxIncludedMinor: 0,
      feesMinor: 50,
      discountMinor: 10,
      totalBeforeTipMinor: 1831,
      lines: [
        {
          ruleId: undefined,
          code: 'vat',
          name: 'VAT',
          kind: 'tax',
          jurisdiction: 'CR',
          currency: 'USD',
          rateType: 'percentage_bps',
          rateBps: 1000,
          fixedMinor: 0,
          taxableBase: 'subtotal',
          inclusive: false,
          roundingMode: 'half_up',
          amountMinor: 163,
        },
        {
          ruleId: undefined,
          code: 'platform_fee',
          name: undefined,
          kind: 'fee',
          jurisdiction: undefined,
          currency: 'USD',
          rateType: 'fixed_minor',
          rateBps: 0,
          fixedMinor: 50,
          taxableBase: 'subtotal',
          inclusive: false,
          roundingMode: 'half_up',
          amountMinor: 50,
        },
      ],
      surgeMultiplier: 1.1,
      gradeUpliftPct: 0.05,
    });
    expect(JSON.stringify(snapshot)).not.toContain('payment-1');
    expect(JSON.stringify(snapshot)).not.toContain('captured');

    const legacy = receiptFrom({
      receipt: { total: 18.4, base_fare: 5, distance_fare: 7.5, time_fare: 3.78, currency: 'USD' },
    });
    expect(legacy.currency).toBeUndefined();
    expect(legacy.totalMinor).toBeUndefined();
    expect(legacy.baseMinor).toBeUndefined();
    expect(legacy.lines).toEqual([]);
  });

  it('omits malformed or absent optional breakdown fields and lines safely', () => {
    const snapshot = receiptFrom({
      receipt: {
        breakdown: {
          currency: 'USD',
          minor_unit_exponent: 2,
          subtotal_minor: 1.5,
          tip_minor: '100',
          discount_minor: null,
          grand_total_minor: 1840,
          lines: [
            null,
            'nope',
            {},
            { code: 'vat', amount_minor: 1.5 },
          ],
        },
      },
    });
    expect(snapshot.totalMinor).toBe(1840);
    expect(snapshot.subtotalMinor).toBeUndefined();
    expect(snapshot.discountMinor).toBeUndefined();
    expect(snapshot.lines).toHaveLength(1);
    expect(snapshot.lines?.[0]?.code).toBe('vat');
    expect(snapshot.lines?.[0]?.amountMinor).toBeUndefined();
  });

  it('keeps receipt integer minor units and earnings integer cents separate', () => {
    expect(receiptFrom({
      receipt: { breakdown: { currency: 'USD', minor_unit_exponent: 2, grand_total_minor: 1840 } },
    }).totalMinor).toBe(1840);
    expect(earningsFrom({
      earnings: {
        today_cents: 1255,
        available_cents: 4500,
        month_total_cents: 8100,
        currency: 'USD',
      },
    })).toMatchObject({
      todayCents: 1255,
      availableCents: 4500,
      monthTotalCents: 8100,
    });
  });

  it('maps driver-safe breakdown rows with shared formatMinor and no duplicate total', () => {
    const snapshot = receiptFrom({
      receipt: {
        breakdown: {
          currency: 'USD',
          minor_unit_exponent: 2,
          base_fare_minor: 1200,
          distance_fare_minor: 440,
          time_fare_minor: 200,
          subtotal_minor: 1840,
          tax_minor: 160,
          tax_added_minor: 160,
          tax_included_minor: 0,
          fees_minor: 50,
          discount_minor: 100,
          total_minor: 1950,
          tip_minor: 0,
          grand_total_minor: 1950,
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
              amount_minor: 160,
            },
            {
              code: 'platform_fee',
              name: 'Platform fee',
              kind: 'fee',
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
      },
    });

    const rows = driverReceiptRows(snapshot);
    expect(rows).toEqual([
      { testID: 'driver-receipt-base', label: 'Base fare', value: '$12.00' },
      { testID: 'driver-receipt-distance', label: 'Distance', value: '$4.40' },
      { testID: 'driver-receipt-time', label: 'Time', value: '$2.00' },
      { testID: 'driver-receipt-subtotal', label: 'Subtotal', value: '$18.40' },
      {
        testID: 'driver-receipt-tax-vat',
        label: 'VAT',
        detail: 'Added to total · CR',
        value: '$1.60',
      },
      { testID: 'driver-receipt-fee-platform_fee', label: 'Platform fee', value: '$0.50' },
      {
        testID: 'driver-receipt-tax',
        label: 'Tax',
        detail: 'Added $1.60 · Included $0.00',
        value: '$1.60',
      },
      { testID: 'driver-receipt-fees', label: 'Fees', value: '$0.50' },
      { testID: 'driver-receipt-discount', label: 'Discount', value: '$1.00' },
    ]);
    expect(rows.some((row) => row.label === 'Total')).toBe(false);
    expect(rows.some((row) => String(row.testID) === 'driver-receipt-tip')).toBe(false);
  });

  it('ignores an unexpected nonzero driver tip and uses the pre-tip total defensively', () => {
    const snapshot = receiptFrom({
      receipt: {
        breakdown: {
          currency: 'JPY',
          minor_unit_exponent: 0,
          subtotal_minor: 1628,
          tax_minor: 163,
          tip_minor: 100,
          total_minor: 1831,
          grand_total_minor: 1931,
          lines: [],
        },
      },
    });
    expect(snapshot.totalMinor).toBe(1831);
    expect(snapshot.totalBeforeTipMinor).toBe(1831);
    const missingPreTip = receiptFrom({
      receipt: {
        breakdown: {
          currency: 'JPY',
          minor_unit_exponent: 0,
          tip_minor: 100,
          grand_total_minor: 1931,
          lines: [],
        },
      },
    });
    expect(missingPreTip.totalMinor).toBeUndefined();
    const rows = driverReceiptRows(snapshot);
    expect(rows.find((row) => row.testID === 'driver-receipt-subtotal')?.value).toContain('1,628');
    expect(rows.some((row) => String(row.testID) === 'driver-receipt-tip')).toBe(false);
    expect(rows.some((row) => row.label === 'Total')).toBe(false);
    expect(JSON.stringify(snapshot)).not.toContain('100');
  });
});

describe('honest states', () => {
  it('never renders 300 as an ETA number', () => {
    expect(etaLabel(300)).toBe(UNKNOWN_ETA_LABEL);
    expect(isUnknownEta(300)).toBe(true);
    expect(etaLabel(undefined)).toBe(UNKNOWN_ETA_LABEL);
    expect(etaLabel(0)).toBe(UNKNOWN_ETA_LABEL);
    expect(etaLabel(-1)).toBe(UNKNOWN_ETA_LABEL);
    expect(etaLabel(120)).toBe('120s');
    expect(etaSecondsWithFallback(300, 90)).toBe(90);
    expect(etaSecondsWithFallback(300, 300)).toBeUndefined();
    expect(etaSecondsWithFallback(120, 90)).toBe(120);
  });

  it('marks API estimates with dashed geometry and a caption', () => {
    const state = routeState({ polyline: geometry, is_estimate: true });
    expect(state.status).toBe('estimate');
    expect(polylineProps(state, tokens)?.dashed).toBe(true);
    expect(webRouteLine(state, tokens)?.layer.paint['line-dasharray']).toBeDefined();
    expect(ESTIMATE_ROUTE_CAPTION).toContain('Estimated');
  });

  it('draws no line at all on failure', () => {
    const failed = routeState({ polyline: geometry }, true);
    expect(failed.status).toBe('error');
    expect(polylineProps(failed, tokens)).toBeNull();
    expect(webRouteLine(failed, tokens)).toBeNull();

    const missing = routeState(null);
    expect(polylineProps(missing, tokens)).toBeNull();
  });

  it('parses the unknown current-ride response without inventing data', () => {
    expect(parseRideResponse({ ride: null, stops: [] })).toBeNull();
    const ride = parseRideResponse({
      ride: { id: 'r1', status: 'accepted', pickup_lat: 9.93, pickup_lng: -84.08, fare_currency: 'USD', total_fare: 7.11 },
      stops: [],
    });
    expect(ride?.pickup).toEqual({ lat: 9.93, lng: -84.08 });
    expect(ride?.dropoff).toBeUndefined();
    expect(ride?.fareMajor).toBe(7.11);
  });
});
