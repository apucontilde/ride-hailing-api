import { setupServer } from 'msw/node';
import type { SetupServer } from 'msw/node';
import { buildHandlers } from './handlers.js';
import type { MockOptions, MockState } from './resolver.js';

/** Node/Vitest MSW server. Call server.listen() / server.close() in hooks. */
export function createMockServer(options: MockOptions = {}): { server: SetupServer; state: MockState } {
  const { handlers, state } = buildHandlers(options);
  return { server: setupServer(...handlers), state };
}
