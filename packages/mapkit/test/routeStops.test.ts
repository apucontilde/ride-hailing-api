import { describe, expect, it } from 'vitest';
import {
  intermediateStops,
  markerStops,
  pendingStops,
  routeWaypoints,
  type RideStopLike,
} from '../src/routeStops.js';
import {
  intermediateStops as intermediateFromBarrel,
  markerStops as markerFromBarrel,
  pendingStops as pendingFromBarrel,
  routeWaypoints as waypointsFromBarrel,
} from '../src/index.js';

const DESTINATION: RideStopLike = {
  id: 'dest',
  sequence: 5,
  kind: 'destination',
  lat: 9.95,
  lng: -84.05,
  address: 'Destination',
  status: 'pending',
};

const STOPS: readonly RideStopLike[] = [
  { id: 's3', sequence: 3, kind: 'stop', lat: 9.945, lng: -84.055, status: 'pending' },
  {
    id: 's1',
    sequence: 1,
    kind: 'stop',
    lat: 9.935,
    lng: -84.085,
    status: 'passed',
    passed_at: '2026-12-29T10:00:00Z',
  },
  { id: 's2', sequence: 2, kind: 'stop', lat: 9.94, lng: -84.075 },
  { id: 'bad-nan', sequence: 2, kind: 'stop', lat: Number.NaN, lng: -84.06 },
  { id: 'bad-range', sequence: 2, kind: 'stop', lat: 91, lng: -84.06 },
  { id: 'bad-placeholder', sequence: 2, kind: 'stop', lat: 0, lng: 0 },
  DESTINATION,
];

describe('shared route stop selectors', () => {
  it('exports every selector from the package barrel', () => {
    expect(intermediateFromBarrel).toBe(intermediateStops);
    expect(pendingFromBarrel).toBe(pendingStops);
    expect(waypointsFromBarrel).toBe(routeWaypoints);
    expect(markerFromBarrel).toBe(markerStops);
  });

  it('returns valid intermediate stops in sequence order without destination or invalid rows', () => {
    expect(intermediateStops(STOPS)).toEqual([
      STOPS[1],
      STOPS[2],
      STOPS[0],
    ]);
    expect(intermediateStops(STOPS).some((stop) => stop.kind === 'destination')).toBe(false);
    expect(intermediateStops(STOPS).map((stop) => stop.id)).toEqual(['s1', 's2', 's3']);
  });

  it('keeps only pending intermediate stops and treats legacy missing status as pending', () => {
    expect(pendingStops(STOPS).map((stop) => stop.id)).toEqual(['s2', 's3']);
    expect(markerStops(STOPS).map((stop) => stop.id)).toEqual(['s2', 's3']);
    expect(pendingStops([
      { sequence: 1, kind: 'stop', lat: 9.93, lng: -84.08 },
    ])).toEqual([
      { sequence: 1, kind: 'stop', lat: 9.93, lng: -84.08 },
    ]);
  });

  it('treats any kind other than destination as an intermediate stop', () => {
    const stops: RideStopLike[] = [
      { sequence: 1, kind: '', lat: 9.93, lng: -84.08 },
      { sequence: 2, kind: 'pickup', lat: 9.94, lng: -84.07 },
      { sequence: 3, kind: 'destination', lat: 9.95, lng: -84.06 },
    ];
    expect(intermediateStops(stops).map((stop) => stop.kind)).toEqual(['', 'pickup']);
  });

  it('builds route waypoints from pending stops in sequence order then destination', () => {
    const destination = { lat: 9.96, lng: -84.04 };
    expect(routeWaypoints(STOPS, destination)).toEqual([
      { lat: 9.94, lng: -84.075 },
      { lat: 9.945, lng: -84.055 },
      { lat: 9.96, lng: -84.04 },
    ]);
    expect(routeWaypoints([], destination)).toEqual([{ lat: 9.96, lng: -84.04 }]);
    expect(routeWaypoints([
      { sequence: 1, kind: 'stop', lat: 9.93, lng: -84.08, status: 'passed' },
      DESTINATION,
    ], destination)).toEqual([{ lat: 9.96, lng: -84.04 }]);
    expect(routeWaypoints(STOPS, { lat: Number.NaN, lng: -84.04 })).toEqual([
      { lat: 9.94, lng: -84.075 },
      { lat: 9.945, lng: -84.055 },
    ]);
  });

  it('survives nullish or malformed stop arrays', () => {
    expect(intermediateStops(undefined)).toEqual([]);
    expect(pendingStops(null)).toEqual([]);
    expect(markerStops(undefined)).toEqual([]);
    expect(routeWaypoints(null, { lat: 9.96, lng: -84.04 })).toEqual([
      { lat: 9.96, lng: -84.04 },
    ]);
    expect(intermediateStops([
      null as unknown as RideStopLike,
      { sequence: Number.NaN, kind: 'stop', lat: 9.93, lng: -84.08 },
      { kind: 'stop', lat: 9.93, lng: -84.08 } as unknown as RideStopLike,
    ] as unknown as RideStopLike[])).toEqual([]);
  });
});
