import { describe, expect, it } from 'vitest';
import type { ModelRide, ModelRideStop, RideUpdatedMessage } from '@ride-hailing/api-client';
import {
  initialRiderLifecycleState,
  riderLifecycleReducer,
  type RiderLifecycleState,
} from '../src/features/ride/state';
import {
  applyRideUpdatedPlaceInfo,
  applyRiderRidePlaceInfo,
  parseRiderStops,
} from '../src/features/ride/stops';

const PICKUP = { lat: 9.93, lng: -84.08 };
const DROPOFF = { lat: 9.95, lng: -84.06 };
const PICKUP_SNAPPED = { snapped_lat: 9.9301, snapped_lng: -84.0801 };
const DROPOFF_SNAPPED = { snapped_lat: 9.9501, snapped_lng: -84.0601 };

function makeRide(extra: Record<string, unknown> = {}): ModelRide {
  return {
    id: 'ride-1',
    rider_id: 'rider-1',
    status: 'in_progress',
    version: 3,
    pickup_lat: PICKUP.lat,
    pickup_lng: PICKUP.lng,
    pickup_address: 'Raw Pickup',
    dropoff_lat: DROPOFF.lat,
    dropoff_lng: DROPOFF.lng,
    dropoff_address: 'Raw Dropoff',
    ...extra,
  } as unknown as ModelRide;
}

function stopRow(extra: Record<string, unknown> = {}): ModelRideStop {
  return {
    id: 's1',
    sequence: 1,
    kind: 'stop',
    lat: 9.935,
    lng: -84.075,
    address: 'Raw Stop One',
    status: 'pending',
    passed_at: null,
    ...extra,
  } as unknown as ModelRideStop;
}

function destinationRow(extra: Record<string, unknown> = {}): ModelRideStop {
  return {
    id: 'dest',
    sequence: 2,
    kind: 'destination',
    lat: DROPOFF.lat,
    lng: DROPOFF.lng,
    address: 'Raw Dropoff',
    status: 'pending',
    passed_at: null,
    ...extra,
  } as unknown as ModelRideStop;
}

function restoredTrip(
  ride: ModelRide = makeRide(),
  stops: readonly ModelRideStop[] = [stopRow(), destinationRow()],
): RiderLifecycleState {
  return riderLifecycleReducer(initialRiderLifecycleState('home'), {
    type: 'rideRestored',
    ride,
    stops,
  });
}

function updatedMessage(extra: Record<string, unknown>): RideUpdatedMessage {
  return {
    type: 'ride.updated',
    ride_id: 'ride-1',
    status: 'in_progress',
    ...extra,
  } as RideUpdatedMessage;
}

describe('rider reducer WS ride.updated PlaceInfo snap hydration', () => {
  it('merges pickup/dropoff raw+snapped PlaceInfo into the active ride and destination sentinel', () => {
    const before = restoredTrip(
      makeRide({ pickup_snapped_lat: 9.0, pickup_snapped_lng: -84.0 }),
      [
        stopRow({
          snapped_lat: 9.9351,
          snapped_lng: -84.0751,
        }),
        destinationRow({
          address: 'Old Destination',
          snapped_lat: 9.01,
          snapped_lng: -84.01,
        }),
      ],
    );
    const next = riderLifecycleReducer(before, {
      type: 'rideUpdated',
      message: updatedMessage({
        pickup: {
          lat: PICKUP.lat,
          lng: PICKUP.lng,
          address: 'Updated Pickup',
          ...PICKUP_SNAPPED,
        },
        dropoff: {
          lat: 9.96,
          lng: -84.04,
          address: 'Updated Destination',
          snapped_lat: 9.9601,
          snapped_lng: -84.0401,
        },
      }),
    });

    expect(next.ride).toMatchObject({
      id: 'ride-1',
      status: 'in_progress',
      version: 3,
      pickup_lat: PICKUP.lat,
      pickup_lng: PICKUP.lng,
      pickup_address: 'Updated Pickup',
      pickup_snapped_lat: PICKUP_SNAPPED.snapped_lat,
      pickup_snapped_lng: PICKUP_SNAPPED.snapped_lng,
      dropoff_lat: 9.96,
      dropoff_lng: -84.04,
      dropoff_address: 'Updated Destination',
      dropoff_snapped_lat: 9.9601,
      dropoff_snapped_lng: -84.0401,
    });
    // Non-destination stop rows and their snaps/metadata stay untouched.
    expect(next.rideStops[0]).toBe(before.rideStops[0]);
    expect(next.rideStops[0]).toMatchObject({
      id: 's1',
      address: 'Raw Stop One',
      snappedLat: 9.9351,
      snappedLng: -84.0751,
    });
    // Destination sentinel mirrors raw+snapped dropoff and preserves metadata.
    expect(next.rideStops[1]).toEqual({
      id: 'dest',
      sequence: 2,
      kind: 'destination',
      lat: 9.96,
      lng: -84.04,
      address: 'Updated Destination',
      status: 'pending',
      passed_at: null,
      snappedLat: 9.9601,
      snappedLng: -84.0401,
    });
    expect(next.stage).toBe('trip');
    expect(next.rideStops).not.toBe(before.rideStops);
    expect(next.ride).not.toBe(before.ride);
  });

  it('clears stale destination snaps on destination change and preserves untouched endpoint snaps', () => {
    const before = restoredTrip(
      makeRide({
        pickup_snapped_lat: PICKUP_SNAPPED.snapped_lat,
        pickup_snapped_lng: PICKUP_SNAPPED.snapped_lng,
        dropoff_snapped_lat: DROPOFF_SNAPPED.snapped_lat,
        dropoff_snapped_lng: DROPOFF_SNAPPED.snapped_lng,
      }),
      [
        stopRow({ snapped_lat: 9.9351, snapped_lng: -84.0751 }),
        destinationRow({
          ...DROPOFF_SNAPPED,
          snappedLat: DROPOFF_SNAPPED.snapped_lat,
          snappedLng: DROPOFF_SNAPPED.snapped_lng,
        }),
      ],
    );
    const next = riderLifecycleReducer(before, {
      type: 'rideUpdated',
      message: updatedMessage({
        dropoff: {
          lat: 9.97,
          lng: -84.03,
          address: 'Changed Destination',
          snapped_lat: 0,
          snapped_lng: 0,
        },
      }),
    });

    const ride = next.ride as unknown as Record<string, unknown>;
    expect(ride.dropoff_lat).toBe(9.97);
    expect(ride.dropoff_lng).toBe(-84.03);
    expect(ride.dropoff_address).toBe('Changed Destination');
    expect(ride).not.toHaveProperty('dropoff_snapped_lat');
    expect(ride).not.toHaveProperty('dropoff_snapped_lng');
    expect(ride.pickup_snapped_lat).toBe(PICKUP_SNAPPED.snapped_lat);
    expect(ride.pickup_snapped_lng).toBe(PICKUP_SNAPPED.snapped_lng);

    const sentinel = next.rideStops[1];
    expect(sentinel).toMatchObject({
      id: 'dest',
      sequence: 2,
      kind: 'destination',
      lat: 9.97,
      lng: -84.03,
      address: 'Changed Destination',
      status: 'pending',
      passed_at: null,
    });
    expect(sentinel).not.toHaveProperty('snappedLat');
    expect(sentinel).not.toHaveProperty('snappedLng');
    expect(next.rideStops[0]).toMatchObject({
      snappedLat: 9.9351,
      snappedLng: -84.0751,
    });
  });

  it('ignores wrong-ride, stale-version and completed-terminal PlaceInfo frames', () => {
    const before = restoredTrip(makeRide(), [
      stopRow(),
      destinationRow({ snapped_lat: 9.9501, snapped_lng: -84.0601 }),
    ]);

    const wrongRide = riderLifecycleReducer(before, {
      type: 'rideUpdated',
      message: {
        type: 'ride.updated',
        ride_id: 'ride-other',
        status: 'in_progress',
        dropoff: { lat: 9.97, lng: -84.03, snapped_lat: 9.9701, snapped_lng: -84.0301 },
      } as RideUpdatedMessage,
    });
    expect(wrongRide).toBe(before);

    const staleVersion = riderLifecycleReducer(before, {
      type: 'rideUpdated',
      message: updatedMessage({
        version: 2,
        dropoff: { lat: 9.97, lng: -84.03, snapped_lat: 9.9701, snapped_lng: -84.0301 },
      }),
    });
    expect(staleVersion).toBe(before);

    const completed = riderLifecycleReducer(before, {
      type: 'rideUpdated',
      message: { type: 'ride.updated', ride_id: 'ride-1', status: 'completed' },
    });
    expect(completed.stage).toBe('receipt');
    const late = riderLifecycleReducer(completed, {
      type: 'rideUpdated',
      message: updatedMessage({
        dropoff: { lat: 9.97, lng: -84.03, snapped_lat: 9.9701, snapped_lng: -84.0301 },
      }),
    });
    expect(late).toBe(completed);
    expect(late.rideStops[1]).toMatchObject({
      lat: DROPOFF.lat,
      lng: DROPOFF.lng,
      snappedLat: 9.9501,
      snappedLng: -84.0601,
    });
  });

  it('applies PlaceInfo on a status-less ride.updated frame without wiping other fields', () => {
    const before = restoredTrip(makeRide(), [stopRow(), destinationRow()]);
    const next = riderLifecycleReducer(before, {
      type: 'rideUpdated',
      message: {
        type: 'ride.updated',
        ride_id: 'ride-1',
        pickup: {
          lat: PICKUP.lat,
          lng: PICKUP.lng,
          ...PICKUP_SNAPPED,
        },
      } as RideUpdatedMessage,
    });
    expect(next.ride).toMatchObject({
      id: 'ride-1',
      status: 'in_progress',
      pickup_lat: PICKUP.lat,
      pickup_lng: PICKUP.lng,
      pickup_address: 'Raw Pickup',
      pickup_snapped_lat: PICKUP_SNAPPED.snapped_lat,
      pickup_snapped_lng: PICKUP_SNAPPED.snapped_lng,
    });
    expect(next.rideStops).toBe(before.rideStops);
    expect(next.stage).toBe('trip');

    const noop = riderLifecycleReducer(before, {
      type: 'rideUpdated',
      message: { type: 'ride.updated', ride_id: 'ride-1' } as RideUpdatedMessage,
    });
    expect(noop).toBe(before);
  });

  it('ignores status-less PlaceInfo and payment mutations on a completed terminal ride', () => {
    const before = restoredTrip(makeRide(), [stopRow(), destinationRow()]);
    const completed = riderLifecycleReducer(before, {
      type: 'rideUpdated',
      message: { type: 'ride.updated', ride_id: 'ride-1', status: 'completed' },
    });
    expect(completed.terminalStatus).toBe('completed');

    for (const extra of [
      {
        version: 3,
        dropoff: { lat: 9.97, lng: -84.03, snapped_lat: 9.9701, snapped_lng: -84.0301 },
        payment_status: 'paid',
        payment_method_type: 'cash',
      },
      {
        dropoff: { lat: 9.97, lng: -84.03, snapped_lat: 9.9701, snapped_lng: -84.0301 },
        payment_status: 'failed',
      },
      {
        version: 999,
        pickup: { lat: 8.1, lng: -84.1, snapped_lat: 8.1001, snapped_lng: -84.1001 },
        payment_status: 'paid',
        payment_method_type: 'cash',
      },
    ]) {
      const frame = {
        type: 'ride.updated',
        ride_id: 'ride-1',
        ...extra,
      } as unknown as RideUpdatedMessage;
      const next = riderLifecycleReducer(completed, { type: 'rideUpdated', message: frame });
      expect(next).toBe(completed);
    }

    // A completed receipt restored without a terminal tombstone is also guarded.
    const restoredCompleted = restoredTrip(makeRide({ status: 'completed' }), [stopRow(), destinationRow()]);
    expect(restoredCompleted.stage).toBe('receipt');
    const late = riderLifecycleReducer(restoredCompleted, {
      type: 'rideUpdated',
      message: {
        type: 'ride.updated',
        ride_id: 'ride-1',
        dropoff: { lat: 9.97, lng: -84.03, snapped_lat: 9.9701, snapped_lng: -84.0301 },
        payment_status: 'paid',
      } as RideUpdatedMessage,
    });
    expect(late).toBe(restoredCompleted);
  });

  it('recovers snap fields on the missing-local-ride WS path', () => {
    const home = initialRiderLifecycleState('home');
    const accepted = riderLifecycleReducer(home, {
      type: 'rideUpdated',
      message: {
        type: 'ride.updated',
        ride_id: 'ride-9',
        status: 'accepted',
        pickup: {
          lat: PICKUP.lat,
          lng: PICKUP.lng,
          address: 'Recovered Pickup',
          ...PICKUP_SNAPPED,
        },
        dropoff: {
          lat: DROPOFF.lat,
          lng: DROPOFF.lng,
          address: 'Recovered Dropoff',
          ...DROPOFF_SNAPPED,
        },
      } as RideUpdatedMessage,
    });
    expect(accepted).toMatchObject({
      stage: 'trip',
      rideStatus: 'accepted',
      ride: {
        id: 'ride-9',
        status: 'accepted',
        pickup_lat: PICKUP.lat,
        pickup_lng: PICKUP.lng,
        pickup_address: 'Recovered Pickup',
        pickup_snapped_lat: PICKUP_SNAPPED.snapped_lat,
        pickup_snapped_lng: PICKUP_SNAPPED.snapped_lng,
        dropoff_lat: DROPOFF.lat,
        dropoff_lng: DROPOFF.lng,
        dropoff_address: 'Recovered Dropoff',
        dropoff_snapped_lat: DROPOFF_SNAPPED.snapped_lat,
        dropoff_snapped_lng: DROPOFF_SNAPPED.snapped_lng,
      },
      rideStops: [],
    });
  });

  it('direct helper rejects older-version PlaceInfo before touching ride version, places or destination snaps', () => {
    const ride = makeRide({
      version: 4,
      dropoff_snapped_lat: DROPOFF_SNAPPED.snapped_lat,
      dropoff_snapped_lng: DROPOFF_SNAPPED.snapped_lng,
    });
    const stops = parseRiderStops([
      stopRow(),
      destinationRow({
        snapped_lat: DROPOFF_SNAPPED.snapped_lat,
        snapped_lng: DROPOFF_SNAPPED.snapped_lng,
      }),
    ]);
    const current = { ride, stops };
    const dropoff = {
      lat: 9.97,
      lng: -84.03,
      address: 'Stale Destination',
      snapped_lat: 9.9701,
      snapped_lng: -84.0301,
    };

    for (const message of [
      { type: 'ride.updated', ride_id: 'ride-1', version: 3, dropoff },
      { type: 'ride.updated', data: { ride_id: 'ride-1', version: 3, dropoff } },
    ]) {
      const result = applyRiderRidePlaceInfo(current, message);
      expect(result.ride).toBe(ride);
      expect(result.stops).toBe(stops);
      expect(result.ride?.version).toBe(4);
      expect(result.ride).toMatchObject({
        dropoff_lat: DROPOFF.lat,
        dropoff_lng: DROPOFF.lng,
        dropoff_snapped_lat: DROPOFF_SNAPPED.snapped_lat,
        dropoff_snapped_lng: DROPOFF_SNAPPED.snapped_lng,
      });
      expect(result.stops[1]).toMatchObject({
        lat: DROPOFF.lat,
        lng: DROPOFF.lng,
        snappedLat: DROPOFF_SNAPPED.snapped_lat,
        snappedLng: DROPOFF_SNAPPED.snapped_lng,
      });
    }
    expect(applyRideUpdatedPlaceInfo(ride, {
      type: 'ride.updated',
      ride_id: 'ride-1',
      version: 3,
      dropoff,
    })).toBe(ride);
  });

  it('direct helper applies equal-version PlaceInfo and mirrors the destination sentinel', () => {
    const ride = makeRide({ version: 4 });
    const stops = parseRiderStops([
      stopRow(),
      destinationRow({
        snapped_lat: DROPOFF_SNAPPED.snapped_lat,
        snapped_lng: DROPOFF_SNAPPED.snapped_lng,
      }),
    ]);
    const result = applyRiderRidePlaceInfo({ ride, stops }, {
      type: 'ride.updated',
      ride_id: 'ride-1',
      version: 4,
      dropoff: {
        lat: 9.97,
        lng: -84.03,
        address: 'Equal Destination',
        snapped_lat: 9.9701,
        snapped_lng: -84.0301,
      },
    });
    expect(result.ride).toMatchObject({
      version: 4,
      dropoff_lat: 9.97,
      dropoff_lng: -84.03,
      dropoff_address: 'Equal Destination',
      dropoff_snapped_lat: 9.9701,
      dropoff_snapped_lng: -84.0301,
    });
    expect(result.stops[1]).toMatchObject({
      id: 'dest',
      kind: 'destination',
      lat: 9.97,
      lng: -84.03,
      address: 'Equal Destination',
      snappedLat: 9.9701,
      snappedLng: -84.0301,
    });
  });

  it('direct helper advances to a newer version and prevents later older-version snap rollback', () => {
    const ride = makeRide({ version: 4 });
    const stops = parseRiderStops([
      stopRow(),
      destinationRow({
        snapped_lat: DROPOFF_SNAPPED.snapped_lat,
        snapped_lng: DROPOFF_SNAPPED.snapped_lng,
      }),
    ]);
    const newer = applyRiderRidePlaceInfo({ ride, stops }, {
      type: 'ride.updated',
      ride_id: 'ride-1',
      version: 5,
      dropoff: {
        lat: 9.97,
        lng: -84.03,
        address: 'Newer Destination',
        snapped_lat: 9.9701,
        snapped_lng: -84.0301,
      },
    });
    expect(newer.ride).toMatchObject({
      version: 5,
      dropoff_lat: 9.97,
      dropoff_lng: -84.03,
      dropoff_address: 'Newer Destination',
      dropoff_snapped_lat: 9.9701,
      dropoff_snapped_lng: -84.0301,
    });
    expect(newer.stops[1]).toMatchObject({
      lat: 9.97,
      lng: -84.03,
      snappedLat: 9.9701,
      snappedLng: -84.0301,
    });

    const olderAfterNewer = applyRiderRidePlaceInfo(newer, {
      type: 'ride.updated',
      ride_id: 'ride-1',
      version: 4,
      dropoff: {
        lat: DROPOFF.lat,
        lng: DROPOFF.lng,
        address: 'Rolled Back Destination',
        snapped_lat: DROPOFF_SNAPPED.snapped_lat,
        snapped_lng: DROPOFF_SNAPPED.snapped_lng,
      },
    });
    expect(olderAfterNewer.ride).toBe(newer.ride);
    expect(olderAfterNewer.stops).toBe(newer.stops);
    expect(olderAfterNewer.ride?.version).toBe(5);
    expect(olderAfterNewer.ride).toMatchObject({
      dropoff_address: 'Newer Destination',
      dropoff_snapped_lat: 9.9701,
      dropoff_snapped_lng: -84.0301,
    });
  });

  it('direct helper applies version-less PlaceInfo frames and preserves the current version', () => {
    const ride = makeRide({ version: 4 });
    const stops = parseRiderStops([
      stopRow(),
      destinationRow({
        snapped_lat: DROPOFF_SNAPPED.snapped_lat,
        snapped_lng: DROPOFF_SNAPPED.snapped_lng,
      }),
    ]);
    const result = applyRiderRidePlaceInfo({ ride, stops }, {
      type: 'ride.updated',
      ride_id: 'ride-1',
      dropoff: {
        lat: 9.97,
        lng: -84.03,
        snapped_lat: 9.9701,
        snapped_lng: -84.0301,
      },
    });
    expect(result.ride).toMatchObject({
      version: 4,
      dropoff_lat: 9.97,
      dropoff_lng: -84.03,
      dropoff_snapped_lat: 9.9701,
      dropoff_snapped_lng: -84.0301,
    });
    expect(result.stops[1]).toMatchObject({
      lat: 9.97,
      lng: -84.03,
      snappedLat: 9.9701,
      snappedLng: -84.0301,
    });

    const malformedVersion = applyRiderRidePlaceInfo({ ride, stops }, {
      type: 'ride.updated',
      ride_id: 'ride-1',
      version: '5',
      dropoff: { lat: 9.98, lng: -84.02 },
    });
    expect(malformedVersion.ride).toMatchObject({
      version: 4,
      dropoff_lat: 9.98,
      dropoff_lng: -84.02,
    });
    expect(malformedVersion.ride).not.toHaveProperty('dropoff_snapped_lat');
    expect(malformedVersion.stops[1]).not.toHaveProperty('snappedLat');
  });

  it('clears ride and stop snaps when the ride reaches a terminal/home reset', () => {
    const before = restoredTrip(
      makeRide({
        pickup_snapped_lat: PICKUP_SNAPPED.snapped_lat,
        pickup_snapped_lng: PICKUP_SNAPPED.snapped_lng,
      }),
      [
        stopRow({ snapped_lat: 9.9351, snapped_lng: -84.0751 }),
        destinationRow({ snapped_lat: 9.9501, snapped_lng: -84.0601 }),
      ],
    );
    const cancelled = riderLifecycleReducer(before, {
      type: 'rideUpdated',
      message: { type: 'ride.updated', ride_id: 'ride-1', status: 'cancelled' },
    });
    expect(cancelled).toMatchObject({
      stage: 'home',
      ride: null,
      rideStops: [],
      terminalRideId: 'ride-1',
      terminalStatus: 'cancelled',
    });
  });
});
