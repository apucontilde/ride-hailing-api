import { describe, expect, it } from 'vitest';
import {
  canCancelRide,
  driverPointFromRideMessage,
  etaFromRideMessage,
  etaLabel,
  isRiderLocationLive,
  isUnknownEta,
  latestRiderDestination,
  pointsFromStops,
  riderCancelReset,
  riderEtaForStage,
  riderRouteRetryReset,
  riderStatusCopy,
  stageForStatus,
  stageFromRide,
  statusLabel,
} from '../src/features/ride/state';

describe('rider stage transitions', () => {
  it('opens the trip only on real acceptance, and the receipt only on completion', () => {
    expect(stageForStatus('pending', 'home')).toBe('home');
    expect(stageForStatus('accepted', 'matching')).toBe('trip');
    expect(stageForStatus('accepted', 'home')).toBe('trip');
    expect(stageForStatus('in_progress', 'trip')).toBe('trip');
    expect(stageForStatus('in_progress', 'receipt')).toBe('receipt');
    expect(stageForStatus('completed', 'trip')).toBe('receipt');
  });

  it('returns a cancelled ride to home', () => {
    expect(stageForStatus('cancelled', 'matching')).toBe('home');
    expect(stageForStatus('no_driver_available', 'trip')).toBe('home');
  });

  it('allows rider cancellation only inside the server cancellation window', () => {
    expect(canCancelRide('pending')).toBe(true);
    expect(canCancelRide('accepted')).toBe(true);
    expect(canCancelRide('driver_arrived')).toBe(true);
    for (const status of [
      'in_progress',
      'completed',
      'cancelled',
      'no_driver_available',
      undefined,
    ]) {
      expect(canCancelRide(status)).toBe(false);
    }
  });

  it('clears ride-local state only after a confirmed cancellation', () => {
    expect(riderCancelReset()).toEqual({
      ride: null,
      rideStops: [],
      rideStatus: undefined,
      rideEta: undefined,
      driver: undefined,
      tripRouteError: undefined,
      requestError: undefined,
      pendingDestination: undefined,
    });
  });

  it('restores the correct screen from a persisted status', () => {
    expect(stageFromRide(undefined)).toBe('home');
    expect(stageFromRide('pending')).toBe('matching');
    expect(stageFromRide('driver_arrived')).toBe('trip');
    expect(stageFromRide('completed')).toBe('receipt');
  });
});

describe('ETA honesty', () => {
  it('uses quote duration only at home and requires API ETA on active ride screens', () => {
    expect(riderEtaForStage('home', 900, undefined)).toBe(900);
    expect(riderEtaForStage('matching', 900, undefined)).toBeUndefined();
    expect(riderEtaForStage('trip', 900, undefined)).toBeUndefined();
    expect(riderEtaForStage('trip', 900, 120)).toBe(120);
  });

  it('never renders unknown or malformed ETA values as a countdown', () => {
    expect(etaLabel(300)).toBe('ETA unavailable');
    expect(etaLabel(undefined)).toBe('ETA unavailable');
    expect(etaLabel(0)).toBe('ETA unavailable');
    expect(etaLabel(-1)).toBe('ETA unavailable');
    expect(etaLabel(Number.NaN)).toBe('ETA unavailable');
    expect(etaLabel(Number.POSITIVE_INFINITY)).toBe('ETA unavailable');
    expect(etaLabel(24 * 60 * 60 + 1)).toBe('ETA unavailable');
    expect(isUnknownEta(300)).toBe(true);
    expect(isUnknownEta(0)).toBe(true);
  });

  it('rounds a real positive finite ETA up to whole minutes', () => {
    expect(etaLabel(1)).toBe('1 min');
    expect(etaLabel(61)).toBe('2 min');
    expect(etaLabel(120)).toBe('2 min');
    expect(isUnknownEta(301)).toBe(false);
  });

  it('reads an ETA from additive WS payloads without trusting malformed values', () => {
    expect(etaFromRideMessage({ type: 'ride.updated', eta_seconds: 300 })).toBe(300);
    expect(etaFromRideMessage({ type: 'ride.updated', ride: { eta_seconds: 90 } })).toBe(90);
    expect(etaFromRideMessage({ type: 'ride.updated', eta_seconds: '90' })).toBeUndefined();
    expect(etaFromRideMessage({ type: 'ride.updated', eta_seconds: 0 })).toBeUndefined();
    expect(etaFromRideMessage({ type: 'ride.updated', eta_seconds: Number.NaN })).toBeUndefined();
  });

  it('places the driver marker from the accepted ride.updated payload', () => {
    expect(driverPointFromRideMessage({
      type: 'ride.updated',
      status: 'accepted',
      driver: { location: { lat: 40.713, lng: -74.006, heading: 135 } },
    })).toEqual({ lat: 40.713, lng: -74.006, heading: 135, label: 'Driver' });
    expect(driverPointFromRideMessage({ type: 'ride.updated', status: 'accepted' })).toBeUndefined();
    expect(driverPointFromRideMessage({
      type: 'ride.updated',
      driver: { location: { lat: '40.713', lng: -74.006 } },
    })).toBeUndefined();
  });
});

describe('ride data helpers', () => {
  it('uses the latest confirmed destination instead of a stale fallback', () => {
    const stale = { lat: 40.758, lng: -73.9855, label: 'Old destination' };
    const latest = { lat: 9.9281, lng: -84.0907, label: 'E2E Transit' };
    expect(latestRiderDestination(latest, stale)).toEqual(latest);
  });

  it('clears stale route geometry and route ETA before an active-trip retry', () => {
    expect(riderRouteRetryReset()).toEqual({
      routeState: { status: 'error' },
      etaSeconds: undefined,
      totalDistanceM: undefined,
      totalDurationS: undefined,
      rideEta: undefined,
    });
  });

  it('only pings while matching or on trip', () => {
    expect(isRiderLocationLive('matching')).toBe(true);
    expect(isRiderLocationLive('trip')).toBe(true);
    expect(isRiderLocationLive('home')).toBe(false);
    expect(isRiderLocationLive('receipt')).toBe(false);
  });

  it('reads ordered server stops and drops malformed coordinates', () => {
    expect(pointsFromStops([
      { id: 'a', lat: 1, lng: 2, address: 'A' },
      { id: 'b' },
      { id: 'c', lat: Number.NaN, lng: 3 },
    ])).toEqual([{ lat: 1, lng: 2, label: 'A' }]);
    expect(pointsFromStops(undefined)).toEqual([]);
  });

  it('uses one concise copy hierarchy for rider trip states', () => {
    expect(riderStatusCopy('pending')).toEqual({ primary: 'Finding a driver', eyebrow: 'RIDE REQUESTED' });
    expect(riderStatusCopy('accepted', { etaSeconds: 120 })).toEqual({
      primary: 'Driver on the way',
      eyebrow: 'DRIVER ASSIGNED',
      supporting: 'ETA 2 min',
    });
    expect(riderStatusCopy('accepted', { etaSeconds: 300 }).supporting).toBeUndefined();
    expect(riderStatusCopy('driver_arrived')).toEqual({
      primary: 'Driver arrived',
      eyebrow: 'PICKUP',
      supporting: 'Waiting at pickup',
    });
    expect(riderStatusCopy('in_progress', { destinationLabel: 'Escazú' })).toEqual({
      primary: 'On the way',
      eyebrow: 'LIVE TRIP',
      supporting: 'Destination · Escazú',
    });
    expect(riderStatusCopy('completed')).toEqual({ primary: 'Ride complete', eyebrow: 'RECEIPT' });
    expect(riderStatusCopy('pending', { error: 'Route unavailable.' })).toEqual({
      primary: 'Route unavailable.',
      eyebrow: 'RIDE ERROR',
    });
  });

  it('labels pending rides for the matching screen', () => {
    expect(statusLabel('pending')).toBe('Finding a driver');
    expect(statusLabel('in_progress')).toBe('On the way');
  });
});
