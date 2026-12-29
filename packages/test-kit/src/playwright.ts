// Playwright cannot be intercepted by a Node MSW server, so the same
// framework-free resolver is plugged into page.route here. Unit tests use the
// MSW server in ./msw/server.ts; both paths produce identical bodies/statuses.
import type { Page, Route } from '@playwright/test';
import { createMockState, resolveApiRequest } from './msw/resolver.js';
import type { MockOptions, MockState } from './msw/resolver.js';

function parseBody(raw: string | null): unknown {
  if (!raw) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

export async function installMockApi(page: Page, options: MockOptions = {}): Promise<MockState> {
  const state = createMockState(options.scenario);
  const respond = async (route: Route): Promise<void> => {
    const request = route.request();
    const result = resolveApiRequest({
      method: request.method(),
      url: request.url(),
      headers: request.headers(),
      body: parseBody(request.postData()),
    }, state, options);
    await route.fulfill({
      status: result.status,
      headers: result.headers,
      ...(result.body === undefined
        ? {}
        : { contentType: 'application/json', body: JSON.stringify(result.body) }),
    });
  };
  await page.route('**/api/v1/**', respond);
  await page.route('**/health**', respond);
  return state;
}
