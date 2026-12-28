import { createSessionStore, toApiFailure } from '@poc/core';
import {
  ApiClientBase,
  OPERATIONS,
  type CallArgs,
  type OperationDescriptor,
} from '@ride-hailing/api-client';
import type {
  HandlerEstimatesETAResponse,
  HandlerFeedbackRequest,
  HandlerNavigationRouteResponse,
  HandlerUpdateDriverRequest,
} from '@ride-hailing/api-client';
import type { LatLng, PositionFix } from '../core/model';

export const API_BASE_URL = process.env.EXPO_PUBLIC_API_BASE_URL ?? 'http://127.0.0.1:8099';

export const session = createSessionStore();

export const api = new ApiClientBase({
  baseUrl: process.env.EXPO_PUBLIC_API_BASE_URL ?? 'http://127.0.0.1:8099',
  token: session.tokenProvider(),
});

/** All HTTP failures reach screens as the shared public error contract. */
export async function callApi<T>(operation: OperationDescriptor<T>, args: CallArgs = {}): Promise<T> {
  try {
    return await api.call(operation, args);
  } catch (error) {
    throw toApiFailure(error);
  }
}

export const driverApi = {
  login(email: string, password: string) {
    return callApi(OPERATIONS.postAuthLogin, { body: { email, password } });
  },
  getDriverMe() {
    return callApi(OPERATIONS.getDriverMe);
  },
  updateDriverProfile(body: HandlerUpdateDriverRequest) {
    return callApi(OPERATIONS.putDriverMe, { body });
  },
  setOnline(status: 'online' | 'offline') {
    return callApi(OPERATIONS.putDriverMeStatus, { body: { status } });
  },
  publishLocation(fix: PositionFix) {
    return callApi(OPERATIONS.putGeoDriverLocation, {
      body: {
        lat: fix.lat,
        lng: fix.lng,
        ...(fix.heading === undefined ? {} : { heading: fix.heading }),
        ...(fix.speed === undefined ? {} : { speed: fix.speed }),
      },
    });
  },
  publishLocationBatch(fixes: readonly PositionFix[]) {
    return callApi(OPERATIONS.putGeoDriverLocationBatch, {
      body: fixes.map((fix) => ({
        lat: fix.lat,
        lng: fix.lng,
        ...(fix.heading === undefined ? {} : { heading: fix.heading }),
        ...(fix.speed === undefined ? {} : { speed: fix.speed }),
      })),
    });
  },
  getCurrentRide() {
    return callApi(OPERATIONS.getDriverRidesCurrent);
  },
  getDriverHistory() {
    return callApi(OPERATIONS.getDriverRidesHistory);
  },
  getRideById(id: string) {
    return callApi(OPERATIONS.getDriverRidesById, { path: { id } });
  },
  acceptRide(id: string) {
    return callApi(OPERATIONS.postDriverRidesByIdAccept, { path: { id } });
  },
  declineRide(id: string) {
    return callApi(OPERATIONS.postDriverRidesByIdDecline, { path: { id } });
  },
  setRideStatus(id: string, status: 'in_progress' | 'completed') {
    return callApi(OPERATIONS.putDriverRidesByIdStatus, { path: { id }, body: { status } });
  },
  getReceipt(id: string) {
    return callApi(OPERATIONS.getRidesByIdReceipt, { path: { id } });
  },
  getEarnings() {
    return callApi(OPERATIONS.getDriverMeEarnings);
  },
  withdrawEarnings(amountCents: number, idempotencyKey: string) {
    return callApi(OPERATIONS.postDriverEarningsWithdraw, {
      body: { amount_cents: amountCents },
      headers: { 'Idempotency-Key': idempotencyKey },
    });
  },
  submitFeedback(body: HandlerFeedbackRequest) {
    return callApi(OPERATIONS.postFeedback, { body });
  },
  rateRider(id: string, score: number, comment?: string) {
    return callApi(OPERATIONS.postDriverRidesByIdRate, {
      path: { id },
      body: { score, ...(comment ? { comment } : {}) },
    });
  },
  getRoute(from: LatLng, to: LatLng): Promise<HandlerNavigationRouteResponse> {
    return callApi(OPERATIONS.getNavigationRoute, {
      query: { from_lat: from.lat, from_lng: from.lng, to_lat: to.lat, to_lng: to.lng },
    });
  },
  /** The API's ETA read is the authority for the 300 "unknown" sentinel. */
  getEta(from: LatLng, to: LatLng): Promise<HandlerEstimatesETAResponse> {
    return callApi(OPERATIONS.getGeoEta, {
      query: { from_lat: from.lat, from_lng: from.lng, to_lat: to.lat, to_lng: to.lng },
    });
  },
};
