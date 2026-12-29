import { describe, expect, it } from 'vitest';
import { polylineProps } from '@poc/mapkit';
import { webRouteLine } from '@poc/mapkit/web';
import {
  ESTIMATE_ROUTE_CAPTION,
  UNKNOWN_ETA_LABEL,
  etaLabel,
  etaSecondsWithFallback,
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

  it('parses receipt breakdown minor units and ignores removed legacy float fields', () => {
    const snapshot = receiptFrom({
      receipt: {
        currency: 'USD',
        surge_multiplier: 1.1,
        grade_uplift_pct: 0.05,
        breakdown: {
          currency: 'USD',
          minor_unit_exponent: 2,
          base_fare_minor: 500,
          distance_fare_minor: 750,
          time_fare_minor: 378,
          grand_total_minor: 1840,
        },
      },
    });
    expect(snapshot).toEqual({
      currency: 'USD',
      minorUnitExponent: 2,
      totalMinor: 1840,
      baseMinor: 500,
      distanceMinor: 750,
      timeMinor: 378,
      surgeMultiplier: 1.1,
      gradeUpliftPct: 0.05,
    });

    const legacy = receiptFrom({
      receipt: { total: 18.4, base_fare: 5, distance_fare: 7.5, time_fare: 3.78, currency: 'USD' },
    });
    expect(legacy.currency).toBeUndefined();
    expect(legacy.totalMinor).toBeUndefined();
    expect(legacy.baseMinor).toBeUndefined();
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
