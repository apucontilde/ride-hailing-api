// HTTP mocks cover the skip list and core loop; /ws is not an HTTP endpoint.
// These deterministic timelines are handed to the app's WebSocket adapter in
// tests (the adapter owns reconnection/heartbeat, not this package).
import type { ClientMessage, ServerMessage } from '@ride-hailing/api-client';
import { COORDS, DRIVER_ID, RIDE_ID, TIME, snappedDropoffPlace, snappedPickupPlace } from '../fixtures/index.js';
import type { ScenarioName } from '../msw/resolver.js';

export function wsTimeline(scenario: ScenarioName = 'happy'): ServerMessage[] {
  if (scenario === 'outage' || scenario === 'unauthorized') return [{ type: 'pong' }];
  const offer: ServerMessage = {
    type: 'ride.offer',
    ride_id: RIDE_ID,
    expires_at: TIME.acceptedAt,
    offer_timeout_seconds: 30,
    pickup_area_label: 'Escazú',
    dropoff_area_label: 'San José centro',
    pickup_distance_m: 820,
    pickup_eta_seconds: 165,
    trip_distance_m: 5400,
    trip_eta_seconds: 780,
    stops_count: 0,
    payout_amount_minor: 1054,
    currency: 'USD',
    minor_unit_exponent: 2,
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
    pickup: snappedPickupPlace,
    dropoff: snappedDropoffPlace,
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
