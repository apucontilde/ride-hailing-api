import { describe, expect, it, vi } from 'vitest';
import type { HandlerEstimate } from '@ride-hailing/api-client';
import type { RouteRenderState } from '@poc/mapkit';
import type { ApiPoint } from '../src/services/api';
import type { RiderPaymentMethodView } from '../src/features/payments/payments';
import { formatApiMoney } from '../src/features/ride/format';
import {
  buildRequestConfirmationSnapshot,
  canOpenRequestConfirmation,
  canSubmitRequestConfirmation,
  isRequestConfirmationStale,
  requestConfirmationContextKey,
  requestConfirmationCreateInput,
  REQUEST_CONFIRMATION_TIER_CAVEAT,
} from '../src/features/home/requestConfirmation';
import type { RequestConfirmationInput } from '../src/features/home/requestConfirmation';

vi.mock('react-native-svg', async () => {
  const React = await import('react');
  const Svg = ({ children }: { children?: import('react').ReactNode }) =>
    React.createElement('svg', null, children);
  const shape = (name: string) => (props: Record<string, unknown>) =>
    React.createElement(name, props);
  return {
    default: Svg,
    Circle: shape('circle'),
    Line: shape('line'),
    Path: shape('path'),
    Polygon: shape('polygon'),
    Polyline: shape('polyline'),
    Rect: shape('rect'),
  };
});

vi.mock('react-native', () => ({
  Platform: { OS: 'web' },
  View: () => null,
  Text: () => null,
  Pressable: () => null,
  TextInput: () => null,
  ScrollView: () => null,
  SafeAreaView: () => null,
}));

const pickup: ApiPoint = { lat: 40.7128, lng: -74.006, label: 'Pickup Plaza' };
const dropoff: ApiPoint = { lat: 40.758, lng: -73.9855, label: 'Destination Plaza' };
const stopA: ApiPoint = { lat: 40.73, lng: -73.99, label: 'Transit Center' };
const stopB: ApiPoint = { lat: 40.74, lng: -73.98 };

const estimates: readonly HandlerEstimate[] = [
  {
    vehicle_type: 'sedan',
    base_fare: 2.5,
    distance_fare: 3.71,
    time_fare: 0.9,
    surge_multiplier: 1.25,
    total: 7.11,
    currency: 'USD',
  },
  {
    vehicle_type: 'comfort',
    base_fare: 4,
    distance_fare: 5,
    time_fare: 1,
    total: 10,
    currency: 'USD',
  },
];

const paymentMethods: readonly RiderPaymentMethodView[] = [
  {
    id: 'pm-1',
    methodType: 'card',
    brand: 'visa',
    last4: '4242',
    expMonth: 12,
    expYear: 2030,
    createdAt: '2026-12-28T00:00:00Z',
    isDefault: false,
  },
];

const routeReady: RouteRenderState = { status: 'ready', coordinates: [] };

function makeInput(overrides: Partial<RequestConfirmationInput> = {}): RequestConfirmationInput {
  return {
    pickup,
    dropoff,
    stops: [stopA, stopB],
    selectedTier: 'sedan',
    estimates,
    currency: 'USD',
    routeState: routeReady,
    totalDistanceM: 2094,
    totalDurationS: 190,
    paymentMethods,
    paymentSelection: { kind: 'method', id: 'pm-1' },
    loading: false,
    quoteError: undefined,
    requestBusy: false,
    rideActive: false,
    ...overrides,
  };
}

describe('request confirmation open gating and snapshot building', () => {
  it('refuses to open while loading, busy, active, missing endpoints/tier or quoting errors', () => {
    expect(canOpenRequestConfirmation(makeInput())).toBe(true);
    expect(canOpenRequestConfirmation(makeInput({ loading: true }))).toBe(false);
    expect(canOpenRequestConfirmation(makeInput({ requestBusy: true }))).toBe(false);
    expect(canOpenRequestConfirmation(makeInput({ rideActive: true }))).toBe(false);
    expect(canOpenRequestConfirmation(makeInput({ pickup: null }))).toBe(false);
    expect(canOpenRequestConfirmation(makeInput({ dropoff: null }))).toBe(false);
    expect(canOpenRequestConfirmation(makeInput({ selectedTier: undefined }))).toBe(false);
    expect(canOpenRequestConfirmation(makeInput({ selectedTier: 'missing-tier' }))).toBe(false);
    expect(canOpenRequestConfirmation(makeInput({ estimates: [] }))).toBe(false);
    expect(canOpenRequestConfirmation(makeInput({ quoteError: 'Route unavailable.' }))).toBe(false);
    expect(canOpenRequestConfirmation(makeInput({ itineraryEditorOpen: true }))).toBe(false);
    expect(canOpenRequestConfirmation(makeInput({ paymentMethodsLoading: true }))).toBe(false);
    expect(canOpenRequestConfirmation(makeInput({ paymentMethodsError: 'Load failed' }))).toBe(false);
    expect(canOpenRequestConfirmation(makeInput({ paymentSelection: { kind: 'auto' } }))).toBe(true);
    expect(buildRequestConfirmationSnapshot(makeInput({ loading: true }))).toBeUndefined();
    expect(buildRequestConfirmationSnapshot(makeInput({ itineraryEditorOpen: true }))).toBeUndefined();
    expect(buildRequestConfirmationSnapshot(makeInput({ paymentMethodsLoading: true })))
      .toBeUndefined();
    expect(buildRequestConfirmationSnapshot(makeInput({ paymentMethodsError: 'Load failed' })))
      .toBeUndefined();
  });

  it('captures the API-quoted total, breakdown, route summary, tier and payment', () => {
    const snapshot = buildRequestConfirmationSnapshot(makeInput());
    expect(snapshot).toBeDefined();
    if (snapshot === undefined) return;
    expect(snapshot.pickupLabel).toBe('Pickup Plaza');
    expect(snapshot.dropoffLabel).toBe('Destination Plaza');
    expect(snapshot.tierLabel).toBe('sedan');
    expect(snapshot.totalText).toBe(formatApiMoney(7.11, 'USD'));
    expect(snapshot.breakdown.at(-1)).toEqual({ label: 'Total', value: formatApiMoney(7.11, 'USD') });
    expect(snapshot.breakdown.some((row) => row.label === 'Conditions multiplier' && row.value === '1.25×')).toBe(true);
    expect(snapshot.paymentKind).toBe('method');
    expect(snapshot.paymentMethodId).toBe('pm-1');
    expect(snapshot.paymentLabel).toBe('Visa ending in 4242');
    expect(snapshot.paymentDetail).toBe('Card · Expires 12/2030');
    expect(snapshot.paymentSubmit).toEqual({ paymentMethodId: 'pm-1' });
    expect(snapshot.routeSummary).toBe('2.1 km · 4 min');
    expect(REQUEST_CONFIRMATION_TIER_CAVEAT).toContain('Price tier only');
  });

  it('uses the quote currency fallback and never invents addresses or prices', () => {
    const snapshot = buildRequestConfirmationSnapshot(makeInput({
      pickup: { lat: 1, lng: 2 },
      dropoff: { lat: 3, lng: 4 },
      estimates: [{ vehicle_type: 'sedan', total: 4.5 } as HandlerEstimate],
      currency: 'EUR',
      paymentSelection: { kind: 'auto' },
    }));
    expect(snapshot).toBeDefined();
    if (snapshot === undefined) return;
    expect(snapshot.pickupLabel).toBe('Current location');
    expect(snapshot.dropoffLabel).toBe('Destination');
    expect(snapshot.totalText).toBe(formatApiMoney(4.5, 'EUR'));
    expect(snapshot.breakdown[0]).toEqual({ label: 'Base fare', value: 'Price unavailable' });
    expect(snapshot.paymentKind).toBe('cash');
    expect(snapshot.paymentMethodId).toBeUndefined();
    expect(snapshot.paymentLabel).toBe('Cash');
    expect(snapshot.paymentDetail).toBe(
      'Pay the driver directly. The app only records that payment was received.',
    );
    expect(snapshot.paymentSubmit).toEqual({ paymentMethodType: 'cash' });

    const unknown = buildRequestConfirmationSnapshot(makeInput({
      estimates: [{ vehicle_type: 'sedan', base_fare: 1, distance_fare: 2, time_fare: 3 } as HandlerEstimate],
      currency: undefined,
    }));
    expect(unknown?.totalText).toBe('Price unavailable');
    expect(unknown?.totalText).not.toContain('$0');
    expect(unknown?.breakdown.at(-1)?.value).toBe('Price unavailable');
  });

  it('keeps stops in visit order with Stop N labels and their labels as detail/fallback', () => {
    const maxStops: ApiPoint[] = Array.from({ length: 8 }, (_, index) => ({
      lat: 10 + index,
      lng: 20 + index,
      ...(index % 2 === 0 ? { label: `  Place ${index + 1}  ` } : {}),
    }));
    const snapshot = buildRequestConfirmationSnapshot(makeInput({
      stops: [stopA, stopB],
    }));
    expect(snapshot?.stopRows).toEqual([
      { label: 'Stop 1', detail: 'Transit Center' },
      { label: 'Stop 2' },
    ]);
    expect(snapshot?.stops.map((stop) => stop.label)).toEqual(['Transit Center', undefined]);

    const maxSnapshot = buildRequestConfirmationSnapshot(makeInput({ stops: maxStops }));
    expect(maxSnapshot?.stopRows).toHaveLength(8);
    expect(maxSnapshot?.stopRows[0]).toEqual({ label: 'Stop 1', detail: 'Place 1' });
    expect(maxSnapshot?.stopRows[1]).toEqual({ label: 'Stop 2' });
    expect(maxSnapshot?.stopRows[7]).toEqual({ label: 'Stop 8' });

    const noStops = buildRequestConfirmationSnapshot(makeInput({ stops: [] }));
    expect(noStops?.stopRows).toEqual([]);
    expect(noStops?.stops).toEqual([]);
  });

  it('omits route summary when unknown or errored and keeps ETA unavailable honest', () => {
    const errorRoute = buildRequestConfirmationSnapshot(makeInput({
      routeState: { status: 'error' },
    }));
    expect(errorRoute?.routeSummary).toBeUndefined();
    const unknownRoute = buildRequestConfirmationSnapshot(makeInput({
      totalDistanceM: undefined,
      totalDurationS: undefined,
    }));
    expect(unknownRoute?.routeSummary).toBeUndefined();
    const unknownEta = buildRequestConfirmationSnapshot(makeInput({
      totalDistanceM: 1650,
      totalDurationS: 300,
    }));
    expect(unknownEta?.routeSummary).toBe('1.6 km · ETA unavailable');
  });

  it('copies points/stops so later draft mutations cannot alter the snapshot payload', () => {
    const draftStops = [stopA, stopB];
    const snapshot = buildRequestConfirmationSnapshot(makeInput({ stops: draftStops }));
    expect(snapshot).toBeDefined();
    if (snapshot === undefined) return;
    draftStops.push({ lat: 1, lng: 2, label: 'Later stop' });
    expect(snapshot.stops).toHaveLength(2);
    const createInput = requestConfirmationCreateInput(snapshot);
    expect(createInput).toEqual({
      pickup: snapshot.pickup,
      dropoff: snapshot.dropoff,
      stops: snapshot.stops,
      vehicleType: 'sedan',
      paymentMethodId: 'pm-1',
    });
    expect(createInput.stops).toHaveLength(2);

    const cashSnapshot = buildRequestConfirmationSnapshot(makeInput({
      paymentSelection: { kind: 'cash' },
    }));
    expect(cashSnapshot?.paymentKind).toBe('cash');
    expect(cashSnapshot?.paymentSubmit).toEqual({ paymentMethodType: 'cash' });
    const cashCreate = requestConfirmationCreateInput(cashSnapshot!);
    expect(cashCreate).toEqual({
      pickup: snapshot.pickup,
      dropoff: snapshot.dropoff,
      stops: snapshot.stops,
      vehicleType: 'sedan',
      paymentMethodType: 'cash',
    });
    expect('paymentMethodId' in cashCreate).toBe(false);
  });

  it('keeps an explicit Cash override over a saved default card', () => {
    const withDefault = [
      paymentMethods[0]!,
      { ...paymentMethods[0]!, id: 'pm-2', isDefault: true },
    ];
    const auto = buildRequestConfirmationSnapshot(makeInput({ paymentMethods: withDefault }));
    expect(auto?.paymentKind).toBe('method');
    expect(auto?.paymentLabel).toBe('Visa ending in 4242');
    const cash = buildRequestConfirmationSnapshot(makeInput({
      paymentMethods: withDefault,
      paymentSelection: { kind: 'cash' },
    }));
    expect(cash?.paymentKind).toBe('cash');
    expect(cash?.paymentLabel).toBe('Cash');
    expect(cash?.paymentSubmit).toEqual({ paymentMethodType: 'cash' });
  });
});

describe('request confirmation freshness and submit gating', () => {
  function staleFor(overrides: Partial<RequestConfirmationInput>): boolean {
    const snapshot = buildRequestConfirmationSnapshot(makeInput());
    expect(snapshot).toBeDefined();
    if (snapshot === undefined) return false;
    return isRequestConfirmationStale(snapshot, makeInput(overrides));
  }

  it('treats equal values with new object identity as fresh', () => {
    const snapshot = buildRequestConfirmationSnapshot(makeInput());
    expect(snapshot).toBeDefined();
    if (snapshot === undefined) return;
    const same = makeInput({
      pickup: { ...pickup },
      dropoff: { ...dropoff },
      stops: [{ ...stopA }, { ...stopB }],
      estimates: estimates.map((estimate) => ({ ...estimate })),
      paymentMethods: paymentMethods.map((method) => ({ ...method })),
    });
    expect(isRequestConfirmationStale(snapshot, same)).toBe(false);
    expect(requestConfirmationContextKey(same)).toBe(snapshot.fingerprint);
  });

  it('marks the snapshot stale on endpoint, stop, tier, payment, quote or route changes', () => {
    expect(staleFor({ pickup: { ...pickup, lat: pickup.lat + 0.01 } })).toBe(true);
    expect(staleFor({ pickup: { ...pickup, label: 'New pickup label' } })).toBe(true);
    expect(staleFor({ dropoff: { ...dropoff, lng: dropoff.lng - 0.01 } })).toBe(true);
    expect(staleFor({ stops: [stopA] })).toBe(true);
    expect(staleFor({ stops: [stopB, stopA] })).toBe(true);
    expect(staleFor({ stops: [{ ...stopA, label: 'Renamed' }, stopB] })).toBe(true);
    expect(staleFor({ selectedTier: 'comfort' })).toBe(true);
    expect(staleFor({
      estimates: estimates.map((estimate, index) =>
        index === 0 ? { ...estimate, total: 8.5 } : estimate),
    })).toBe(true);
    // A changed quote fallback currency only stales when the estimate relies on it.
    expect(staleFor({ currency: 'CRC' })).toBe(false);
    const fallbackEstimate = [{ vehicle_type: 'sedan', total: 7.11 } as HandlerEstimate];
    const fallbackSnapshot = buildRequestConfirmationSnapshot(makeInput({
      estimates: fallbackEstimate,
      currency: 'USD',
    }));
    expect(fallbackSnapshot).toBeDefined();
    if (fallbackSnapshot === undefined) return;
    expect(isRequestConfirmationStale(
      fallbackSnapshot,
      makeInput({ estimates: fallbackEstimate, currency: 'CRC' }),
    )).toBe(true);
    expect(staleFor({ paymentSelection: { kind: 'auto' } })).toBe(true);
    expect(staleFor({ paymentSelection: { kind: 'cash' } })).toBe(true);
    expect(staleFor({ paymentSelection: { kind: 'method', id: 'pm-deleted' } })).toBe(true);
    expect(staleFor({
      paymentMethods: [{ ...paymentMethods[0]!, brand: 'mastercard' }],
    })).toBe(true);
    expect(staleFor({ paymentMethodsLoading: true })).toBe(true);
    expect(staleFor({ paymentMethodsError: 'Load failed' })).toBe(true);
    expect(staleFor({ totalDistanceM: 5000 })).toBe(true);
    expect(staleFor({ totalDurationS: 900 })).toBe(true);
    expect(staleFor({ routeState: { status: 'error' } })).toBe(true);
    expect(staleFor({ loading: true })).toBe(true);
    expect(staleFor({ quoteError: 'Route unavailable.' })).toBe(true);
  });

  it('exposes submit gating for closed/stale/busy states (no double submit)', () => {
    const snapshot = buildRequestConfirmationSnapshot(makeInput());
    expect(snapshot).toBeDefined();
    if (snapshot === undefined) return;
    expect(canSubmitRequestConfirmation({
      snapshot, open: true, stale: false, busy: false,
    })).toBe(true);
    expect(canSubmitRequestConfirmation({
      snapshot, open: false, stale: false, busy: false,
    })).toBe(false);
    expect(canSubmitRequestConfirmation({
      snapshot: undefined, open: true, stale: false, busy: false,
    })).toBe(false);
    expect(canSubmitRequestConfirmation({
      snapshot, open: true, stale: true, busy: false,
    })).toBe(false);
    expect(canSubmitRequestConfirmation({
      snapshot, open: true, stale: false, busy: true,
    })).toBe(false);
  });
});
