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
        args: { body: { reason_code: 'other' }, path: { id: 'ride-1' } },
      },
    ]);
  });
});
