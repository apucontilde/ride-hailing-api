import { describe, expect, it } from 'vitest';
import { tripStateRailCopy, tripStateRailIndex } from '../../../packages/ui/src/components/TripStateRailModel';
import { stageAfterLocation, stageAfterRideUpdated, stageForStatus } from '../src/core/stage';
import type { DriverStage } from '../src/core/model';

describe('driver stage transitions', () => {
  it('uses unique primary copy and rail order for every trip state', () => {
    expect(tripStateRailCopy('enroute')).toEqual({ primary: 'En route to pickup', eyebrow: 'TRIP' });
    expect(tripStateRailCopy('arrived')).toEqual({ primary: 'At pickup', eyebrow: 'PICKUP' });
    expect(tripStateRailCopy('in_progress')).toEqual({ primary: 'Ride in progress', eyebrow: 'LIVE TRIP' });
    expect(tripStateRailCopy('completed')).toEqual({ primary: 'Trip complete', eyebrow: 'RECEIPT' });
    expect(tripStateRailIndex('enroute')).toBe(0);
    expect(tripStateRailIndex('arrived')).toBe(1);
    expect(tripStateRailIndex('in_progress')).toBe(2);
    expect(tripStateRailIndex('completed')).toBe(3);
  });

  it('maps only authoritative ride.updated statuses to stages', () => {
    expect(stageForStatus('accepted')).toBe('enroute');
    expect(stageForStatus('driver_arrived')).toBe('arrived');
    expect(stageForStatus('in_progress')).toBe('in_progress');
    expect(stageForStatus('completed')).toBe('completed');
    expect(stageForStatus('near_pickup')).toBe('none');
  });

  it('walks enroute → arrived → in progress → completion', () => {
    let stage: DriverStage = 'none';
    stage = stageAfterRideUpdated(stage, { type: 'ride.updated', ride_id: 'r1', status: 'accepted' }, 'r1');
    expect(stage).toBe('enroute');
    stage = stageAfterRideUpdated(stage, { type: 'ride.updated', ride_id: 'r1', status: 'driver_arrived' }, 'r1');
    expect(stage).toBe('arrived');
    stage = stageAfterRideUpdated(stage, { type: 'ride.updated', ride_id: 'r1', status: 'in_progress' }, 'r1');
    expect(stage).toBe('in_progress');
    stage = stageAfterRideUpdated(stage, { type: 'ride.updated', ride_id: 'r1', status: 'completed' }, 'r1');
    expect(stage).toBe('completed');
  });

  it('never advances from advisory location telemetry', () => {
    const enroute: DriverStage = 'enroute';
    expect(stageAfterLocation(enroute, true, 5)).toBe('enroute');
    expect(stageAfterLocation(enroute, false, 500)).toBe('enroute');
    expect(stageAfterRideUpdated(enroute, {
      type: 'ride.updated', ride_id: 'r1', status: 'near_pickup', near_pickup: true,
    }, 'r1')).toBe('enroute');
  });

  it('ignores frames for another ride and clears terminal rides', () => {
    expect(stageAfterRideUpdated('enroute', {
      type: 'ride.updated', ride_id: 'other', status: 'driver_arrived',
    }, 'r1')).toBe('enroute');
    expect(stageAfterRideUpdated('in_progress', {
      type: 'ride.updated', ride_id: 'r1', status: 'cancelled',
    }, 'r1')).toBe('none');
  });
});
