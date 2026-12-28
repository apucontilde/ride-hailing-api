import { describe, expect, it } from 'vitest';
import type { CallArgs, OperationDescriptor } from '@ride-hailing/api-client';
import { RiderApi } from '../src/services/api';

describe('rider profile/history/safety/feedback API facade', () => {
  it('routes through the generated operation descriptors', async () => {
    class RecordingApi extends RiderApi {
      readonly calls: Array<{ id: string; args: CallArgs }> = [];
      override async call<T>(operation: OperationDescriptor<T>, args: CallArgs = {}): Promise<T> {
        this.calls.push({ id: operation.id, args });
        return {} as T;
      }
    }
    const api = new RecordingApi();

    await api.updateProfile({ first_name: 'Alex', last_name: 'Rivera', phone: '+15550100' });
    await api.rideHistory();
    await api.sos({ lat: 9.93, lng: -84.08 });
    await api.feedback({ type: 'app_issue', message: 'Help', ride_id: 'ride-1' });

    expect(api.calls.map((call) => call.id)).toEqual([
      'putRiderMe',
      'getRidesHistory',
      'postSos',
      'postFeedback',
    ]);
    expect(api.calls[0]?.args).toEqual({
      body: { first_name: 'Alex', last_name: 'Rivera', phone: '+15550100' },
    });
    expect(api.calls[1]?.args).toEqual({ query: { page: 1, per_page: 20 } });
    expect(api.calls[2]?.args).toEqual({ body: { lat: 9.93, lng: -84.08 } });
    expect(api.calls[3]?.args).toEqual({
      body: { type: 'app_issue', message: 'Help', ride_id: 'ride-1' },
    });
  });
});
