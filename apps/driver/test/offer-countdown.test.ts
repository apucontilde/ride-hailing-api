import { describe, expect, it } from 'vitest';
import {
  countdownStateFrom,
  offerCountdownCopy,
} from '../../../packages/ui/src/components/OfferCountdown';
import {
  expiryFrom,
  formatAreaLabel,
  formatCountdown,
  formatDistanceKm,
  formatEtaMinutes,
  formatOfferPayout,
  formatStopsLabel,
  offerFromMessage,
  pickupDistanceLabel,
  secondsRemaining,
} from '../src/core/offer';

const NOW = Date.parse('2026-11-28T12:00:00.000Z');
const FULL_SNAPSHOT = {
  type: 'ride.offer',
  ride_id: 'r1',
  expires_at: '2026-11-28T12:00:30.000Z',
  offer_timeout_seconds: 30,
  pickup_area_label: 'Escazú',
  dropoff_area_label: 'San José centro',
  pickup_distance_m: 820,
  pickup_eta_seconds: 165,
  trip_distance_m: 5400,
  trip_eta_seconds: 780,
  stops_count: 1,
  payout_amount_minor: 1054,
  currency: 'USD',
  minor_unit_exponent: 2,
};

describe('offer expiry and countdown', () => {
  it('derives absolute expiry and total duration from the WS snapshot', () => {
    const expiry = expiryFrom(
      { expires_at: '2026-11-28T12:00:18.000Z', offer_timeout_seconds: 30 },
      NOW,
    );
    expect(expiry).toEqual({ expiresAtMs: NOW + 18_000, totalSeconds: 30 });
    expect(secondsRemaining(expiry?.expiresAtMs ?? 0, NOW)).toBe(18);
    expect(formatCountdown(secondsRemaining(expiry?.expiresAtMs ?? 0, NOW))).toBe('00:18');
  });

  it('derives a fallback progress total from the remaining expiry when timeout is absent', () => {
    expect(expiryFrom({ expires_at: '2026-11-28T12:00:18.000Z' }, NOW)).toEqual({
      expiresAtMs: NOW + 18_000,
      totalSeconds: 18,
    });
    expect(expiryFrom({ expires_at: '2026-11-28T11:59:50.000Z' }, NOW)).toEqual({
      expiresAtMs: NOW - 10_000,
      totalSeconds: 1,
    });
  });

  it('never invents a client timer and ignores legacy second-count fields', () => {
    expect(expiryFrom({ offer_timeout_seconds: 30 }, NOW)).toBeUndefined();
    expect(expiryFrom({ expires_in_seconds: 30 }, NOW)).toBeUndefined();
    expect(expiryFrom({ countdown_seconds: 30 }, NOW)).toBeUndefined();
    expect(expiryFrom({ ride_id: 'r1' }, NOW)).toBeUndefined();
    expect(secondsRemaining(NOW - 5000, NOW)).toBe(0);
    expect(formatCountdown(0)).toBe('00:00');
    expect(formatCountdown(75)).toBe('01:15');
  });

  it('treats malformed expiry fields as missing', () => {
    expect(expiryFrom({ expires_at: 'not-a-date' }, NOW)).toBeUndefined();
    expect(expiryFrom({ expires_at: 123 }, NOW)).toBeUndefined();
    expect(expiryFrom({ expires_at: '2026-11-28T12:00:30.000Z', offer_timeout_seconds: '30' }, NOW))
      .toEqual({ expiresAtMs: NOW + 30_000, totalSeconds: 30 });
    expect(expiryFrom({ expires_at: '2026-11-28T12:00:30.000Z', offer_timeout_seconds: 0 }, NOW))
      .toEqual({ expiresAtMs: NOW + 30_000, totalSeconds: 30 });
    expect(expiryFrom({ expires_at: '2026-11-28T12:00:30.000Z', offer_timeout_seconds: -5 }, NOW))
      .toEqual({ expiresAtMs: NOW + 30_000, totalSeconds: 30 });
  });

  it('exposes explicit 100, 50, and 0 countdown states', () => {
    expect(countdownStateFrom(30, 30)).toBe('100');
    expect(countdownStateFrom(18, 30)).toBe('100');
    expect(countdownStateFrom(15, 30)).toBe('50');
    expect(countdownStateFrom(0, 30)).toBe('0');
    expect(countdownStateFrom(undefined, undefined)).toBeUndefined();
    expect(countdownStateFrom(10, 0)).toBeUndefined();
  });

  it('maps valid expiry states to copy without an unavailable label', () => {
    expect(offerCountdownCopy('100', '00:18')).toEqual({
      stateLabel: '100%',
      countdownText: '00:18',
      liveLabel: 'Ride offer: 100 percent of response time remaining.',
    });
    expect(offerCountdownCopy('50', '00:15')).toEqual({
      stateLabel: '50%',
      countdownText: '00:15',
      liveLabel: 'Ride offer: 50 percent of response time remaining.',
    });
    expect(offerCountdownCopy('0', '00:00')).toEqual({
      stateLabel: '0%',
      countdownText: 'Offer expired',
      liveLabel: 'Ride offer expired.',
    });
  });
});

describe('offer snapshot parser', () => {
  it('parses the enriched privacy-safe WS snapshot', () => {
    const offer = offerFromMessage(FULL_SNAPSHOT, NOW);
    expect(offer).toEqual({
      rideId: 'r1',
      pickupAreaLabel: 'Escazú',
      dropoffAreaLabel: 'San José centro',
      pickupDistanceM: 820,
      pickupEtaSeconds: 165,
      tripDistanceM: 5400,
      tripEtaSeconds: 780,
      stopsCount: 1,
      payoutAmountMinor: 1054,
      currency: 'USD',
      minorUnitExponent: 2,
      expiresAtMs: NOW + 30_000,
      totalSeconds: 30,
    });
  });

  it('unwraps a nested data envelope defensively', () => {
    const data: Record<string, unknown> = { ...FULL_SNAPSHOT };
    delete data.type;
    const offer = offerFromMessage({ type: 'ride.offer', data }, NOW);
    expect(offer.rideId).toBe('r1');
    expect(offer.pickupAreaLabel).toBe('Escazú');
    expect(offer.payoutAmountMinor).toBe(1054);
  });

  it('ignores legacy addresses, coordinates, eta_seconds and fare fields', () => {
    const offer = offerFromMessage({
      ride_id: 'r2',
      pickup: { lat: 9.9, lng: -84.1 },
      dropoff: { lat: 9.95, lng: -84.05 },
      pickup_lat: 9.9,
      pickup_lng: -84.1,
      dropoff_lat: 9.95,
      dropoff_lng: -84.05,
      pickup_address: 'Exact Street 123',
      dropoff_address: 'Exact Avenue 456',
      eta_seconds: 120,
      fare: { total: 12.4, currency: 'USD' },
      estimate: { total: 11.1, currency: 'USD' },
      total_fare: 13.5,
    }, NOW);
    expect(offer.rideId).toBe('r2');
    expect(offer).not.toHaveProperty('pickup');
    expect(offer).not.toHaveProperty('dropoff');
    expect(offer).not.toHaveProperty('pickupAddress');
    expect(offer).not.toHaveProperty('dropoffAddress');
    expect(offer).not.toHaveProperty('estimateMajor');
    expect(offer).not.toHaveProperty('etaSeconds');
    expect(offer.pickupEtaSeconds).toBeUndefined();
    expect(offer.payoutAmountMinor).toBeUndefined();
    const serialized = JSON.stringify(offer);
    expect(serialized).not.toContain('Exact Street');
    expect(serialized).not.toContain('Exact Avenue');
    expect(serialized).not.toContain('9.9');
  });

  it('omits malformed or partial optional values instead of inventing defaults', () => {
    const offer = offerFromMessage({
      ride_id: 'r3',
      expires_at: 'bad',
      pickup_area_label: '   ',
      dropoff_area_label: 42,
      pickup_distance_m: -1,
      pickup_eta_seconds: 1.5,
      trip_distance_m: '5400',
      trip_eta_seconds: Number.NaN,
      stops_count: -1,
      payout_amount_minor: 1054,
      currency: 'USD',
      minor_unit_exponent: 2.5,
    }, NOW);
    expect(offer).toEqual({
      rideId: 'r3',
      pickupAreaLabel: undefined,
      dropoffAreaLabel: undefined,
      pickupDistanceM: undefined,
      pickupEtaSeconds: undefined,
      tripDistanceM: undefined,
      tripEtaSeconds: undefined,
      stopsCount: undefined,
      payoutAmountMinor: undefined,
      currency: undefined,
      minorUnitExponent: undefined,
      expiresAtMs: undefined,
      totalSeconds: undefined,
    });

    expect(offerFromMessage({ ride_id: 'r4', payout_amount_minor: 1054, currency: 'USD' }, NOW).payoutAmountMinor)
      .toBeUndefined();
    expect(offerFromMessage({ ride_id: 'r4', payout_amount_minor: 1054, minor_unit_exponent: 2 }, NOW).currency)
      .toBeUndefined();
    expect(offerFromMessage({ ride_id: 'r4', payout_amount_minor: -5, currency: 'USD', minor_unit_exponent: 2 }, NOW)
      .payoutAmountMinor).toBeUndefined();
    expect(offerFromMessage({ ride_id: 'r5', stops_count: 0 }, NOW).stopsCount).toBe(0);
    expect(offerFromMessage({ ride_id: 'r5', pickup: { lat: 9.9 } }, NOW)).not.toHaveProperty('pickup');
  });
});

describe('offer display formatting', () => {
  it('formats server payout integer minor units without client commission math', () => {
    expect(formatOfferPayout(1054, 'USD', 2, 'en-US')).toBe('$10.54');
    expect(formatOfferPayout(0, 'USD', 2, 'en-US')).toBe('$0.00');
    expect(formatOfferPayout(1054, 'JPY', 0, 'en-US')).toContain('1,054');
    expect(formatOfferPayout(12345, 'KWD', 3, 'en-US')).toContain('12.345');
    expect(formatOfferPayout(undefined, 'USD', 2, 'en-US')).toBeUndefined();
    expect(formatOfferPayout(1054, undefined, 2, 'en-US')).toBeUndefined();
    expect(formatOfferPayout(1054, '', 2, 'en-US')).toBeUndefined();
    expect(formatOfferPayout(1054, 'USD', undefined, 'en-US')).toBeUndefined();
    expect(formatOfferPayout(1054, 'USD', -1, 'en-US')).toBeUndefined();
    expect(formatOfferPayout(1054, 'USD', 2.5, 'en-US')).toBeUndefined();
    expect(formatOfferPayout(1054.5, 'USD', 2, 'en-US')).toBeUndefined();
  });

  it('formats coarse areas, distances, ETAs and stop counts', () => {
    expect(formatAreaLabel('Escazú')).toBe('Escazú area');
    expect(formatAreaLabel('Escazú area')).toBe('Escazú area');
    expect(formatAreaLabel('  San José centro  ')).toBe('San José centro area');
    expect(formatAreaLabel('   ')).toBeUndefined();
    expect(formatAreaLabel(undefined)).toBeUndefined();

    expect(formatDistanceKm(820)).toBe('0.8 km');
    expect(pickupDistanceLabel(820)).toBe('0.8 km away');
    expect(formatDistanceKm(5400)).toBe('5.4 km');
    expect(formatDistanceKm(undefined)).toBeUndefined();
    expect(formatDistanceKm(-1)).toBeUndefined();
    expect(formatDistanceKm(Number.NaN)).toBeUndefined();

    expect(formatEtaMinutes(165)).toBe('3 min');
    expect(formatEtaMinutes(780)).toBe('13 min');
    expect(formatEtaMinutes(30)).toBe('1 min');
    expect(formatEtaMinutes(300)).toBeUndefined();
    expect(formatEtaMinutes(0)).toBeUndefined();
    expect(formatEtaMinutes(-5)).toBeUndefined();
    expect(formatEtaMinutes(undefined)).toBeUndefined();

    expect(formatStopsLabel(1)).toBe('1 stop');
    expect(formatStopsLabel(2)).toBe('2 stops');
    expect(formatStopsLabel(0)).toBeUndefined();
    expect(formatStopsLabel(undefined)).toBeUndefined();
    expect(formatStopsLabel(-1)).toBeUndefined();
    expect(formatStopsLabel(1.5)).toBeUndefined();
  });
});
