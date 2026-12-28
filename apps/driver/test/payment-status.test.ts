import { describe, expect, it } from 'vitest';
import {
  paymentStatusCopy,
  paymentStatusFromRide,
  publicPaymentFailureCode,
} from '../src/core/receipt';

describe('ride payment status parsing', () => {
  it('reads the known statuses from the ride detail response', () => {
    expect(paymentStatusFromRide({ ride: { payment_status: 'pending' } })).toEqual({ status: 'pending' });
    expect(paymentStatusFromRide({ ride: { payment_status: 'paid' } })).toEqual({ status: 'paid' });
    expect(paymentStatusFromRide({ ride: { payment_status: 'failed', payment_failure_reason: 'card_declined' } }))
      .toEqual({ status: 'failed', failureReason: 'card_declined' });
  });

  it('handles missing, legacy, or malformed fields honestly (never paid)', () => {
    expect(paymentStatusFromRide(undefined)).toEqual({ status: 'unknown' });
    expect(paymentStatusFromRide({})).toEqual({ status: 'unknown' });
    expect(paymentStatusFromRide({ ride: {} })).toEqual({ status: 'unknown' });
    expect(paymentStatusFromRide({ ride: { payment_status: '' } })).toEqual({ status: 'unknown' });
    expect(paymentStatusFromRide({ ride: { payment_status: 'captured' } })).toEqual({ status: 'unknown' });
    expect(paymentStatusFromRide({ ride: { payment_status: 1 } })).toEqual({ status: 'unknown' });
    expect(paymentStatusFromRide({ receipt: { payment_status: 'paid' } })).toEqual({ status: 'unknown' });
  });

  it('accepts only fixed public failure codes and drops raw/provider text', () => {
    expect(publicPaymentFailureCode('card_declined')).toBe('card_declined');
    expect(publicPaymentFailureCode('expired_card')).toBe('expired_card');
    expect(publicPaymentFailureCode('insufficient_funds')).toBe('insufficient_funds');
    expect(publicPaymentFailureCode('processing_error')).toBe('processing_error');
    expect(publicPaymentFailureCode('payment_failed')).toBe('payment_failed');
    expect(publicPaymentFailureCode('stripe: card was declined by issuer')).toBeUndefined();
    expect(publicPaymentFailureCode(undefined)).toBeUndefined();

    expect(paymentStatusFromRide({
      ride: { payment_status: 'failed', payment_failure_reason: 'stripe: card was declined by issuer' },
    })).toEqual({ status: 'failed' });
    expect(paymentStatusFromRide({
      ride: { payment_status: 'paid', payment_failure_reason: 'card_declined' },
    })).toEqual({ status: 'paid' });
  });
});

describe('driver payment status copy', () => {
  it('renders each known status and an honest missing state', () => {
    expect(paymentStatusCopy({ status: 'pending' })).toEqual({ status: 'Payment pending', failed: false });
    expect(paymentStatusCopy({ status: 'paid' })).toEqual({ status: 'Paid', failed: false });
    expect(paymentStatusCopy({ status: 'failed', failureReason: 'card_declined' })).toEqual({
      status: 'Payment failed',
      failed: true,
      failure: 'Card declined',
    });
    expect(paymentStatusCopy({ status: 'unknown' })).toEqual({ status: 'Not reported', failed: false });
    expect(paymentStatusCopy(null)).toEqual({ status: 'Not reported', failed: false });
    expect(paymentStatusCopy(undefined)).toEqual({ status: 'Not reported', failed: false });
  });

  it('never leaks raw failure text into the failed detail copy', () => {
    expect(paymentStatusCopy({ status: 'failed' })).toEqual({
      status: 'Payment failed',
      failed: true,
      failure: 'Payment could not be completed',
    });
    expect(paymentStatusCopy({
      status: 'failed',
      failureReason: 'provider said: do not honor',
    })).toEqual({
      status: 'Payment failed',
      failed: true,
      failure: 'Payment could not be completed',
    });
  });
});
