import { setupWorker } from 'msw/browser';
import type { SetupWorker } from 'msw/browser';
import { buildHandlers } from './handlers.js';
import type { MockOptions, MockState } from './resolver.js';

/** Browser/Storybook MSW worker for Expo web renders. */
export function createMockWorker(options: MockOptions = {}): { worker: SetupWorker; state: MockState } {
  const { handlers, state } = buildHandlers(options);
  return { worker: setupWorker(...handlers), state };
}
