import type { HandlerFeedbackRequest } from '@ride-hailing/api-client';

export interface FeedbackDraft {
  readonly type: string;
  readonly message: string;
  readonly rideId?: string;
}

/** Build the POST /feedback body, omitting optional fields that were left blank. */
export function feedbackBodyFrom(draft: FeedbackDraft): HandlerFeedbackRequest {
  const type = draft.type.trim();
  const message = draft.message.trim();
  const rideId = draft.rideId?.trim();
  return {
    ...(type.length > 0 ? { type } : {}),
    message,
    ...(rideId && rideId.length > 0 ? { ride_id: rideId } : {}),
  };
}
