import { describe, expect, it } from 'vitest';
import {
  canSubmitFeedback,
  feedbackRequestBody,
  feedbackSentMessage,
} from '../src/features/support/feedback';

describe('feedback helpers', () => {
  it('trims fields and omits empty optional type and ride id', () => {
    expect(feedbackRequestBody({
      type: ' app_issue ',
      message: ' Trip was great ',
      rideId: ' ride-1 ',
    })).toEqual({
      type: 'app_issue',
      message: 'Trip was great',
      ride_id: 'ride-1',
    });

    expect(feedbackRequestBody({
      type: '  ',
      message: 'Looks good',
      rideId: '',
    })).toEqual({ message: 'Looks good' });
  });

  it('requires a non-empty message and blocks while in flight', () => {
    expect(canSubmitFeedback('Help', false)).toBe(true);
    expect(canSubmitFeedback('   ', false)).toBe(false);
    expect(canSubmitFeedback('Help', true)).toBe(false);
  });

  it('keeps the API confirmation verbatim', () => {
    expect(feedbackSentMessage({ message: 'feedback submitted' })).toBe('feedback submitted');
    expect(feedbackSentMessage(undefined)).toBe('Feedback sent');
  });
});
