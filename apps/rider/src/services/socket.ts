import { RideSocketService } from '@poc/core';
import { API_BASE_URL } from './api';
import { session } from './session';

/** One typed socket per process; subscriptions are per-screen and unsubscribe on cleanup. */
export const rideSocket = new RideSocketService({
  baseUrl: API_BASE_URL,
  tokenProvider: session.tokenProvider(),
});
