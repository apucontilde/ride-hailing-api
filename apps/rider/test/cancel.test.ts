import { describe, expect, it } from 'vitest';
import type { CallArgs, OperationDescriptor } from '@ride-hailing/api-client';
import { RiderApi } from '../src/services/api';

describe('rider API cancel facade', () => {
  it('sends an explicit reason_code on every cancel request', async () => {
    class RecordingApi extends RiderApi {
      readonly calls: Array<{ id: string; args: CallArgs }> = [];
      override async call<T>(operation: OperationDescriptor<T>, args: CallArgs = {}): Promise<T> {
        this.calls.push({ id: operation.id, args });
        return {} as T;
      }
    }
    const api = new RecordingApi();

    await api.cancelRide('ride-1');

    expect(api.calls).toEqual([
      {
        id: 'postRidesByIdCancel',
        args: {
          body: { reason_code: 'other' },
          path: { id: 'ride-1' },
          headers: { 'Idempotency-Key': expect.any(String) },
        },
      },
    ]);
  });

  it('forwards the selected reason, trimmed optional note, and single idempotency key', async () => {
    class RecordingApi extends RiderApi {
      readonly calls: Array<{ id: string; args: CallArgs }> = [];
      override async call<T>(operation: OperationDescriptor<T>, args: CallArgs = {}): Promise<T> {
        this.calls.push({ id: operation.id, args });
        return {} as T;
      }
    }
    const api = new RecordingApi();

    await api.cancelRide(
      'ride-1',
      { reasonCode: 'rider_changed_plan', note: '  plans changed  ' },
      'idem-cancel-1',
    );
    await api.retryCancellationFee('ride-1', ' idem-fee-1 ');

    expect(api.calls).toEqual([
      {
        id: 'postRidesByIdCancel',
        args: {
          body: { reason_code: 'rider_changed_plan', note: 'plans changed' },
          path: { id: 'ride-1' },
          headers: { 'Idempotency-Key': 'idem-cancel-1' },
        },
      },
      {
        id: 'postRidesByIdCancellationFeeAttempts',
        args: {
          path: { id: 'ride-1' },
          headers: { 'Idempotency-Key': 'idem-fee-1' },
        },
      },
    ]);
  });
});
