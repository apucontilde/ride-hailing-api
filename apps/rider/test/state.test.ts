import { describe, expect, it } from 'vitest';
import {
  driverPointFromRideMessage,
  etaFromRideMessage,
  etaLabel,
  isRiderLocationLive,
  pointsFromStops,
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

  it('restores the correct screen from a persisted status', () => {
    expect(stageFromRide(undefined)).toBe('home');
    expect(stageFromRide('pending')).toBe('matching');
    expect(stageFromRide('driver_arrived')).toBe('trip');
    expect(stageFromRide('completed')).toBe('receipt');
  });
});

describe('ETA honesty', () => {
  it('never renders the 300 sentinel as five minutes', () => {
    expect(etaLabel(300)).toBe('ETA unavailable');
    expect(etaLabel(undefined)).toBe('ETA unavailable');
    expect(etaLabel(-1)).toBe('ETA unavailable');
  });

  it('rounds a real ETA up to whole minutes', () => {
    expect(etaLabel(0)).toBe('Arriving now');
    expect(etaLabel(61)).toBe('2 min');
    expect(etaLabel(120)).toBe('2 min');
  });

  it('reads an ETA from additive WS payloads without trusting non-numbers', () => {
    expect(etaFromRideMessage({ type: 'ride.updated', eta_seconds: 300 })).toBe(300);
    expect(etaFromRideMessage({ type: 'ride.updated', ride: { eta_seconds: 90 } })).toBe(90);
    expect(etaFromRideMessage({ type: 'ride.updated', eta_seconds: '90' })).toBeUndefined();
  });

  it('places the driver marker from the accepted ride.updated payload', () => {
    expect(driverPointFromRideMessage({
      type: 'ride.updated',
      status: 'accepted',
      driver: { location: { lat: 40.713, lng: -74.006 } },
    })).toEqual({ lat: 40.713, lng: -74.006, label: 'Driver' });
    expect(driverPointFromRideMessage({ type: 'ride.updated', status: 'accepted' })).toBeUndefined();
    expect(driverPointFromRideMessage({
      type: 'ride.updated',
      driver: { location: { lat: '40.713', lng: -74.006 } },
    })).toBeUndefined();
  });
});

describe('ride data helpers', () => {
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

  it('labels pending rides for the matching screen', () => {
    expect(statusLabel('pending')).toBe('Requested · waiting for acceptance');
    expect(statusLabel('in_progress')).toBe('Trip in progress');
  });
});
