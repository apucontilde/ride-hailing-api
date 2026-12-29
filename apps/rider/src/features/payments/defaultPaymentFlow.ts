import type { HandlerPaymentMethodResponse } from '@ride-hailing/api-client';
import {
  paymentMethodErrorReloadsList,
  paymentMethodFromApi,
  type RiderPaymentMethodView,
} from './payments';

export type DefaultPaymentMethodOutcome =
  | { readonly kind: 'updated'; readonly method: RiderPaymentMethodView }
  | { readonly kind: 'reload'; readonly message?: string }
  | { readonly kind: 'failed'; readonly message: string }
  | { readonly kind: 'stale' };

export interface DefaultPaymentMethodFlowDeps {
  readonly setDefault: () => Promise<HandlerPaymentMethodResponse>;
  readonly failureFrom: (error: unknown) => {
    readonly status?: number;
    readonly message: string;
  };
  readonly isCurrent: () => boolean;
}

/**
 * Runs one explicit default-selection mutation. It never fabricates a marker:
 * only a valid server-returned method updates the list; a 404/409 marks the
 * loaded list stale so the caller reloads authoritative rows; any other
 * failure keeps the current list and surfaces the public API message verbatim.
 */
export async function runSetDefaultPaymentMethod(
  id: string,
  deps: DefaultPaymentMethodFlowDeps,
): Promise<DefaultPaymentMethodOutcome> {
  try {
    const response = await deps.setDefault();
    if (!deps.isCurrent()) return { kind: 'stale' };
    const method = paymentMethodFromApi(response?.payment_method);
    if (!method || method.id !== id) return { kind: 'reload' };
    return { kind: 'updated', method };
  } catch (error) {
    if (!deps.isCurrent()) return { kind: 'stale' };
    const failure = deps.failureFrom(error);
    if (paymentMethodErrorReloadsList(failure)) {
      return { kind: 'reload', message: failure.message };
    }
    return { kind: 'failed', message: failure.message };
  }
}
