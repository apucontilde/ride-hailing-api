import { describe, expect, it } from 'vitest';
import {
  canConfirmCancellation,
  cancellationDeadlineHint,
  cancellationFaultLabel,
  cancellationReasonTestID,
  cancellationRequestBody,
  cancellationWaiverLabel,
  normalizeCancellationNote,
  parseCancellationPreview,
  resolveCancellationTestIDs,
} from '../src/components/cancellation';

describe('shared cancellation helpers', () => {
  it('parses server preview options defensively and drops malformed rows', () => {
    const preview = parseCancellationPreview({
      ride_id: 'ride-1',
      status: 'accepted',
      actor: 'rider',
      as_of: '2026-12-28T15:00:00Z',
      currency: 'USD',
      cancellable: true,
      options: [
        {
          reason_code: 'rider_changed_plan',
          label: 'Rider changed plans',
          fault_party: 'rider',
          chargeable: true,
          fee_cents: 350,
          currency: 'USD',
          waiver_reason: '',
          free_cancel_until: '2026-12-28T15:02:00Z',
          wait_threshold_until: null,
          policy_code: 'late',
        },
        { reason_code: '', label: 'Missing code', fee_cents: 100 },
        { reason_code: 'bad', label: 'Bad fee', fee_cents: -1 },
        null,
      ],
    });
    expect(preview.rideId).toBe('ride-1');
    expect(preview.actor).toBe('rider');
    expect(preview.cancellable).toBe(true);
    expect(preview.options).toHaveLength(1);
    expect(preview.options[0]).toMatchObject({
      reasonCode: 'rider_changed_plan',
      label: 'Rider changed plans',
      faultParty: 'rider',
      chargeable: true,
      feeCents: 350,
      currency: 'USD',
      policyCode: 'late',
      freeCancelUntil: '2026-12-28T15:02:00Z',
    });
  });

  it('maps waiver/fault copy and never fabricates a fee', () => {
    expect(cancellationWaiverLabel('no_policy')).toBe('No cancellation fee');
    expect(cancellationWaiverLabel('free_window')).toBe('Free cancellation window');
    expect(cancellationWaiverLabel('driver_arrived_wait')).toBe('No fee until the driver wait time elapses');
    expect(cancellationWaiverLabel('below_min_fare')).toBe('No fee for fares below the minimum');
    expect(cancellationWaiverLabel('not_liable')).toBe('No cancellation fee for you');
    expect(cancellationWaiverLabel('unknown_new_reason')).toBe('No cancellation fee');
    expect(cancellationFaultLabel('rider')).toBe('Rider');
    expect(cancellationFaultLabel('driver')).toBe('Driver');
    expect(cancellationFaultLabel('none')).toBe('No fault');
    expect(cancellationFaultLabel('')).toBeUndefined();
    expect(cancellationFaultLabel('other')).toBe('other');
  });

  it('formats informational deadline hints from server timestamps without fee math', () => {
    const asOf = Date.parse('2026-12-28T15:00:00Z');
    expect(cancellationDeadlineHint({ freeCancelUntil: '2026-12-28T15:02:00Z' }, asOf))
      .toBe('Free cancellation for 2 min');
    expect(cancellationDeadlineHint({ freeCancelUntil: '2026-12-28T14:59:30Z' }, asOf))
      .toContain('re-checked by the server');
    expect(cancellationDeadlineHint({ waitThresholdUntil: '2026-12-28T15:00:45Z' }, asOf))
      .toBe('Driver wait fee starts in 45s');
    expect(cancellationDeadlineHint({ waitThresholdUntil: '2026-12-28T14:59:00Z' }, asOf))
      .toContain('re-checked by the server');
    expect(cancellationDeadlineHint({}, asOf)).toBeUndefined();
    expect(cancellationDeadlineHint({ freeCancelUntil: 'not-a-date' }, asOf)).toBeUndefined();
  });

  it('builds the cancel body and submit gate without defaults', () => {
    expect(normalizeCancellationNote('   ')).toBeUndefined();
    expect(normalizeCancellationNote(' plans changed ')).toBe('plans changed');
    expect(cancellationRequestBody('rider_changed_plan', '')).toEqual({ reason_code: 'rider_changed_plan' });
    expect(cancellationRequestBody('rider_changed_plan', '  note  ')).toEqual({
      reason_code: 'rider_changed_plan',
      note: 'note',
    });
    expect(canConfirmCancellation({
      loading: false,
      busy: false,
      cancellable: true,
      optionCount: 2,
      selectedReasonCode: 'other',
    })).toBe(true);
    expect(canConfirmCancellation({
      loading: true,
      busy: false,
      cancellable: true,
      optionCount: 2,
      selectedReasonCode: 'other',
    })).toBe(false);
    expect(canConfirmCancellation({
      loading: false,
      busy: false,
      cancellable: true,
      optionCount: 2,
      selectedReasonCode: undefined,
    })).toBe(false);
    expect(canConfirmCancellation({
      loading: false,
      busy: false,
      cancellable: false,
      optionCount: 0,
      selectedReasonCode: undefined,
    })).toBe(false);
  });

  it('resolves role-neutral selector prefixes consistently', () => {
    const ids = resolveCancellationTestIDs('rider-cancel', undefined);
    expect(ids).toMatchObject({
      root: 'rider-cancel-sheet',
      loading: 'rider-cancel-loading',
      reasonPrefix: 'rider-cancel-reason',
      note: 'rider-cancel-note',
      fee: 'rider-cancel-fee',
      confirm: 'rider-cancel-confirm',
      dismiss: 'rider-cancel-dismiss',
      error: 'rider-cancel-error',
    });
    expect(cancellationReasonTestID(ids, 'other')).toBe('rider-cancel-reason-other');
    const driverIds = resolveCancellationTestIDs('driver-cancel', {
      confirm: 'driver-cancel-confirm-override',
    });
    expect(driverIds.confirm).toBe('driver-cancel-confirm-override');
    expect(resolveCancellationTestIDs(undefined, { root: 'custom-root' }).root).toBe('custom-root');
  });
});
