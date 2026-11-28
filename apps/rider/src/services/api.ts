import { toApiFailure } from '@poc/core';
import {
  ApiClientBase,
  OPERATIONS,
  type CallArgs,
  type HandlerEstimatesPriceResponse,
  type HandlerLoginResponse,
  type HandlerNavigationRouteResponse,
  type HandlerPlacesResponse,
  type HandlerRideReceiptResponse,
  type HandlerRideWithStopsResponse,
  type HandlerRiderProfileResponse,
  type OperationDescriptor,
} from '@ride-hailing/api-client';
import { session } from './session';

export const API_BASE_URL = process.env.EXPO_PUBLIC_API_BASE_URL ?? 'http://127.0.0.1:8099';

/**
 * The generated client is the only HTTP transport. The token provider is read
 * per request so a login on this same process is picked up without rebuilding.
 */
const client = new ApiClientBase({
  baseUrl: API_BASE_URL,
  token: session.tokenProvider(),
});

export interface ApiPoint {
  readonly lat: number;
  readonly lng: number;
  readonly label?: string;
}

export interface RideRequestInput {
  readonly pickup: ApiPoint;
  readonly dropoff: ApiPoint;
  readonly vehicleType?: string;
}

export function apiFailureMessage(error: unknown): string {
  return toApiFailure(error).message;
}

/** Generated-operation facade: every call goes through ApiClientBase.call. */
export class RiderApi {
  async call<T>(operation: OperationDescriptor<T>, args: CallArgs = {}): Promise<T> {
    try {
      return await client.call(operation, args);
    } catch (error) {
      throw toApiFailure(error);
    }
  }

  login(email: string, password: string): Promise<HandlerLoginResponse> {
    return this.call(OPERATIONS.postAuthLogin, { body: { email, password } });
  }

  me(): Promise<HandlerRiderProfileResponse> {
    return this.call(OPERATIONS.getRiderMe);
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

  price(from: ApiPoint, to: ApiPoint, vehicleType?: string): Promise<HandlerEstimatesPriceResponse> {
    const body: Record<string, unknown> = {
      pickup_lat: from.lat,
      pickup_lng: from.lng,
      dropoff_lat: to.lat,
      dropoff_lng: to.lng,
    };
    if (vehicleType !== undefined) body.vehicle_type = vehicleType;
    return this.call(OPERATIONS.postEstimatesPrice, { body });
  }

  ping(location: ApiPoint): Promise<unknown> {
    return this.call(OPERATIONS.putGeoRiderLocation, {
      body: { lat: location.lat, lng: location.lng },
    });
  }

  places(query: string, near: ApiPoint): Promise<HandlerPlacesResponse> {
    return this.call(OPERATIONS.getPlacesAutocomplete, {
      query: { q: query, lat: near.lat, lng: near.lng, radius: 50_000, limit: 10 },
    });
  }

  requestRide(input: RideRequestInput, idempotencyKey: string): Promise<HandlerRideWithStopsResponse> {
    const body: Record<string, unknown> = {
      pickup_lat: input.pickup.lat,
      pickup_lng: input.pickup.lng,
      dropoff_lat: input.dropoff.lat,
      dropoff_lng: input.dropoff.lng,
    };
    if (input.pickup.label !== undefined) body.pickup_address = input.pickup.label;
    if (input.dropoff.label !== undefined) body.dropoff_address = input.dropoff.label;
    if (input.vehicleType !== undefined) body.vehicle_type = input.vehicleType;
    return this.call(OPERATIONS.postRides, {
      body,
      headers: { 'Idempotency-Key': idempotencyKey },
    });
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

  rate(rideId: string, score: number): Promise<unknown> {
    return this.call(OPERATIONS.postRidesByIdRate, {
      body: { score },
      path: { id: rideId },
    });
  }
}

export const riderApi = new RiderApi();
