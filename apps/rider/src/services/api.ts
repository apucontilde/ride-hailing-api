import { toApiFailure, type SessionStore } from '@poc/core';
import {
  ApiClientBase,
  OPERATIONS,
  type CallArgs,
  type HandlerDeviceResponse,
  type HandlerEstimatesPriceResponse,
  type HandlerFavoriteListResponse,
  type HandlerFavoriteRequest,
  type HandlerFavoriteResponse,
  type HandlerFeedbackResponse,
  type HandlerGeocodeResponse,
  type HandlerLoginResponse,
  type HandlerMessageResponse,
  type HandlerNavigationRouteResponse,
  type HandlerNearbyDriversResponse,
  type HandlerPaymentAttemptResponse,
  type HandlerPaymentMethodListResponse,
  type HandlerPaymentMethodRequest,
  type HandlerPaymentMethodResponse,
  type HandlerPlacesResponse,
  type HandlerPreferencesResponse,
  type HandlerRegisterResponse,
  type HandlerRideListResponse,
  type HandlerRideReceiptResponse,
  type HandlerRideResponse,
  type HandlerRideWithStopsResponse,
  type HandlerRiderProfileResponse,
  type HandlerRiderResponse,
  type HandlerSOSResponse,
  type HandlerTipRequest,
  type HandlerTipResponse,
  type HandlerTokenPair,
  type HandlerUpdateRiderRequest,
  type HandlerVersionResponse,
  type OperationDescriptor,
} from '@ride-hailing/api-client';
import type { RatingRequestBody } from '@poc/ui';
import { stopsForApi } from '../features/ride/itinerary';
import type { PushPlatform } from './pushCore';
import { session } from './session';

export const API_BASE_URL = process.env.EXPO_PUBLIC_API_BASE_URL ?? 'http://127.0.0.1:8099';

export type ForgotPasswordResponse = HandlerMessageResponse & {
  readonly reset_token?: string;
};

export interface RiderApiClient {
  call<T>(operation: OperationDescriptor<T>, args?: CallArgs, init?: RequestInit): Promise<T>;
}

export interface RiderApiOptions {
  readonly client?: RiderApiClient;
  readonly session?: SessionStore;
  readonly fetch?: typeof fetch;
}

export interface ApiPoint {
  readonly lat: number;
  readonly lng: number;
  readonly label?: string;
  readonly provider?: string;
  readonly placeId?: string;
}

export interface RideRequestInput {
  readonly pickup: ApiPoint;
  readonly dropoff: ApiPoint;
  readonly stops?: readonly ApiPoint[];
  readonly vehicleType?: string;
  readonly paymentMethodId?: string;
}

export interface FeedbackInput {
  readonly type?: string;
  readonly message: string;
  readonly ride_id?: string;
}

export interface RideHistoryArgs {
  readonly cursor?: string;
  readonly limit?: number;
}

export function apiFailureMessage(error: unknown): string {
  return toApiFailure(error).message;
}

/**
 * Generated-operation facade: every call goes through ApiClientBase.call.
 *
 * A 401 on an authenticated operation triggers one single-flight refresh and
 * one retry with the rotated access token. The refresh call itself never
 * recurses, and a failed refresh clears the local session.
 */
export class RiderApi {
  private readonly client: RiderApiClient;
  private readonly sessionStore: SessionStore;
  private refreshInFlight: Promise<boolean> | null = null;
  private refreshSuspended = false;

  constructor(options: RiderApiOptions = {}) {
    this.sessionStore = options.session ?? session;
    this.client = options.client ?? new ApiClientBase({
      baseUrl: API_BASE_URL,
      token: this.sessionStore.tokenProvider(),
      fetch: options.fetch,
    });
  }

  async call<T>(operation: OperationDescriptor<T>, args: CallArgs = {}): Promise<T> {
    try {
      return await this.callWithRefresh(operation, args);
    } catch (error) {
      throw toApiFailure(error);
    }
  }

  private async callWithRefresh<T>(
    operation: OperationDescriptor<T>,
    args: CallArgs,
  ): Promise<T> {
    const tokenBefore = this.sessionStore.accessToken();
    try {
      return await this.client.call(operation, args);
    } catch (error) {
      const failure = toApiFailure(error);
      if (failure.status !== 401 || !this.shouldRefresh(operation)) throw failure;

      const currentToken = this.sessionStore.accessToken();
      const refreshed = currentToken !== undefined && currentToken !== tokenBefore
        ? true
        : await this.refreshSession();
      if (!refreshed) throw failure;

      try {
        return await this.client.call(operation, args);
      } catch (retryError) {
        throw toApiFailure(retryError);
      }
    }
  }

  private shouldRefresh<T>(operation: OperationDescriptor<T>): boolean {
    if (!operation.auth || this.refreshSuspended) return false;
    return operation.id !== OPERATIONS.postAuthRefresh.id
      && operation.id !== OPERATIONS.postAuthLogout.id;
  }

  /**
   * Run sign-out teardown calls without letting a 401 rotate the refresh token
   * mid-logout. A rotated token saved during teardown would be cleared locally
   * while staying active on the server.
   */
  async withoutRefresh<T>(work: () => Promise<T>): Promise<T> {
    const previous = this.refreshSuspended;
    this.refreshSuspended = true;
    try {
      return await work();
    } finally {
      this.refreshSuspended = previous;
    }
  }

  private refreshSession(): Promise<boolean> {
    if (this.refreshInFlight === null) {
      this.refreshInFlight = this.performRefresh().finally(() => {
        this.refreshInFlight = null;
      });
    }
    return this.refreshInFlight;
  }

  private async performRefresh(): Promise<boolean> {
    const refreshToken = this.sessionStore.refreshToken();
    if (!refreshToken) {
      await this.clearSession();
      return false;
    }
    try {
      const pair = await this.call(OPERATIONS.postAuthRefresh, {
        body: { refresh_token: refreshToken },
      });
      if (!pair.access_token || !pair.refresh_token) {
        await this.clearSession();
        return false;
      }
      await this.sessionStore.save({
        accessToken: pair.access_token,
        refreshToken: pair.refresh_token,
      });
      return true;
    } catch {
      await this.clearSession();
      return false;
    }
  }

  private async clearSession(): Promise<void> {
    try {
      await this.sessionStore.clear();
    } catch {
      // Best effort: storage failures must not hide the auth failure.
    }
  }

  login(email: string, password: string): Promise<HandlerLoginResponse> {
    return this.call(OPERATIONS.postAuthLogin, { body: { email, password } });
  }

  register(email: string, phone: string, password: string): Promise<HandlerRegisterResponse> {
    return this.call(OPERATIONS.postAuthRegister, { body: { email, phone, password } });
  }

  async forgotPassword(email: string): Promise<ForgotPasswordResponse> {
    const response = await this.call(OPERATIONS.postAuthForgotPassword, { body: { email } });
    return response as ForgotPasswordResponse;
  }

  resetPassword(token: string, newPassword: string): Promise<HandlerMessageResponse> {
    return this.call(OPERATIONS.postAuthResetPassword, {
      body: { token, new_password: newPassword },
    });
  }

  refresh(refreshToken: string): Promise<HandlerTokenPair> {
    return this.call(OPERATIONS.postAuthRefresh, { body: { refresh_token: refreshToken } });
  }

  logout(refreshToken: string): Promise<HandlerMessageResponse> {
    return this.call(OPERATIONS.postAuthLogout, { body: { refresh_token: refreshToken } });
  }

  verifyEmail(code: string): Promise<HandlerMessageResponse> {
    return this.call(OPERATIONS.postAuthVerifyEmail, { body: { code } });
  }

  verifyPhone(code: string): Promise<HandlerMessageResponse> {
    return this.call(OPERATIONS.postAuthVerifyPhone, { body: { code } });
  }

  socialLogin(provider: string, token: string): Promise<HandlerLoginResponse> {
    return this.call(OPERATIONS.postAuthSocial, { body: { provider, token } });
  }

  me(): Promise<HandlerRiderProfileResponse> {
    return this.call(OPERATIONS.getRiderMe);
  }

  updateProfile(input: HandlerUpdateRiderRequest): Promise<HandlerRiderResponse> {
    return this.call(OPERATIONS.putRiderMe, { body: input });
  }

  version(): Promise<HandlerVersionResponse> {
    return this.call(OPERATIONS.getVersion);
  }

  preferences(): Promise<HandlerPreferencesResponse> {
    return this.call(OPERATIONS.getRiderMePreferences);
  }

  updatePreferences(preferences: Record<string, unknown>): Promise<HandlerPreferencesResponse> {
    return this.call(OPERATIONS.putRiderMePreferences, { body: preferences });
  }

  rideHistory(args: RideHistoryArgs = {}): Promise<HandlerRideListResponse> {
    const query: Record<string, string | number> = {};
    if (args.limit !== undefined) query.limit = args.limit;
    if (args.cursor !== undefined) query.cursor = args.cursor;
    return this.call(OPERATIONS.getRidesHistory, { query });
  }

  history(args: RideHistoryArgs = {}): Promise<HandlerRideListResponse> {
    return this.rideHistory(args);
  }

  sos(point: ApiPoint): Promise<HandlerSOSResponse> {
    return this.call(OPERATIONS.postSos, {
      body: { lat: point.lat, lng: point.lng },
    });
  }

  sendSos(point: ApiPoint): Promise<HandlerSOSResponse> {
    return this.sos(point);
  }

  feedback(input: FeedbackInput): Promise<HandlerFeedbackResponse> {
    return this.call(OPERATIONS.postFeedback, { body: input });
  }

  sendFeedback(input: FeedbackInput): Promise<HandlerFeedbackResponse> {
    return this.feedback(input);
  }

  registerDevice(platform: PushPlatform, token: string): Promise<HandlerDeviceResponse> {
    return this.call(OPERATIONS.postDeviceTokens, { body: { platform, token } });
  }

  async unregisterDevice(token: string): Promise<void> {
    await this.call(OPERATIONS.deleteDeviceTokensById, { path: { token } });
  }

  route(from: ApiPoint, to: ApiPoint): Promise<HandlerNavigationRouteResponse> {
    return this.call(OPERATIONS.getNavigationRoute, {
      query: {
        from_lat: from.lat,
        from_lng: from.lng,
        to_lat: to.lat,
        to_lng: to.lng,
      },
    });
  }

  price(
    from: ApiPoint,
    to: ApiPoint,
    stops: readonly ApiPoint[] = [],
    vehicleType?: string,
  ): Promise<HandlerEstimatesPriceResponse> {
    const body: Record<string, unknown> = {
      pickup_lat: from.lat,
      pickup_lng: from.lng,
      dropoff_lat: to.lat,
      dropoff_lng: to.lng,
    };
    const itinerary = stopsForApi(stops);
    if (itinerary.length > 0) body.stops = itinerary;
    if (vehicleType !== undefined) body.vehicle_type = vehicleType;
    return this.call(OPERATIONS.postEstimatesPrice, { body });
  }

  ping(location: ApiPoint): Promise<unknown> {
    return this.call(OPERATIONS.putGeoRiderLocation, {
      body: { lat: location.lat, lng: location.lng },
    });
  }

  nearbyDrivers(point: ApiPoint): Promise<HandlerNearbyDriversResponse> {
    return this.call(OPERATIONS.getGeoNearbyDrivers, {
      query: { lat: point.lat, lng: point.lng, radius: 5000, limit: 20 },
    });
  }

  geocode(lat: number, lng: number): Promise<HandlerGeocodeResponse> {
    return this.call(OPERATIONS.getPlacesGeocode, { query: { lat, lng } });
  }

  details(id: string): Promise<HandlerGeocodeResponse> {
    return this.call(OPERATIONS.getPlacesDetails, { query: { id } });
  }

  places(query: string, near: ApiPoint): Promise<HandlerPlacesResponse> {
    return this.call(OPERATIONS.getPlacesAutocomplete, {
      query: { q: query, lat: near.lat, lng: near.lng, radius: 50_000, limit: 10 },
    });
  }

  favorites(): Promise<HandlerFavoriteListResponse> {
    return this.call(OPERATIONS.getRiderFavorites);
  }

  addFavorite(body: HandlerFavoriteRequest): Promise<HandlerFavoriteResponse> {
    return this.call(OPERATIONS.postRiderFavorites, { body });
  }

  deleteFavorite(id: string): Promise<HandlerMessageResponse> {
    return this.call(OPERATIONS.deleteRiderFavoritesById, { path: { id } });
  }

  requestRide(input: RideRequestInput, idempotencyKey: string): Promise<HandlerRideWithStopsResponse> {
    const body: Record<string, unknown> = {
      pickup_lat: input.pickup.lat,
      pickup_lng: input.pickup.lng,
      dropoff_lat: input.dropoff.lat,
      dropoff_lng: input.dropoff.lng,
    };
    const itinerary = stopsForApi(input.stops ?? []);
    if (itinerary.length > 0) body.stops = itinerary;
    if (input.pickup.label !== undefined) body.pickup_address = input.pickup.label;
    if (input.dropoff.label !== undefined) body.dropoff_address = input.dropoff.label;
    if (input.vehicleType !== undefined) body.vehicle_type = input.vehicleType;
    if (
      typeof input.paymentMethodId === 'string'
      && input.paymentMethodId.trim().length > 0
    ) {
      body.payment_method_id = input.paymentMethodId;
    }
    return this.call(OPERATIONS.postRides, {
      body,
      headers: { 'Idempotency-Key': idempotencyKey },
    });
  }

  paymentMethods(): Promise<HandlerPaymentMethodListResponse> {
    return this.call(OPERATIONS.getRiderPaymentMethods);
  }

  addPaymentMethod(body: HandlerPaymentMethodRequest): Promise<HandlerPaymentMethodResponse> {
    return this.call(OPERATIONS.postRiderPaymentMethods, { body });
  }

  deletePaymentMethod(id: string): Promise<HandlerMessageResponse> {
    return this.call(OPERATIONS.deleteRiderPaymentMethodsById, { path: { id } });
  }

  updateRidePaymentMethod(
    rideId: string,
    paymentMethodId: string | null,
  ): Promise<HandlerRideResponse> {
    return this.call(OPERATIONS.putRidesByIdPayment, {
      body: { payment_method_id: paymentMethodId },
      path: { id: rideId },
    });
  }

  retryRidePayment(rideId: string, idempotencyKey?: string): Promise<HandlerPaymentAttemptResponse> {
    const args: CallArgs = { path: { id: rideId } };
    if (idempotencyKey !== undefined && idempotencyKey.length > 0) {
      args.headers = { 'Idempotency-Key': idempotencyKey };
    }
    return this.call(OPERATIONS.postRidesByIdPaymentAttempts, args);
  }

  currentRide(): Promise<HandlerRideWithStopsResponse> {
    return this.call(OPERATIONS.getRidesCurrent);
  }

  changeDestination(
    rideId: string,
    destination: ApiPoint,
  ): Promise<HandlerRideWithStopsResponse> {
    const body: Record<string, unknown> = { lat: destination.lat, lng: destination.lng };
    if (destination.label !== undefined) body.address = destination.label;
    return this.call(OPERATIONS.putRidesByIdDestination, {
      body,
      path: { id: rideId },
    });
  }

  receipt(rideId: string): Promise<HandlerRideReceiptResponse> {
    return this.call(OPERATIONS.getRidesByIdReceipt, { path: { id: rideId } });
  }

  cancelRide(rideId: string): Promise<HandlerRideResponse> {
    return this.call(OPERATIONS.postRidesByIdCancel, {
      body: { reason_code: 'other' },
      path: { id: rideId },
    });
  }

  rate(rideId: string, body: RatingRequestBody): Promise<HandlerMessageResponse> {
    return this.call(OPERATIONS.postRidesByIdRate, {
      body,
      path: { id: rideId },
    });
  }

  tip(
    rideId: string,
    body: HandlerTipRequest,
    idempotencyKey?: string,
  ): Promise<HandlerTipResponse> {
    const args: CallArgs = {
      body,
      path: { id: rideId },
    };
    if (idempotencyKey !== undefined && idempotencyKey.length > 0) {
      args.headers = { 'Idempotency-Key': idempotencyKey };
    }
    return this.call(OPERATIONS.postRidesByIdTip, args);
  }
}

export const riderApi = new RiderApi();
