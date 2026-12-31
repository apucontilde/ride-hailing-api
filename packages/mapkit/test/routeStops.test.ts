import { describe, expect, it } from 'vitest';
import {
  displayIntermediateStops,
  displayMarkerStops,
  displayPendingStops,
  displayStop,
  intermediateStops,
  markerStops,
  pendingStops,
  routeWaypoints,
  type RideStopLike,
} from '../src/routeStops.js';
import {
  displayIntermediateStops as displayIntermediateFromBarrel,
  displayMarkerStops as displayMarkerFromBarrel,
  displayPendingStops as displayPendingFromBarrel,
  displayStop as displayStopFromBarrel,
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
    expect(displayStopFromBarrel).toBe(displayStop);
    expect(displayIntermediateFromBarrel).toBe(displayIntermediateStops);
    expect(displayPendingFromBarrel).toBe(displayPendingStops);
    expect(displayMarkerFromBarrel).toBe(displayMarkerStops);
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

  it('keeps raw selectors raw when stops carry snapped pairs', () => {
    const snappedStops: readonly RideStopLike[] = [
      {
        id: 's2',
        sequence: 2,
        kind: 'stop',
        lat: 9.94,
        lng: -84.075,
        address: 'Stop Two',
        status: 'pending',
        snappedLat: 9.9405,
        snappedLng: -84.0745,
      },
      {
        id: 's1',
        sequence: 1,
        kind: 'stop',
        lat: 9.935,
        lng: -84.085,
        address: 'Stop One',
        status: 'passed',
        passed_at: '2026-12-29T10:00:00Z',
        snappedLat: 9.9355,
        snappedLng: -84.0845,
      },
      {
        id: 's3',
        sequence: 3,
        kind: 'stop',
        lat: 9.945,
        lng: -84.055,
        address: 'Stop Three',
        snappedLat: Number.NaN,
        snappedLng: -84.05,
      },
      {
        id: 's4',
        sequence: 4,
        kind: 'stop',
        lat: 9.947,
        lng: -84.05,
        snappedLat: 0,
        snappedLng: 0,
      },
      {
        id: 'dest',
        sequence: 5,
        kind: 'destination',
        lat: 9.95,
        lng: -84.05,
        snappedLat: 9.951,
        snappedLng: -84.051,
        status: 'pending',
      },
    ];
    const rawIntermediates = intermediateStops(snappedStops);
    expect(rawIntermediates.map((stop) => [stop.id, stop.lat, stop.lng])).toEqual([
      ['s1', 9.935, -84.085],
      ['s2', 9.94, -84.075],
      ['s3', 9.945, -84.055],
      ['s4', 9.947, -84.05],
    ]);
    expect(rawIntermediates[0]).toMatchObject({
      status: 'passed',
      passed_at: '2026-12-29T10:00:00Z',
    });

    const rawPending = pendingStops(snappedStops);
    expect(rawPending.map((stop) => [stop.id, stop.lat, stop.lng])).toEqual([
      ['s2', 9.94, -84.075],
      ['s3', 9.945, -84.055],
      ['s4', 9.947, -84.05],
    ]);
    const rawMarkers = markerStops(snappedStops);
    expect(rawMarkers.map((stop) => [stop.id, stop.lat, stop.lng])).toEqual([
      ['s2', 9.94, -84.075],
      ['s3', 9.945, -84.055],
      ['s4', 9.947, -84.05],
    ]);

    const destination = {
      lat: 9.96,
      lng: -84.04,
      snappedLat: 9.961,
      snappedLng: -84.041,
    };
    const waypoints = routeWaypoints(snappedStops, destination);
    expect(waypoints).toEqual([
      { lat: 9.94, lng: -84.075 },
      { lat: 9.945, lng: -84.055 },
      { lat: 9.947, lng: -84.05 },
      { lat: 9.96, lng: -84.04 },
    ]);
    for (const waypoint of waypoints) {
      expect(Object.keys(waypoint).sort()).toEqual(['lat', 'lng']);
    }
  });

  it('resolves display stops and markers to snapped coordinates while preserving raw metadata', () => {
    const stops: readonly RideStopLike[] = [
      {
        id: 's2',
        sequence: 2,
        kind: 'stop',
        lat: 9.94,
        lng: -84.075,
        address: 'Stop Two',
        status: 'pending',
        passed_at: null,
        snappedLat: 9.9405,
        snappedLng: -84.0745,
      },
      {
        id: 's1',
        sequence: 1,
        kind: 'stop',
        lat: 9.935,
        lng: -84.085,
        address: 'Stop One',
        status: 'passed',
        passed_at: '2026-12-29T10:00:00Z',
        snappedLat: 9.9355,
        snappedLng: -84.0845,
      },
      {
        id: 's3',
        sequence: 3,
        kind: 'stop',
        lat: 9.945,
        lng: -84.055,
        address: 'Stop Three',
        snappedLat: Number.NaN,
        snappedLng: -84.05,
      },
      {
        id: 'dest',
        sequence: 4,
        kind: 'destination',
        lat: 9.95,
        lng: -84.05,
        snappedLat: 9.951,
        snappedLng: -84.051,
        status: 'pending',
      },
    ];

    const resolvedStop = displayStop(stops[0]!);
    expect(resolvedStop).toEqual({
      ...stops[0]!,
      lat: 9.9405,
      lng: -84.0745,
    });
    expect(resolvedStop).toMatchObject({
      id: 's2',
      address: 'Stop Two',
      kind: 'stop',
      sequence: 2,
      status: 'pending',
      passed_at: null,
    });

    const passedStop = displayStop(stops[1]!);
    expect(passedStop).toMatchObject({
      lat: 9.9355,
      lng: -84.0845,
      status: 'passed',
      passed_at: '2026-12-29T10:00:00Z',
      address: 'Stop One',
    });

    // Malformed/placeholder snaps fall back to the untouched raw stop row.
    expect(displayStop(stops[2]!)).toBe(stops[2]!);
    expect(displayStop(stops[2]!)).toMatchObject({ lat: 9.945, lng: -84.055 });
    expect(displayStop(stops[3]!)).toEqual({
      ...stops[3]!,
      lat: 9.951,
      lng: -84.051,
    });

    expect(displayIntermediateStops(stops).map((stop) => [stop.id, stop.lat, stop.lng]))
      .toEqual([
        ['s1', 9.9355, -84.0845],
        ['s2', 9.9405, -84.0745],
        ['s3', 9.945, -84.055],
      ]);
    expect(displayPendingStops(stops).map((stop) => [stop.id, stop.lat, stop.lng]))
      .toEqual([
        ['s2', 9.9405, -84.0745],
        ['s3', 9.945, -84.055],
      ]);
    const markers = displayMarkerStops(stops);
    expect(markers.map((stop) => [stop.id, stop.lat, stop.lng])).toEqual([
      ['s2', 9.9405, -84.0745],
      ['s3', 9.945, -84.055],
    ]);
    expect(markers[0]).toMatchObject({
      address: 'Stop Two',
      kind: 'stop',
      sequence: 2,
      status: 'pending',
      passed_at: null,
    });
    expect(markers.some((stop) => stop.kind === 'destination')).toBe(false);
    expect(markers.some((stop) => stop.id === 's1')).toBe(false);
    // Raw selectors still never substitute snapped coordinates.
    expect(markerStops(stops).map((stop) => [stop.id, stop.lat, stop.lng])).toEqual([
      ['s2', 9.94, -84.075],
      ['s3', 9.945, -84.055],
    ]);
    expect(displayMarkerStops(undefined)).toEqual([]);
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
