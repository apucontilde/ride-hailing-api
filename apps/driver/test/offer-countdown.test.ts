import { describe, expect, it } from 'vitest';
import { countdownStateFrom } from '../../../packages/ui/src/components/OfferCountdown';
import { expiryFrom, formatCountdown, offerFromMessage, secondsRemaining } from '../src/core/offer';

const NOW = Date.parse('2026-11-28T12:00:00.000Z');

describe('offer countdown', () => {
  it('derives expiry from the API expires_at', () => {
    const expiry = expiryFrom({ expires_at: '2026-11-28T12:00:18.000Z' }, NOW);
    expect(expiry).toEqual({ expiresAtMs: NOW + 18_000, totalSeconds: 18 });
    expect(formatCountdown(expiry?.totalSeconds ?? 0)).toBe('00:18');
  });

  it('accepts an additive seconds field and never goes negative', () => {
    const expiry = expiryFrom({ offer_timeout_seconds: 30 }, NOW);
    expect(expiry?.totalSeconds).toBe(30);
    expect(secondsRemaining(NOW - 5000, NOW)).toBe(0);
    expect(formatCountdown(0)).toBe('00:00');
    expect(formatCountdown(75)).toBe('01:15');
  });

  it('renders no numeric countdown when the API gave no expiry', () => {
    expect(expiryFrom({ ride_id: 'r1' }, NOW)).toBeUndefined();
    const offer = offerFromMessage({ type: 'ride.offer', ride_id: 'r1', fare: { total: 12.4, currency: 'USD' } }, NOW);
    expect(offer.rideId).toBe('r1');
    expect(offer.estimateMajor).toBe(12.4);
    expect(offer.expiresAtMs).toBeUndefined();
    expect(offer.totalSeconds).toBeUndefined();
  });

  it('exposes explicit 100, 50, and 0 countdown states', () => {
    expect(countdownStateFrom(30, 30)).toBe('100');
    expect(countdownStateFrom(18, 30)).toBe('100');
    expect(countdownStateFrom(15, 30)).toBe('50');
    expect(countdownStateFrom(0, 30)).toBe('0');
    expect(countdownStateFrom(undefined, undefined)).toBeUndefined();
  });

  it('does not invent coordinates from a partial pickup payload', () => {
    const offer = offerFromMessage({ ride_id: 'r2', pickup: { lat: 9.9 } }, NOW);
    expect(offer.pickup).toBeUndefined();
  });
});
