import { http, HttpResponse, delay } from 'msw';
import type { HttpHandler } from 'msw';
import { OPERATIONS } from '@ride-hailing/api-client';
import { errorEnvelope } from '../fixtures/index.js';
import { createMockState, resolveApiRequest } from './resolver.js';
import type { MockOptions, MockState } from './resolver.js';

// One MSW handler per operation in the generated spec. Unknown requests get a
// loud 500 envelope by default, so a UI cannot silently fall back to a real
// network call or to a client-synthesized route.
const VERBS = {
  GET: http.get,
  POST: http.post,
  PUT: http.put,
  PATCH: http.patch,
  DELETE: http.delete,
} as const;

const ROUTES = [...new Map(
  Object.values(OPERATIONS).map((operation) => [`${operation.method} ${operation.path}`, operation]),
).values()];

function mswPattern(path: string): string {
  return `*/${path.replace(/^\//, '')}`;
}

async function readBody(request: Request): Promise<unknown> {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)) return undefined;
  try {
    return await request.json();
  } catch {
    return undefined;
  }
}

export function buildHandlers(options: MockOptions = {}): { handlers: HttpHandler[]; state: MockState } {
  const state = createMockState(options.scenario);
  const handlers: HttpHandler[] = ROUTES.map((operation) => {
    const verb = VERBS[operation.method as keyof typeof VERBS];
    if (!verb) throw new Error(`unsupported HTTP method in generated operations: ${operation.method}`);
    return verb(mswPattern(operation.path), async ({ request }) => {
      if (options.latencyMs) await delay(options.latencyMs);
      const result = resolveApiRequest({
        method: operation.method,
        url: request.url,
        headers: request.headers,
        body: await readBody(request),
      }, state, options);
      const init: ResponseInit = { status: result.status };
      if (result.headers) init.headers = result.headers;
      if (result.body === undefined) return new HttpResponse(null, init);
      return HttpResponse.json(result.body as Parameters<typeof HttpResponse.json>[0], init);
    });
  });

  if (options.strict !== false) {
    handlers.push(http.all('*', ({ request }) => HttpResponse.json(
      errorEnvelope('INTERNAL', `unmocked request: ${request.method} ${request.url}`),
      { status: 500 },
    )));
  }
  return { handlers, state };
}
