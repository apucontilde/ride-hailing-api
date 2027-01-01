import { describe, expect, it, vi } from 'vitest';
import { LocationPublishController, type LocationFix } from '@poc/core';
import { refreshDriverPresence } from '../src/features/online/presence';

const FIX: LocationFix = { lat: 9.9333, lng: -84.0833 };

function controllerWith(transport = { publish: vi.fn(async () => undefined), publishBatch: vi.fn(async () => undefined) }) {
  return { transport, controller: new LocationPublishController(transport) };
}

describe('driver presence refresh', () => {
  it('does nothing while unauthenticated or offline', async () => {
    const publishForced = vi.fn(async () => true);
    const getFix = vi.fn(async () => FIX);

    await expect(refreshDriverPresence({ authenticated: false, online: true, getFix, publishForced }))
      .resolves.toBe(false);
    await expect(refreshDriverPresence({ authenticated: true, online: false, getFix, publishForced }))
      .resolves.toBe(false);
    expect(getFix).not.toHaveBeenCalled();
    expect(publishForced).not.toHaveBeenCalled();
  });

  it('publishes without a fix and swallows publish errors', async () => {
    const publishForced = vi.fn(async () => true);
    await expect(refreshDriverPresence({
      authenticated: true,
      online: true,
      getFix: async () => undefined,
      publishForced,
    })).resolves.toBe(false);
    expect(publishForced).not.toHaveBeenCalled();

    await expect(refreshDriverPresence({
      authenticated: true,
      online: true,
      getFix: async () => { throw new Error('permission denied'); },
      publishForced,
    })).resolves.toBe(false);

    await expect(refreshDriverPresence({
      authenticated: true,
      online: true,
      getFix: async () => FIX,
      publishForced: async () => { throw new Error('network'); },
      noteForegroundPublish: async () => undefined,
    })).resolves.toBe(false);
  });

  it('forces a publish past the throttle/stationary gate and notes the foreground attempt', async () => {
    const { transport, controller } = controllerWith();
    // First publish sets the throttle/stationary clocks; an immediate repeat is skipped.
    await controller.publish(FIX, { online: true });
    await expect(controller.publish(FIX, { online: true })).resolves.toBe(false);
    expect(transport.publish).toHaveBeenCalledTimes(1);

    const noteForegroundPublish = vi.fn(async () => undefined);
    const published = await refreshDriverPresence({
      authenticated: true,
      online: true,
      getFix: async () => FIX,
      publishForced: (fix) => controller.publish(fix, { online: true, force: true }),
      noteForegroundPublish,
    });

    expect(published).toBe(true);
    expect(transport.publish).toHaveBeenCalledTimes(2);
    expect(transport.publish).toHaveBeenLastCalledWith(FIX);
    expect(noteForegroundPublish).toHaveBeenCalledTimes(1);
  });

  it('does not note the foreground attempt when the publish is skipped', async () => {
    const noteForegroundPublish = vi.fn(async () => undefined);
    const published = await refreshDriverPresence({
      authenticated: true,
      online: true,
      getFix: async () => FIX,
      publishForced: async () => false,
      noteForegroundPublish,
    });

    expect(published).toBe(false);
    expect(noteForegroundPublish).not.toHaveBeenCalled();
  });
});
