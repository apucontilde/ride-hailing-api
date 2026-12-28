import { describe, expect, it } from 'vitest';
import { feedbackBodyFrom } from '../src/core/feedback';

describe('driver feedback body', () => {
  it('includes type, message and optional current ride id', () => {
    expect(feedbackBodyFrom({
      type: ' app_issue ',
      message: ' App crashed ',
      rideId: ' ride-1 ',
    })).toEqual({
      type: 'app_issue',
      message: 'App crashed',
      ride_id: 'ride-1',
    });
  });

  it('omits blank optional fields while keeping the message key', () => {
    expect(feedbackBodyFrom({ type: '   ', message: 'Need help', rideId: '  ' })).toEqual({
      message: 'Need help',
    });
    expect(feedbackBodyFrom({ type: '', message: '' })).toEqual({ message: '' });
  });
});
