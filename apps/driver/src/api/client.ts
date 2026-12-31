import {
  createCoreApiClient,
  createSessionConditionalCache,
  createSessionStore,
  toApiFailure,
} from '@poc/core';
import {
  OPERATIONS,
  type CallArgs,
  type ConditionalResult,
  type OperationDescriptor,
} from '@ride-hailing/api-client';
import type {
  HandlerCancellationOptionsResponse,
  HandlerConfirmCashReceivedRequest,
  HandlerDeviceResponse,
  HandlerDriverVehicleResponse,
  HandlerEstimatesETAResponse,
  HandlerFeedbackRequest,
  HandlerNavigationRouteResponse,
  HandlerPutDriverVehicleRequest,
  HandlerRideListResponse,
  HandlerRideStopProgressResponse,
  HandlerRideWithStopsResponse,
  HandlerUpdateDriverRequest,
  HandlerUpdateStatusRequest,
  HandlerWaypointRouteRequest,
} from '@ride-hailing/api-client';
import type { LatLng, PositionFix } from '../core/model';
import type { PushPlatform } from '../services/pushCore';

export const API_BASE_URL = process.env.EXPO_PUBLIC_API_BASE_URL ?? 'http://127.0.0.1:8099';

export const session = createSessionStore();

/**
 * In-memory validator/body store shared across driver per-user GETs. The
 * session subscription clears entries on sign-out and account switches, and
 * keys include the active account partition + operation + concrete URL/query.
 */
export const conditionalCache = createSessionConditionalCache({ session });

/**
 * Shared authenticated transport: one single-flight refresh rotation on 401
 * (except login/refresh/logout), retries once with the rotated token, and
 * clears the session on a failed refresh or a persistent 401 so the app can
 * return to login.
 */
const coreApi = createCoreApiClient({
  baseUrl: API_BASE_URL,
  session,
  conditionalCache,
});

/** All HTTP failures reach screens as the shared public error contract. */
export async function callApi<T>(operation: OperationDescriptor<T>, args: CallArgs = {}): Promise<T> {
  try {
    return await coreApi.call(operation, args);
  } catch (error) {
    throw toApiFailure(error);
  }
}

/**
 * Opt-in conditional GET through the shared transport/session cache. A 304
 * resolves the validated cached representation with `notModified: true`; it is
 * never an error. No-store routes (current ride, geo/ETA, version) and all
 * mutations must stay on `callApi`.
 */
export async function callConditionalApi<T>(
  operation: OperationDescriptor<T>,
  args: CallArgs = {},
): Promise<ConditionalResult<T>> {
  try {
    return await coreApi.callConditional(operation, args);
  } catch (error) {
    throw toApiFailure(error);
  }
}

export function createIdempotencyKey(): string {
  const random = globalThis.crypto?.randomUUID?.();
  return random ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function newIdempotencyKey(): string {
  return createIdempotencyKey();
}

export interface DriverHistoryArgs {
  readonly cursor?: string;
  readonly limit?: number;
}

function driverHistoryQuery(args: DriverHistoryArgs): Record<string, string | number> {
  const query: Record<string, string | number> = {};
  if (args.limit !== undefined) query.limit = args.limit;
  if (args.cursor !== undefined) query.cursor = args.cursor;
  return query;
}

export const driverApi = {
  withoutRefresh<T>(work: () => Promise<T>): Promise<T> {
    return coreApi.withoutRefresh(work);
  },
  getVersion() {
    return callApi(OPERATIONS.getVersion);
  },
  login(email: string, password: string) {
    return callApi(OPERATIONS.postAuthLogin, { body: { email, password } });
  },
  getDriverMe() {
    return callConditionalApi(OPERATIONS.getDriverMe).then((result) => result.data);
  },
  getDriverMeConditional() {
    return callConditionalApi(OPERATIONS.getDriverMe);
  },
  registerDevice(platform: PushPlatform, token: string): Promise<HandlerDeviceResponse> {
    return callApi(OPERATIONS.postDeviceTokens, { body: { platform, token } });
  },
  async unregisterDevice(token: string): Promise<void> {
    await callApi(OPERATIONS.deleteDeviceTokensById, { path: { token } });
  },
  updateDriverProfile(body: HandlerUpdateDriverRequest, expectedVersion?: number) {
    const payload: HandlerUpdateDriverRequest = {
      ...body,
      ...(expectedVersion === undefined ? {} : { expected_version: expectedVersion }),
    };
    return callApi(OPERATIONS.putDriverMe, { body: payload });
  },
  setOnline(status: 'online' | 'offline', expectedVersion?: number) {
    const body: HandlerUpdateStatusRequest = {
      status,
      ...(expectedVersion === undefined ? {} : { expected_version: expectedVersion }),
    };
    return callApi(OPERATIONS.putDriverMeStatus, { body });
  },
  getDriverVehicle(): Promise<HandlerDriverVehicleResponse> {
    return callApi(OPERATIONS.getDriverMeVehicle);
  },
  updateDriverVehicle(
    body: HandlerPutDriverVehicleRequest,
  ): Promise<HandlerDriverVehicleResponse> {
    return callApi(OPERATIONS.putDriverMeVehicle, { body });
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
  getDriverHistory(args: DriverHistoryArgs = {}): Promise<HandlerRideListResponse> {
    return callConditionalApi(OPERATIONS.getDriverRidesHistory, { query: driverHistoryQuery(args) })
      .then((result) => result.data);
  },
  getDriverHistoryConditional(args: DriverHistoryArgs = {}) {
    return callConditionalApi(OPERATIONS.getDriverRidesHistory, { query: driverHistoryQuery(args) });
  },
  getRideById(id: string) {
    return callConditionalApi(OPERATIONS.getDriverRidesById, { path: { id } })
      .then((result) => result.data);
  },
  getRideByIdConditional(id: string) {
    return callConditionalApi(OPERATIONS.getDriverRidesById, { path: { id } });
  },
  cancellationOptions(id: string): Promise<HandlerCancellationOptionsResponse> {
    return callApi(OPERATIONS.getDriverRidesByIdCancellationOptions, { path: { id } });
  },
  getCancellationOptions(id: string): Promise<HandlerCancellationOptionsResponse> {
    return this.cancellationOptions(id);
  },
  cancelRide(
    id: string,
    input: { readonly reasonCode: string; readonly note?: string },
    idempotencyKey?: string,
  ) {
    const note = input.note?.trim();
    const body: Record<string, unknown> = { reason_code: input.reasonCode };
    if (note !== undefined && note.length > 0) body.note = note;
    const key = idempotencyKey?.trim();
    return callApi(OPERATIONS.postDriverRidesByIdCancel, {
      path: { id },
      body,
      headers: { 'Idempotency-Key': key && key.length > 0 ? key : newIdempotencyKey() },
    });
  },
  /**
   * Driver Cash payment-received confirmation. A required non-empty
   * Idempotency-Key is validated before network; optional expected_version is
   * sent in the body; response is the typed `{ride,stops}` envelope. This is
   * one POST with no automatic retry.
   */
  confirmPaymentReceived(
    id: string,
    idempotencyKey: string,
    expectedVersion?: number,
  ): Promise<HandlerRideWithStopsResponse> {
    const key = idempotencyKey.trim();
    if (key.length === 0) {
      return Promise.reject(new Error('Idempotency-Key is required to confirm payment received'));
    }
    const body: HandlerConfirmCashReceivedRequest = expectedVersion === undefined
      ? {}
      : { expected_version: expectedVersion };
    return callApi(OPERATIONS.postDriverRidesByIdPaymentReceived, {
      path: { id },
      body,
      headers: { 'Idempotency-Key': key },
    });
  },
  acceptRide(id: string, idempotencyKey: string = newIdempotencyKey()) {
    return callApi(OPERATIONS.postDriverRidesByIdAccept, {
      path: { id },
      headers: { 'Idempotency-Key': idempotencyKey },
    });
  },
  declineRide(id: string, idempotencyKey: string = newIdempotencyKey()) {
    return callApi(OPERATIONS.postDriverRidesByIdDecline, {
      path: { id },
      headers: { 'Idempotency-Key': idempotencyKey },
    });
  },
  setRideStatus(id: string, status: 'driver_arrived' | 'in_progress' | 'completed') {
    return callApi(OPERATIONS.putDriverRidesByIdStatus, {
      path: { id },
      body: { status },
      headers: { 'Idempotency-Key': newIdempotencyKey() },
    });
  },
  /** Explicit manual authority for the next pending stop; Idempotency-Key is required. */
  passStop(
    id: string,
    sequence: number,
    idempotencyKey: string,
  ): Promise<HandlerRideStopProgressResponse> {
    const key = idempotencyKey.trim();
    if (key.length === 0) {
      return Promise.reject(new Error('Idempotency-Key is required to pass a stop'));
    }
    return callApi(OPERATIONS.postDriverRidesByIdStopsByIdPass, {
      path: { id, sequence },
      headers: { 'Idempotency-Key': key },
    });
  },
  getReceipt(id: string) {
    return callConditionalApi(OPERATIONS.getRidesByIdReceipt, { path: { id } })
      .then((result) => result.data);
  },
  getReceiptConditional(id: string) {
    return callConditionalApi(OPERATIONS.getRidesByIdReceipt, { path: { id } });
  },
  getEarnings() {
    return callConditionalApi(OPERATIONS.getDriverMeEarnings).then((result) => result.data);
  },
  getEarningsConditional() {
    return callConditionalApi(OPERATIONS.getDriverMeEarnings);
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
  rateRider(id: string, score: number, comment?: string, idempotencyKey?: string) {
    return callApi(OPERATIONS.postDriverRidesByIdRate, {
      path: { id },
      body: { score, ...(comment ? { comment } : {}) },
      headers: { 'Idempotency-Key': idempotencyKey ?? newIdempotencyKey() },
    });
  },
  /**
   * One server waypoint route request over origin → ordered waypoints. The
   * final waypoint is the explicit destination; any earlier waypoints are the
   * ordered intermediate stops. Route `total_duration_s` is the ETA source.
   */
  getWaypointRoute(
    from: LatLng,
    waypoints: readonly LatLng[],
  ): Promise<HandlerNavigationRouteResponse> {
    const destination = waypoints[waypoints.length - 1];
    if (!destination) {
      return Promise.reject(new Error('A route destination is required'));
    }
    const intermediate = waypoints.slice(0, -1);
    const body: HandlerWaypointRouteRequest = {
      pickup_lat: from.lat,
      pickup_lng: from.lng,
      dropoff_lat: destination.lat,
      dropoff_lng: destination.lng,
      ...(intermediate.length > 0
        ? { stops: intermediate.map((stop) => ({ lat: stop.lat, lng: stop.lng })) }
        : {}),
    };
    return callApi(OPERATIONS.postNavigationRoute, { body });
  },
  /** Legacy two-point GET route (kept for non-trip compatibility checks only). */
  getRoute(from: LatLng, to: LatLng): Promise<HandlerNavigationRouteResponse> {
    return callApi(OPERATIONS.getNavigationRoute, {
      query: { from_lat: from.lat, from_lng: from.lng, to_lat: to.lat, to_lng: to.lng },
    });
  },
  /** Legacy two-point ETA read (300 is the API's unknown sentinel). */
  getEta(from: LatLng, to: LatLng): Promise<HandlerEstimatesETAResponse> {
    return callApi(OPERATIONS.getGeoEta, {
      query: { from_lat: from.lat, from_lng: from.lng, to_lat: to.lat, to_lng: to.lng },
    });
  },
};
