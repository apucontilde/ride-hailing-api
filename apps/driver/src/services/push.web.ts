import type { PushTokenAcquisition, PushTokenAdapter } from './pushCore';

/**
 * Web push credentials are not configured for this app; never register a
 * fabricated token. The server still has foreground WebSocket ride updates.
 */
export const pushAdapter: PushTokenAdapter = {
  async acquireToken(): Promise<PushTokenAcquisition> {
    return { status: 'unsupported' };
  },
};
