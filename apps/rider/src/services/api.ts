import {
  buildConditionalCacheKey,
  createSessionConditionalCache,
  sessionAccountKey,
  toApiFailure,
  type SessionStore,
} from '@poc/core';
import {
  ApiClientBase,
  OPERATIONS,
  type CallArgs,
  type ConditionalCacheStore,
  type ConditionalCallArgs,
  type ConditionalResult,
  type HandlerApplyPromotionRequest,
  type HandlerApplyPromotionResponse,
  type HandlerCancellationFeeAttemptResponse,
  type HandlerCancellationOptionsResponse,
  type HandlerConfirmCashReceivedRequest,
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
  type HandlerPromotionsResponse,
  type HandlerRatingListResponse,
  type HandlerRegisterResponse,
  type HandlerRideListResponse,
  type HandlerRideReceiptResponse,
  type HandlerRideRequest,
  type HandlerRideResponse,
  type HandlerRideWithStopsResponse,
  type HandlerRiderProfileResponse,
  type HandlerRiderResponse,
  type HandlerSOSResponse,
  type HandlerStopRequest,
  type HandlerTipRequest,
  type HandlerTipResponse,
  type HandlerTokenPair,
  type HandlerUpdateRidePaymentMethodRequest,
  type HandlerUpdateRiderRequest,
  type HandlerVersionResponse,
  type OperationDescriptor,
} from '@ride-hailing/api-client';
import type { RatingRequestBody } from '@poc/ui';
import { expectationFromVersion } from '../features/consistency/version';
import {
  requestPaymentCreateBodyFromSubmit,
  ridePaymentChangeBody,
  type RequestPaymentCreateBody,
  type RidePaymentChangeBody,
  type RidePaymentChangeTarget,
} from '../features/payments/payments';
import { stopsForApi } from '../features/ride/itinerary';
import { newIdempotencyKey } from './idempotency';
import type { PushPlatform } from './pushCore';
import { session } from './session';

export const API_BASE_URL = process.env.EXPO_PUBLIC_API_BASE_URL ?? 'http://127.0.0.1:8099';

export type ForgotPasswordResponse = HandlerMessageResponse & {
  readonly reset_token?: string;
};

export interface RiderApiClient {
  call<T>(operation: OperationDescriptor<T>, args?: CallArgs, init?: RequestInit): Promise<T>;
  callConditional?<T>(
    operation: OperationDescriptor<T>,
    args: ConditionalCallArgs,
    init?: RequestInit,
  ): Promise<ConditionalResult<T>>;
}

export interface RiderApiOptions {
  readonly client?: RiderApiClient;
  readonly session?: SessionStore;
  readonly fetch?: typeof fetch;
  readonly conditionalCache?: ConditionalCacheStore;
}

export interface ApiPoint {
  readonly lat: number;
  readonly lng: number;
  readonly label?: string;
  readonly provider?: string;
  readonly placeId?: string;
}

/** Explicit request payment selection: exactly one of Cash or a saved method. */
export type RideRequestPayment =
  | { readonly paymentMethodType: 'cash'; readonly paymentMethodId?: never }
  | { readonly paymentMethodId: string; readonly paymentMethodType?: never };

export type RideRequestInput = {
  readonly pickup: ApiPoint;
  readonly dropoff: ApiPoint;
  readonly stops?: readonly ApiPoint[];
  readonly vehicleType?: string;
} & RideRequestPayment;

function rideRequestPaymentBody(input: RideRequestInput): RequestPaymentCreateBody | undefined {
  const record = input as {
    readonly paymentMethodType?: unknown;
    readonly paymentMethodId?: unknown;
  };
  const hasType = record.paymentMethodType !== undefined;
  const hasId = record.paymentMethodId !== undefined;
  if (hasType === hasId) return undefined;
  if (record.paymentMethodType === 'cash') {
    return requestPaymentCreateBodyFromSubmit({ paymentMethodType: 'cash' });
  }
  if (typeof record.paymentMethodId === 'string') {
    return requestPaymentCreateBodyFromSubmit({ paymentMethodId: record.paymentMethodId });
  }
  return undefined;
}

function ridePaymentUpdateBody(
  payment: RidePaymentChangeTarget | RidePaymentChangeBody,
  expectedVersion?: number,
): RidePaymentChangeBody | undefined {
  if ('kind' in payment) return ridePaymentChangeBody(payment, expectedVersion);
  const record = payment as {
    readonly payment_method_type?: unknown;
    readonly payment_method_id?: unknown;
    readonly expected_version?: number;
  };
  const hasType = record.payment_method_type !== undefined;
  const hasId = record.payment_method_id !== undefined;
  if (hasType === hasId) return undefined;
  if (hasType && record.payment_method_type !== 'cash') return undefined;
  if (hasId && typeof record.payment_method_id !== 'string') return undefined;
  const target: RidePaymentChangeTarget = hasType
    ? { kind: 'cash' }
    : { kind: 'method', id: record.payment_method_id as string };
  const expected = expectedVersion !== undefined ? expectedVersion : record.expected_version;
  return ridePaymentChangeBody(target, expected);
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

export interface RideRatingsArgs {
  readonly cursor?: string;
  readonly limit?: number;
  readonly rideId?: string;
}

export interface PromotionListArgs {
  readonly cursor?: string;
  readonly limit?: number;
  readonly regionId?: string;
  readonly vehicleType?: string;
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
  private readonly conditionalCache: ConditionalCacheStore;
  private refreshInFlight: Promise<boolean> | null = null;
  private refreshSuspended = false;
  private lastConditionalScope: string | null | undefined;

  constructor(options: RiderApiOptions = {}) {
    this.sessionStore = options.session ?? session;
    this.client = options.client ?? new ApiClientBase({
      baseUrl: API_BASE_URL,
      token: this.sessionStore.tokenProvider(),
      fetch: options.fetch,
    });
    this.conditionalCache = options.conditionalCache
      ?? createSessionConditionalCache({ session: this.sessionStore });
    if (this.sessionStore.subscribe) {
      let observedScope = this.currentConditionalScope();
      this.sessionStore.subscribe(() => {
        const nextScope = this.currentConditionalScope();
        if (nextScope === observedScope) return;
        observedScope = nextScope;
        this.lastConditionalScope = undefined;
        try {
          this.conditionalCache.clear();
        } catch {
          // Cache clearing is best effort.
        }
      });
    }
  }

  async call<T>(operation: OperationDescriptor<T>, args: CallArgs = {}): Promise<T> {
    try {
      return await this.callWithRefresh(operation, args);
    } catch (error) {
      throw toApiFailure(error);
    }
  }

  /**
   * Opt-in conditional GET for the supported per-user read routes (profile,
   * history, ratings, ride detail, receipt). Never use it for no-store routes
   * such as `/rides/current`, auth, geo/ETA or realtime state.
   *
   * The cache is in-memory, partitioned by authenticated account + operation
   * id + concrete URL/query, and automatically cleared on sign-out/account
   * switch. A 401 refresh retry re-runs the same conditional request with the
   * same key/validator so a post-retry 304 still resolves the cached body.
   */
  async callConditional<T>(
    operation: OperationDescriptor<T>,
    args: CallArgs = {},
  ): Promise<ConditionalResult<T>> {
    if (operation.method.toUpperCase() !== 'GET') {
      throw new TypeError(`conditional requests require a GET operation (${operation.id} is ${operation.method})`);
    }
    const baseArgs: CallArgs = {
      ...(args.body === undefined ? {} : { body: args.body }),
      ...(args.path === undefined ? {} : { path: args.path }),
      ...(args.query === undefined ? {} : { query: args.query }),
      ...(args.headers === undefined ? {} : { headers: args.headers }),
    };
    const invoke = this.client.callConditional?.bind(this.client);
    const scope = this.currentConditionalScope();
    this.syncConditionalScope(scope);

    if (!invoke || scope === null) {
      try {
        const data = await this.call(operation, baseArgs);
        return { data, notModified: false, status: 200 };
      } catch (error) {
        throw toApiFailure(error);
      }
    }

    // Pin the cache key for this logical call so a 401 refresh/retry keeps the
    // exact same validator/cache partition even when tokens rotate.
    let fixedKey: string | undefined;
    const conditionalArgs: ConditionalCallArgs = {
      ...baseArgs,
      conditional: {
        store: this.conditionalCache,
        key: (context) => {
          if (fixedKey === undefined) {
            fixedKey = buildConditionalCacheKey(scope, context.operationId, context.url);
          }
          return fixedKey;
        },
      },
    };
    try {
      return await this.callConditionalWithRefresh(operation, conditionalArgs, invoke);
    } catch (error) {
      throw toApiFailure(error);
    }
  }

  private async callConditionalWithRefresh<T>(
    operation: OperationDescriptor<T>,
    args: ConditionalCallArgs,
    invoke: (
      operation: OperationDescriptor<T>,
      args: ConditionalCallArgs,
    ) => Promise<ConditionalResult<T>>,
  ): Promise<ConditionalResult<T>> {
    const tokenBefore = this.sessionStore.accessToken();
    const accountBefore = this.currentConditionalScope();
    try {
      return await invoke(operation, args);
    } catch (error) {
      const failure = toApiFailure(error);
      if (failure.status !== 401 || !this.shouldRefresh(operation)) throw failure;

      const currentToken = this.sessionStore.accessToken();
      const accountNow = this.currentConditionalScope();
      if (accountBefore !== null && accountNow !== accountBefore) throw failure;
      const rotatedByAnotherRequest = currentToken !== undefined
        && currentToken !== tokenBefore
        && accountNow === accountBefore;
      const refreshed = rotatedByAnotherRequest ? true : await this.refreshSession();
      if (!refreshed) throw failure;
      if (accountBefore !== null && this.currentConditionalScope() !== accountBefore) throw failure;

      const retryAccessToken = this.sessionStore.accessToken();
      try {
        return await invoke(operation, args);
      } catch (retryError) {
        const retryFailure = toApiFailure(retryError);
        if (retryFailure.status === 401) {
          await this.clearSessionIfStillCurrent(accountBefore, retryAccessToken);
        }
        throw retryFailure;
      }
    }
  }

  private currentConditionalScope(): string | null {
    const key = this.sessionStore.accountKey?.()
      ?? sessionAccountKey(this.sessionStore.accessToken());
    return key && key.trim().length > 0 ? key.trim() : null;
  }

  private syncConditionalScope(scope: string | null): void {
    if (scope === this.lastConditionalScope) return;
    this.lastConditionalScope = scope;
    try {
      this.conditionalCache.clear();
    } catch {
      // Cache clearing is best effort; session-scoped caches also self-sync.
    }
  }

  private async callWithRefresh<T>(
    operation: OperationDescriptor<T>,
    args: CallArgs,
  ): Promise<T> {
    const tokenBefore = this.sessionStore.accessToken();
    const accountBefore = this.currentConditionalScope();
    try {
      return await this.client.call(operation, args);
    } catch (error) {
      const failure = toApiFailure(error);
      if (failure.status !== 401 || !this.shouldRefresh(operation)) throw failure;

      const currentToken = this.sessionStore.accessToken();
      const accountNow = this.currentConditionalScope();
      if (accountBefore !== null && accountNow !== accountBefore) throw failure;
      const rotatedByAnotherRequest = currentToken !== undefined
        && currentToken !== tokenBefore
        && accountNow === accountBefore;
      const refreshed = rotatedByAnotherRequest ? true : await this.refreshSession();
      if (!refreshed) throw failure;
      if (accountBefore !== null && this.currentConditionalScope() !== accountBefore) throw failure;

      const retryAccessToken = this.sessionStore.accessToken();
      try {
        return await this.client.call(operation, args);
      } catch (retryError) {
        const retryFailure = toApiFailure(retryError);
        if (retryFailure.status === 401) {
          await this.clearSessionIfStillCurrent(accountBefore, retryAccessToken);
        }
        throw retryFailure;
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

  private sessionStillMatches(refreshToken: string, accountBefore: string | null): boolean {
    if (this.sessionStore.refreshToken() !== refreshToken) return false;
    return this.currentConditionalScope() === accountBefore;
  }

  private async performRefresh(): Promise<boolean> {
    const refreshToken = this.sessionStore.refreshToken();
    const accountBefore = this.currentConditionalScope();
    if (!refreshToken) {
      if (accountBefore !== null) await this.clearSession();
      return false;
    }
    try {
      const pair = await this.call(OPERATIONS.postAuthRefresh, {
        body: { refresh_token: refreshToken },
      });
      if (!this.sessionStillMatches(refreshToken, accountBefore)) return false;
      if (!pair.access_token || !pair.refresh_token) {
        await this.clearSession();
        return false;
      }
      const next = {
        accessToken: pair.access_token,
        refreshToken: pair.refresh_token,
      };
      if (this.sessionStore.replaceTokens) await this.sessionStore.replaceTokens(next);
      else await this.sessionStore.save(next);
      return true;
    } catch {
      if (this.sessionStillMatches(refreshToken, accountBefore)) {
        await this.clearSession();
      }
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

  private async clearSessionIfStillCurrent(
    accountBefore: string | null,
    accessToken: string | undefined,
  ): Promise<void> {
    if (accessToken === undefined) return;
    if (this.sessionStore.accessToken() !== accessToken) return;
    if (accountBefore !== null && this.currentConditionalScope() !== accountBefore) return;
    await this.clearSession();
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

  meResult(): Promise<ConditionalResult<HandlerRiderProfileResponse>> {
    return this.callConditional(OPERATIONS.getRiderMe);
  }

  async me(): Promise<HandlerRiderProfileResponse> {
    return (await this.meResult()).data;
  }

  updateProfile(
    input: HandlerUpdateRiderRequest,
    expectedVersion?: number,
  ): Promise<HandlerRiderResponse> {
    const expected = expectationFromVersion(expectedVersion);
    const body = expected !== undefined
      ? { ...input, expected_version: expected }
      : input;
    return this.call(OPERATIONS.putRiderMe, { body });
  }

  version(): Promise<HandlerVersionResponse> {
    return this.call(OPERATIONS.getVersion);
  }

  preferences(): Promise<HandlerPreferencesResponse> {
    return this.call(OPERATIONS.getRiderMePreferences);
  }

  updatePreferences(
    preferences: Record<string, unknown>,
    expectedVersion?: number,
  ): Promise<HandlerPreferencesResponse> {
    const expected = expectationFromVersion(expectedVersion);
    const args: CallArgs = { body: preferences };
    if (expected !== undefined) {
      args.headers = { 'X-Expected-Version': String(expected) };
    }
    return this.call(OPERATIONS.putRiderMePreferences, args);
  }

  rideHistoryResult(args: RideHistoryArgs = {}): Promise<ConditionalResult<HandlerRideListResponse>> {
    const query: Record<string, string | number> = {};
    if (args.limit !== undefined) query.limit = args.limit;
    if (args.cursor !== undefined) query.cursor = args.cursor;
    return this.callConditional(OPERATIONS.getRidesHistory, { query });
  }

  async rideHistory(args: RideHistoryArgs = {}): Promise<HandlerRideListResponse> {
    return (await this.rideHistoryResult(args)).data;
  }

  history(args: RideHistoryArgs = {}): Promise<HandlerRideListResponse> {
    return this.rideHistory(args);
  }

  ratingsResult(args: RideRatingsArgs = {}): Promise<ConditionalResult<HandlerRatingListResponse>> {
    const query: Record<string, string | number> = {};
    if (args.limit !== undefined) query.limit = args.limit;
    if (args.cursor !== undefined) query.cursor = args.cursor;
    if (args.rideId !== undefined) query.ride_id = args.rideId;
    return this.callConditional(OPERATIONS.getRiderRatings, { query });
  }

  async ratings(args: RideRatingsArgs = {}): Promise<HandlerRatingListResponse> {
    return (await this.ratingsResult(args)).data;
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

  waypointRoute(
    from: ApiPoint,
    to: ApiPoint,
    stops: readonly ApiPoint[] = [],
  ): Promise<HandlerNavigationRouteResponse> {
    const body: Record<string, unknown> = {
      pickup_lat: from.lat,
      pickup_lng: from.lng,
      dropoff_lat: to.lat,
      dropoff_lng: to.lng,
    };
    const itinerary = stopsForApi(stops);
    if (itinerary.length > 0) body.stops = itinerary;
    return this.call(OPERATIONS.postNavigationRoute, { body });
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

  async requestRide(
    input: RideRequestInput,
    idempotencyKey: string,
  ): Promise<HandlerRideWithStopsResponse> {
    const payment = rideRequestPaymentBody(input);
    if (payment === undefined) {
      throw new TypeError('requestRide requires exactly one explicit payment selection');
    }
    const itinerary: HandlerStopRequest[] = stopsForApi(input.stops ?? []).map((stop) => ({
      lat: stop.lat,
      lng: stop.lng,
      ...(stop.address !== undefined ? { address: stop.address } : {}),
    }));
    const base = {
      pickup_lat: input.pickup.lat,
      pickup_lng: input.pickup.lng,
      dropoff_lat: input.dropoff.lat,
      dropoff_lng: input.dropoff.lng,
      ...(itinerary.length > 0 ? { stops: itinerary } : {}),
      ...(input.pickup.label !== undefined ? { pickup_address: input.pickup.label } : {}),
      ...(input.dropoff.label !== undefined ? { dropoff_address: input.dropoff.label } : {}),
      ...(input.vehicleType !== undefined ? { vehicle_type: input.vehicleType } : {}),
    };
    const body: HandlerRideRequest = 'payment_method_type' in payment
      ? { ...base, payment_method_type: 'cash' }
      : { ...base, payment_method_id: payment.payment_method_id };
    return this.call(OPERATIONS.postRides, {
      body,
      headers: { 'Idempotency-Key': idempotencyKey },
    });
  }

  paymentMethods(): Promise<HandlerPaymentMethodListResponse> {
    return this.call(OPERATIONS.getRiderPaymentMethods);
  }

  addPaymentMethod(
    body: HandlerPaymentMethodRequest,
    idempotencyKey: string = newIdempotencyKey(),
  ): Promise<HandlerPaymentMethodResponse> {
    return this.call(OPERATIONS.postRiderPaymentMethods, {
      body,
      headers: { 'Idempotency-Key': idempotencyKey },
    });
  }

  deletePaymentMethod(
    id: string,
    idempotencyKey: string = newIdempotencyKey(),
  ): Promise<HandlerMessageResponse> {
    return this.call(OPERATIONS.deleteRiderPaymentMethodsById, {
      path: { id },
      headers: { 'Idempotency-Key': idempotencyKey },
    });
  }

  setDefaultPaymentMethod(
    id: string,
    idempotencyKey: string = newIdempotencyKey(),
  ): Promise<HandlerPaymentMethodResponse> {
    return this.call(OPERATIONS.putRiderPaymentMethodsByIdDefault, {
      path: { id },
      headers: { 'Idempotency-Key': idempotencyKey },
    });
  }

  async updateRidePaymentMethod(
    rideId: string,
    payment: RidePaymentChangeTarget | RidePaymentChangeBody,
    expectedVersion?: number,
    idempotencyKey: string = newIdempotencyKey(),
  ): Promise<HandlerRideResponse> {
    const change = ridePaymentUpdateBody(payment, expectedVersion);
    if (change === undefined) {
      throw new TypeError('updateRidePaymentMethod requires exactly one explicit payment selection');
    }
    const body: HandlerUpdateRidePaymentMethodRequest = change;
    return this.call(OPERATIONS.putRidesByIdPayment, {
      body,
      path: { id: rideId },
      headers: { 'Idempotency-Key': idempotencyKey },
    });
  }

  retryRidePayment(
    rideId: string,
    idempotencyKey: string = newIdempotencyKey(),
  ): Promise<HandlerPaymentAttemptResponse> {
    return this.call(OPERATIONS.postRidesByIdPaymentAttempts, {
      path: { id: rideId },
      headers: { 'Idempotency-Key': idempotencyKey },
    });
  }

  reportRideCashPayment(
    rideId: string,
    idempotencyKey: string = newIdempotencyKey(),
    expectedVersion?: number,
  ): Promise<HandlerRideWithStopsResponse> {
    const expected = expectationFromVersion(expectedVersion);
    const body: HandlerConfirmCashReceivedRequest = expected !== undefined
      ? { expected_version: expected }
      : {};
    return this.call(OPERATIONS.postRidesByIdPaymentCashReport, {
      path: { id: rideId },
      body,
      headers: { 'Idempotency-Key': idempotencyKey },
    });
  }

  currentRide(): Promise<HandlerRideWithStopsResponse> {
    return this.call(OPERATIONS.getRidesCurrent);
  }

  getRideResult(rideId: string): Promise<ConditionalResult<HandlerRideWithStopsResponse>> {
    return this.callConditional(OPERATIONS.getRidesById, { path: { id: rideId } });
  }

  async getRide(rideId: string): Promise<HandlerRideWithStopsResponse> {
    return (await this.getRideResult(rideId)).data;
  }

  changeDestination(
    rideId: string,
    destination: ApiPoint,
    expectedVersion?: number,
    idempotencyKey: string = newIdempotencyKey(),
  ): Promise<HandlerRideWithStopsResponse> {
    const expected = expectationFromVersion(expectedVersion);
    const body: Record<string, unknown> = { lat: destination.lat, lng: destination.lng };
    if (destination.label !== undefined) body.address = destination.label;
    if (expected !== undefined) body.expected_version = expected;
    return this.call(OPERATIONS.putRidesByIdDestination, {
      body,
      path: { id: rideId },
      headers: { 'Idempotency-Key': idempotencyKey },
    });
  }

  receiptResult(rideId: string): Promise<ConditionalResult<HandlerRideReceiptResponse>> {
    return this.callConditional(OPERATIONS.getRidesByIdReceipt, { path: { id: rideId } });
  }

  async receipt(rideId: string): Promise<HandlerRideReceiptResponse> {
    return (await this.receiptResult(rideId)).data;
  }

  cancellationOptions(rideId: string): Promise<HandlerCancellationOptionsResponse> {
    return this.call(OPERATIONS.getRidesByIdCancellationOptions, {
      path: { id: rideId },
    });
  }

  cancelRide(
    rideId: string,
    input: { readonly reasonCode: string; readonly note?: string } = { reasonCode: 'other' },
    idempotencyKey?: string,
  ): Promise<HandlerRideResponse> {
    const note = input.note?.trim();
    const body: Record<string, unknown> = { reason_code: input.reasonCode };
    if (note !== undefined && note.length > 0) body.note = note;
    const key = idempotencyKey?.trim();
    return this.call(OPERATIONS.postRidesByIdCancel, {
      body,
      path: { id: rideId },
      headers: { 'Idempotency-Key': key && key.length > 0 ? key : newIdempotencyKey() },
    });
  }

  retryCancellationFee(
    rideId: string,
    idempotencyKey: string,
  ): Promise<HandlerCancellationFeeAttemptResponse> {
    return this.call(OPERATIONS.postRidesByIdCancellationFeeAttempts, {
      path: { id: rideId },
      headers: { 'Idempotency-Key': idempotencyKey.trim() },
    });
  }

  rate(
    rideId: string,
    body: RatingRequestBody,
    idempotencyKey: string = newIdempotencyKey(),
  ): Promise<HandlerMessageResponse> {
    return this.call(OPERATIONS.postRidesByIdRate, {
      body,
      path: { id: rideId },
      headers: { 'Idempotency-Key': idempotencyKey },
    });
  }

  tip(
    rideId: string,
    body: HandlerTipRequest,
    idempotencyKey?: string,
  ): Promise<HandlerTipResponse> {
    const key = idempotencyKey?.trim();
    return this.call(OPERATIONS.postRidesByIdTip, {
      body,
      path: { id: rideId },
      headers: { 'Idempotency-Key': key && key.length > 0 ? key : newIdempotencyKey() },
    });
  }

  promotions(args: PromotionListArgs = {}): Promise<HandlerPromotionsResponse> {
    const query: Record<string, string | number> = {};
    if (args.limit !== undefined) query.limit = args.limit;
    if (args.cursor !== undefined) query.cursor = args.cursor;
    if (args.regionId !== undefined && args.regionId.trim().length > 0) {
      query.region_id = args.regionId.trim();
    }
    if (args.vehicleType !== undefined && args.vehicleType.trim().length > 0) {
      query.vehicle_type = args.vehicleType.trim();
    }
    return this.call(OPERATIONS.getPromotions, { query });
  }

  applyPromotion(
    body: HandlerApplyPromotionRequest,
    idempotencyKey?: string,
  ): Promise<HandlerApplyPromotionResponse> {
    const args: CallArgs = { body };
    if (idempotencyKey !== undefined && idempotencyKey.trim().length > 0) {
      args.headers = { 'Idempotency-Key': idempotencyKey.trim() };
    }
    return this.call(OPERATIONS.postPromotionsApply, args);
  }
}

export const riderApi = new RiderApi();
