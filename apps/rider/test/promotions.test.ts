import { describe, expect, it, vi } from 'vitest';
import { createMemoryStorage, createSessionStore } from '@poc/core';
import type {
  CallArgs,
  HandlerVersionResponse,
  ModelRide,
  OperationDescriptor,
} from '@ride-hailing/api-client';
import {
  appendPromotions,
  buildQuotePromotionEvaluationRequest,
  buildRidePromotionApplyRequest,
  parsePromotionsPage,
  promotionApplyKey,
  promotionBreakdownLabels,
  promotionQuoteContextFromEstimate,
  promotionQuoteContextKey,
  promotionRideContext,
  promotionTitle,
  promotionValueLabel,
  resolvePromotionsCapability,
} from '../src/features/promotions/promotions';
import { receiptBreakdown } from '../src/features/ride/receiptBreakdown';
import { apiFailureMessage, RiderApi } from '../src/services/api';

vi.mock('react-native', () => ({
  Platform: { OS: 'web' },
  View: () => null,
  Text: () => null,
  Pressable: () => null,
  TextInput: () => null,
  ScrollView: () => null,
  SafeAreaView: () => null,
}));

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

function version(promotions: Record<string, unknown>): HandlerVersionResponse {
  return {
    version: '0.1.0',
    features: { promotions: promotions as never },
  };
}

const openRide: ModelRide = {
  id: 'ride-1',
  status: 'accepted',
  vehicle_type: 'sedan',
  fare_region_id: 'cr-sj',
  fare_currency: 'USD',
  total_fare: 7.11,
  version: 2,
};

describe('rider promotions capability gating', () => {
  it('requires an explicit global features.promotions.enabled=true and fails closed otherwise', () => {
    expect(resolvePromotionsCapability(undefined)).toBe(false);
    expect(resolvePromotionsCapability(null)).toBe(false);
    expect(resolvePromotionsCapability({})).toBe(false);
    expect(resolvePromotionsCapability({ features: {} })).toBe(false);
    expect(resolvePromotionsCapability({ features: null as never })).toBe(false);
    expect(resolvePromotionsCapability(version({}))).toBe(false);
    expect(resolvePromotionsCapability(version({ enabled: false }))).toBe(false);
    expect(resolvePromotionsCapability(version({ enabled: 'true' }))).toBe(false);
    expect(resolvePromotionsCapability(version({ enabled: 1 }))).toBe(false);
    expect(resolvePromotionsCapability(version({ enabled: true }))).toBe(true);
  });

  it('ignores region-shaped overrides and only reads the global flag', () => {
    const enabled = version({
      enabled: true,
      region_id: 'cr-sj',
      region_enabled: false,
      regions: { 'cr-sj': false },
    });
    expect(resolvePromotionsCapability(enabled)).toBe(true);
    const disabled = version({
      enabled: false,
      region_id: 'cr-sj',
      region_enabled: true,
      regions: { 'cr-sj': true },
    });
    expect(resolvePromotionsCapability(disabled)).toBe(false);
  });
});

describe('promotions cursor list parsing', () => {
  it('parses opaque cursors and treats missing/malformed metadata as final page', () => {
    const page = parsePromotionsPage({
      promotions: [
        { id: 'p1', code: 'WELCOME10', name: 'Welcome' },
        null,
        'bad',
        { id: 'p2', code: 'RIDE5' },
      ],
      next_cursor: ' opaque+cursor/1 ',
    });
    expect(page.promotions.map((promotion) => promotion.id)).toEqual(['p1', 'p2']);
    expect(page.nextCursor).toBe('opaque+cursor/1');
    expect(page.hasMore).toBe(true);

    expect(parsePromotionsPage({ promotions: [], has_more: false, next_cursor: 'ignored' })).toEqual({
      promotions: [],
      nextCursor: 'ignored',
      hasMore: false,
    });
    expect(parsePromotionsPage({ promotions: [], has_more: true })).toEqual({
      promotions: [],
      nextCursor: undefined,
      hasMore: false,
    });
    expect(parsePromotionsPage({ promotions: 'nope', next_cursor: 42 })).toEqual({
      promotions: [],
      nextCursor: undefined,
      hasMore: false,
    });
    expect(parsePromotionsPage(null)).toEqual({
      promotions: [],
      nextCursor: undefined,
      hasMore: false,
    });
  });

  it('appends cursor pages in order and dedupes by stable promotion key', () => {
    const merged = appendPromotions(
      [{ id: 'p1', code: 'ONE' }, { code: 'TWO' }],
      [{ id: 'p1', code: 'ONE' }, { id: 'p3', code: 'THREE' }, { code: 'TWO' }],
    );
    expect(merged.map((promotion) => promotion.id ?? promotion.code)).toEqual([
      'p1',
      'TWO',
      'p3',
    ]);
  });

  it('formats only server-provided promotion fields and integer discounts', () => {
    expect(promotionTitle({ name: '  Welcome credit ', code: 'WELCOME10' })).toBe('Welcome credit');
    expect(promotionTitle({ code: 'WELCOME10' })).toBe('WELCOME10');
    expect(promotionTitle({})).toBe('Promotion');
    expect(promotionValueLabel({
      discount_type: 'fixed_cents',
      discount_cents: 125,
      currency: 'USD',
    })).toBe('$1.25');
    expect(promotionValueLabel({
      discount_type: 'percentage_bps',
      discount_bps: 1250,
      currency: 'USD',
    })).toBe('12.5%');
    expect(promotionValueLabel({
      discount_type: 'percentage_bps',
      discount_bps: 10_001,
      currency: 'USD',
    })).toBeUndefined();
    expect(promotionValueLabel({
      discount_type: 'fixed_cents',
      discount_cents: 100,
      currency: 'US',
    })).toBeUndefined();
  });
});

describe('promotion contexts and request building', () => {
  const context = promotionQuoteContextFromEstimate({
    vehicle_type: 'sedan',
    region_id: 'cr-sj',
    currency: 'USD',
    total: 7.11,
  });

  it('builds an integer-minor quote context from the server estimate and requires complete context', () => {
    expect(context).toEqual({
      regionId: 'cr-sj',
      currency: 'USD',
      vehicleType: 'sedan',
      fareCents: 711,
    });
    expect(promotionQuoteContextFromEstimate({ vehicle_type: 'sedan', total: 7.11 })).toBeUndefined();
    expect(promotionQuoteContextFromEstimate({
      vehicle_type: 'sedan',
      region_id: 'cr-sj',
      currency: 'USD',
      total: 0,
    })).toBeUndefined();
  });

  it('invalidates the quote evaluation key when pickup/dropoff/stops/vehicle change', () => {
    const base = {
      pickup: { lat: 9.93, lng: -84.08 },
      dropoff: { lat: 9.94, lng: -84.09 },
      stops: [] as Array<{ lat: number; lng: number }>,
      context,
    };
    const key = promotionQuoteContextKey(base);
    expect(promotionQuoteContextKey({ ...base })).toBe(key);
    expect(promotionQuoteContextKey({
      ...base,
      pickup: { lat: 9.931, lng: -84.08 },
    })).not.toBe(key);
    expect(promotionQuoteContextKey({
      ...base,
      dropoff: { lat: 9.95, lng: -84.09 },
    })).not.toBe(key);
    expect(promotionQuoteContextKey({
      ...base,
      stops: [{ lat: 9.935, lng: -84.085 }],
    })).not.toBe(key);
    expect(promotionQuoteContextKey({
      ...base,
      context: context ? { ...context, vehicleType: 'suv' } : undefined,
    })).not.toBe(key);
    expect(promotionQuoteContextKey({
      ...base,
      context: context ? { ...context, fareCents: 840 } : undefined,
    })).not.toBe(key);
  });

  it('builds the open-ride apply body from ride fields with integer cents and blocks closed rides', () => {
    const built = buildRidePromotionApplyRequest(' WELCOME10 ', openRide);
    expect(built).toMatchObject({
      ok: true,
      body: {
        code: 'WELCOME10',
        ride_id: 'ride-1',
        region_id: 'cr-sj',
        currency: 'USD',
        vehicle_type: 'sedan',
        fare_cents: 711,
      },
    });
    expect(promotionRideContext(openRide)).toMatchObject({ open: true, fareCents: 711 });
    expect(buildRidePromotionApplyRequest('   ', openRide)).toEqual({
      ok: false,
      error: 'Enter a promo code.',
    });
    const completed = { ...openRide, status: 'completed' };
    expect(promotionRideContext(completed)?.open).toBe(false);
    expect(buildRidePromotionApplyRequest('WELCOME10', completed)).toEqual({
      ok: false,
      error: 'Promotions can only be applied to an open ride.',
    });
    expect(buildRidePromotionApplyRequest('WELCOME10', null)).toEqual({
      ok: false,
      error: 'The current ride is unavailable.',
    });
  });

  it('builds a non-mutating quote evaluation body without ride_id', () => {
    const built = buildQuotePromotionEvaluationRequest('WELCOME10', context);
    expect(built).toMatchObject({
      ok: true,
      body: {
        code: 'WELCOME10',
        region_id: 'cr-sj',
        currency: 'USD',
        vehicle_type: 'sedan',
        fare_cents: 711,
      },
    });
    if (built.ok) {
      expect('ride_id' in built.body).toBe(false);
    }
    expect(buildQuotePromotionEvaluationRequest('WELCOME10', undefined)).toEqual({
      ok: false,
      error: 'Choose a price tier to evaluate a promotion.',
    });
    expect(buildQuotePromotionEvaluationRequest('', context)).toEqual({
      ok: false,
      error: 'Enter a promo code.',
    });
  });

  it('reuses one idempotency key only for the exact same apply request', () => {
    let generated = 0;
    const generate = () => `key-${++generated}`;
    const first = promotionApplyKey(undefined, 'fingerprint-a', generate);
    const same = promotionApplyKey(first, 'fingerprint-a', generate);
    expect(same).toBe(first);
    expect(generated).toBe(1);
    const changed = promotionApplyKey(same, 'fingerprint-b', generate);
    expect(changed).toEqual({ fingerprint: 'fingerprint-b', key: 'key-2' });
    expect(generated).toBe(2);
  });

  it('formats server integer-minor result fields and the receipt discount row', () => {
    expect(promotionBreakdownLabels({
      base_fare_cents: 711,
      discount_cents: 100,
      final_fare_cents: 611,
      currency: 'USD',
    })).toEqual({ base: '$7.11', discount: '$1.00', final: '$6.11' });

    const breakdown = receiptBreakdown({
      breakdown: {
        currency: 'USD',
        minor_unit_exponent: 2,
        base_fare_minor: 250,
        distance_fare_minor: 0,
        time_fare_minor: 0,
        subtotal_minor: 250,
        tax_minor: 0,
        tax_added_minor: 0,
        tax_included_minor: 0,
        fees_minor: 0,
        discount_minor: 150,
        total_minor: 100,
        tip_minor: 0,
        grand_total_minor: 100,
        lines: [],
      },
    });
    expect(breakdown.rows.find((row) => row.testID === 'rider-receipt-discount')).toEqual({
      testID: 'rider-receipt-discount',
      label: 'Discount',
      value: '$1.50',
    });
    expect(breakdown.total).toBe('$1.00');
  });
});

describe('promotions API facade', () => {
  it('routes list/apply through generated descriptors with integer cents and idempotency header', async () => {
    class RecordingApi extends RiderApi {
      readonly calls: Array<{ id: string; args: CallArgs }> = [];
      override async call<T>(operation: OperationDescriptor<T>, args: CallArgs = {}): Promise<T> {
        this.calls.push({ id: operation.id, args });
        return {} as T;
      }
    }
    const api = new RecordingApi();
    const body = {
      code: 'WELCOME10',
      region_id: 'cr-sj',
      currency: 'USD',
      vehicle_type: 'sedan',
      fare_cents: 711,
      ride_id: 'ride-1',
    };

    await api.promotions({
      limit: 20,
      cursor: 'opaque-cursor',
      regionId: ' cr-sj ',
      vehicleType: 'sedan',
    });
    await api.applyPromotion(body, 'promo-key-1');
    await api.applyPromotion({ ...body, ride_id: undefined }, undefined);

    expect(api.calls.map((call) => call.id)).toEqual([
      'getPromotions',
      'postPromotionsApply',
      'postPromotionsApply',
    ]);
    expect(api.calls[0]?.args).toEqual({
      query: {
        limit: 20,
        cursor: 'opaque-cursor',
        region_id: 'cr-sj',
        vehicle_type: 'sedan',
      },
    });
    expect(api.calls[1]?.args).toEqual({
      body,
      headers: { 'Idempotency-Key': 'promo-key-1' },
    });
    expect(api.calls[2]?.args).toEqual({ body: { ...body, ride_id: undefined } });
  });

  it('renders the public promotion API error message verbatim', async () => {
    const session = createSessionStore(createMemoryStorage());
    await session.save({ accessToken: 'access', refreshToken: 'refresh' });
    const fetchMock = (async () => new Response(JSON.stringify({
      error: { code: 'CONFLICT', message: 'a promotion is already applied to this ride' },
    }), {
      status: 409,
      headers: { 'Content-Type': 'application/json' },
    })) as typeof fetch;
    const api = new RiderApi({ session, fetch: fetchMock });

    let caught: unknown;
    try {
      await api.applyPromotion({ code: 'WELCOME10', ride_id: 'ride-1' }, 'promo-key-1');
    } catch (cause) {
      caught = cause;
    }
    expect(apiFailureMessage(caught)).toBe('a promotion is already applied to this ride');
  });
});
