import { describe, expect, it } from 'vitest';
import { polylineProps } from '@poc/mapkit';
import { webRouteLine } from '@poc/mapkit/web';
import {
  ESTIMATE_ROUTE_CAPTION,
  UNKNOWN_ETA_LABEL,
  etaLabel,
  formatEarningAmount,
  formatRideAmount,
  isUnknownEta,
  routeState,
} from '../src/core/honesty';
import { parseRideResponse } from '../src/core/model';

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

  it('formats ride/receipt amounts already in major units', () => {
    expect(formatRideAmount(7.11, 'USD', 'en-US')).toBe('$7.11');
  });
});

describe('honest states', () => {
  it('never renders 300 as an ETA number', () => {
    expect(etaLabel(300)).toBe(UNKNOWN_ETA_LABEL);
    expect(isUnknownEta(300)).toBe(true);
    expect(etaLabel(undefined)).toBe(UNKNOWN_ETA_LABEL);
    expect(etaLabel(120)).toBe('120s');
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
