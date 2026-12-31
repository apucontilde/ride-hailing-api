import { describe, expect, it } from 'vitest';
import { HandlerNavigationRouteResponseSchema, type RideUpdatedMessage } from '@ride-hailing/api-client';
import {
  COORDS,
  FARE_CURRENCY,
  SNAPPED_COORDS,
  cashConfirmedPayment,
  cashConfirmedReceiptResponse,
  cashConfirmedRide,
  cashPaymentMethodSnapshot,
  cashPendingPayment,
  cashPendingReceiptResponse,
  completedRide,
  destinationStop,
  earningsSummary,
  errorEnvelope,
  estimateRouteWaypoints,
  intermediateStop,
  nullSnappedRouteWaypoints,
  pendingRide,
  rawDestinationStop,
  rawDropoffPlace,
  rawIntermediateStop,
  rawPendingRide,
  rawPickupPlace,
  rawStops,
  receiptResponse,
  rideWithStops,
  roadRoute,
  roadRouteWaypoints,
  snappedDropoffPlace,
  snappedPickupPlace,
  stops,
  straightLineRoute,
  straightLineRouteWithNullSnaps,
  straightLineRouteWithoutWaypoints,
  withdrawalResponse,
  wsTimeline,
} from '../src/index.js';

describe('road-snapped fixtures', () => {
  it('ready road route starts/ends on snapped road points with ordered snapped_waypoints', () => {
    expect(roadRoute.is_estimate).toBe(false);
    const polyline = roadRoute.polyline ?? [];
    expect(polyline[0]).toEqual(SNAPPED_COORDS.pickup);
    expect(polyline.at(-1)).toEqual(SNAPPED_COORDS.dropoff);
    expect(polyline[0]).not.toEqual(COORDS.pickup);
    expect(polyline.at(-1)).not.toEqual(COORDS.dropoff);
    expect(polyline).toContainEqual(SNAPPED_COORDS.stop);

    const waypoints = roadRoute.snapped_waypoints ?? [];
    expect(waypoints).toHaveLength(3);
    expect(waypoints.map(({ raw_lat, raw_lng }) => ({ lat: raw_lat, lng: raw_lng }))).toEqual([
      COORDS.pickup,
      COORDS.stop,
      COORDS.dropoff,
    ]);
    expect(waypoints).toEqual([
      {
        raw_lat: COORDS.pickup.lat,
        raw_lng: COORDS.pickup.lng,
        snapped_lat: SNAPPED_COORDS.pickup.lat,
        snapped_lng: SNAPPED_COORDS.pickup.lng,
      },
      {
        raw_lat: COORDS.stop.lat,
        raw_lng: COORDS.stop.lng,
        snapped_lat: SNAPPED_COORDS.stop.lat,
        snapped_lng: SNAPPED_COORDS.stop.lng,
      },
      {
        raw_lat: COORDS.dropoff.lat,
        raw_lng: COORDS.dropoff.lng,
        snapped_lat: SNAPPED_COORDS.dropoff.lat,
        snapped_lng: SNAPPED_COORDS.dropoff.lng,
      },
    ]);
    expect(roadRouteWaypoints).toEqual(waypoints);
  });

  it('raw-pin estimate route keeps raw straight endpoints and no snapped coordinates', () => {
    expect(straightLineRoute.is_estimate).toBe(true);
    expect(straightLineRoute.polyline).toEqual([COORDS.pickup, COORDS.dropoff]);
    expect(straightLineRoute.snapped_waypoints).toEqual(estimateRouteWaypoints);
    expect(estimateRouteWaypoints).toEqual([
      {
        raw_lat: COORDS.pickup.lat,
        raw_lng: COORDS.pickup.lng,
      },
      {
        raw_lat: COORDS.dropoff.lat,
        raw_lng: COORDS.dropoff.lng,
      },
    ]);
    for (const waypoint of estimateRouteWaypoints) {
      expect(waypoint).not.toHaveProperty('snapped_lat');
      expect(waypoint).not.toHaveProperty('snapped_lng');
    }

    expect('snapped_waypoints' in straightLineRouteWithoutWaypoints).toBe(false);
    expect(straightLineRouteWithoutWaypoints.polyline).toEqual([COORDS.pickup, COORDS.dropoff]);

    expect(straightLineRouteWithNullSnaps.is_estimate).toBe(true);
    expect(straightLineRouteWithNullSnaps.polyline).toEqual([COORDS.pickup, COORDS.dropoff]);
    expect(straightLineRouteWithNullSnaps.snapped_waypoints).toEqual(nullSnappedRouteWaypoints);
    expect(nullSnappedRouteWaypoints.map((waypoint) => ({
      raw_lat: waypoint.raw_lat,
      raw_lng: waypoint.raw_lng,
      snapped_lat: waypoint.snapped_lat,
      snapped_lng: waypoint.snapped_lng,
    }))).toEqual([
      {
        raw_lat: COORDS.pickup.lat,
        raw_lng: COORDS.pickup.lng,
        snapped_lat: null,
        snapped_lng: null,
      },
      {
        raw_lat: COORDS.dropoff.lat,
        raw_lng: COORDS.dropoff.lng,
        snapped_lat: null,
        snapped_lng: null,
      },
    ]);
  });

  it('snapped_waypoints fixtures match the emitted API shape (no invented metadata)', () => {
    const readyKeys = ['raw_lat', 'raw_lng', 'snapped_lat', 'snapped_lng'];
    const estimateKeys = ['raw_lat', 'raw_lng'];
    for (const waypoint of roadRouteWaypoints) {
      expect(Object.keys(waypoint).sort()).toEqual(readyKeys);
    }
    for (const waypoint of estimateRouteWaypoints) {
      expect(Object.keys(waypoint).sort()).toEqual(estimateKeys);
    }
    expect(HandlerNavigationRouteResponseSchema.safeParse(roadRoute).success).toBe(true);
    expect(HandlerNavigationRouteResponseSchema.safeParse(straightLineRoute).success).toBe(true);

    for (const scenario of [roadRoute, straightLineRoute]) {
      for (const waypoint of scenario.snapped_waypoints ?? []) {
        expect(waypoint).not.toHaveProperty('kind');
        expect(waypoint).not.toHaveProperty('sequence');
      }
    }
  });

  it('ride and stop fixtures expose snapped fields while raw variants omit them', () => {
    expect(pendingRide).toMatchObject({
      pickup_lat: COORDS.pickup.lat,
      pickup_lng: COORDS.pickup.lng,
      pickup_snapped_lat: SNAPPED_COORDS.pickup.lat,
      pickup_snapped_lng: SNAPPED_COORDS.pickup.lng,
      dropoff_lat: COORDS.dropoff.lat,
      dropoff_lng: COORDS.dropoff.lng,
      dropoff_snapped_lat: SNAPPED_COORDS.dropoff.lat,
      dropoff_snapped_lng: SNAPPED_COORDS.dropoff.lng,
    });
    expect(intermediateStop).toMatchObject({
      lat: COORDS.stop.lat,
      lng: COORDS.stop.lng,
      snapped_lat: SNAPPED_COORDS.stop.lat,
      snapped_lng: SNAPPED_COORDS.stop.lng,
    });
    // Destination sentinel mirrors the top-level ride dropoff raw + snapped pair.
    expect(destinationStop).toMatchObject({
      lat: pendingRide.dropoff_lat,
      lng: pendingRide.dropoff_lng,
      snapped_lat: pendingRide.dropoff_snapped_lat,
      snapped_lng: pendingRide.dropoff_snapped_lng,
    });
    expect(stops).toEqual([intermediateStop, destinationStop]);

    expect(rawPendingRide).not.toHaveProperty('pickup_snapped_lat');
    expect(rawPendingRide).not.toHaveProperty('dropoff_snapped_lng');
    expect(rawIntermediateStop).not.toHaveProperty('snapped_lat');
    expect(rawDestinationStop).not.toHaveProperty('snapped_lng');
    expect(rawStops).toHaveLength(2);

    expect(rideWithStops().stops).toEqual(stops);
    const rawResponse = rideWithStops(rawPendingRide, rawStops);
    expect(rawResponse.ride).not.toHaveProperty('pickup_snapped_lat');
    expect(rawResponse.stops).toEqual(rawStops);
  });

  it('WS PlaceInfo fixtures carry additive snapped coords and raw fallbacks omit them', () => {
    expect(snappedPickupPlace).toEqual({
      lat: COORDS.pickup.lat,
      lng: COORDS.pickup.lng,
      address: 'Fixture Pickup Ave',
      snapped_lat: SNAPPED_COORDS.pickup.lat,
      snapped_lng: SNAPPED_COORDS.pickup.lng,
    });
    expect(snappedDropoffPlace).toEqual({
      lat: COORDS.dropoff.lat,
      lng: COORDS.dropoff.lng,
      address: 'Fixture Dropoff St',
      snapped_lat: SNAPPED_COORDS.dropoff.lat,
      snapped_lng: SNAPPED_COORDS.dropoff.lng,
    });
    expect(rawPickupPlace).not.toHaveProperty('snapped_lat');
    expect(rawDropoffPlace).not.toHaveProperty('snapped_lng');

    const updated = wsTimeline('happy').find((message): message is RideUpdatedMessage => message.type === 'ride.updated');
    expect(updated?.pickup).toEqual(snappedPickupPlace);
    expect(updated?.dropoff).toEqual(snappedDropoffPlace);
  });
});

describe('Cash payment fixtures', () => {
  it('ride fixtures snapshot explicit Cash method and pending/paid payment states', () => {
    expect(pendingRide).toMatchObject({
      payment_method_id: null,
      payment_method_type: 'cash',
      payment_status: 'pending',
    });
    expect(rawPendingRide).toMatchObject({
      payment_method_type: 'cash',
      payment_status: 'pending',
    });
    expect(completedRide).toMatchObject({
      status: 'completed',
      payment_method_type: 'cash',
      payment_status: 'pending',
    });
    expect(completedRide).not.toHaveProperty('payment_paid_at');
    expect(cashConfirmedRide).toMatchObject({
      status: 'completed',
      payment_method_type: 'cash',
      payment_status: 'paid',
      payment_paid_at: completedRide.completed_at,
    });
  });

  it('receipt fixtures carry additive payment_method_type and Cash pending/confirmed totals', () => {
    expect(receiptResponse.receipt?.payment).toMatchObject({
      status: 'paid',
      payment_method_type: 'card',
      captured_cents: 807,
      net_cents: 807,
    });

    const cashPending = cashPendingReceiptResponse.receipt?.payment;
    expect(cashPending).toMatchObject({
      status: 'pending',
      payment_method_type: 'cash',
      amount_cents: 807,
      captured_cents: 0,
      net_cents: 0,
      currency: FARE_CURRENCY,
    });
    expect(cashConfirmedReceiptResponse.receipt?.payment).toMatchObject({
      payment_id: cashPending?.payment_id,
      status: 'paid',
      payment_method_type: 'cash',
      amount_cents: 807,
      captured_cents: 807,
      net_cents: 807,
    });
    expect(cashConfirmedReceiptResponse.receipt?.breakdown).toEqual(receiptResponse.receipt?.breakdown);
  });

  it('payment-domain fixtures use the Cash method snapshot without saved-method fields', () => {
    expect(cashPaymentMethodSnapshot).toEqual({ method_type: 'cash' });
    expect(cashPendingPayment).toMatchObject({
      ride_id: pendingRide.id,
      kind: 'ride_fare',
      status: 'pending',
      method: cashPaymentMethodSnapshot,
      amount_cents: 807,
    });
    expect(cashPendingPayment).not.toHaveProperty('paid_at');
    expect(cashConfirmedPayment).toMatchObject({
      ...cashPendingPayment,
      status: 'paid',
      paid_at: cashPendingPayment.created_at,
    });
  });

  it('driver earnings fixtures include the Cash split and preserve it in withdrawals', () => {
    const earnings = earningsSummary.earnings;
    expect(earnings).toMatchObject({
      available_cents: 4500,
      pending_cents: 0,
      cash_pending_cents: 800,
      cash_confirmed_cents: 1200,
      cash_total_cents: 2000,
    });
    expect(earnings.cash_total_cents).toBe(earnings.cash_pending_cents + earnings.cash_confirmed_cents);
    expect(withdrawalResponse.earnings).toMatchObject({
      available_cents: 2500,
      withdrawn_cents: 5000,
      cash_pending_cents: earnings.cash_pending_cents,
      cash_confirmed_cents: earnings.cash_confirmed_cents,
      cash_total_cents: earnings.cash_total_cents,
    });
  });

  it('errorEnvelope accepts the generated public error-code union', () => {
    expect(errorEnvelope('CONFLICT', 'cash payments cannot be refunded')).toEqual({
      error: { code: 'CONFLICT', message: 'cash payments cannot be refunded' },
    });
  });
});
