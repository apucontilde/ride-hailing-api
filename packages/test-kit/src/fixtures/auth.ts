import type { HandlerLoginResponse, HandlerRegisterResponse, HandlerRiderProfileResponse, HandlerRiderResponse, HandlerTokenPair, HandlerUserSummary } from '@ride-hailing/api-client';
import { ACCESS_TOKEN, REFRESH_TOKEN, TIME, USER_ID } from './constants.js';

export const userSummary: HandlerUserSummary = {
  id: USER_ID,
  email: 'fixture@example.test',
  phone: '+15550000000',
  role: 'rider',
  status: 'active',
};

export const loginResponse: HandlerLoginResponse = {
  access_token: ACCESS_TOKEN,
  refresh_token: REFRESH_TOKEN,
  user: userSummary,
};

export const tokenPair: HandlerTokenPair = {
  access_token: ACCESS_TOKEN,
  refresh_token: REFRESH_TOKEN,
};

export const registerResponse: HandlerRegisterResponse = { user: userSummary };

export const riderProfileResponse: HandlerRiderProfileResponse = {
  user: userSummary,
  // Shapes mirror model.Rider exactly: the Go struct has no `id`,
  // `rating_summary` or `onboarding_status` (those belong to model.Driver / model.User).
  rider: {
    user_id: USER_ID,
    first_name: 'Fixture',
    last_name: 'Rider',
    photo_url: '',
    status: 'active',
    version: 1,
    created_at: TIME.createdAt,
    updated_at: TIME.createdAt,
  },
};

export const riderResponse: HandlerRiderResponse = {
  rider: riderProfileResponse.rider,
};
