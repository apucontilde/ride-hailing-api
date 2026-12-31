import { describe, expect, it, vi } from 'vitest';
import { ApiFailure } from '@poc/core';
import {
  cancelledTripResetState,
  driverCancellationEntryAllowed,
  driverCancellationOpenVisible,
  driverCancellationSuccessFrom,
  driverCancellationSubmitBody,
  formatDriverCancellationAmount,
  parseDriverCancellationReceipt,
  parseDriverCancellationRide,
  selectDriverCancellationOption,
  type DriverCancellationSnapshot,
} from '../src/core/cancellation';
import { historyFrom } from '../src/core/history';
import { receiptFrom } from '../src/core/receipt';
import {
  exitRideLifecycle,
  initialRideLifecycle,
  isExitedRide,
  isIgnoredRideUpdated,
} from '../src/core/tripExit';
import {
  canConfirmDriverCancellation,
  DRIVER_FAULT_FEE_DISCLOSURE,
  driverCancellationOptionCost,
  driverCancellationOptionDeadline,
  driverCancellationSnapshotCopy,
  parseDriverCancellationPreview,
} from '../src/features/cancel/cancellationShared';
import {
  driverCancellationSheetReducer,
  initialDriverCancellationSheetState,
  newDriverCancellationKey,
  submitDriverCancellation,
} from '../src/features/cancel/driverCancellationFlow';

vi.mock('react-native-svg', async () => {
  const React = await import('react');
  const Svg = ({ children }: { children?: import('react').ReactNode }) =>
    React.createElement('svg', null, children);
  const shape = (name: string) => (props: Record<string, unknown>) =>
    React.createElement(name, props);
  return {
    default: Svg,
    Circle: shape('circle'),
    Line: shape('line'),
    Path: shape('path'),
    Polygon: shape('polygon'),
    Polyline: shape('polyline'),
    Rect: shape('rect'),
  };
});

vi.mock('react-native', async () => {
  const React = await import('react');
  const passthrough = (name: string) =>
    (props: Record<string, unknown> & { children?: import('react').ReactNode }) =>
      React.createElement(name, props, props.children);
  return {
    View: passthrough('div'),
    Text: passthrough('span'),
    Pressable: passthrough('button'),
    TextInput: passthrough('input'),
    ScrollView: passthrough('div'),
    SafeAreaView: passthrough('div'),
    KeyboardAvoidingView: passthrough('div'),
    Platform: { OS: 'web' },
    PixelRatio: { getFontScale: () => 1 },
    useWindowDimensions: () => ({ width: 390, height: 844 }),
  };
});

const PREVIEW_PAYLOAD = {
  ride_id: 'ride-1',
  status: 'accepted',
  actor: 'driver',
  as_of: '2026-12-28T15:00:00Z',
  currency: 'USD',
  cancellable: true,
  options: [
    {
      reason_code: 'driver_unavailable',
      label: 'Driver unavailable',
      fault_party: 'driver',
      chargeable: true,
      fee_cents: 500,
      currency: 'USD',
      waiver_reason: '',
      free_cancel_until: null,
      wait_threshold_until: null,
      policy_code: 'driver_fault',
    },
    {
      reason_code: 'rider_no_show',
      label: 'Rider no-show',
      fault_party: 'rider',
      chargeable: false,
      fee_cents: 0,
      currency: 'USD',
      waiver_reason: 'free_window',
      free_cancel_until: '2026-12-28T15:02:00Z',
      wait_threshold_until: null,
      policy_code: 'wait',
    },
  ],
};

function cancelledResponse(overrides: Record<string, unknown> = {}): unknown {
  return {
    ride: {
      id: 'ride-1',
      status: 'cancelled',
      cancellation_reason_code: 'driver_unavailable',
      cancellation_reason_label: 'Driver unavailable',
      cancellation_fee_cents: 500,
      cancellation_currency: 'USD',
      cancellation_fee_waiver_reason: '',
      cancelled_by: 'driver',
      ...overrides,
    },
  };
}

describe('driver cancellation preview, copy and confirm body', () => {
  it('parses server preview options and selects only server-provided reasons', () => {
    const preview = parseDriverCancellationPreview(PREVIEW_PAYLOAD);
    expect(preview.rideId).toBe('ride-1');
    expect(preview.actor).toBe('driver');
    expect(preview.cancellable).toBe(true);
    expect(preview.options.map((option) => option.reasonCode)).toEqual([
      'driver_unavailable',
      'rider_no_show',
    ]);
    expect(selectDriverCancellationOption(preview, 'driver_unavailable')).toEqual(
      preview.options[0],
    );
    expect(selectDriverCancellationOption(preview, 'not_in_catalog')).toBeUndefined();
    expect(selectDriverCancellationOption(preview, undefined)).toBeUndefined();

    const empty = parseDriverCancellationPreview({ cancellable: true, options: [] });
    expect(empty.cancellable).toBe(true);
    expect(empty.options).toEqual([]);
  });

  it('builds the strict confirm body with optional trimmed note and no detail field', () => {
    expect(driverCancellationSubmitBody('driver_unavailable')).toEqual({
      reason_code: 'driver_unavailable',
    });
    expect(driverCancellationSubmitBody('driver_unavailable', '   ')).toEqual({
      reason_code: 'driver_unavailable',
    });
    const withNote = driverCancellationSubmitBody('driver_unavailable', '  flat tyre  ');
    expect(withNote).toEqual({
      reason_code: 'driver_unavailable',
      note: 'flat tyre',
    });
    expect(withNote).not.toHaveProperty('detail');
  });

  it('gates confirm on loading/busy/cancellable/selected reason', () => {
    const preview = parseDriverCancellationPreview(PREVIEW_PAYLOAD);
    expect(canConfirmDriverCancellation({
      preview,
      selectedReasonCode: 'driver_unavailable',
      loading: false,
      busy: false,
    })).toBe(true);
    expect(canConfirmDriverCancellation({
      preview,
      selectedReasonCode: 'driver_unavailable',
      loading: true,
      busy: false,
    })).toBe(false);
    expect(canConfirmDriverCancellation({
      preview,
      selectedReasonCode: 'driver_unavailable',
      loading: false,
      busy: true,
    })).toBe(false);
    expect(canConfirmDriverCancellation({
      preview,
      selectedReasonCode: undefined,
      loading: false,
      busy: false,
    })).toBe(false);
    expect(canConfirmDriverCancellation({
      preview: parseDriverCancellationPreview({
        cancellable: false,
        options: [],
      }),
      selectedReasonCode: 'driver_unavailable',
      loading: false,
      busy: false,
    })).toBe(false);
  });

  it('maps free/waiver vs driver-fault fee copy from server values only', () => {
    const preview = parseDriverCancellationPreview(PREVIEW_PAYLOAD);
    const driverFault = preview.options[0]!;
    const free = preview.options[1]!;

    const faultCopy = driverCancellationOptionCost(driverFault, 'en-US');
    expect(faultCopy.primary).toBe('$5.00');
    expect(faultCopy.detail).toContain('Fault: Driver');
    expect(faultCopy.detail).toContain(DRIVER_FAULT_FEE_DISCLOSURE);
    expect(faultCopy.detail).not.toMatch(/rider/i);
    expect(faultCopy.detail).not.toMatch(/deduct/i);

    expect(driverCancellationOptionCost(free, 'en-US')).toEqual({
      primary: 'Free cancellation window',
    });
    // A non-chargeable server option never renders an invented fee.
    expect(driverCancellationOptionCost({
      ...driverFault,
      chargeable: false,
      waiverReason: 'not_liable',
    }, 'en-US')).toEqual({ primary: 'No cancellation fee for you' });
    // Currency minor-unit exponent is honored (JPY 0, KWD 3).
    expect(formatDriverCancellationAmount(500, 'JPY', undefined, 'en-US')).toContain('500');
    expect(formatDriverCancellationAmount(500, 'JPY', undefined, 'en-US')).not.toContain('.');
    expect(formatDriverCancellationAmount(1500, 'KWD', undefined, 'en-US')).toContain('1.500');
  });

  it('renders expired and active server deadline hints without fee math', () => {
    const now = Date.parse('2026-12-28T15:00:00Z');
    expect(driverCancellationOptionDeadline({
      freeCancelUntil: '2026-12-28T15:02:00Z',
      waitThresholdUntil: null,
    }, now)).toBe('Free cancellation for 2 min');
    expect(driverCancellationOptionDeadline({
      freeCancelUntil: '2026-12-28T14:59:30Z',
      waitThresholdUntil: null,
    }, now)).toContain('re-checked by the server');
    expect(driverCancellationOptionDeadline({
      freeCancelUntil: null,
      waitThresholdUntil: '2026-12-28T15:00:45Z',
    }, now)).toBe('Driver wait fee starts in 45s');
    expect(driverCancellationOptionDeadline({
      freeCancelUntil: null,
      waitThresholdUntil: '2026-12-28T14:59:00Z',
    }, now)).toContain('re-checked by the server');
  });

  it('exposes cancel only for accepted/enroute and driver-arrived states', () => {
    expect(driverCancellationEntryAllowed('enroute', 'accepted')).toBe(true);
    expect(driverCancellationEntryAllowed('arrived', 'driver_arrived')).toBe(true);
    expect(driverCancellationEntryAllowed('in_progress', 'in_progress')).toBe(false);
    expect(driverCancellationEntryAllowed('completed', 'completed')).toBe(false);
    expect(driverCancellationEntryAllowed('none', undefined)).toBe(false);
    expect(driverCancellationEntryAllowed('enroute', 'cancelled')).toBe(false);
    expect(driverCancellationEntryAllowed('arrived', 'in_progress')).toBe(false);

    const usable = parseDriverCancellationPreview(PREVIEW_PAYLOAD);
    expect(driverCancellationOpenVisible('enroute', 'accepted', usable)).toBe(true);
    expect(driverCancellationOpenVisible('enroute', 'accepted', null)).toBe(true);
    expect(driverCancellationOpenVisible('enroute', 'accepted', parseDriverCancellationPreview({
      cancellable: false,
      options: [],
    }))).toBe(false);
    expect(driverCancellationOpenVisible('enroute', 'accepted', parseDriverCancellationPreview({
      cancellable: true,
      options: [],
    }))).toBe(false);
    expect(driverCancellationOpenVisible('in_progress', 'in_progress', usable)).toBe(false);
  });
});

describe('driver cancellation sheet reducer and submit flow', () => {
  it('ignores stale preview responses and closes on non-cancellable/empty preview', () => {
    let state = initialDriverCancellationSheetState;
    state = driverCancellationSheetReducer(state, { type: 'open', rideId: 'r1', requestId: 1 });
    expect(state.open).toBe(true);
    expect(state.loadingPreview).toBe(true);

    const staleRequest = driverCancellationSheetReducer(state, {
      type: 'previewLoaded',
      rideId: 'r1',
      requestId: 0,
      preview: parseDriverCancellationPreview(PREVIEW_PAYLOAD),
    });
    expect(staleRequest).toBe(state);

    const staleRide = driverCancellationSheetReducer(state, {
      type: 'previewLoaded',
      rideId: 'r2',
      requestId: 1,
      preview: parseDriverCancellationPreview(PREVIEW_PAYLOAD),
    });
    expect(staleRide).toBe(state);

    state = driverCancellationSheetReducer(state, {
      type: 'previewLoaded',
      rideId: 'r1',
      requestId: 1,
      preview: parseDriverCancellationPreview(PREVIEW_PAYLOAD),
    });
    expect(state.loadingPreview).toBe(false);
    expect(state.preview?.options).toHaveLength(2);

    state = driverCancellationSheetReducer(state, {
      type: 'selectReason',
      reasonCode: 'unknown',
    });
    expect(state.selectedReasonCode).toBeUndefined();
    state = driverCancellationSheetReducer(state, {
      type: 'selectReason',
      reasonCode: 'driver_unavailable',
    });
    expect(state.selectedReasonCode).toBe('driver_unavailable');

    state = driverCancellationSheetReducer(state, { type: 'note', note: 'x'.repeat(600) });
    expect(state.note).toHaveLength(500);

    const unavailable = driverCancellationSheetReducer(state, {
      type: 'previewLoaded',
      rideId: 'r1',
      requestId: 1,
      preview: parseDriverCancellationPreview({ cancellable: false, options: [] }),
    });
    expect(unavailable.open).toBe(false);
    expect(unavailable.unavailableRideId).toBe('r1');

    const emptyOptions = driverCancellationSheetReducer(state, {
      type: 'previewLoaded',
      rideId: 'r1',
      requestId: 1,
      preview: parseDriverCancellationPreview({ cancellable: true, options: [] }),
    });
    expect(emptyOptions.open).toBe(false);
    expect(emptyOptions.unavailableRideId).toBe('r1');
  });

  it('guards double submits and cannot dismiss while submitting', () => {
    let state = initialDriverCancellationSheetState;
    state = driverCancellationSheetReducer(state, { type: 'open', rideId: 'r1', requestId: 1 });
    state = driverCancellationSheetReducer(state, {
      type: 'previewLoaded',
      rideId: 'r1',
      requestId: 1,
      preview: parseDriverCancellationPreview(PREVIEW_PAYLOAD),
    });
    state = driverCancellationSheetReducer(state, {
      type: 'selectReason',
      reasonCode: 'driver_unavailable',
    });
    // Confirm cannot start without preview selection guards passing.
    const unselected = driverCancellationSheetReducer({
      ...state,
      selectedReasonCode: undefined,
    }, { type: 'submitStart', rideId: 'r1' });
    expect(unselected.submitting).toBe(false);

    state = driverCancellationSheetReducer(state, { type: 'submitStart', rideId: 'r1' });
    expect(state.submitting).toBe(true);
    state = driverCancellationSheetReducer(state, { type: 'submitStart', rideId: 'r1' });
    expect(state.submitting).toBe(true);
    const dismissed = driverCancellationSheetReducer(state, { type: 'dismiss' });
    expect(dismissed.open).toBe(true);
    expect(dismissed.submitting).toBe(true);

    state = driverCancellationSheetReducer(state, {
      type: 'submitError',
      rideId: 'r1',
      message: 'ride can no longer be cancelled',
    });
    expect(state.submitting).toBe(false);
    expect(state.submitError).toBe('ride can no longer be cancelled');

    const success = driverCancellationSuccessFrom(
      'r1',
      {
        reasonCode: 'driver_unavailable',
        reasonLabel: 'Driver unavailable',
        feeCents: 500,
        currency: 'USD',
      },
    );
    state = driverCancellationSheetReducer(state, { type: 'submitSuccess', success });
    expect(state.open).toBe(false);
    expect(state.success).toEqual(success);
    expect(state.preview).toBeUndefined();
  });

  it('submits once with one fresh Idempotency-Key and parses the cancelled snapshot', async () => {
    const cancelRide = vi.fn(async () => cancelledResponse({
      cancellation_fault_party: 'driver',
    }));
    const getCurrentRide = vi.fn(async () => null);
    const outcome = await submitDriverCancellation(
      { cancelRide, getCurrentRide },
      {
        rideId: 'ride-1',
        reasonCode: 'driver_unavailable',
        note: '  flat tyre ',
        isCurrent: () => true,
      },
    );
    expect(outcome.kind).toBe('cancelled');
    if (outcome.kind === 'cancelled') {
      expect(outcome.ride?.status).toBe('cancelled');
      expect(outcome.cancellation).toMatchObject({
        reasonCode: 'driver_unavailable',
        reasonLabel: 'Driver unavailable',
        feeCents: 500,
        currency: 'USD',
        cancelledBy: 'driver',
        faultParty: 'driver',
      });
    }
    expect(cancelRide).toHaveBeenCalledTimes(1);
    expect(getCurrentRide).not.toHaveBeenCalled();
    const [id, body, key] = cancelRide.mock.calls[0] as unknown as [
      string,
      Record<string, unknown>,
      string,
    ];
    expect(id).toBe('ride-1');
    expect(body).toEqual({ reason_code: 'driver_unavailable', note: 'flat tyre' });
    expect(body).not.toHaveProperty('detail');
    expect(key).toBeTruthy();
    expect(key.startsWith('cancel-')).toBe(true);
    expect(newDriverCancellationKey()).not.toBe(key);
  });

  it('reconciles a 409 conflict through GET /driver/rides/current without resubmitting', async () => {
    const conflict = new ApiFailure({
      status: 409,
      code: 'CONFLICT',
      message: 'ride can no longer be cancelled',
      retryable: false,
    });
    const cancelRide = vi.fn(async () => {
      throw conflict;
    });
    const getCurrentRide = vi.fn(async () => ({
      ride: {
        id: 'ride-1',
        status: 'cancelled',
        cancellation_reason_code: 'driver_unavailable',
        cancellation_reason_label: 'Driver unavailable',
        cancellation_fee_cents: 0,
        cancellation_currency: 'USD',
        cancellation_fee_waiver_reason: 'free_window',
      },
    }));
    const outcome = await submitDriverCancellation(
      { cancelRide, getCurrentRide },
      { rideId: 'ride-1', reasonCode: 'driver_unavailable', isCurrent: () => true },
    );
    expect(outcome.kind).toBe('cancelled');
    if (outcome.kind === 'cancelled') {
      expect(outcome.cancellation?.reasonLabel).toBe('Driver unavailable');
      expect(outcome.cancellation?.waiverReason).toBe('free_window');
      expect(outcome.message).toBe('ride can no longer be cancelled');
    }
    expect(cancelRide).toHaveBeenCalledTimes(1);
    expect(getCurrentRide).toHaveBeenCalledTimes(1);
  });

  it('reconciles network ambiguity to the authoritative stage without auto-retry', async () => {
    const cancelRide = vi.fn(async () => {
      throw new TypeError('network timeout');
    });
    const getCurrentRide = vi.fn(async () => ({
      ride: { id: 'ride-1', status: 'in_progress', version: 4 },
    }));
    const outcome = await submitDriverCancellation(
      { cancelRide, getCurrentRide },
      { rideId: 'ride-1', reasonCode: 'driver_unavailable', isCurrent: () => true },
    );
    expect(outcome.kind).toBe('terminal');
    if (outcome.kind === 'terminal') {
      expect(outcome.ride?.status).toBe('in_progress');
      expect(outcome.ride?.version).toBe(4);
    }
    expect(cancelRide).toHaveBeenCalledTimes(1);
    expect(getCurrentRide).toHaveBeenCalledTimes(1);
  });

  it('keeps the sheet active on a reconciled conflict and reports an ambiguous reconcile failure', async () => {
    const cancelRide = vi.fn(async () => {
      throw new ApiFailure({
        status: 409,
        code: 'CONFLICT',
        message: 'ride state changed',
        retryable: false,
      });
    });
    const active = await submitDriverCancellation(
      {
        cancelRide,
        getCurrentRide: vi.fn(async () => ({ ride: { id: 'ride-1', status: 'accepted' } })),
      },
      { rideId: 'ride-1', reasonCode: 'driver_unavailable', isCurrent: () => true },
    );
    expect(active.kind).toBe('active');
    if (active.kind === 'active') {
      expect(active.ride?.status).toBe('accepted');
      expect(active.message).toBe('ride state changed');
    }
    expect(cancelRide).toHaveBeenCalledTimes(1);

    cancelRide.mockClear();
    const ambiguous = await submitDriverCancellation(
      {
        cancelRide,
        getCurrentRide: vi.fn(async () => {
          throw new Error('still offline');
        }),
      },
      { rideId: 'ride-1', reasonCode: 'driver_unavailable', isCurrent: () => true },
    );
    expect(ambiguous).toMatchObject({ kind: 'error', ambiguous: true });
    expect(cancelRide).toHaveBeenCalledTimes(1);
  });

  it('does not reconcile non-ambiguous validation errors and ignores stale attempts', async () => {
    const validation = new ApiFailure({
      status: 422,
      code: 'VALIDATION_ERROR',
      message: 'Invalid cancellation reason',
      retryable: false,
    });
    const cancelRide = vi.fn(async () => {
      throw validation;
    });
    const getCurrentRide = vi.fn(async () => null);
    const outcome = await submitDriverCancellation(
      { cancelRide, getCurrentRide },
      { rideId: 'ride-1', reasonCode: 'bogus', isCurrent: () => true },
    );
    expect(outcome).toEqual({ kind: 'error', message: 'Invalid cancellation reason' });
    expect(getCurrentRide).not.toHaveBeenCalled();

    let current = true;
    const staleCancel = vi.fn(async () => {
      current = false;
      return cancelledResponse();
    });
    const staleOutcome = await submitDriverCancellation(
      { cancelRide: staleCancel, getCurrentRide },
      { rideId: 'ride-1', reasonCode: 'driver_unavailable', isCurrent: () => current },
    );
    expect(staleOutcome).toEqual({ kind: 'ignored' });
    expect(staleCancel).toHaveBeenCalledTimes(1);
    expect(getCurrentRide).not.toHaveBeenCalled();

    const notCurrent = vi.fn();
    expect(await submitDriverCancellation(
      { cancelRide: notCurrent, getCurrentRide },
      { rideId: 'ride-1', reasonCode: 'driver_unavailable', isCurrent: () => false },
    )).toEqual({ kind: 'ignored' });
    expect(notCurrent).not.toHaveBeenCalled();
  });
});

describe('driver cancellation success reset and driver-safe parsing', () => {
  it('clears trip and offer UI while preserving online/socket/location shell state', () => {
    const reset = cancelledTripResetState();
    expect(reset).toMatchObject({
      stage: 'none',
      section: 'home',
      menuOpen: false,
      ride: null,
      offer: null,
      receipt: null,
      earnings: null,
      paymentStatus: null,
    });
    for (const preserved of [
      'online',
      'connection',
      'driver',
      'offerActive',
      'backgroundActive',
      'backgroundPermissions',
      'publisher',
      'socket',
      'rideSocket',
      'location',
    ]) {
      expect(reset).not.toHaveProperty(preserved);
    }
    const lifecycle = exitRideLifecycle(initialRideLifecycle(), 'ride-1');
    expect(isExitedRide(lifecycle, 'ride-1')).toBe(true);
    expect(isIgnoredRideUpdated(lifecycle, undefined, {
      type: 'ride.updated',
      ride_id: 'ride-1',
      status: 'accepted',
    })).toBe(true);
    expect(isIgnoredRideUpdated(lifecycle, undefined, {
      type: 'ride.updated',
      ride_id: 'ride-1',
      status: 'cancelled',
    })).toBe(true);
  });

  it('parses driver-safe receipt.cancellation and never leaks payment/tip fields', () => {
    const receipt = receiptFrom({
      receipt: {
        payment: {
          payment_id: 'ride-payment-secret',
          status: 'paid',
          amount_cents: 1950,
          captured_cents: 1950,
          net_cents: 1950,
          currency: 'USD',
        },
        breakdown: {
          currency: 'USD',
          minor_unit_exponent: 2,
          total_minor: 0,
          tip_minor: 0,
          grand_total_minor: 0,
          lines: [],
        },
        cancellation: {
          cancelled_by: 'driver',
          reason_code: 'driver_unavailable',
          reason_label: 'Driver unavailable',
          note: 'Flat tyre',
          fee_cents: 500,
          currency: 'USD',
          waiver_reason: '',
          fault_party: 'driver',
          payment: {
            payment_id: 'cancel-payment-secret',
            status: 'captured',
            amount_cents: 500,
            card_last4: '4242',
          },
          payment_method_id: 'pm-secret',
          tip_cents: 777,
          tip_minor: 777,
        },
      },
    });
    expect(receipt.cancellation).toMatchObject({
      cancelledBy: 'driver',
      reasonCode: 'driver_unavailable',
      reasonLabel: 'Driver unavailable',
      note: 'Flat tyre',
      feeCents: 500,
      currency: 'USD',
      faultParty: 'driver',
    });
    const text = JSON.stringify(receipt);
    expect(text).not.toContain('ride-payment-secret');
    expect(text).not.toContain('cancel-payment-secret');
    expect(text).not.toContain('payment_method_id');
    expect(text).not.toContain('pm-secret');
    expect(text).not.toContain('card_last4');
    expect(text).not.toContain('4242');
    expect(text).not.toContain('tip_cents');
    expect(text).not.toContain('777');

    // No cancellation object -> omitted so non-cancelled receipts stay unchanged.
    const plain = receiptFrom({
      receipt: { breakdown: { currency: 'USD', minor_unit_exponent: 2, grand_total_minor: 100 } },
    });
    expect(plain).not.toHaveProperty('cancellation');
    expect(parseDriverCancellationReceipt({
      payment: { payment_id: 'only-payment-secret' },
    })).toBeUndefined();
  });

  it('parses ride/history cancellation fields defensively with no payment fields', () => {
    const snapshot = parseDriverCancellationRide({
      ride: {
        id: 'ride-1',
        status: 'cancelled',
        payment_method_id: 'pm-secret',
        payment_failure_reason: 'card_declined',
        cancellation_reason_code: 'driver_unavailable',
        cancellation_reason_label: 'Driver unavailable',
        cancellation_note: 'Flat tyre',
        cancellation_fee_cents: 500,
        cancellation_currency: 'USD',
        cancellation_fee_waiver_reason: '',
        cancellation_fault_party: 'driver',
        cancelled_by: 'driver',
      },
    });
    expect(snapshot).toMatchObject({
      reasonCode: 'driver_unavailable',
      reasonLabel: 'Driver unavailable',
      note: 'Flat tyre',
      feeCents: 500,
      currency: 'USD',
      faultParty: 'driver',
      cancelledBy: 'driver',
    });
    expect(JSON.stringify(snapshot)).not.toContain('pm-secret');
    expect(JSON.stringify(snapshot)).not.toContain('card_declined');

    // Non-cancelled ride columns are zero/empty -> no snapshot property.
    expect(parseDriverCancellationRide({
      ride: {
        id: 'ride-2',
        status: 'completed',
        cancelled_by: '',
        cancellation_reason_code: '',
        cancellation_reason_label: '',
        cancellation_note: '',
        cancellation_fee_cents: 0,
        cancellation_currency: '',
        cancellation_fee_waiver_reason: '',
      },
    })).toBeUndefined();

    const rides = historyFrom({
      rides: [
        {
          id: 'ride-1',
          status: 'cancelled',
          fare_currency: 'USD',
          total_fare: 0,
          payment_method_id: 'pm-secret',
          payment_failure_reason: 'card_declined',
          cancellation_reason_code: 'driver_unavailable',
          cancellation_reason_label: 'Driver unavailable',
          cancellation_note: 'Flat tyre',
          cancellation_fee_cents: 500,
          cancellation_currency: 'USD',
          cancellation_fee_waiver_reason: '',
          cancellation_fault_party: 'driver',
          cancelled_by: 'driver',
        },
      ],
    });
    expect(rides[0]?.cancellation).toMatchObject({
      reasonCode: 'driver_unavailable',
      reasonLabel: 'Driver unavailable',
      feeCents: 500,
      currency: 'USD',
      faultParty: 'driver',
    });
    const historyText = JSON.stringify(rides);
    expect(historyText).not.toContain('pm-secret');
    expect(historyText).not.toContain('card_declined');
  });

  it('formats success/summary copy from server values and waiver/fault labels', () => {
    const snapshot: DriverCancellationSnapshot = {
      reasonCode: 'driver_unavailable',
      reasonLabel: 'Driver unavailable',
      feeCents: 500,
      currency: 'USD',
      faultParty: 'driver',
      note: 'Flat tyre',
    };
    expect(driverCancellationSnapshotCopy(snapshot, { locale: 'en-US' })).toMatchObject({
      reason: 'Driver unavailable',
      fee: '$5.00',
      fault: 'Driver',
      note: 'Flat tyre',
    });
    expect(driverCancellationSnapshotCopy({
      reasonLabel: 'Rider cancelled',
      feeCents: 0,
      currency: 'USD',
      waiverReason: 'free_window',
    }, { locale: 'en-US' })).toMatchObject({
      reason: 'Rider cancelled',
      fee: 'Free cancellation window',
    });
    expect(driverCancellationSuccessFrom('ride-1', snapshot)).toEqual({
      rideId: 'ride-1',
      reasonCode: 'driver_unavailable',
      reasonLabel: 'Driver unavailable',
      note: 'Flat tyre',
      feeCents: 500,
      currency: 'USD',
      faultParty: 'driver',
    });
    // Missing server snapshot fields never borrow a stale preview option.
    expect(driverCancellationSuccessFrom('ride-2', undefined)).toEqual({
      rideId: 'ride-2',
      reasonLabel: 'Cancellation confirmed',
    });
  });
});
