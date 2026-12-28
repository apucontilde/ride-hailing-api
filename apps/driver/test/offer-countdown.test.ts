import { describe, expect, it } from 'vitest';
import {
  OFFER_EXPIRY_UNAVAILABLE_ANNOUNCEMENT,
  OFFER_EXPIRY_UNAVAILABLE_TEXT,
  countdownStateFrom,
  offerCountdownCopy,
} from '../../../packages/ui/src/components/OfferCountdown';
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

  it('treats malformed expiry fields as missing rather than inventing a timer', () => {
    expect(expiryFrom({ expires_at: 'not-a-date' }, NOW)).toBeUndefined();
    expect(expiryFrom({ offer_timeout_seconds: '30' }, NOW)).toBeUndefined();
    expect(expiryFrom({ expires_in_seconds: 0 }, NOW)).toBeUndefined();
    expect(expiryFrom({ expires_in_seconds: -5 }, NOW)).toBeUndefined();
    expect(expiryFrom({ expires_in_seconds: Number.NaN }, NOW)).toBeUndefined();
  });

  it('exposes explicit 100, 50, and 0 countdown states', () => {
    expect(countdownStateFrom(30, 30)).toBe('100');
    expect(countdownStateFrom(18, 30)).toBe('100');
    expect(countdownStateFrom(15, 30)).toBe('50');
    expect(countdownStateFrom(0, 30)).toBe('0');
    expect(countdownStateFrom(undefined, undefined)).toBeUndefined();
  });

  it('keeps valid-expiry copy unchanged', () => {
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

  it('shows the fixed honest phrase and matching announcement when expiry is unavailable', () => {
    const copy = offerCountdownCopy(undefined, undefined);
    expect(copy).toEqual({
      stateLabel: OFFER_EXPIRY_UNAVAILABLE_TEXT,
      countdownText: OFFER_EXPIRY_UNAVAILABLE_TEXT,
      liveLabel: OFFER_EXPIRY_UNAVAILABLE_ANNOUNCEMENT,
    });
    expect(OFFER_EXPIRY_UNAVAILABLE_TEXT).toBe('Offer expiry unavailable');
    expect(OFFER_EXPIRY_UNAVAILABLE_ANNOUNCEMENT).toBe('Offer expiry unavailable. Accept or pass.');
    expect(Object.values(copy).join(' ')).not.toMatch(/waiting|server|api|countdown/i);

    // Stale/protocol-facing caller labels never leak through the no-expiry state.
    expect(offerCountdownCopy(undefined, 'Awaiting API expiry')).toEqual(copy);
    expect(offerCountdownCopy(undefined, 'Waiting for countdown')).toEqual(copy);
  });

  it('does not invent coordinates from a partial pickup payload', () => {
    const offer = offerFromMessage({ ride_id: 'r2', pickup: { lat: 9.9 } }, NOW);
    expect(offer.pickup).toBeUndefined();
  });
});
