import { describe, expect, it } from 'vitest';
import { isServerMessage, type PlaceInfo, type RideUpdatedMessage } from '../src/ws.js';

function decodeWire(raw: string): unknown {
  return JSON.parse(raw) as unknown;
}

describe('ws PlaceInfo snapped coordinates', () => {
  it('round-trips additive snapped_lat/snapped_lng on ride.updated pickup/dropoff', () => {
    const message: RideUpdatedMessage = {
      type: 'ride.updated',
      ride_id: 'ride-1',
      status: 'accepted',
      pickup: {
        lat: 9.9333,
        lng: -84.0833,
        address: '1 Main St',
        snapped_lat: 9.934,
        snapped_lng: -84.0825,
      },
      dropoff: {
        lat: 9.95,
        lng: -84.1,
        address: 'New destination',
        snapped_lat: 9.951,
        snapped_lng: -84.101,
      },
    };

    const decoded = decodeWire(JSON.stringify(message));
    expect(isServerMessage(decoded)).toBe(true);
    const rideUpdated = decoded as RideUpdatedMessage;
    expect(rideUpdated.pickup?.snapped_lat).toBe(9.934);
    expect(rideUpdated.pickup?.snapped_lng).toBe(-84.0825);
    expect(rideUpdated.dropoff?.snapped_lat).toBe(9.951);
    expect(rideUpdated.dropoff?.snapped_lng).toBe(-84.101);
    // Raw coordinates and address labels stay untouched.
    expect(rideUpdated.pickup?.lat).toBe(9.9333);
    expect(rideUpdated.pickup?.address).toBe('1 Main St');
  });

  it('keeps snapped fields optional for legacy raw-only PlaceInfo', () => {
    const legacy: PlaceInfo = { lat: 9.9333, lng: -84.0833, address: '1 Main St' };
    const message: RideUpdatedMessage = {
      type: 'ride.updated',
      ride_id: 'ride-1',
      pickup: legacy,
      dropoff: { lat: 9.95, lng: -84.1 },
    };

    const decoded = decodeWire(JSON.stringify(message)) as RideUpdatedMessage;
    expect(decoded.pickup?.snapped_lat).toBeUndefined();
    expect(decoded.pickup?.snapped_lng).toBeUndefined();
    expect(decoded.dropoff?.snapped_lat).toBeUndefined();
    expect(decoded.dropoff?.snapped_lng).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(decoded.pickup, 'snapped_lat')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(decoded.pickup, 'snapped_lng')).toBe(false);
  });

  it('accepts nullable snapped fields and parses flat/wrapped frames without dropping them', () => {
    const flat = decodeWire(
      '{"type":"ride.updated","ride_id":"ride-1","dropoff":{"lat":9.95,"lng":-84.1,"address":"Dest","snapped_lat":9.951,"snapped_lng":-84.101}}',
    );
    expect(isServerMessage(flat)).toBe(true);
    const wrapped = decodeWire(
      '{"type":"ride.updated","data":{"ride_id":"ride-1","pickup":{"lat":9.93,"lng":-84.08,"address":"Pickup","snapped_lat":null,"snapped_lng":null}}}',
    );
    expect(isServerMessage(wrapped)).toBe(true);
    const wrappedData = (wrapped as { data: RideUpdatedMessage }).data;
    expect(wrappedData.pickup?.snapped_lat).toBeNull();
    expect(wrappedData.pickup?.snapped_lng).toBeNull();
    const flatMessage = flat as RideUpdatedMessage;
    expect(flatMessage.dropoff?.snapped_lat).toBe(9.951);
    expect(flatMessage.dropoff?.snapped_lng).toBe(-84.101);
  });

  it('types and preserves additive ride.updated version on flat and enveloped frames', () => {
    const flat = decodeWire(
      '{"type":"ride.updated","ride_id":"ride-1","version":5,"status":"in_progress","dropoff":{"lat":9.95,"lng":-84.1}}',
    );
    expect(isServerMessage(flat)).toBe(true);
    expect((flat as RideUpdatedMessage).version).toBe(5);

    const wrapped = decodeWire(
      '{"type":"ride.updated","data":{"ride_id":"ride-1","version":6,"status":"accepted"}}',
    );
    expect(isServerMessage(wrapped)).toBe(true);
    expect((wrapped as { data: RideUpdatedMessage }).data.version).toBe(6);

    const legacy: RideUpdatedMessage = { type: 'ride.updated', ride_id: 'ride-1', status: 'accepted' };
    const decodedLegacy = decodeWire(JSON.stringify(legacy)) as RideUpdatedMessage;
    expect(decodedLegacy.version).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(decodedLegacy, 'version')).toBe(false);
  });
});
