// Skip-list responses: these endpoints are deliberately stubs on the server.
// Mock them as stubs so a UI cannot accidentally grow a dependency on them.
import type {
  HandlerApplyPromotionResponse,
  HandlerHeatmapResponse,
  HandlerPromotionView,
  HandlerPromotionsResponse,
  HandlerQueueResponse,
  HandlerStubResponse,
} from '@ride-hailing/api-client';
import { FARE_CURRENCY, REGION_ID, TIME } from './constants.js';

export const stubResponse: HandlerStubResponse = { message: 'not implemented', status: 'stub' };
export const stubMessage = { message: 'not implemented' };

/** Server-field-only promotion fixture (all money is integer cents). */
export const promotionFixture: HandlerPromotionView = {
  id: 'promo-fixture-1',
  code: 'WELCOME10',
  slug: 'welcome10',
  name: 'Welcome credit',
  description: '$1 off an eligible ride',
  region_id: REGION_ID,
  currency: FARE_CURRENCY,
  discount_type: 'fixed_cents',
  discount_cents: 100,
  discount_bps: 0,
  max_discount_cents: 100,
  min_fare_cents: 500,
  eligible_vehicle_types: ['sedan', 'suv', 'luxury'],
  new_riders_only: false,
  effective_from: TIME.createdAt,
  effective_to: null,
  active: true,
  max_redemptions: 0,
  per_rider_limit: 0,
};

export const promotionsResponse: HandlerPromotionsResponse = { promotions: [promotionFixture] };

export function promotionApplyResponse(input: {
  readonly redeemed: boolean;
  readonly promotion?: HandlerPromotionView;
  readonly baseFareCents: number;
  readonly discountCents: number;
  readonly currency: string;
}): HandlerApplyPromotionResponse {
  const promotion = input.promotion ?? promotionFixture;
  const base = input.baseFareCents;
  const discount = Math.min(input.discountCents, base);
  return {
    message: input.redeemed ? 'promotion applied' : 'promotion evaluated',
    redeemed: input.redeemed,
    promotion,
    base_fare_cents: base,
    discount_cents: discount,
    final_fare_cents: base - discount,
    currency: input.currency,
    ...(input.redeemed
      ? {
          redemption: {
            id: 'redemption-fixture-1',
            promotion_id: promotion.id,
            ride_id: null,
            discount_cents: discount,
            currency: input.currency,
            status: 'redeemed',
            created_at: TIME.createdAt,
          },
        }
      : {}),
  };
}
export const queueResponse: HandlerQueueResponse = { queue: [] };
export const geocodeResponse = { place: null };
export const placesResponse = { places: [] };
export const heatmapResponse: HandlerHeatmapResponse = { tiles: '' };
export const driverRiderInfoResponse = { rider: { name: 'Fixture Rider', rating: 5 } };
export const deviceResponse = {
  message: 'device registered',
  device: { token: 'fixture-device-token', platform: 'web', is_active: true },
};
