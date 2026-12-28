export type VerificationChannel = 'email' | 'phone';

export const VERIFICATION_CHANNELS: readonly VerificationChannel[] = ['email', 'phone'];

export interface VerificationMessageResponse {
  readonly message?: string;
}

/**
 * The backend confirms verification with `{ message: "<channel> verified" }`.
 * Render that API message verbatim; the fallback only covers a missing field
 * on a 200 response confirmed by the server.
 */
export function verificationSuccessMessage(
  response: VerificationMessageResponse | undefined,
  channel: VerificationChannel,
): string {
  const message = typeof response?.message === 'string' ? response.message.trim() : '';
  return message.length > 0 ? message : `${channel} verified`;
}
