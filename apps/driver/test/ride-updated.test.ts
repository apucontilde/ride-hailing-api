import { describe, expect, it } from 'vitest';
import type { DriverStage, RideSnapshot, RideStopSnapshot } from '../src/core/model';
import { stageAfterRideUpdated, type RideUpdatedLike } from '../src/core/stage';
import {
  exitRideLifecycle,
  initialRideLifecycle,
} from '../src/core/tripExit';
import {
  applyRideUpdatedFrame,
  applyRideUpdatedToRide,
} from '../src/features/trip/rideUpdated';
import { routeTargetsForStage } from '../src/features/trip/routeTargets';
import { routeWaypointKey } from '../src/features/trip/useDriverRoute';

const DRIVER = { lat: 9.93, lng: -84.08 };
const PICKUP = { lat: 9.94, lng: -84.07 };
const DROPOFF = { lat: 9.95, lng: -84.06 };
const STOP_1 = { lat: 9.945, lng: -84.075 };
const PICKUP_SNAP = { snappedLat: 9.9401, snappedLng: -84.0701 };
const DROPOFF_SNAP = { snappedLat: 9.9501, snappedLng: -84.0601 };
const STOP_1_SNAP = { snappedLat: 9.9451, snappedLng: -84.0751 };

function stop(
  sequence: number,
  at: { lat: number; lng: number },
  overrides: Partial<RideStopSnapshot> = {},
): RideStopSnapshot {
  return {
    id: `stop-${sequence}`,
    sequence,
    kind: 'stop',
    ...at,
    status: 'pending',
    passed_at: null,
    ...overrides,
  };
}

function ride(overrides: Partial<RideSnapshot> = {}): RideSnapshot {
  return {
    id: 'ride-1',
    status: 'in_progress',
    pickup: { ...PICKUP, ...PICKUP_SNAP },
    dropoff: { ...DROPOFF, ...DROPOFF_SNAP },
    pickupAddress: 'Raw Pickup',
    dropoffAddress: 'Raw Dropoff',
    version: 4,
    stops: [
      stop(1, STOP_1, { ...STOP_1_SNAP, address: 'Raw Stop One' }),
      stop(2, DROPOFF, { kind: 'destination', ...DROPOFF_SNAP, address: 'Raw Dropoff' }),
    ],
    ...overrides,
  };
}

describe('WS ride.updated PlaceInfo + version application', () => {
  it('applies accepted/destination PlaceInfo raw+snapped fields, version, and preserves intermediate stops', () => {
    const current = ride();
    const message: RideUpdatedLike = {
      type: 'ride.updated',
      ride_id: 'ride-1',
      status: 'in_progress',
      version: 5,
      dropoff: {
        lat: 9.97,
        lng: -84.04,
        address: 'Changed Destination',
        snapped_lat: 9.9701,
        snapped_lng: -84.0401,
      },
    };
    const applied = applyRideUpdatedToRide(current, message);
    expect(applied.ride?.version).toBe(5);
    expect(applied.ride?.dropoff).toEqual({
      lat: 9.97,
      lng: -84.04,
      snappedLat: 9.9701,
      snappedLng: -84.0401,
    });
    expect(applied.ride?.dropoffAddress).toBe('Changed Destination');
    expect(applied.ride?.pickup).toEqual(current.pickup);
    expect(applied.ride?.pickupAddress).toBe('Raw Pickup');
    expect(applied.ride?.stops).toEqual(current.stops);
    expect(applied.ride?.stops).toBe(current.stops);
  });

  it('updates raw+snapped pickup on accepted frames while keeping stops metadata', () => {
    const accepted: RideSnapshot = {
      id: 'ride-1',
      status: 'accepted',
      stops: [],
      stopsUnavailable: true,
    };
    const applied = applyRideUpdatedToRide(accepted, {
      type: 'ride.updated',
      ride_id: 'ride-1',
      status: 'accepted',
      version: 1,
      pickup: {
        lat: PICKUP.lat,
        lng: PICKUP.lng,
        address: 'Accepted Pickup',
        snapped_lat: PICKUP_SNAP.snappedLat,
        snapped_lng: PICKUP_SNAP.snappedLng,
      },
      dropoff: {
        lat: DROPOFF.lat,
        lng: DROPOFF.lng,
        address: 'Accepted Dropoff',
        snapped_lat: DROPOFF_SNAP.snappedLat,
        snapped_lng: DROPOFF_SNAP.snappedLng,
      },
    });
    expect(applied.ride?.pickup).toEqual({ ...PICKUP, ...PICKUP_SNAP });
    expect(applied.ride?.pickupAddress).toBe('Accepted Pickup');
    expect(applied.ride?.dropoff).toEqual({ ...DROPOFF, ...DROPOFF_SNAP });
    expect(applied.ride?.dropoffAddress).toBe('Accepted Dropoff');
    expect(applied.ride?.stopsUnavailable).toBe(true);
    expect(applied.ride?.version).toBe(1);
  });

  it('falls back to raw and drops old snaps when the new PlaceInfo snapped pair is malformed', () => {
    const current = ride();
    const applied = applyRideUpdatedToRide(current, {
      type: 'ride.updated',
      ride_id: 'ride-1',
      status: 'in_progress',
      dropoff: {
        lat: 9.97,
        lng: -84.04,
        snapped_lat: 0,
        snapped_lng: 0,
      },
    });
    expect(applied.ride?.dropoff).toEqual({ lat: 9.97, lng: -84.04 });
    expect(applied.ride?.dropoff).not.toHaveProperty('snappedLat');
    expect(applied.ride?.dropoffAddress).toBe('Raw Dropoff');
    expect(applied.ride?.stops).toBe(current.stops);
  });

  it('refreshes the raw route target waypoint key after a destination change while preserving stops', () => {
    const current = ride();
    const applied = applyRideUpdatedToRide(current, {
      type: 'ride.updated',
      ride_id: 'ride-1',
      status: 'in_progress',
      version: 6,
      dropoff: {
        lat: 9.97,
        lng: -84.04,
        address: 'Changed Destination',
        snapped_lat: 9.9701,
        snapped_lng: -84.0401,
      },
    });
    const before = routeTargetsForStage('in_progress', DRIVER, current);
    const after = routeTargetsForStage('in_progress', DRIVER, applied.ride);
    expect(after?.waypoints).toEqual([
      STOP_1,
      { lat: 9.97, lng: -84.04 },
    ]);
    expect(routeWaypointKey(after?.waypoints)).not.toBe(routeWaypointKey(before?.waypoints));
  });

  it('leaves unrelated ride snapshots intact when a frame has no PlaceInfo or version', () => {
    const current = ride();
    const applied = applyRideUpdatedToRide(current, {
      type: 'ride.updated',
      ride_id: 'ride-1',
      status: 'driver_arrived',
    });
    expect(applied.ride).toBe(current);
  });

  it('applies a real {type,data} enveloped frame carrying version and snapped PlaceInfo', () => {
    const current = ride({ version: 4 });
    const frame: RideUpdatedLike = {
      type: 'ride.updated',
      data: {
        ride_id: 'ride-1',
        version: 5,
        status: 'in_progress',
        dropoff: {
          lat: 9.97,
          lng: -84.04,
          address: 'Envelope Destination',
          snapped_lat: 9.9701,
          snapped_lng: -84.0401,
        },
      },
    };
    const applied = applyRideUpdatedToRide(current, frame);
    expect(applied.ride?.version).toBe(5);
    expect(applied.ride?.dropoff).toEqual({
      lat: 9.97,
      lng: -84.04,
      snappedLat: 9.9701,
      snappedLng: -84.0401,
    });
    expect(applied.ride?.dropoffAddress).toBe('Envelope Destination');
  });

  it('rejects older-version frames before applying PlaceInfo, eta or version', () => {
    const current = ride({ version: 5 });
    const stale: RideUpdatedLike = {
      type: 'ride.updated',
      data: {
        ride_id: 'ride-1',
        version: 4,
        status: 'in_progress',
        eta_seconds: 120,
        dropoff: {
          lat: 9.97,
          lng: -84.04,
          address: 'Stale Destination',
          snapped_lat: 9.9701,
          snapped_lng: -84.0401,
        },
      },
    };
    const applied = applyRideUpdatedToRide(current, stale);
    expect(applied.ride).toBe(current);
    expect(applied.ride?.version).toBe(5);
    expect(applied.ride?.dropoff).toEqual(current.dropoff);
    expect(applied.ride?.dropoffAddress).toBe('Raw Dropoff');
    expect(applied.etaSeconds).toBeUndefined();

    const decision = applyRideUpdatedFrame(
      initialRideLifecycle(),
      'ride-1',
      current,
      stale,
    );
    expect(decision.ignored).toBe(false);
    expect(decision.stale).toBe(true);
    expect(decision.status).toBeUndefined();
    expect(decision.payment).toBeUndefined();
    expect(decision.ride).toBe(current);
    expect(decision.etaSeconds).toBeUndefined();
  });

  it('does not regress stage when a delayed older accepted frame arrives after in_progress', () => {
    const current = ride({ status: 'in_progress', version: 5 });
    const staleAccepted: RideUpdatedLike = {
      type: 'ride.updated',
      ride_id: 'ride-1',
      status: 'accepted',
      version: 4,
    };
    const decision = applyRideUpdatedFrame(
      initialRideLifecycle(),
      'ride-1',
      current,
      staleAccepted,
    );
    expect(decision.ignored).toBe(false);
    expect(decision.stale).toBe(true);
    expect(decision.frameRideId).toBeUndefined();
    expect(decision.status).toBeUndefined();
    expect(decision.payment).toBeUndefined();
    expect(decision.ride).toBe(current);
    expect(stageAfterRideUpdated('in_progress', staleAccepted, 'ride-1', current))
      .toBe('in_progress');
  });

  it('ignores older payment, completion, eta, and route-bearing frames before side effects', () => {
    const current = ride({ status: 'in_progress', version: 5 });
    const staleFrames: RideUpdatedLike[] = [
      {
        type: 'ride.updated',
        ride_id: 'ride-1',
        status: 'completed',
        version: 4,
        payment_status: 'paid',
        payment_method_type: 'cash',
      },
      {
        type: 'ride.updated',
        ride_id: 'ride-1',
        version: 4,
        payment_status: 'paid',
        payment_method_type: 'cash',
      },
      {
        type: 'ride.updated',
        ride_id: 'ride-1',
        status: 'in_progress',
        version: 4,
        eta_seconds: 120,
        dropoff: {
          lat: 9.97,
          lng: -84.04,
          address: 'Stale Destination',
          snapped_lat: 9.9701,
          snapped_lng: -84.0401,
        },
      },
      {
        type: 'ride.updated',
        data: {
          ride_id: 'ride-1',
          version: 4,
          eta_seconds: 90,
          payment_status: 'paid',
          payment_method_type: 'cash',
        },
      },
    ];
    for (const message of staleFrames) {
      const decision = applyRideUpdatedFrame(
        initialRideLifecycle(),
        'ride-1',
        current,
        message,
      );
      expect(decision.ignored).toBe(false);
      expect(decision.stale).toBe(true);
      expect(decision.frameRideId).toBeUndefined();
      expect(decision.status).toBeUndefined();
      expect(decision.payment).toBeUndefined();
      expect(decision.etaSeconds).toBeUndefined();
      expect(decision.ride).toBe(current);
      expect(decision.ride?.dropoff).toEqual(current.dropoff);
      expect(decision.ride?.dropoffAddress).toBe('Raw Dropoff');
      expect(stageAfterRideUpdated('in_progress', message, 'ride-1', current))
        .toBe('in_progress');
    }
  });

  it('keeps status-less frames non-transitional while applying current-version payment metadata', () => {
    const current = ride({ status: 'in_progress', version: 5 });
    const message: RideUpdatedLike = {
      type: 'ride.updated',
      ride_id: 'ride-1',
      version: 5,
      payment_status: 'paid',
      payment_method_type: 'cash',
    };
    const decision = applyRideUpdatedFrame(
      initialRideLifecycle(),
      'ride-1',
      current,
      message,
    );
    expect(decision.ignored).toBe(false);
    expect(decision.stale).toBe(false);
    expect(decision.status).toBeUndefined();
    expect(decision.payment).toMatchObject({
      status: 'paid',
      methodType: 'cash',
      version: 5,
    });
    expect(decision.ride).toBe(current);
    expect(stageAfterRideUpdated('in_progress', message, 'ride-1', current))
      .toBe('in_progress');
    expect(stageAfterRideUpdated('completed', message, 'ride-1', current))
      .toBe('completed');
  });

  it('still applies current and newer accepted/in_progress/driver_arrived/completed frames', () => {
    const cases: Array<{
      prior: DriverStage;
      status: string;
      version: number;
      expectedStage: DriverStage;
      expectedVersion: number;
    }> = [
      { prior: 'none', status: 'accepted', version: 4, expectedStage: 'enroute', expectedVersion: 4 },
      { prior: 'none', status: 'accepted', version: 5, expectedStage: 'enroute', expectedVersion: 5 },
      { prior: 'enroute', status: 'driver_arrived', version: 4, expectedStage: 'arrived', expectedVersion: 4 },
      { prior: 'arrived', status: 'in_progress', version: 5, expectedStage: 'in_progress', expectedVersion: 5 },
      { prior: 'in_progress', status: 'completed', version: 5, expectedStage: 'completed', expectedVersion: 5 },
      { prior: 'completed', status: 'completed', version: 4, expectedStage: 'completed', expectedVersion: 4 },
    ];
    for (const item of cases) {
      const current = ride({ version: 4 });
      const message: RideUpdatedLike = {
        type: 'ride.updated',
        ride_id: 'ride-1',
        status: item.status,
        version: item.version,
      };
      const decision = applyRideUpdatedFrame(
        initialRideLifecycle(),
        'ride-1',
        current,
        message,
      );
      expect(decision.ignored).toBe(false);
      expect(decision.stale).toBe(false);
      expect(decision.status).toBe(item.status);
      expect(decision.frameRideId).toBe('ride-1');
      expect(decision.ride?.version).toBe(item.expectedVersion);
      expect(stageAfterRideUpdated(item.prior, message, 'ride-1', current))
        .toBe(item.expectedStage);
    }
  });

  it('preserves legacy behavior for missing or malformed source versions', () => {
    const current = ride({ status: 'in_progress', version: 5 });
    const versions: unknown[] = [undefined, -1, '4', 4.5];
    for (const version of versions) {
      const message: RideUpdatedLike = {
        type: 'ride.updated',
        ride_id: 'ride-1',
        status: 'accepted',
        ...(version === undefined ? {} : { version }),
      };
      const decision = applyRideUpdatedFrame(
        initialRideLifecycle(),
        'ride-1',
        current,
        message,
      );
      expect(decision.ignored).toBe(false);
      expect(decision.stale).toBe(false);
      expect(decision.status).toBe('accepted');
      expect(decision.ride?.version).toBe(5);
      expect(stageAfterRideUpdated('in_progress', message, 'ride-1', current))
        .toBe('enroute');
    }
  });
});

describe('WS ride.updated lifecycle/ride-id guards', () => {
  it('ignores frames for an exited completed ride before applying PlaceInfo', () => {
    const lifecycle = exitRideLifecycle(initialRideLifecycle(), 'ride-1');
    const current = ride({ status: 'completed' });
    const decision = applyRideUpdatedFrame(lifecycle, undefined, current, {
      type: 'ride.updated',
      ride_id: 'ride-1',
      status: 'in_progress',
      dropoff: { lat: 9.97, lng: -84.04, snapped_lat: 9.9701, snapped_lng: -84.0401 },
    });
    expect(decision.ignored).toBe(true);
    expect(decision.ride).toBe(current);
    expect(decision.frameRideId).toBeUndefined();
  });

  it('ignores frames for a different active ride and frames with no ride id while idle', () => {
    const lifecycle = initialRideLifecycle();
    const current = ride();
    const wrongRide = applyRideUpdatedFrame(lifecycle, 'ride-1', current, {
      type: 'ride.updated',
      ride_id: 'ride-2',
      status: 'in_progress',
      dropoff: { lat: 9.97, lng: -84.04, snapped_lat: 9.9701, snapped_lng: -84.0401 },
    });
    expect(wrongRide.ignored).toBe(true);
    expect(wrongRide.ride).toBe(current);

    const idle = applyRideUpdatedFrame(lifecycle, undefined, null, {
      type: 'ride.updated',
      status: 'accepted',
      dropoff: { lat: 9.97, lng: -84.04 },
    });
    expect(idle.ignored).toBe(true);
    expect(idle.ride).toBeNull();
  });

  it('applies matching active-ride destination changes and exposes eta/frame id', () => {
    const lifecycle = initialRideLifecycle();
    const current = ride();
    const decision = applyRideUpdatedFrame(lifecycle, 'ride-1', current, {
      type: 'ride.updated',
      ride_id: 'ride-1',
      status: 'in_progress',
      version: 7,
      eta_seconds: 240,
      dropoff: {
        lat: 9.97,
        lng: -84.04,
        address: 'Changed Destination',
        snapped_lat: 9.9701,
        snapped_lng: -84.0401,
      },
    });
    expect(decision.ignored).toBe(false);
    expect(decision.frameRideId).toBe('ride-1');
    expect(decision.etaSeconds).toBe(240);
    expect(decision.ride?.version).toBe(7);
    expect(decision.ride?.dropoffAddress).toBe('Changed Destination');
    expect(decision.ride?.stops).toEqual(current.stops);
  });
});
