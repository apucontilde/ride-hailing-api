import type { FeedbackInput } from '../../services/api';

export interface FeedbackDraft {
  readonly type: string;
  readonly message: string;
  readonly rideId: string;
}

/** Trims the draft and omits empty optional fields; message remains required by the API. */
export function feedbackRequestBody(draft: FeedbackDraft): FeedbackInput {
  const type = draft.type.trim();
  const message = draft.message.trim();
  const rideId = draft.rideId.trim();
  const body: { type?: string; message: string; ride_id?: string } = { message };
  if (type.length > 0) body.type = type;
  if (rideId.length > 0) body.ride_id = rideId;
  return body;
}

export function canSubmitFeedback(message: string, busy: boolean): boolean {
  return !busy && message.trim().length > 0;
}

export function feedbackSentMessage(response: { readonly message?: string } | undefined): string {
  const message = response?.message;
  return typeof message === 'string' && message.length > 0 ? message : 'Feedback sent';
}
