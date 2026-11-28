// HTTP mocks cover the skip list and core loop; /ws is not an HTTP endpoint.
// These deterministic timelines are handed to the app's WebSocket adapter in
// tests (the adapter owns reconnection/heartbeat, not this package).
import type { ClientMessage, ServerMessage } from '@ride-hailing/api-client';
import { COORDS, DRIVER_ID, RIDE_ID, TIME } from '../fixtures/index.js';
import type { ScenarioName } from '../msw/resolver.js';

export function wsTimeline(scenario: ScenarioName = 'happy'): ServerMessage[] {
  if (scenario === 'outage' || scenario === 'unauthorized') return [{ type: 'pong' }];
  const offer: ServerMessage = {
    type: 'ride.offer',
    ride_id: RIDE_ID,
    pickup: COORDS.pickup,
    dropoff: COORDS.dropoff,
    vehicle_type: 'sedan',
    expires_at: TIME.acceptedAt,
  };
  if (scenario === 'offer-expired') return [offer];
  const location: ServerMessage = {
    type: 'driver.location',
    driver_id: DRIVER_ID,
    lat: COORDS.pickup.lat + 0.0002,
    lng: COORDS.pickup.lng + 0.0002,
    near_pickup: true,
    distance_to_pickup_m: 25,
  };
  const updated: ServerMessage = {
    type: 'ride.updated',
    ride_id: RIDE_ID,
    status: scenario === 'no-driver' ? 'no_driver_available' : 'accepted',
  };
  return [offer, updated, location];
}

export interface FakeSocket {
  readonly sent: ClientMessage[];
  send(message: ClientMessage): void;
  next(): ServerMessage | undefined;
}

/** Queue-based fake: no timers, so offer countdown tests stay deterministic. */
export function createFakeSocket(scenario: ScenarioName = 'happy'): FakeSocket {
  const incoming = [...wsTimeline(scenario)];
  const sent: ClientMessage[] = [];
  return {
    sent,
    send(message) {
      sent.push(message);
    },
    next() {
      return incoming.shift();
    },
  };
}
