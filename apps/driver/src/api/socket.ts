import { RideSocketService } from '@poc/core';
import { API_BASE_URL, session } from './client';

/** One service for the authenticated shell; listeners are attached once. */
export const rideSocket = new RideSocketService({
  baseUrl: API_BASE_URL,
  tokenProvider: session.tokenProvider(),
});
