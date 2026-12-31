import { describe, expect, it } from 'vitest';
import {
  CASH_LABEL,
  CASH_SUPPORTING_COPY,
  COMPLETED_CASH_PENDING_COPY,
  PAYMENT_LOADING_TOTAL_LABEL,
  PAYMENT_NOT_NOW_LABEL,
  PAYMENT_PAID_LABEL,
  PAYMENT_PENDING_LABEL,
  PAYMENT_RECEIVED_BUSY_LABEL,
  PAYMENT_RECEIVED_LABEL,
  PAYMENT_RECEIVED_TITLE,
  PAYMENT_RETRY_LABEL,
  PAYMENT_TRIP_TOTAL_LABEL,
  SAVED_PAYMENT_METHOD_LABEL,
  isCompletedCashPending,
  isNonCompletedCash,
  paymentMethodLabel,
  paymentMethodTypeFrom,
  paymentStateVisible,
  paymentStatusCopy,
  paymentStatusFromRide,
  publicPaymentFailureCode,
  receiptPaymentView,
} from '../src/core/receipt';

describe('ride payment method/status parsing', () => {
  it('reads known statuses/method types and additive paid_at/version from ride detail', () => {
    expect(paymentStatusFromRide({
      ride: {
        payment_status: 'pending',
        payment_method_type: 'cash',
        version: 7,
      },
    })).toEqual({
      status: 'pending',
      methodType: 'cash',
      version: 7,
    });
    expect(paymentStatusFromRide({
      ride: {
        payment_status: 'paid',
        payment_method_type: 'cash',
        payment_paid_at: '2026-12-30T10:00:00Z',
        version: 8,
      },
    })).toEqual({
      status: 'paid',
      methodType: 'cash',
      paidAt: '2026-12-30T10:00:00Z',
      version: 8,
    });
    expect(paymentStatusFromRide({ ride: { payment_status: 'paid', payment_method_type: 'card' } }))
      .toMatchObject({ status: 'paid', methodType: 'card' });
    expect(paymentStatusFromRide({ ride: { payment_status: 'failed', payment_method_type: 'wallet', payment_failure_reason: 'card_declined' } }))
      .toEqual({ status: 'failed', methodType: 'wallet', failureReason: 'card_declined' });
  });

  it('treats missing, legacy or malformed method/status/version/paid_at as unknown/omitted', () => {
    for (const input of [undefined, {}, { ride: {} }]) {
      expect(paymentStatusFromRide(input)).toEqual({
        status: 'unknown',
        methodType: 'unknown',
      });
    }
    expect(paymentStatusFromRide({ ride: { payment_status: '' } }))
      .toEqual({ status: 'unknown', methodType: 'unknown' });
    expect(paymentStatusFromRide({ ride: { payment_status: 'captured' } }))
      .toEqual({ status: 'unknown', methodType: 'unknown' });
    expect(paymentStatusFromRide({ ride: { payment_status: 1 } }))
      .toEqual({ status: 'unknown', methodType: 'unknown' });
    expect(paymentStatusFromRide({ receipt: { payment_status: 'paid', payment_method_type: 'cash' } }))
      .toEqual({ status: 'unknown', methodType: 'unknown' });

    // Strict method values: never coerced/inferred as Cash.
    for (const bad of ['', 'CASH', ' cash', 'cash ', 'card ', 'bank', null, 1, undefined]) {
      expect(paymentMethodTypeFrom(bad)).toBe('unknown');
      expect(paymentStatusFromRide({
        ride: { payment_status: 'paid', payment_method_type: bad },
      })).toEqual({ status: 'paid', methodType: 'unknown' });
    }
    expect(paymentStatusFromRide({
      ride: {
        payment_status: 'paid',
        payment_method_type: 'cash',
        payment_paid_at: '',
        version: -1,
      },
    })).toEqual({ status: 'paid', methodType: 'cash' });
    expect(paymentStatusFromRide({
      ride: {
        payment_status: 'paid',
        payment_method_type: 'cash',
        payment_paid_at: 123,
        version: '8',
      },
    })).toEqual({ status: 'paid', methodType: 'cash' });
    expect(paymentStatusFromRide({
      ride: { payment_status: 'paid', payment_method_type: 'cash', version: 1.5 },
    })).toEqual({ status: 'paid', methodType: 'cash' });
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
      ride: {
        payment_status: 'failed',
        payment_method_type: 'card',
        payment_failure_reason: 'stripe: card was declined by issuer',
      },
    })).toEqual({ status: 'failed', methodType: 'card' });
    expect(paymentStatusFromRide({
      ride: {
        payment_status: 'paid',
        payment_method_type: 'cash',
        payment_failure_reason: 'card_declined',
      },
    })).toEqual({ status: 'paid', methodType: 'cash' });
  });
});

describe('driver payment status/method copy', () => {
  it('maps Cash paid to Payment received and keeps legacy Paid copy for card/unknown', () => {
    expect(paymentStatusCopy({ status: 'pending', methodType: 'cash' }))
      .toEqual({ status: 'Payment pending', failed: false });
    expect(paymentStatusCopy({ status: 'paid', methodType: 'cash' }))
      .toEqual({ status: 'Payment received', failed: false });
    expect(paymentStatusCopy({ status: 'paid', methodType: 'card' }))
      .toEqual({ status: 'Paid', failed: false });
    expect(paymentStatusCopy({ status: 'paid', methodType: 'wallet' }))
      .toEqual({ status: 'Paid', failed: false });
    expect(paymentStatusCopy({ status: 'paid', methodType: 'unknown' }))
      .toEqual({ status: 'Paid', failed: false });
    expect(paymentStatusCopy({ status: 'failed', methodType: 'card', failureReason: 'card_declined' })).toEqual({
      status: 'Payment failed',
      failed: true,
      failure: 'Card declined',
    });
    expect(paymentStatusCopy({ status: 'unknown', methodType: 'unknown' }))
      .toEqual({ status: 'Not reported', failed: false });
    expect(paymentStatusCopy(null)).toEqual({ status: 'Not reported', failed: false });
    expect(paymentStatusCopy(undefined)).toEqual({ status: 'Not reported', failed: false });
  });

  it('maps method labels and hides the method row for unknown methods', () => {
    expect(paymentMethodLabel('cash')).toBe('Cash');
    expect(paymentMethodLabel('card')).toBe('Saved payment method');
    expect(paymentMethodLabel('wallet')).toBe('Saved payment method');
    expect(paymentMethodLabel('unknown')).toBeUndefined();
    expect(paymentMethodLabel(undefined)).toBeUndefined();
  });

  it('never leaks raw failure text into the failed detail copy', () => {
    expect(paymentStatusCopy({ status: 'failed', methodType: 'card' })).toEqual({
      status: 'Payment failed',
      failed: true,
      failure: 'Payment could not be completed',
    });
    expect(paymentStatusCopy({
      status: 'failed',
      methodType: 'card',
      failureReason: 'provider said: do not honor',
    })).toEqual({
      status: 'Payment failed',
      failed: true,
      failure: 'Payment could not be completed',
    });
  });

  it('exposes the approved exact copy constants', () => {
    expect(CASH_LABEL).toBe('Cash');
    expect(SAVED_PAYMENT_METHOD_LABEL).toBe('Saved payment method');
    expect(PAYMENT_PENDING_LABEL).toBe('Payment pending');
    expect(PAYMENT_RECEIVED_LABEL).toBe('Payment received');
    expect(PAYMENT_PAID_LABEL).toBe('Paid');
    expect(CASH_SUPPORTING_COPY).toBe(
      'Pay the driver directly. The app only records that payment was received.',
    );
    expect(COMPLETED_CASH_PENDING_COPY).toBe(
      'Pay the driver directly. The driver confirms receipt in their app.',
    );
    expect(PAYMENT_RECEIVED_TITLE).toBe('Payment received');
    expect(PAYMENT_RECEIVED_BUSY_LABEL).toBe('Saving…');
    expect(PAYMENT_NOT_NOW_LABEL).toBe('Not now');
    expect(PAYMENT_RETRY_LABEL).toBe('Retry');
    expect(PAYMENT_TRIP_TOTAL_LABEL).toBe('Trip total');
    expect(PAYMENT_LOADING_TOTAL_LABEL).toBe('Loading total…');
  });
});

describe('driver payment eligibility and receipt payment view', () => {
  const pendingCash = { status: 'pending' as const, methodType: 'cash' as const };
  const paidCash = { status: 'paid' as const, methodType: 'cash' as const };
  const completedCardPending = { status: 'pending' as const, methodType: 'card' as const };

  it('allows confirmation/action only for completed + Cash + pending', () => {
    expect(isCompletedCashPending('completed', pendingCash)).toBe(true);
    expect(isCompletedCashPending('in_progress', pendingCash)).toBe(false);
    expect(isCompletedCashPending('cancelled', pendingCash)).toBe(false);
    expect(isCompletedCashPending('no_driver_available', pendingCash)).toBe(false);
    expect(isCompletedCashPending('completed', paidCash)).toBe(false);
    expect(isCompletedCashPending('completed', completedCardPending)).toBe(false);
    expect(isCompletedCashPending('completed', { status: 'pending', methodType: 'unknown' })).toBe(false);
    expect(isCompletedCashPending('completed', null)).toBe(false);
    expect(isCompletedCashPending(undefined, pendingCash)).toBe(false);
  });

  it('hides non-completed Cash payment state/action entirely but keeps completed card/legacy visible', () => {
    expect(isNonCompletedCash('in_progress', pendingCash)).toBe(true);
    expect(isNonCompletedCash('cancelled', pendingCash)).toBe(true);
    expect(isNonCompletedCash('no_driver_available', pendingCash)).toBe(true);
    expect(isNonCompletedCash('completed', pendingCash)).toBe(false);
    expect(isNonCompletedCash('cancelled', completedCardPending)).toBe(false);
    expect(paymentStateVisible('accepted', pendingCash)).toBe(false);
    expect(paymentStateVisible('completed', pendingCash)).toBe(true);

    const hidden = receiptPaymentView({ rideStatus: 'in_progress', payment: pendingCash });
    expect(hidden).toEqual({ visible: false, status: '', failed: false, canConfirm: false });

    const pending = receiptPaymentView({ rideStatus: 'completed', payment: pendingCash });
    expect(pending).toEqual({
      visible: true,
      methodLabel: 'Cash',
      status: 'Payment pending',
      failed: false,
      canConfirm: true,
      supportingCopy: COMPLETED_CASH_PENDING_COPY,
    });

    const paid = receiptPaymentView({ rideStatus: 'completed', payment: paidCash });
    expect(paid).toMatchObject({
      visible: true,
      methodLabel: 'Cash',
      status: 'Payment received',
      canConfirm: false,
    });

    const card = receiptPaymentView({ rideStatus: 'completed', payment: completedCardPending });
    expect(card).toMatchObject({
      visible: true,
      methodLabel: 'Saved payment method',
      status: 'Payment pending',
      canConfirm: false,
    });

    // Legacy/missing method: hides method row/action, keeps existing Paid copy.
    const legacyPaid = receiptPaymentView({
      rideStatus: 'completed',
      payment: { status: 'paid', methodType: 'unknown' },
    });
    expect(legacyPaid).not.toHaveProperty('methodLabel');
    expect(legacyPaid).not.toHaveProperty('supportingCopy');
    expect(legacyPaid).toMatchObject({
      visible: true,
      status: 'Paid',
      canConfirm: false,
      failed: false,
    });

    const failedCard = receiptPaymentView({
      rideStatus: 'completed',
      payment: { status: 'failed', methodType: 'card', failureReason: 'card_declined' },
    });
    expect(failedCard).toMatchObject({
      methodLabel: 'Saved payment method',
      status: 'Payment failed',
      failed: true,
      failure: 'Card declined',
      canConfirm: false,
    });
  });
});
