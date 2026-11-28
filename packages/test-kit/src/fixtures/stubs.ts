// Skip-list responses: these endpoints are deliberately stubs on the server.
// Mock them as stubs so a UI cannot accidentally grow a dependency on them.
import type { HandlerHeatmapResponse, HandlerPromotionsResponse, HandlerQueueResponse, HandlerStubResponse } from '@ride-hailing/api-client';

export const stubResponse: HandlerStubResponse = { message: 'not implemented', status: 'stub' };
export const stubMessage = { message: 'not implemented' };
export const promotionsResponse: HandlerPromotionsResponse = { promotions: [] };
export const queueResponse: HandlerQueueResponse = { queue: [] };
export const geocodeResponse = { place: null };
export const placesResponse = { places: [] };
export const heatmapResponse: HandlerHeatmapResponse = { tiles: '' };
export const driverRiderInfoResponse = { rider: { name: 'Fixture Rider', rating: 5 } };
export const deviceResponse = {
  message: 'device registered',
  device: { token: 'fixture-device-token', platform: 'web', is_active: true },
};
